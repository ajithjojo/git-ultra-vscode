const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { GitCli } = require('../dist/git/cli');
const { GitRepository, initializeRepository } = require('../dist/git/repository');
const { commitSelected } = require('../dist/git/commit');
const { changesFor, resolveSelection } = require('../dist/git/changes');

const { fixture } = require('./fixture.cjs');
const work = (path, status = 'M') => ({ path, status, staged: false });
const staged = (path, status = 'M') => ({ path, status, staged: true });

test('commits only checked worktree files, preserving unselected staged and partial blobs', async t => {
  const { git, write, commit } = fixture(t);
  write('a', 'include');
  write('b', 'staged only');
  write('c', 'partial');
  git('add', 'b', 'c');
  write('c', 'also unstaged');
  write('d', 'leave alone');
  const before = git('diff', '--cached', '--binary');
  const result = await commit([work('a')]);
  assert.equal(result.hash, git('rev-parse', 'HEAD'));
  assert.equal(git('show', '--format=', '--name-only'), 'a');
  assert.equal(git('diff', '--cached', '--binary'), before);
  assert.equal(git('diff', '--name-only'), 'c\nd');
  assert.equal(git('show', 'HEAD:a'), 'include');
  assert.equal(git('log', '-1', '--format=%B'), 'Test commit\n\nBody');
});

test('checked partial changes use the staged version, including a staged rename', async t => {
  const { git, write, commit } = fixture(t);
  git('mv', 'a', 'renamed');
  write('renamed', 'not staged');
  write('b', 'keep this version');
  git('add', 'b');
  write('b', 'later work');
  write('c', 'untouched');
  git('add', 'c');
  await commit([{ ...staged('renamed', 'R'), from: 'a' }, staged('b')]);
  assert.equal(git('show', 'HEAD:renamed'), 'original');
  assert.equal(git('show', 'HEAD:b'), 'keep this version');
  assert.equal(git('diff', '--cached', '--name-only'), 'c');
  assert.equal(git('diff', '--name-only'), 'b\nrenamed');
});

test('combines staged additions, deletion, binary and literal pathspec names', async t => {
  const { git, write, commit, root } = fixture(t);
  const odd = ['nested/a b', ':(glob)*', 'line\nbreak', '-dash', '[a]'];
  for (const file of odd) { write(file, Buffer.from([0, 1, 255, 0])); }
  write('new', 'staged new file');
  git('add', 'new');
  fs.unlinkSync(path.join(root, 'd'));
  write('a', 'unselected');
  write('secret', 'untracked');
  await commit([work('d', 'D'), staged('new', 'A'), ...odd.map(name => work(name, 'U'))]);
  const files = git('ls-tree', '-rz', '--name-only', 'HEAD').split('\0');
  for (const file of odd) { assert.ok(files.includes(file)); }
  assert.ok(!files.includes('d') && !files.includes('secret') && files.includes('new'));
  assert.equal(git('show', 'HEAD:a'), 'original');
  assert.equal(git('diff', '--cached'), '');
});

test('supports first commits without an index and with an unselected staged addition', async t => {
  for (const stage of [false, true]) {
    const { git, write, commit } = fixture(t, false);
    write('file', 'hello');
    if (stage) { write('other', 'no'); git('add', 'other'); }
    await commit([work('file', 'U')]);
    assert.equal(git('ls-tree', '--name-only', 'HEAD'), 'file');
    assert.equal(git('diff', '--cached', '--name-only'), stage ? 'other' : '');
  }
});

test('rejects stale stage state, HEAD, active operations, index locks and empty input', async t => {
  const { git, write, commit, parent, root } = fixture(t);
  write('a', 'updated');
  git('add', 'a');
  await assert.rejects(commit([work('a')]), /staging state/);
  await assert.rejects(commit([staged('a')], { parent: 'bad' }), /HEAD/);
  await assert.rejects(commit([]), /Select/);
  await assert.rejects(commit([staged('a')], { message: '  ' }), /message/);
  write('.git/index.lock', 'owned by Git');
  await assert.rejects(commit([staged('a')]), /busy/);
  assert.equal(fs.readFileSync(path.join(root, '.git/index.lock'), 'utf8'), 'owned by Git');
  fs.unlinkSync(path.join(root, '.git/index.lock'));
  write('.git/MERGE_HEAD', parent);
  await assert.rejects(commit([staged('a')]), /merge/);
  assert.equal(git('rev-parse', 'HEAD'), parent);
  assert.equal(git('show', ':a'), 'updated');
});

test('failed hooks and hooks adding unchecked files leave HEAD and index alone', async t => {
  const { git, write, commit, hook, parent, root } = fixture(t);
  write('a', 'checked');
  write('b', 'unchecked');
  write('c', 'staged');
  git('add', 'c');
  const before = fs.readFileSync(path.join(root, '.git/index'));
  hook('pre-commit', 'echo rejected >&2; exit 1');
  await assert.rejects(commit([work('a')]), /rejected/);
  hook('pre-commit', 'git add b');
  await assert.rejects(commit([work('a')]), /hook changed/);
  assert.equal(git('rev-parse', 'HEAD'), parent);
  assert.deepEqual(fs.readFileSync(path.join(root, '.git/index')), before);
  assert.equal(fs.existsSync(path.join(root, '.git/index.lock')), false);
  assert.equal(fs.readdirSync(path.join(root, '.git')).some(p => p.startsWith('git-ultra-')), false);
});

