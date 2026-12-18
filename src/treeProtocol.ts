export interface TreeRef {
  name: string;
  kind: 'branch' | 'remote' | 'tag';
}

export interface GraphRow {
  column: number;
  color: number;
  incoming: boolean;
  edges: { from: number; to: number; color: number; parent: boolean }[];
}

export interface TreeCommit {
  hash: string;
  parents: string[];
  subject: string;
  author: string;
  date?: number;
  refs: TreeRef[];
  head: boolean;
  graph: GraphRow;
}

export interface TreeFile {
  path: string;
  from?: string;
  status: 'A' | 'M' | 'D' | 'R' | 'C';
}

export type TreeRequest =
  | { type: 'ready' | 'refresh' | 'more' }
  | { type: 'scope'; currentOnly: boolean }
  | { type: 'details' | 'copy'; hash: string }
  | { type: 'diff'; hash: string; index: number };

export type TreeResponse =
  | { type: 'history'; commits: TreeCommit[]; more: boolean; currentOnly: boolean; branch?: string }
  | { type: 'details'; hash: string; message: string; files: TreeFile[] }
  | { type: 'busy' }
  | { type: 'error'; message: string; hash?: string };
