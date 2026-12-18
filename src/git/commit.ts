import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { FileChange } from '../protocol';
import { GitCli } from './cli';

export interface CommitRequest {
  files: FileChange[];
  message: string;
  branch?: string;
  parent?: string;
  sign?: boolean;
  signoff?: boolean;
  requireIdentity?: boolean;
}

export interface CommitResult {
  hash: string;
  warning?: string;
}

async function exists(file: string): Promise<boolean> {
  try { await fs.stat(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
    throw error;
  }
}

export async function checkOperation(git: GitCli): Promise<string> {
  const directory = (await git.run(['rev-parse', '--absolute-git-dir'])).trimEnd();
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  if ((await Promise.all(markers.map(marker => exists(path.join(directory, marker))))).some(Boolean)) {
    throw new Error('Finish or abort the current merge, rebase, cherry-pick or revert in Source Control first.');
  }
  return directory;
}

export async function checkHead(git: GitCli, request: Pick<CommitRequest, 'branch' | 'parent'>): Promise<void> {
  const branch = (await git.run(['symbolic-ref', '--quiet', 'HEAD'], '', true)).trim();
  const parent = (await git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], '', true)).trim();
  if (branch !== (request.branch ? 'refs/heads/' + request.branch : '') || parent !== (request.parent ?? '')) {
    throw new Error('HEAD changed. Refresh and review your selection before committing.');
  }
}

// With rename detection off, a rename is exactly a deletion and an addition.
// Raw records also contain the object IDs, so binary files never pass through JS.
async function deltas(git: GitCli): Promise<Map<string, string>> {
  const raw = await git.run(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z']);
  const fields = raw.split('\0');
  const entries = new Map<string, string>();
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [, mode, , oid, status] = fields[i].split(' ');
    const name = fields[i + 1];
    if (!name || name.includes('\uFFFD') || !/^[ADMT]$/.test(status)) {
      throw new Error('Resolve conflicts and check file names in Source Control before committing.');
    }
    entries.set(name, mode + ' ' + oid);
  }
  return entries;
}

function collectPaths(files: FileChange[]): Map<string, boolean> {
  const selected = new Map<string, boolean>();
  for (const row of files) {
    if (row.status === '!') { throw new Error('Resolve conflicts before committing.'); }
    for (const name of row.status === 'R' ? [row.from, row.path] : [row.path]) {
      if (!name || name.includes('\0') || path.isAbsolute(name) || name.split('/').some(p => !p || p === '..' || p === '.') ||
          (process.platform === 'win32' && name.includes('\\')) || selected.has(name)) {
        throw new Error('Invalid or overlapping change paths. Refresh and select the files again.');
      }
      selected.set(name, row.staged);
    }
  }
  if (!selected.size) { throw new Error('Select at least one file to commit.'); }
  return selected;
}

async function buildTree(git: GitCli, next: GitCli, isolated: GitCli, request: CommitRequest) {
  const selected = collectPaths(request.files);
  const before = await deltas(git);
  const working: string[] = [];
  for (const [name, staged] of selected) {
    if (before.has(name) !== staged) {
      throw new Error('The staging state of ' + name + ' changed. Review it and try again.');
    }
    if (!staged) { working.push(name); }
  }

  // Stage saved worktree contents only into the prospective, locked copy of
  // the original index. A partially staged row always uses its existing blob.
  if (working.length) {
    await next.run(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], working.join('\0') + '\0');
  }
  const after = await deltas(next);
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    if (selected.get(name) !== false && before.get(name) !== after.get(name)) {
      throw new Error('Git would change the staging of ' + name + '. No commit was made.');
    }
  }

  // Build a second index from HEAD, applying only exact entries. Remove
  // deleted paths first so a file/directory replacement can be atomic.
  await isolated.run(['read-tree', request.parent ?? '--empty']);
  const records = [...selected.keys()].map(name => {
    const entry = after.get(name);
    if (!entry) { throw new Error('No committable change remains for ' + name + '.'); }
    return entry + '\t' + name + '\0';
  });
  await isolated.run(['update-index', '-z', '--index-info'], records.sort().join(''));
  const actual = await deltas(isolated);
  if (actual.size !== selected.size || [...selected.keys()].some(name => actual.get(name) !== after.get(name))) {
    throw new Error('The proposed commit differs from the selection. No commit was made.');
  }
  return { tree: (await isolated.run(['write-tree'])).trim(), updateIndex: working.length !== 0 };
}

