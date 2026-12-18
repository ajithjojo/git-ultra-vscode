import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API, Repository } from '../git/git';
import type { FileChange } from '../protocol';

export const emptyScheme = 'git-ultra-empty';

export function diffResources(api: API, repo: Repository, row: FileChange) {
  const file = vscode.Uri.joinPath(repo.rootUri, row.path);
  const original = row.from ? vscode.Uri.joinPath(repo.rootUri, row.from) : file;
  const empty = file.with({ scheme: emptyScheme });
  const added = row.status === 'A' || row.status === 'U';
  const deleted = row.status === 'D';
  const left = added ? empty : api.toGitUri(original, 'HEAD');
  const right = deleted ? empty : row.staged ? api.toGitUri(file, '') : file;
  const source = row.partial ? 'Staged only' : row.staged ? 'Staged' : 'Working tree';
  return { left, right, title: path.basename(row.path) + ' (' + source + ')' };
}

export async function openDiff(api: API, repo: Repository, row: FileChange): Promise<void> {
  const { left, right, title } = diffResources(api, repo, row);
  if (row.status === '!') {
    const current = vscode.Uri.joinPath(repo.rootUri, row.path);
    // An unresolved path can be absent from HEAD or the working tree.
    const available = async (uri: vscode.Uri) => {
      try { await vscode.workspace.fs.stat(uri); return uri; }
      catch { return current.with({ scheme: emptyScheme }); }
    };
    await vscode.commands.executeCommand('vscode.diff', await available(left), await available(right), title);
    return;
  }
  await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
}

export async function openHistoricalDiff(api: API, repo: Repository, file: import('../treeProtocol').TreeFile,
  hash: string, parent?: string) {
  const uri = vscode.Uri.joinPath(repo.rootUri, file.path);
  const original = file.from ? vscode.Uri.joinPath(repo.rootUri, file.from) : uri;
  const empty = uri.with({ scheme: emptyScheme });
  const left = !parent || file.status === 'A' ? empty : api.toGitUri(original, parent);
  const right = file.status === 'D' ? empty : api.toGitUri(uri, hash);
  const title = path.basename(file.path) + ' (' + hash.slice(0, 8) + ')';
  await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
}