test('runs message and post-commit hooks and supports signoff', async t => {
  const { git, write, commit, hook } = fixture(t);
  write('a', 'hello');
  hook('commit-msg', 'echo "Reviewed" >> "$1"');
  hook('post-commit', 'echo done > .git/ran-hook');
  const result = await commit([work('a')], { signoff: true });
  assert.equal(result.warning, undefined);
  assert.match(git('log', '-1', '--format=%B'), /Signed-off-by: Git Ultra Test <test@example.invalid>\nReviewed/);
  assert.equal(fs.existsSync(path.join(git('rev-parse', '--absolute-git-dir'), 'ran-hook')), true);
});

test('collapses duplicate API rows and rejects changed identities and conflicts', () => {
  const change = (name, status) => ({ uri: { fsPath: '/repo/' + name }, status });
  const repo = { rootUri: { fsPath: '/repo' }, state: {
    indexChanges: [change('a', 0)], workingTreeChanges: [change('a', 5), change('ignore', 8)],
    mergeChanges: [change('b', 18)], untrackedChanges: [change('c', 7)]
  } };
  const rows = changesFor(repo);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].status, '!');
  assert.equal(rows[1].partial, true);
  assert.equal(rows[2].status, 'U');
  assert.throws(() => resolveSelection(rows, [rows[0].id]));
  repo.state.indexChanges = [];
  assert.throws(() => resolveSelection(changesFor(repo), [rows[1].id]));
});

test('uses the correct index and HEAD for a linked worktree', async t => {
  const { git, write, root, parent } = fixture(t);
  const linked = path.join(root, 'linked');
  git('worktree', 'add', '-q', '-b', 'topic', linked);
  write('a', 'main staged');
  git('add', 'a');
  write('linked/b', 'linked change');
  write('linked/c', 'keep staged');
  git('-C', linked, 'add', 'c');
  await commitSelected(new GitCli('git', linked), {
    files: [work('b')], message: 'Worktree commit', branch: 'topic', parent
  });
  assert.equal(git('rev-parse', 'HEAD'), parent);
  assert.equal(git('show', ':a'), 'main staged');
  assert.equal(git('-C', linked, 'show', 'HEAD:b'), 'linked change');
  assert.equal(git('-C', linked, 'diff', '--cached', '--name-only'), 'c');
});

test('staged deletion preserves the unrelated file recreated at the same path', async t => {
  const { git, write, commit } = fixture(t);
  git('rm', '-q', 'a');
  write('a', 'new untracked version');
  write('b', 'also changed');
  await commit([staged('a', 'D'), work('b')]);
  assert.equal(git('ls-tree', '--name-only', 'HEAD', 'a'), '');
  assert.equal(git('status', '--short'), '?? a');
});

test('refuses directory expansion and stale path selections without changing the real index', async t => {
  const { git, write, commit, parent, root } = fixture(t);
  fs.unlinkSync(path.join(root, 'a'));
  write('a/private', 'must stay untracked');
  await assert.rejects(commit([work('a', 'D')]), /would change/);
  await assert.rejects(commit([work('../other')]), /Invalid/);
  await assert.rejects(commit([work('b')]), /No committable change/);
  assert.equal(git('rev-parse', 'HEAD'), parent);
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('untracked fallback includes separate files but skips ignored entries', async t => {
  const { root, write } = fixture(t);
  const repo = { rootUri: { fsPath: root }, state: {
    indexChanges: [], workingTreeChanges: [], mergeChanges: [], untrackedChanges: []
  } };
  write('.git/info/exclude', 'secret\n');
  write('secret', 'ignored');
  write('src/app.ts', 'hello');
  const service = new GitRepository({ git: { path: 'git' } }, repo, true);
  const files = await service.changes();
  assert.deepEqual(files.map(row => [row.path, row.status]), [['src/app.ts', 'U']]);
});

test('initialization reopens existing Git metadata and avoids nested repositories', async t => {
  const { root, git, parent } = fixture(t);
  const repo = { rootUri: { fsPath: root } };
  const api = {
    getRepository: () => null,
    openRepository: async uri => { assert.equal(uri.fsPath, root); return repo; },
    init: async () => assert.fail('Must not initialize an existing or nested repository')
  };
  const reopened = await initializeRepository(api, repo.rootUri, 'other');
  assert.deepEqual(reopened, { repo, created: false });
  const child = path.join(root, 'subfolder');
  fs.mkdirSync(child);
  await assert.rejects(initializeRepository(api, { fsPath: child }, 'other'), /inside an existing Git repository/);
  assert.deepEqual(fs.readdirSync(child), []);
  assert.equal(git('rev-parse', 'HEAD'), parent);
});

test('aborts if HEAD advances while a hook runs', async t => {
  const { git, write, hook, commit, parent } = fixture(t);
  write('a', 'current change');
  write('b', 'still staged');
  git('add', 'b');
  hook('pre-commit', 'git update-ref HEAD "$(git commit-tree HEAD^{tree} -p HEAD -m concurrent)"');
  await assert.rejects(commit([work('a')]), /HEAD changed/);
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  assert.equal(git('log', '-1', '--format=%s'), 'concurrent');
  assert.equal(git('diff', '--cached', '--name-only'), 'b');
});
