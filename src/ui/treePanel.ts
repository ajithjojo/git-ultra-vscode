import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API, Commit } from '../git/git';
import { historyFiles, readHistory } from '../git/history';
import { currentBranch, describeError, GitRepository } from '../git/repository';
import type { TreeFile, TreeRequest, TreeResponse } from '../treeProtocol';
import { openHistoricalDiff } from './diff';
import { treeHtml } from './html';

const pageSize = 100;

export class GitTree implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly listeners: vscode.Disposable[];
  private timer?: NodeJS.Timeout;
  private version = 0;
  private lastKey?: string;
  private limit = pageSize;
  private currentOnly = false;
  private commits: Commit[] = [];
  private selected?: { commit: Commit; files: TreeFile[] };

  constructor(extension: vscode.Uri, private readonly api: API, private readonly service: GitRepository, closed: () => void) {
    const { repo } = service;
    this.panel = vscode.window.createWebviewPanel('git-ultra.tree', 'Git Tree • ' + path.basename(repo.rootUri.fsPath),
      vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: ['media', 'dist/ui'].map(folder => vscode.Uri.joinPath(extension, folder))
      });
    this.panel.iconPath = vscode.Uri.joinPath(extension, 'media/icon.png');
    this.listeners = [
      this.panel.webview.onDidReceiveMessage(message => void this.receive(message)),
      this.panel.onDidDispose(() => {
        clearTimeout(this.timer);
        this.version++;
        this.listeners.forEach(listener => listener.dispose());
        closed();
      }),
      repo.state.onDidChange(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.load(false), 200);
      })
    ];
    this.panel.webview.html = treeHtml(this.panel.webview, extension);
  }

  reveal() { this.panel.reveal(); }
  dispose() { this.panel.dispose(); }

  private send(message: TreeResponse) {
    if (this.panel.visible) { void this.panel.webview.postMessage(message); }
  }

  private async load(force: boolean) {
    if (!this.panel.visible) { return; }
    const version = ++this.version;
    const { repo } = this.service;
    if (force) { this.lastKey = undefined; this.send({ type: 'busy' }); }
    try {
      const head = repo.state.HEAD?.commit;
      const branch = currentBranch(repo);
      const refs = await repo.getRefs({ pattern: ['refs/heads', 'refs/remotes', 'refs/tags'] });
      const key = JSON.stringify([head, branch, refs, this.limit, this.currentOnly]);
      if (version !== this.version || key === this.lastKey) { return; }
      const history = await readHistory(this.service, refs, head, this.currentOnly, this.limit);
      if (version !== this.version) { return; }
      this.lastKey = key;
      this.commits = history.commits;
      this.send({ type: 'history', commits: history.rows, more: history.more, currentOnly: this.currentOnly, branch });
    } catch (error) {
      if (version === this.version) { this.send({ type: 'error', message: describeError(error) }); }
    }
  }

  private async receive(message: TreeRequest) {
    if (!message || typeof message.type !== 'string') { return; }
    try {
      switch (message.type) {
        case 'refresh':
          await this.service.repo.status();
          return this.load(true);
        case 'ready': return this.load(true);
        case 'more':
          this.limit += pageSize;
          return this.load(true);
        case 'scope':
          this.currentOnly = message.currentOnly === true;
          this.limit = pageSize;
          return this.load(true);
      }
      if (!('hash' in message)) { return; }
      const commit = this.commits.find(item => item.hash === message.hash);
      if (!commit) { throw new Error('History changed. Select another commit or refresh the tree.'); }
      if (message.type === 'copy') {
        await vscode.env.clipboard.writeText(commit.hash);
      } else if (message.type === 'details') {
        const selection = this.selected = { commit, files: [] as TreeFile[] };
        selection.files = await historyFiles(this.service, commit);
        if (this.selected === selection) {
          this.send({ type: 'details', hash: commit.hash, message: commit.message, files: selection.files });
        }
      } else if (message.type === 'diff' && this.selected?.commit.hash === commit.hash && Number.isInteger(message.index)) {
        const file = this.selected.files[message.index];
        if (file) { await openHistoricalDiff(this.api, this.service.repo, file, commit.hash, commit.parents[0]); }
      }
    } catch (error) {
      this.send({ type: 'error', message: describeError(error), hash: 'hash' in message ? message.hash : undefined });
    }
  }
}
