import * as path from 'node:path';
import { Commit, Ref, RefType, Status } from './git';
import { GitRepository } from './repository';
import type { GraphRow, TreeCommit, TreeFile, TreeRef } from '../treeProtocol';

// In topological order each lane points at the next ancestor we expect.
// A first parent inherits its child's lane. A merge adds lanes, and two
// paths arriving at the same ancestor join instead of duplicating it.
export function layout(commits: Pick<Commit, 'hash' | 'parents'>[]): GraphRow[] {
  const lanes: { hash: string; color: number }[] = [];
  let nextColor = 0;
  return commits.map(commit => {
    let column = lanes.findIndex(lane => lane.hash === commit.hash);
    const incoming = column !== -1;
    if (!incoming) {
      column = lanes.length;
      lanes.push({ hash: commit.hash, color: nextColor++ % 6 });
    }
    const before = lanes.map(lane => ({ ...lane }));
    const [node] = lanes.splice(column, 1);
    const parents = commit.parents.map((hash, i) => {
      const slot = lanes.findIndex(lane => lane.hash === hash);
      if (slot !== -1) {
        // When the main line reaches a shared ancestor from the left,
        // preserve its color and bend the merged line into it.
        if (i === 0 && slot >= column) {
          const [shared] = lanes.splice(slot, 1);
          shared.color = node.color;
          lanes.splice(column, 0, shared);
          return shared;
        }
        return lanes[slot];
      }
      const parent = { hash, color: i === 0 ? node.color : nextColor++ % 6 };
      lanes.splice(column + i, 0, parent);
      return parent;
    });
    const columns = new Map(lanes.map((lane, i) => [lane.hash, i]));
    const edges: GraphRow['edges'] = [];
    before.forEach((lane, from) => {
      if (from !== column) {
        edges.push({ from, to: columns.get(lane.hash)!, color: lane.color, parent: false });
      }
    });
    parents.forEach((lane, i) => edges.push({
      from: column, to: columns.get(lane.hash)!, color: i ? lane.color : node.color, parent: true
    }));
    return { column, color: node.color, incoming, edges };
  });
}

export function treeRows(commits: Commit[], refs: Ref[], head?: string): TreeCommit[] {
  const labels = new Map<string, TreeRef[]>();
  for (const ref of refs) {
    if (!ref.name || !ref.commit || (ref.type === RefType.RemoteHead && ref.name.endsWith('/HEAD'))) { continue; }
    const decorations = labels.get(ref.commit) ?? [];
    const kind = ref.type === RefType.Head ? 'branch' : ref.type === RefType.Tag ? 'tag' : 'remote';
    decorations.push({ name: ref.name, kind });
    labels.set(ref.commit, decorations);
  }
  const graph = layout(commits);
  return commits.map((commit, i) => ({
    hash: commit.hash, parents: commit.parents, subject: commit.message.split(/\r?\n/, 1)[0] || '(no message)',
    author: commit.authorName ?? '', date: commit.commitDate?.getTime(), refs: labels.get(commit.hash) ?? [],
    head: commit.hash === head, graph: graph[i]
  }));
}

export async function readHistory(service: GitRepository, refs: Ref[], head: string | undefined, currentOnly: boolean, limit: number) {
  const tips = new Set<string>();
  if (head) { tips.add(head); }
  if (!currentOnly) {
    for (const ref of refs) {
      if (ref.commit && ref.type !== RefType.Tag) { tips.add(ref.commit); }
    }
  }
  // refNames requests topological order from vscode.git. Use object IDs so
  // moving refs cannot mix graph data from different points in time.
  const log = tips.size ? await service.repo.log({ refNames: [...tips], maxEntries: limit + 1 }) : [];
  const commits = log.slice(0, limit);
  return { commits, rows: treeRows(commits, refs, head), more: log.length > limit };
}

export async function historyFiles(service: GitRepository, commit: Commit): Promise<TreeFile[]> {
  const { repo, cli } = service;
  const parent = commit.parents[0];
  if (!parent) {
    // diffBetween requires a merge base. A root has no parent to compare.
    const metadata = await cli.run(['cat-file', 'commit', commit.hash]);
    if (/^parent /m.test(metadata.split('\n\n', 1)[0])) {
      throw new Error('This shallow clone is missing the parent commit. Fetch more history to compare these files.');
    }
    const raw = await cli.run(['ls-tree', '-rz', '--name-only', commit.hash]);
    return raw.split('\0').filter(Boolean).map(file => ({ path: file, status: 'A' }));
  }
  const changes = await repo.diffBetween(parent, commit.hash);
  const relative = (file: string) => path.relative(repo.rootUri.fsPath, file).split(path.sep).join('/');
  return changes.map(change => {
    const status = change.status === Status.INDEX_ADDED ? 'A' :
      change.status === Status.INDEX_DELETED || change.status === Status.DELETED ? 'D' :
      change.status === Status.INDEX_RENAMED ? 'R' : change.status === Status.INDEX_COPIED ? 'C' : 'M';
    const from = status === 'R' || status === 'C' ? relative(change.originalUri.fsPath) : undefined;
    return { path: relative(change.uri.fsPath), from, status };
  });
}
