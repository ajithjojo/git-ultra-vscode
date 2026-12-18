import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Uri } from 'vscode';
import { API, RefType, Repository } from './git';
import { GitCli } from './cli';
import { changesFor, headKey, resolveSelection } from './changes';
import { checkOperation, commitSelected } from './commit';
import type { Request } from '../protocol';

export interface BranchChoice {
  name: string;
  remote?: string;
  commit?: string;
}

export function currentBranch(repo: Repository): string | undefined {
  return repo.state.HEAD?.type === RefType.Head ? repo.state.HEAD.name : undefined;
}

export function blockedReason(repo: Repository): string | undefined {
  if (repo.state.mergeChanges.length) { return 'Resolve conflicts in Source Control before committing or switching branches.'; }
  if (repo.state.rebaseCommit) { return 'Finish the rebase in Source Control before continuing.'; }
  return undefined;
}

export async function initializeRepository(api: API, root: Uri, defaultBranch: string) {
  const known = api.getRepository(root);
  if (known) { return { repo: known, created: false }; }

  // A closed repository or linked worktree can be absent from the Git API.
  // Check for both .git files and directories before creating anything.
  const folder = await fs.realpath(root.fsPath);
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const marker = await fs.lstat(path.join(dir, '.git')).catch(error => {
      if (error.code !== 'ENOENT') { throw error; }
      return undefined;
    });
    if (marker) {
      if (dir !== folder) {
        throw new Error('This folder is inside an existing Git repository. Open the repository at ' + dir + ' instead.');
      }
      const repo = await api.openRepository(root);
      if (!repo) { throw new Error('Git metadata already exists here. Check the Git output for details.'); }
      return { repo, created: false };
    }
    if (path.dirname(dir) === dir) { break; }
  }
  const repo = await api.init(root, { defaultBranch }) ?? await api.openRepository(root);
  if (!repo) { throw new Error('Git initialized the folder but could not open it. Try Open Repository.'); }
  return { repo, created: true };
}

export class GitRepository {
  readonly cli: GitCli;

  constructor(api: API, readonly repo: Repository, private readonly untrackedHidden = false) {
    this.cli = new GitCli(api.git.path, repo.rootUri.fsPath);
  }

  async changes() {
    // "hidden" removes untracked resources from both Git API groups. Fill
    // just that gap without changing the user's Source Control preferences.
    if (!this.untrackedHidden) { return changesFor(this.repo); }
    const files = await this.cli.run(['ls-files', '--others', '--exclude-standard', '-z']);
    return changesFor(this.repo, files.split('\0').filter(Boolean));
  }

  async guard(): Promise<void> {
    const blocked = blockedReason(this.repo);
    if (blocked) { throw new Error(blocked); }
    await checkOperation(this.cli);
  }

  async branches(): Promise<BranchChoice[]> {
    const refs = await this.repo.getRefs({ pattern: ['refs/heads', 'refs/remotes'], sort: 'alphabetically' });
    return refs.flatMap(ref => {
      if (!ref.name || ref.type === RefType.Tag || (ref.type === RefType.RemoteHead && ref.name.endsWith('/HEAD'))) {
        return [];
      }
      return [{ name: ref.name, remote: ref.remote, commit: ref.commit }];
    });
  }

  async validateBranch(name: string): Promise<string | undefined> {
    if (!name || name.startsWith('-') || name === 'HEAD' || name.includes('@{') || name.includes('\0')) {
      return 'Enter a valid local branch name.';
    }
    try { await this.cli.run(['check-ref-format', '--branch', name]); }
    catch { return 'Invalid branch name. Avoid spaces, "..", trailing dots and special characters.'; }
    return undefined;
  }

  async switchBranch(name: string, create: boolean, remoteRef?: string): Promise<void> {
    await this.guard();
    const invalid = await this.validateBranch(name);
    if (invalid) { throw new Error(invalid); }
    if (!create) {
      // Do not pass a stale branch name to checkout, where it could name a file.
      const local = await this.repo.getRefs({ pattern: 'refs/heads/' + name });
      if (!local.some(ref => ref.type === RefType.Head && ref.name === name)) {
        throw new Error('This branch no longer exists. Refresh and choose another branch.');
      }
      await this.repo.checkout(name);
    } else {
      await this.repo.createBranch(name, true, remoteRef && 'refs/remotes/' + remoteRef);
      if (remoteRef) {
        try { await this.repo.setBranchUpstream(name, 'refs/remotes/' + remoteRef); }
        catch { throw new Error('Switched to ' + name + ', but Git could not set the upstream to ' + remoteRef + '.'); }
      }
    }
  }

  async commit(request: Extract<Request, { type: 'commit' }>, settings: {
    sign?: boolean; signoff?: boolean; requireIdentity?: boolean;
  }) {
    const files = resolveSelection(await this.changes(), request.files);
    if (headKey(this.repo) !== request.head) { throw new Error('HEAD changed. Review the selected files again.'); }
    const blocked = blockedReason(this.repo);
    if (blocked) { throw new Error(blocked); }
    return commitSelected(this.cli, {
      files, message: request.message, branch: currentBranch(this.repo), parent: this.repo.state.HEAD?.commit, ...settings
    });
  }

  async push(publishTo?: string): Promise<void> {
    const branch = currentBranch(this.repo);
    if (!branch) { throw new Error('Create or switch to a local branch before pushing.'); }
    const upstream = this.repo.state.HEAD?.upstream;
    const remote = publishTo ?? upstream?.remote;
    if (!remote || remote === '.' || remote.startsWith('-')) { throw new Error('Choose a writable Git remote to push to.'); }
    const target = publishTo ? branch : upstream?.name;
    if (!target) { throw new Error('No upstream branch configured.'); }
    await this.repo.push(remote, 'refs/heads/' + branch + ':refs/heads/' + target, Boolean(publishTo));
  }

  async pull(): Promise<void> {
    await this.guard();
    if (!currentBranch(this.repo) || !this.repo.state.HEAD?.upstream) {
      throw new Error('No upstream for this branch. Publish it with Push or set its upstream in Source Control.');
    }
    await this.repo.pull();
  }

  async fetch(): Promise<void> {
    if (!this.repo.state.remotes.length) { throw new Error('Add a remote in Source Control before fetching.'); }
    await this.repo.fetch({ all: true });
  }
}

export function describeError(error: unknown): string {
  const problem = error as { stderr?: string; message?: string; gitErrorCode?: string };
  const messages: Record<string, string> = {
    DirtyWorkTree: 'Local changes would be overwritten. Commit or stash them in Source Control and try again.',
    PushRejected: 'Push rejected. Fetch and reconcile the remote changes before pushing again.',
    Conflict: 'Git found conflicts. Resolve them in Source Control before continuing.',
    AuthenticationFailed: 'Authentication failed. Check your Git credentials and remote access.',
    RepositoryIsLocked: 'Git is busy. Wait for the other Git operation to finish and try again.'
  };
  return (messages[problem.gitErrorCode ?? ''] || problem.stderr?.trim() || problem.message || String(error))
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1…@').slice(0, 1400);
}
