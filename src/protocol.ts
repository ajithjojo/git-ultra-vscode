export interface FileChange {
  id: string;
  path: string;
  from?: string;
  status: 'M' | 'A' | 'D' | 'U' | 'R' | 'C' | '!';
  staged: boolean;
  partial: boolean;
}

export interface Snapshot {
  repo: string;
  name: string;
  root: string;
  multiple: boolean;
  branch: string;
  head: string;
  unborn: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  changes: FileChange[];
  warning?: string;
  canRebase: boolean;
  rebase?: { branch?: string; conflicts: number };
}

export type Action = 'refresh' | 'branches' | 'repositories' | 'pull' | 'push' | 'fetch'
  | 'rebase' | 'rebaseContinue' | 'rebaseAbort';
export type Request =
  | { type: 'ready' | 'openRepository' | 'initialize' }
  | { type: Action | 'tree'; repo: string }
  | { type: 'diff' | 'ignore'; repo: string; id: string }
  | { type: 'commit'; repo: string; head: string; files: string[]; message: string; push: boolean };

export type Response =
  | { type: 'state'; snapshot?: Snapshot; empty?: string; repositoryActions?: boolean; busy?: string }
  | { type: 'notice'; level: 'success' | 'error' | 'info'; message: string }
  | { type: 'committed'; repo: string };
