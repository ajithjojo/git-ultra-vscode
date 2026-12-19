import { addIgnoreRule } from './git/ignore';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API, GitExtension, Repository } from './git/git';
import { headKey, resolveSelection } from './git/changes';
import { blockedReason, currentBranch, describeError, GitRepository, initializeRepository } from './git/repository';
import { checkRebaseStart, rebaseState, resumeRebase, startRebase } from './git/rebase';
import type { Action, Request, Response, Snapshot } from './protocol';
import { emptyScheme, openDiff } from './ui/diff';
import { sidebarHtml } from './ui/html';
import { chooseBranch, chooseInitFolder, chooseRebaseTarget, chooseRepository, confirmRebase, confirmWorktree, publishTarget } from './ui/pickers';
import { GitTree } from './ui/treePanel';

const keyOf = (repo: Repository) => repo.rootUri.toString();
const labels: Record<Action | 'commit' | 'ignore', string> = {
  ignore: 'Updating .gitignore…',
  refresh: 'Refreshing changes…', branches: 'Loading branches…', repositories: 'Choosing repository…',
  pull: 'Pulling…', push: 'Pushing…', fetch: 'Fetching…', commit: 'Committing…',
  rebase: 'Rebasing…', rebaseContinue: 'Continuing rebase…', rebaseAbort: 'Aborting rebase…'
};

class Sidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly gitSubscriptions: vscode.Disposable[] = [];
  private readonly repositories = new Map<string, { repo: Repository; listener: vscode.Disposable }>();
  private api?: API;
  private active?: string;
  private view?: vscode.WebviewView;
  private busy?: string;
  private timer?: NodeJS.Timeout;
  private renderVersion = 0;
  private readonly pendingResets = new Set<string>();
  private readonly trees = new Map<string, GitTree>();

  constructor(private readonly context: vscode.ExtensionContext, git?: GitExtension) {
    this.active = context.workspaceState.get<string>('git-ultra.active');
    if (git) {
      this.subscriptions.push(git.onDidChangeEnablement(() => this.connect(git)));
      this.connect(git);
    }
  }

  private disconnect() {
    for (const tree of this.trees.values()) { tree.dispose(); }
    this.trees.clear();
    for (const item of this.gitSubscriptions.splice(0)) { item.dispose(); }
    for (const { listener } of this.repositories.values()) { listener.dispose(); }
    this.repositories.clear();
    this.api = undefined;
  }

  dispose() {
    clearTimeout(this.timer);
    this.disconnect();
    for (const item of this.subscriptions) { item.dispose(); }
  }

  private connect(git: GitExtension) {
    this.disconnect();
    if (git.enabled) {
      const api = this.api = git.getAPI(1);
      const attach = (repo: Repository) => {
        const key = keyOf(repo);
        this.repositories.get(key)?.listener.dispose();
        const listener = repo.state.onDidChange(() => {
          if (key === this.active) { this.schedule(); }
        });
        this.repositories.set(key, { repo, listener });
        this.schedule();
      };
      this.gitSubscriptions.push(api.onDidOpenRepository(attach), api.onDidCloseRepository(repo => {
        const key = keyOf(repo);
        this.trees.get(key)?.dispose();
        this.repositories.get(key)?.listener.dispose();
        this.repositories.delete(key);
        this.schedule();
      }), api.onDidChangeState(() => this.schedule()));
      api.repositories.forEach(attach);
    }
    this.schedule();
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: ['media', 'dist/ui'].map(folder => vscode.Uri.joinPath(this.context.extensionUri, folder))
    };
    const events = [
      view.webview.onDidReceiveMessage(request => void this.receive(request)),
      view.onDidChangeVisibility(() => { if (view.visible) { this.render(); } }),
      view.onDidDispose(() => {
        if (this.view === view) { this.view = undefined; }
        events.forEach(event => event.dispose());
      })
    ];
    view.webview.html = sidebarHtml(view.webview, this.context.extensionUri);
  }

  private current(): Repository | undefined {
    const repo = (this.active && this.repositories.get(this.active)?.repo) || this.repositories.values().next().value?.repo;
    if (repo) { this.active = keyOf(repo); }
    return repo;
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(), 90);
  }

  private send(message: Response) {
    if (this.view?.visible) { void this.view.webview.postMessage(message); }
  }

  private notice(message: string, level: 'success' | 'error' | 'info' = 'success') {
    if (this.view?.visible) { this.send({ type: 'notice', level, message }); }
    else if (level === 'error') { void vscode.window.showErrorMessage('Git Ultra • ' + message); }
    else { void vscode.window.showInformationMessage('Git Ultra • ' + message); }
  }

  private service(api: API, repo: Repository) {
    const config = vscode.workspace.getConfiguration('git', repo.rootUri);
    return new GitRepository(api, repo, config.get('untrackedChanges') === 'hidden');
  }

  private async render() {
    const view = this.view;
    if (!view) { return; }
    const version = ++this.renderVersion;
    const repo = this.current();
    if (!repo || !this.api) {
      view.badge = undefined;
      const empty = !this.api ? 'Enable Git in VS Code to use Git Ultra.' :
        this.api.state === 'uninitialized' ? 'Finding repositories…' : 'No Git repository open';
      this.send({ type: 'state', empty, busy: this.busy, repositoryActions: this.api?.state === 'initialized' });
      return;
    }
    let changes, rebase;
    try {
      const service = this.service(this.api, repo);
      [changes, rebase] = await Promise.all([service.changes(), view.visible ? rebaseState(service) : undefined]);
    } catch (error) {
      if (version === this.renderVersion && view === this.view) {
        view.badge = undefined;
        if (!view.visible) { return; }
        this.send({ type: 'state', empty: 'Unable to load changes. Refresh to retry.' });
        this.notice(describeError(error), 'error');
      }
      return;
    }
    if (version !== this.renderVersion || view !== this.view) { return; }
    const count = changes.length;
    if (count !== (view.badge?.value ?? 0)) {
      view.badge = count ? { value: count, tooltip: count === 1 ? '1 changed file' : count + ' changed files' } : undefined;
    }
    if (!view.visible) { return; }
    const head = repo.state.HEAD;
    const upstream = head?.upstream;
    const snapshot: Snapshot = {
      repo: keyOf(repo), name: path.basename(repo.rootUri.fsPath), root: repo.rootUri.fsPath,
      multiple: this.repositories.size > 1, branch: currentBranch(repo) ??
        (head?.commit ? 'Detached at ' + head.commit.slice(0, 8) : 'No branch'),
      head: headKey(repo), unborn: Boolean(head?.name && !head.commit),
      upstream: upstream && upstream.remote + '/' + upstream.name,
      ahead: head?.ahead ?? 0, behind: head?.behind ?? 0, changes,
      canRebase: Boolean(currentBranch(repo) && head?.commit && !rebase && !blockedReason(repo)),
      rebase: rebase && { branch: rebase.branch, conflicts: rebase.conflicts },
      warning: rebase ? 'Finish or abort the rebase first.' : blockedReason(repo)
    };
    this.send({ type: 'state', snapshot, busy: this.busy });
  }

  command(type: Action | 'tree' | 'initialize') {
    if (type === 'initialize') { return this.receive({ type }); }
    const repo = this.current();
    if (repo) { return this.receive({ type, repo: keyOf(repo) }); }
    this.render();
    if (!this.view?.visible) { this.notice('Open a Git repository first.', 'info'); }
  }

  ignore(context?: { repo: string; id: string }) {
    if (context) { return this.receive({ type: 'ignore', repo: context.repo, id: context.id }); }
  }

  private async initialize() {
    const api = this.api;
    if (!api || !vscode.workspace.isTrusted) {
      throw new Error('Enable the built-in Git extension in a trusted workspace first.');
    }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      // VS Code supplies a folder chooser and offers to open the new workspace.
      await vscode.commands.executeCommand('git.init');
      return;
    }
    const folder = await chooseInitFolder(api, folders);
    if (!folder) { return; }
    if (api !== this.api || !vscode.workspace.workspaceFolders?.some(f => f.uri.toString() === folder.uri.toString())) {
      throw new Error('The workspace changed. Choose a folder again.');
    }
    const branch = vscode.workspace.getConfiguration('git', folder.uri).get<string>('defaultBranchName', 'main');
    const { repo, created } = await initializeRepository(api, folder.uri, branch);
    this.active = keyOf(repo);
    await this.context.workspaceState.update('git-ultra.active', this.active);
    await repo.status();
    this.notice((created ? 'Initialized Git in ' : 'Opened repository in ') + folder.name + '.');
  }

  private async receive(request: Request) {
    if (!request || typeof request.type !== 'string') { return; }
    if (request.type === 'ready') {
      for (const repo of this.pendingResets) { this.send({ type: 'committed', repo }); }
      this.pendingResets.clear();
      this.render();
      return;
    }
    if (this.busy) { return; }
    const repo = this.current();
    try {
      if (request.type === 'initialize') {
        this.busy = 'Initializing repository…';
        this.render();
        await this.initialize();
        return;
      }
      if (request.type === 'openRepository' && !repo) {
        await vscode.commands.executeCommand('git.openRepository');
        return;
      }
      if (!this.api || !repo || !('repo' in request) || request.repo !== keyOf(repo)) { this.render(); return; }
      const service = this.service(this.api, repo);
      if (request.type === 'tree') {
        const key = keyOf(repo);
        const tree = this.trees.get(key);
        if (tree) { tree.reveal(); }
        else {
          this.trees.set(key, new GitTree(this.context.extensionUri, this.api, service, () => this.trees.delete(key)));
        }
        return;
      }
      if (request.type === 'diff') {
        const row = (await service.changes()).find(change => change.id === request.id);
        if (!row) { throw new Error('This file changed. Refresh and select it again.'); }
        await openDiff(this.api, repo, row);
        return;
      }
      if (!Object.hasOwn(labels, request.type)) { return; }
      this.busy = labels[request.type];
      this.render();
      if (request.type === 'repositories') {
        const result = await chooseRepository([...this.repositories.values()].map(entry => entry.repo), repo);
        if (result && this.repositories.has(keyOf(result))) {
          this.active = keyOf(result);
          await this.context.workspaceState.update('git-ultra.active', this.active);
        }
        return;
      }
      await repo.status();
      const previous = headKey(repo);
      switch (request.type) {
        case 'ignore': {
          const row = (await service.changes()).find(change => change.id === request.id);
          if (!row) { throw new Error('This file changed. Refresh and select it again.'); }
          const target = vscode.Uri.joinPath(repo.rootUri, '.gitignore');
          if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === target.toString())) {
            throw new Error('Save .gitignore before adding a rule.');
          }
          const added = await addIgnoreRule(target.fsPath, row.path);
          await repo.status();
          const result = added ? 'Added to .gitignore.' : 'Already in .gitignore.';
          this.notice(row.status === 'U' ? result : result + ' Git still tracks this file.', 'info');
          break;
        }
        case 'refresh': this.notice('Changes refreshed.'); break;
        case 'branches': {
          const result = await chooseBranch(service);
          if (result) { this.notice(result); }
          break;
        }
        case 'rebase':
        case 'rebaseContinue':
        case 'rebaseAbort':
          await this.rebase(service, request.type, previous);
          break;
        case 'pull':
          if (!await confirmWorktree(repo, 'Pull')) { return; }
          if (headKey(repo) !== previous) { throw new Error('HEAD changed. Review the branch before pulling.'); }
          await service.pull();
          this.notice('Pull complete.');
          break;
        case 'fetch':
          await service.fetch();
          this.notice('Fetched all remotes.');
          break;
        case 'push': {
          const remote = await publishTarget(repo);
          if (remote === false) { return; }
          if (headKey(repo) !== previous) { throw new Error('HEAD changed. Review the branch before pushing.'); }
          await service.push(remote);
          this.notice('Pushed ' + currentBranch(repo) + '.');
          break;
        }
        case 'commit': await this.commit(service, request); break;
      }
    } catch (error) {
      this.notice(describeError(error), 'error');
    } finally {
      if (this.busy && request.type !== 'diff') {
        this.busy = undefined;
        this.render();
      }
    }
  }

  private async rebase(service: GitRepository, type: 'rebase' | 'rebaseContinue' | 'rebaseAbort', previous: string) {
    const { repo } = service;
    const checkEditors = () => {
      if (!this.api || this.current() !== repo) { throw new Error('The selected repository changed. Try again.'); }
      if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file' &&
        this.api?.getRepository(doc.uri)?.rootUri.toString() === keyOf(repo))) {
        throw new Error('Save or discard unsaved edits in this repository before changing the rebase.');
      }
    };
    checkEditors();
    let paused, success;
    if (type === 'rebase') {
      const current = await checkRebaseStart(service);
      const target = await chooseRebaseTarget(service, current);
      if (!target || !await confirmRebase('Rebase ' + current + ' onto ' + target.name + '?',
        path.basename(repo.rootUri.fsPath) + ' • ' + target.commit?.slice(0, 8) +
        '\nThis rewrites local commit history and may cause conflicts. Coordinate with collaborators before rebasing shared commits. Nothing will be pushed.',
        'Rebase')) { return; }
      checkEditors();
      paused = await startRebase(service, previous, target);
      success = current + ' is now based on ' + target.name + '.';
    } else {
      const state = await rebaseState(service);
      if (!state) { throw new Error('No rebase is in progress in this repository.'); }
      const abort = type === 'rebaseAbort';
      if (!abort && state.conflicts) { throw new Error('Resolve and stage the conflicts in Source Control first.'); }
      const action = abort ? 'Abort Rebase' : 'Continue Rebase';
      const detail = abort
        ? 'Git will return to the original branch state. Changes made while resolving conflicts will be lost.'
        : 'Git will use all staged changes and keep the original commit message. Review the staged files in Source Control first.';
      if (!await confirmRebase(action + ' in ' + path.basename(repo.rootUri.fsPath) + '?', detail, action)) { return; }
      checkEditors();
      paused = await resumeRebase(service, state.step, abort ? 'abort' : 'continue');
      success = abort ? 'Rebase aborted.' : 'Rebase complete.';
    }
    if (paused) {
      this.notice(paused.conflicts ? 'Rebase paused. Resolve and stage conflicts in Source Control.' : 'Rebase paused. Review the changes before continuing.', 'info');
    } else { this.notice(success); }
  }

  private async commit(service: GitRepository, request: Extract<Request, { type: 'commit' }>) {
    const { repo } = service;
    if (typeof request.message !== 'string' || !request.message.trim() || typeof request.push !== 'boolean') {
      throw new Error('Enter a commit message.');
    }
    const files = resolveSelection(await service.changes(), request.files);
    const paths = new Set(files.filter(file => !file.staged).map(file => vscode.Uri.joinPath(repo.rootUri, file.path).toString()));
    const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && paths.has(doc.uri.toString()));
    if (dirty.length) {
      const save = 'Save and Continue';
      if (await vscode.window.showWarningMessage('Selected files have unsaved edits.', {
        modal: true, detail: 'Save them before committing their contents.'
      }, save) !== save) { return; }
      for (const doc of dirty) {
        if (!await doc.save()) { throw new Error('Unable to save ' + doc.fileName + '.'); }
      }
    }
    const branch = currentBranch(repo);
    if (!branch && !request.push) {
      const proceed = 'Commit Anyway';
      if (await vscode.window.showWarningMessage('HEAD is detached.', {
        modal: true, detail: 'This commit will not belong to a local branch. Create a branch to keep it reachable.'
      }, proceed) !== proceed) { return; }
    }
    const remote = request.push ? await publishTarget(repo) : undefined;
    if (remote === false) { return; }
    await repo.status();
    const config = vscode.workspace.getConfiguration('git', repo.rootUri);
    const result = await service.commit(request, {
      sign: config.get<boolean>('enableCommitSigning'), signoff: config.get<boolean>('alwaysSignOff'),
      requireIdentity: config.get<boolean>('requireGitUserConfig', true)
    });
    if (this.view?.visible) { this.send({ type: 'committed', repo: keyOf(repo) }); }
    else { this.pendingResets.add(keyOf(repo)); }
    const summary = 'Committed ' + result.hash.slice(0, 8);
    try {
      await repo.status();
      if (result.warning) { this.notice(result.warning, 'error'); return; }
      if (request.push) {
        if (repo.state.HEAD?.commit !== result.hash || currentBranch(repo) !== branch) {
          throw new Error('HEAD changed after committing. Review the branch before pushing.');
        }
        this.busy = 'Pushing…';
        this.render();
        await service.push(remote);
      }
      this.notice(summary + (request.push ? ' and pushed to ' + branch : '') + '.');
    } catch (error) {
      this.notice(summary + ' locally. ' + (request.push ? 'Push did not complete. ' : '') + describeError(error), 'error');
    }
  }
}

export async function activate(context: vscode.ExtensionContext) {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  const git = await extension?.activate();
  const sidebar = new Sidebar(context, git);
  context.subscriptions.push(sidebar,
    vscode.workspace.registerTextDocumentContentProvider(emptyScheme, { provideTextDocumentContent: () => '' }),
    vscode.window.registerWebviewViewProvider('git-ultra.changes', sidebar),
    vscode.commands.registerCommand('git-ultra.ignore', context => sidebar.ignore(context)),
    vscode.commands.registerCommand('git-ultra.initialize', () => sidebar.command('initialize')),
    vscode.commands.registerCommand('git-ultra.refresh', () => sidebar.command('refresh')),
    vscode.commands.registerCommand('git-ultra.branches', () => sidebar.command('branches')),
    ...(['tree', 'rebase', 'rebaseContinue', 'rebaseAbort'] as const).map(type =>
      vscode.commands.registerCommand('git-ultra.' + type, () => sidebar.command(type)))
  );
}
