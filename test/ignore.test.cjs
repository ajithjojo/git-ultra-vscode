const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { fixture } = require('./fixture.cjs');
const { addIgnoreRule } = require('../dist/git/ignore');

test('ignore targets a literal path and preserves existing lines', async t => {
  const { root, git, write } = fixture(t);
  const target = path.join(root, '.gitignore');
  const file = 'temp [a].log';
  write('.gitignore', '# local\r\n*.bak');
  write(file, 'local');
  write('temp a.log', 'other');
  write('nested/' + file, 'other');
  assert.equal(await addIgnoreRule(target, file), true);
  assert.equal(await addIgnoreRule(target, file), false);
  assert.equal(git('check-ignore', '--', file, 'temp a.log', 'nested/' + file), file);
  assert.equal(fs.readFileSync(target, 'utf8'), '# local\r\n*.bak\r\n/temp\\ \\[a].log\r\n');
});

test('adding a tracked file leaves the index and working copy alone', async t => {
  const { root, git, write } = fixture(t);
  write('a', 'modified');
  await addIgnoreRule(path.join(root, '.gitignore'), 'a');
  assert.equal(git('diff', '--name-only'), 'a');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});
