const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fixture } = require('./fixture.cjs');
const { GitRepository } = require('../dist/git/repository');
const { rebaseState, startRebase, resumeRebase } = require('../dist/git/rebase');
const { headKey } = require('../dist/git/changes');
const { layout, readHistory } = require('../dist/git/history');

// Simulate the older vscode.git API, without rebase methods, against real Git.
function legacy(root, git) {
  const repo = {
    rootUri: { fsPath: root }, state: {},
    async status() {
      repo.state.HEAD = { type: 0, name: git('branch', '--show-current') || undefined, commit: git('rev-parse', 'HEAD') };
      repo.state.mergeChanges = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    },
    async getRefs() {
      return git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes').split('\n').map(line => {
        const [ref, commit] = line.split(' ');
        const remote = ref.startsWith('refs/remotes/');
        const name = ref.replace(/^refs\/(heads|remotes)\//, '');
        return { name, commit, type: remote ? 1 : 0, remote: remote ? name.split('/')[0] : undefined };
      });
    }
  };
  return new GitRepository({ git: { path: 'git' } }, repo);
}

async function diverged(t, conflict = false) {
  const { git, root, write } = fixture(t);
  git('branch', 'feature');
  write('a', 'new main\n');
  git('commit', '-qam', 'Update main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-q', 'feature');
  write(conflict ? 'a' : 'b', 'new feature\n');
  git('commit', '-qam', 'Update feature');
  const service = legacy(root, git);
  await service.repo.status();
  const target = (await service.branches()).find(item => item.name === 'origin/main');
  return { git, root, write, target, service, head: headKey(service.repo) };
}

test('rebases onto the last fetched remote branch without updating sibling refs or pushing', async t => {
  const { git, service, head, target } = await diverged(t);
  git('config', 'rebase.updateRefs', 'true');
  git('branch', 'sibling');
  const previous = git('rev-parse', 'HEAD');
  assert.equal(await startRebase(service, head, target), undefined);
  assert.equal(git('branch', '--show-current'), 'feature');
  assert.equal(git('rev-parse', 'HEAD^'), target.commit);
  assert.equal(git('rev-parse', 'sibling'), previous);
  assert.equal(git('rev-parse', 'origin/main'), target.commit);
  assert.equal(git('show', 'HEAD:b'), 'new feature');
});

test('refuses a dirty index, hidden untracked files, a stale target and a changed HEAD', async t => {
  const { git, write, service, head, target } = await diverged(t);
  const before = git('rev-parse', 'HEAD');
  await assert.rejects(startRebase(service, 'stale', target), /HEAD changed/);
  await assert.rejects(startRebase(service, head, { ...target, commit: before }), /target branch changed/);
  await assert.rejects(startRebase(service, head, { name: 'feature', commit: before }), /different branch/);
  git('config', 'status.showUntrackedFiles', 'no');
  write('unknown', 'untracked');
  await assert.rejects(startRebase(service, head, target), /clean working tree/);
  git('add', 'unknown');
  write('unknown', 'other edits');
  const beforeIndex = git('write-tree');
  await assert.rejects(startRebase(service, head, target), /clean working tree/);
  assert.equal(git('write-tree'), beforeIndex);
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('show', ':unknown'), 'untracked');
  assert.ok(git('diff').includes('other edits'));
});

test('keeps a paused rebase discoverable after staging and checks the step before continuing', async t => {
  const { git, root, write, service, head, target } = await diverged(t, true);
  const paused = await startRebase(service, head, target);
  assert.equal(paused.branch, 'feature');
  assert.equal(paused.conflicts, 1);
  await assert.rejects(resumeRebase(service, paused.step, 'continue'), /stage/);
  await assert.rejects(resumeRebase(service, 'old step', 'abort'), /rebase changed/);
  write('a', 'resolved\n');
  git('add', 'a');
  const reopened = legacy(root, git);
  await reopened.repo.status();
  const ready = await rebaseState(reopened);
  assert.equal(ready.conflicts, 0);
  assert.equal(ready.branch, 'feature');
  await assert.rejects(resumeRebase(reopened, paused.step, 'continue'), /rebase changed/);
  assert.equal(await resumeRebase(reopened, ready.step, 'continue'), undefined);
  assert.equal(git('show', 'HEAD:a'), 'resolved');
  assert.equal(git('rev-parse', 'HEAD^'), target.commit);
});

test('recognizes and aborts an external rebase in a linked worktree only', async t => {
  const { git, service, root } = await diverged(t, true);
  const linked = path.join(root, 'linked');
  git('worktree', 'add', '-qb', 'linked-feature', linked, 'HEAD');
  const run = (...args) => git('-C', linked, ...args);
  const worktree = legacy(linked, run);
  const oldHead = run('rev-parse', 'HEAD');
  assert.throws(() => run('rebase', '--apply', 'main'));
  await worktree.repo.status();
  const state = await rebaseState(worktree);
  assert.equal(state.branch, 'linked-feature');
  assert.equal(await rebaseState(service), undefined);
  await resumeRebase(worktree, state.step, 'abort');
  assert.equal(run('rev-parse', 'HEAD'), oldHead);
  assert.equal(run('status', '--porcelain'), '');
});

test('tree splits at merge commits and joins shared ancestors without duplicate nodes', () => {
  const graph = layout([
    { hash: 'merge', parents: ['one', 'two'] },
    { hash: 'two', parents: ['root'] },
    { hash: 'one', parents: ['root'] },
    { hash: 'root', parents: [] }
  ]);
  assert.deepEqual(graph.map(row => row.column), [0, 1, 0, 0]);
  assert.deepEqual(graph[0].edges.map(edge => edge.to), [0, 1]);
  assert.equal(graph[0].incoming, false);
  assert.equal(graph[1].incoming, true);
  assert.deepEqual(graph[2].edges.map(edge => edge.to), [0, 0]);
  assert.equal(graph[3].color, graph[0].color);
  assert.deepEqual(graph[3].edges, []);
});

test('history limits pages, excludes duplicate remote HEAD labels, and handles unborn branches', async () => {
  const refs = [
    { type: 0, name: 'main', commit: 'one' }, { type: 1, name: 'origin/HEAD', commit: 'one' },
    { type: 1, name: 'origin/main', commit: 'one' }, { type: 0, name: 'other', commit: 'two' }
  ];
  const calls = [];
  const service = { repo: { log: async options => {
    calls.push(options);
    return ['one', 'two'].map(hash => ({ hash, message: 'Subject\nDetails', parents: [] }));
  } } };
  const page = await readHistory(service, refs, 'one', false, 1);
  assert.equal(page.more, true);
  assert.equal(page.rows[0].head, true);
  assert.equal(page.rows[0].subject, 'Subject');
  assert.deepEqual(page.rows[0].refs.map(ref => ref.name), ['main', 'origin/main']);
  assert.deepEqual(calls[0], { refNames: ['one', 'two'], maxEntries: 2 });
  await readHistory(service, refs, 'one', true, 10);
  assert.deepEqual(calls[1].refNames, ['one']);
  assert.deepEqual((await readHistory(service, [], undefined, false, 100)).rows, []);
  assert.equal(calls.length, 2);
});
