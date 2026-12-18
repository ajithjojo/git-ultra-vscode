import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Repository } from './git';
import { headKey } from './changes';
import { checkHead } from './commit';
import { BranchChoice, currentBranch, GitRepository } from './repository';

// These API methods were added after our minimum supported VS Code version.
interface RebaseRepository extends Repository {
  rebase?(revision: string): Promise<void>;
  rebaseContinue?(): Promise<void>;
  rebaseAbort?(): Promise<void>;
}

export interface RebaseState {
  branch?: string;
  step: string;
  conflicts: number;
}

const directories = new WeakMap<Repository, string>();

async function readMarker(file: string) {
  try { return (await fs.readFile(file, 'utf8')).trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
    throw error;
  }
}

export async function rebaseState(service: GitRepository): Promise<RebaseState | undefined> {
  // rebaseCommit can disappear after staging. Git's worktree-specific state
  // survives reloads and also covers rebases started outside the extension.
  const { repo, cli } = service;
  let directory = directories.get(repo);
  if (!directory) {
    directory = (await cli.run(['rev-parse', '--absolute-git-dir'])).trimEnd();
    directories.set(repo, directory);
  }
  for (const backend of ['rebase-merge', 'rebase-apply']) {
    const read = (name: string) => readMarker(path.join(directory, backend, name));
    const head = await read('head-name');
    if (!head || (backend === 'rebase-apply' && await read('rebasing') === undefined)) { continue; }
    const [original, onto, position, index] = await Promise.all([
      read('orig-head'), read('onto'), read(backend === 'rebase-merge' ? 'msgnum' : 'next'),
      cli.run(['diff', '--cached', '--raw', '--no-abbrev', '-z', '--'])
    ]);
    return {
      branch: head.startsWith('refs/heads/') ? head.slice(11) : undefined,
      step: JSON.stringify([head, original, onto, position, headKey(repo), index]),
      conflicts: repo.state.mergeChanges.length
    };
  }
  return undefined;
}

export async function checkRebaseStart(service: GitRepository) {
  const branch = currentBranch(service.repo);
  if (!branch || !service.repo.state.HEAD?.commit) {
    throw new Error('Check out a local branch with at least one commit before rebasing.');
  }
  await service.guard();
  // Include paths hidden by git.untrackedChanges or the VS Code status limit.
  if (await service.cli.run(['status', '--porcelain=v1', '--untracked-files=normal'])) {
    throw new Error('Rebase needs a clean working tree. Commit or stash your changes, including untracked files, first.');
  }
  return branch;
}

async function runRebase(service: GitRepository, action: () => Promise<unknown>, canPause = true) {
  let failure: unknown;
  try { await action(); }
  catch (error) { failure = error; }
  await service.repo.status();
  const paused = await rebaseState(service);
  if (failure && (!canPause || !paused?.conflicts)) { throw failure; }
  return paused;
}

export async function startRebase(service: GitRepository, expectedHead: string, target: BranchChoice) {
  const repo: RebaseRepository = service.repo;
  await repo.status();
  const branch = await checkRebaseStart(service);
  if (expectedHead !== headKey(repo)) { throw new Error('HEAD changed. Choose the rebase target again.'); }
  const parent = repo.state.HEAD?.commit;
  if (!target.remote && target.name === branch) { throw new Error('Choose a different branch to rebase onto.'); }
  const latest = (await service.branches()).find(ref => ref.name === target.name && ref.remote === target.remote);
  const hash = latest?.commit;
  if (!hash || hash !== target.commit || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
    throw new Error('The target branch changed. Choose the rebase target again.');
  }

  // Pin the confirmed commit. The native method has no option to prevent
  // rebase.updateRefs moving other local branches, or automatic stashing.
  const custom = await service.cli.run(['config', '--get-regexp', '^rebase\\.(updaterefs|autostash)$'], '', true);
  await checkHead(service.cli, { branch, parent });
  return runRebase(service, () => repo.rebase && !custom
    ? repo.rebase(hash)
    : service.cli.run(['-c', 'rebase.updateRefs=false', 'rebase', '--no-autostash', hash]));
}

export async function resumeRebase(service: GitRepository, expectedStep: string, action: 'continue' | 'abort') {
  const repo: RebaseRepository = service.repo;
  await repo.status();
  const state = await rebaseState(service);
  if (state?.step !== expectedStep) { throw new Error('The rebase changed. Refresh and review it again.'); }
  if (action === 'abort') {
    return runRebase(service, () => repo.rebaseAbort ? repo.rebaseAbort() : service.cli.run(['rebase', '--abort']), false);
  }
  if (state.conflicts || await service.cli.run(['diff', '--name-only', '--'])) {
    throw new Error('Resolve conflicts and stage your changes in Source Control before continuing.');
  }
  return runRebase(service, () => repo.rebaseContinue ? repo.rebaseContinue() : service.cli.run(['rebase', '--continue']));
}