async function makeCommit(git: GitCli, request: CommitRequest, tree: string, messageFile: string): Promise<string> {
  const hook = (name: string, ...args: string[]) =>
    git.run(['hook', 'run', '--ignore-missing', name, '--', ...args]);
  await hook('pre-commit');
  let message = request.message.trim() + '\n';
  if (request.signoff) {
    const author = (await git.run(['var', 'GIT_COMMITTER_IDENT'])).trim().replace(/> .+$/, '>');
    message = await git.run(['interpret-trailers', '--trailer', 'Signed-off-by: ' + author], message);
  }
  await fs.writeFile(messageFile, message, { mode: 0o600 });
  await hook('prepare-commit-msg', messageFile, 'message');
  await hook('commit-msg', messageFile);
  message = await git.run(['stripspace'], await fs.readFile(messageFile, 'utf8'));
  if (!message.trim()) { throw new Error('Enter a non-empty commit message.'); }
  if ((await git.run(['write-tree'])).trim() !== tree) {
    throw new Error('A Git hook changed the proposed commit. Review the files and retry. Nothing was committed.');
  }

  // Commit the previously verified, immutable tree. Even a hook which adds
  // other files cannot enlarge the selection between validation and commit.
  const sign = request.sign || (await git.run(['config', '--bool', '--get', 'commit.gpgsign'], '', true)).trim() === 'true';
  const args = request.requireIdentity ? ['-c', 'user.useConfigOnly=true'] : [];
  args.push('commit-tree', tree);
  if (request.parent) { args.push('-p', request.parent); }
  if (sign) { args.push('-S'); }
  return (await git.run(args, message)).trim();
}

/**
 * Repository.commit() has no path filter. Never clear, stash or restage the
 * user's real index. Reserve Git's lock, prepare both indexes, then move HEAD
 * with a compare-and-swap and install the prepared index by atomic rename.
 */
export async function commitSelected(git: GitCli, request: CommitRequest): Promise<CommitResult> {
  if (!request.message.trim() || request.message.includes('\0')) { throw new Error('Enter a commit message.'); }
  const directory = await checkOperation(git);
  const index = path.join(directory, 'index');
  const lock = index + '.lock';
  const handle = await fs.open(lock, 'wx', 0o666).catch(error => {
    if (error.code === 'EEXIST') { throw new Error('Git is busy. Wait for the other Git operation to finish and retry.'); }
    throw error;
  });
  let ownsLock = true;
  let temp: string | undefined;
  let hash: string;
  try {
    await handle.close();
    await checkHead(git, request);
    temp = await fs.mkdtemp(path.join(directory, 'git-ultra-'));
    const isolated = git.withIndex(path.join(temp, 'index'));
    const next = git.withIndex(lock);
    if (await exists(index)) { await fs.copyFile(index, lock); }
    else { await next.run(['read-tree', '--empty']); }
    const { tree, updateIndex } = await buildTree(git, next, isolated, request);
    hash = await makeCommit(isolated, request, tree, path.join(temp, 'COMMIT_EDITMSG'));
    await checkOperation(git);
    await checkHead(git, request);
    const summary = request.message.trim().split(/\r?\n/)[0].slice(0, 120);
    await git.run(['update-ref', '-m', 'commit: ' + summary, 'HEAD', hash, request.parent ?? '0'.repeat(hash.length)]);
    if (updateIndex) {
      try {
        await fs.rename(lock, index);
        ownsLock = false;
      } catch {
        return { hash, warning: 'Commit saved but Git could not update the index. Inspect Source Control before continuing.' };
      }
    }
  } finally {
    if (ownsLock) { await fs.rm(lock, { force: true }); }
    if (temp) { await fs.rm(temp, { force: true, recursive: true }); }
  }
  try { await git.run(['hook', 'run', '--ignore-missing', 'post-commit']); }
  catch (error) { return { hash, warning: 'Commit saved. The post-commit hook failed. ' + String(error) }; }
  return { hash };
}
