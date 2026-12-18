const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { GitCli } = require('../dist/git/cli');
const { commitSelected } = require('../dist/git/commit');

function fixture(t, initial = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-ultra-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Git Ultra Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(root, '.git', 'hooks'));
  if (initial) {
    for (const file of ['a', 'b', 'c', 'd']) { write(file, 'original\n'); }
    git('add', '.');
    git('commit', '-qm', 'base');
  }
  const parent = initial ? git('rev-parse', 'HEAD') : undefined;
  const commit = (files, options = {}) => commitSelected(new GitCli('git', root), {
    files, branch: 'main', parent, message: 'Test commit\n\nBody', ...options
  });
  const hook = (name, body) => {
    const file = '.git/hooks/' + name;
    write(file, '#!/bin/sh\n' + body + '\n');
    fs.chmodSync(path.join(root, file), 0o755);
  };
  return { root, git, write, commit, hook, parent };
}

module.exports = { fixture };
