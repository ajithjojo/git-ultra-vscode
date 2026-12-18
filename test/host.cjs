const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { changesFor, headKey } = require('../dist/git/changes');
const { GitRepository, currentBranch } = require('../dist/git/repository');
const { openDiff, diffResources } = require('../dist/ui/diff');

async function until(predicate) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) { return; }
    await wait(100);
  }
  throw new Error('Timed out waiting for ' + predicate);
}

exports.run = async function () {
  const fixture = fs.realpathSync(process.env.GIT_ULTRA_FIXTURE);
  const findRoot = (repo, name) => fs.realpathSync(repo.rootUri.fsPath) === path.join(fixture, name);
  const git = (...args) => execFileSync('git', args, { cwd: path.join(fixture, 'web'), encoding: 'utf8' }).trim();
  const { publisher, name } = require('../package.json');
  const extension = vscode.extensions.getExtension(publisher + '.' + name);
  assert.ok(extension);
  await vscode.commands.executeCommand('git-ultra.changes.focus');
  await until(() => extension.isActive);
  const api = (await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1);
  await until(() => ['web', 'api'].every(name => api.repositories.some(repo => findRoot(repo, name))));
  const repo = api.repositories.find(repo => findRoot(repo, 'web'));
  const other = api.repositories.find(repo => findRoot(repo, 'api'));
  await Promise.all([repo.status(), other.status()]);
  await vscode.commands.executeCommand('git-ultra.refresh');
  const rows = changesFor(repo);
  const row = file => rows.find(entry => entry.path === file);
  assert.equal(rows.length, 5);
  assert.equal(row('src/index.ts').partial, true);
  assert.equal(row('package.json').status, 'U');
  assert.equal(row('old.txt').status, 'D');
  console.log('✓ Activated the Git Ultra sidebar and discovered two repositories');

  for (const [file, before, after] of [
    ['src/index.ts', 'original', 'staged'], ['old.txt', 'original', ''], ['package.json', '', '{}'],
    ['styles.css', 'original', 'body {}']
  ]) {
    const { left, right } = diffResources(api, repo, row(file));
    assert.equal((await vscode.workspace.openTextDocument(left)).getText().trim(), before);
    assert.equal((await vscode.workspace.openTextDocument(right)).getText().trim(), after);
    await openDiff(api, repo, row(file));
    await until(() => vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
      tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === right.toString())));
  }
  console.log('✓ Verified native diffs for partial, deleted, untracked and modified paths');
  const service = new GitRepository(api, repo);
  const result = await service.commit({
    type: 'commit', repo: repo.rootUri.toString(), head: headKey(repo),
    files: [row('styles.css').id, row('src/index.ts').id], message: 'Selected files', push: false
  }, { requireIdentity: true });
  await repo.status();
  assert.equal(repo.state.HEAD.commit, result.hash);
  assert.equal(git('show', 'HEAD:src/index.ts'), 'staged');
  assert.equal(git('diff', '--cached', '--name-only'), 'README.md');
  assert.equal(changesFor(other).length, 5);
  assert.equal(changesFor(repo).find(r => r.path === 'src/index.ts').staged, false);
  console.log('✓ Committed selected files through the service and refreshed live Git state');

  await service.push('origin');
  await repo.status();
  assert.equal(repo.state.HEAD.upstream.name, 'main');
  assert.equal(git('rev-parse', 'origin/main'), result.hash);
  await service.fetch();
  await service.pull();
  assert.ok((await service.branches()).some(item => item.name === 'origin/main'));
  assert.ok(await service.validateBranch('bad name'));
  await service.switchBranch('feature/new', true);
  await repo.status();
  assert.equal(currentBranch(repo), 'feature/new');
  await service.switchBranch('main', false);
  await repo.status();
  assert.equal(currentBranch(repo), 'main');
  await service.switchBranch('feature/tracking', true, 'origin/main');
  await repo.status();
  assert.equal(repo.state.HEAD.upstream.name, 'main');
  assert.equal(git('diff', '--cached', '--name-only'), 'README.md');
  console.log('✓ Pushed, fetched, pulled, switched and created local and tracking branches');
  fs.writeFileSync(path.join(fixture, 'web', 'live.txt'), 'detected');
  await until(() => changesFor(repo).some(change => change.path === 'live.txt'));
  console.log('✓ Built-in Git detected a new file without a manual refresh');
};
