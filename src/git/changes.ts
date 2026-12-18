import * as path from 'node:path';
import { Change, Repository, Status } from './git';
import type { FileChange } from '../protocol';

function statusOf(status: Status): FileChange['status'] {
  switch (status) {
    case Status.INDEX_ADDED:
    case Status.INTENT_TO_ADD: return 'A';
    case Status.UNTRACKED: return 'U';
    case Status.DELETED:
    case Status.INDEX_DELETED: return 'D';
    case Status.INDEX_RENAMED:
    case Status.INTENT_TO_RENAME: return 'R';
    case Status.INDEX_COPIED: return 'C';
    default: return 'M';
  }
}

export function changesFor(repo: Repository, extraUntracked: string[] = []): FileChange[] {
  const { indexChanges, workingTreeChanges, untrackedChanges, mergeChanges } = repo.state;
  const rows = new Map<string, FileChange>();
  const relative = (file: string) => path.relative(repo.rootUri.fsPath, file).split(path.sep).join('/');
  const record = (file: string, status: FileChange['status'], staged: boolean, from?: string) => {
    const partial = staged && rows.has(file);
    // A selection must not silently change meaning after a stage/unstage or rename.
    const id = JSON.stringify([file, from, status, staged, partial]);
    rows.set(file, { id, path: file, from, status, staged, partial });
  };
  const add = (change: Change, staged: boolean, conflict = false) => {
    if (change.status === Status.IGNORED) { return; }
    const status = conflict ? '!' : statusOf(change.status);
    const from = status === 'R' || status === 'C' ? relative(change.originalUri.fsPath) : undefined;
    record(relative(change.uri.fsPath), status, staged, from);
  };
  for (const file of extraUntracked) { record(file, 'U', false); }
  for (const change of [...workingTreeChanges, ...untrackedChanges]) { add(change, false); }
  for (const change of indexChanges) { add(change, true); }
  for (const change of mergeChanges) { add(change, false, true); }
  return [...rows.values()].sort((a, b) =>
    Number(b.status === '!') - Number(a.status === '!') || a.path.localeCompare(b.path));
}

export function headKey(repo: Repository): string {
  const head = repo.state.HEAD;
  return JSON.stringify([head?.name, head?.commit]);
}

export function resolveSelection(rows: FileChange[], ids: string[]): FileChange[] {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string')) {
    throw new Error('Select at least one file to commit.');
  }
  const checked = new Set(ids);
  const selected = rows.filter(row => checked.has(row.id) && row.status !== '!');
  if (selected.length !== ids.length) {
    throw new Error('The selected changes have changed. Review the file list and try again.');
  }
  return selected;
}
