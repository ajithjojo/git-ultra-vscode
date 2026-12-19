const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const vscode = require('vscode');

async function findWebview(page, selector) {
  for (let i = 0; i < 100; i++) {
    for (const frame of page.frames()) {
      if (await frame.locator(selector).isVisible().catch(() => false)) { return frame; }
    }
    await wait(150);
  }
  throw new Error('The webview did not finish loading ' + selector);
}

// Only the isolated test profile is started with a random local debugging port.
// VS Code already embeds Chromium. No browser download or helper server is needed.
exports.run = async () => {
  const fixture = process.env.GIT_ULTRA_FIXTURE;
  const port = fs.readFileSync(path.join(fixture, 'data/DevToolsActivePort'), 'utf8').split('\n')[0];
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  try {
    await vscode.commands.executeCommand('git-ultra.changes.focus');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('workbench'));
    page.setDefaultTimeout(10000);
    let frame = await findWebview(page, '#initialize');
    const loc = selector => frame.locator(selector);
    const count = () => loc('.file-row input:checked').count();
    const checkActions = async enabled => {
      for (const selector of ['#commit', '#commitPush']) {
        assert.equal(await loc(selector).isEnabled(), enabled,
          selector + ' should be ' + (enabled ? 'enabled' : 'disabled'));
      }
    };
    const quickPick = async (value, cancel = false) => {
      const field = page.locator('.quick-input-widget:visible input[type=text]').first();
      await field.waitFor({ state: 'visible' });
      if (value) { await field.fill(value); }
      await field.press(cancel ? 'Escape' : 'Enter');
      await field.waitFor({ state: 'hidden' });
    };
    const pick = async (button, value) => {
      await loc(button).click();
      await quickPick(value);
    };
    const choose = async name => {
      await pick('#repositories', name);
      await loc('#repoName:text-is("' + name + '")').waitFor();
    };
    const capture = async (name, view = frame) => {
      const folder = path.resolve(__dirname, '../.vscode-test/screenshots');
      fs.mkdirSync(folder, { recursive: true });
      await wait(350);
      const clip = await view.locator('body').boundingBox();
      await page.screenshot({ clip, path: path.join(folder, name + '.png') });
    };
    const empty = path.join(fixture, 'empty');
    const localGit = (...args) => execFileSync('git', args, { cwd: empty, encoding: 'utf8' }).trim();
    assert.deepEqual(fs.readdirSync(empty), []);
    assert.ok(await loc('#openRepository').isVisible());
    await capture('initialize');
    await loc('#initialize').click();
    await loc('#cleanTitle:text-is("No commits yet")').waitFor();
    assert.deepEqual(fs.readdirSync(empty), ['.git']);
    assert.equal(localGit('symbolic-ref', '--short', 'HEAD'), 'trunk');
    assert.equal(localGit('remote'), '');
    assert.equal(await loc('#branch').textContent(), 'trunk');
    await checkActions(false);
    assert.ok(await loc('#rebase').isDisabled());
    await loc('#tree').click();
    const tree = await findWebview(page, '#emptyTree');
    const graph = selector => tree.locator(selector);
    localGit('config', 'user.name', 'Git Ultra Test');
    localGit('config', 'user.email', 'test@example.invalid');
    localGit('config', 'commit.gpgsign', 'false');
    localGit('config', 'core.hooksPath', path.join(empty, '.git/hooks'));
    fs.writeFileSync(path.join(empty, 'local.log'), 'private');
    const log = loc('.file-row').filter({ hasText: 'local.log' });
    await log.locator('.filename').click({ button: 'right' });
    await page.getByText('Add to .gitignore', { exact: true }).waitFor();
    await wait(400); // Allow the context menu to finish opening before clicking.
    await page.getByText('Add to .gitignore', { exact: true }).click();
    await log.waitFor({ state: 'detached' });
    assert.equal(localGit('check-ignore', 'local.log'), 'local.log');
    assert.equal(fs.readFileSync(path.join(empty, 'local.log'), 'utf8'), 'private');
    console.log('✓ Ignored an untracked file from the Changes context menu');
    fs.unlinkSync(path.join(empty, 'local.log'));
    fs.unlinkSync(path.join(empty, '.gitignore'));
    fs.writeFileSync(path.join(empty, 'hello.txt'), 'First file\n');
    await loc('[aria-label="Include hello.txt"]').click();
    await loc('#message').fill('Initial commit');
    await loc('#commit').click();
    await loc('#cleanTitle:text-is("Working tree clean")').waitFor();
    assert.equal(localGit('show', 'HEAD:hello.txt'), 'First file');
    assert.equal(localGit('rev-list', '--count', 'HEAD'), '1');
    console.log('✓ Initialized a blank folder on the configured branch and committed its first file');
    await graph('.commit .head').waitFor();
    await graph('.commit').click();
    await graph('#changedFiles button').filter({ hasText: 'hello.txt' }).waitFor();
    assert.equal(await graph('.status').textContent(), 'A');
    await graph('#close').click();
    await vscode.commands.executeCommand('workbench.view.explorer');
    const activity = page.locator('.activitybar .action-item').filter({ has: page.locator('[aria-label^="Git Ultra"]') });
    const badge = activity.locator('.badge-content');
    fs.writeFileSync(path.join(empty, 'one.txt'), 'one');
    await badge.filter({ hasText: /^1$/ }).waitFor();
    fs.writeFileSync(path.join(empty, 'two.txt'), 'two');
    await badge.filter({ hasText: /^2$/ }).waitFor();
    fs.unlinkSync(path.join(empty, 'one.txt'));
    fs.unlinkSync(path.join(empty, 'two.txt'));
    await badge.waitFor({ state: 'hidden' });
    console.log('✓ Activity Bar count updated and cleared while Explorer was open');
    await vscode.commands.executeCommand('git-ultra.changes.focus');
    frame = await findWebview(page, '#branch');
    localGit('tag', 'v1');
    localGit('switch', '-qc', 'base');
    fs.writeFileSync(path.join(empty, 'hello.txt'), 'New base\n');
    localGit('commit', '-qam', 'Update greeting on base');
    localGit('switch', '-q', 'trunk');
    fs.writeFileSync(path.join(empty, 'hello.txt'), 'New trunk\n');
    localGit('commit', '-qam', 'Personalize the greeting');
    const original = localGit('rev-parse', 'HEAD');
    const refresh = () => vscode.commands.executeCommand('git-ultra.refresh');
    await refresh();
    await graph('.ref.branch:text-is("base")').waitFor();
    assert.equal(await graph('.commit').count(), 3);
    assert.equal(await graph('.tag').textContent(), 'v1');
    assert.ok(await graph('.commit svg path').count() >= 3);
    await graph('.commit').filter({ hasText: 'Personalize' }).click();
    await graph('#changedFiles .status:text-is("M")').waitFor();
    await vscode.commands.executeCommand('notifications.clearAll');
    await capture('tree', tree);
    await graph('#scope').selectOption('current');
    await graph('#total:text-is("2 commits")').waitFor();
    await graph('#scope').selectOption('all');
    await graph('#total:text-is("3 commits")').waitFor();
    console.log('✓ Verified the live Git Tree, branch filtering, tag labels, commit details and root files');

    // VS Code refuses native modal dialogs in extension tests. Substitute
    // just the confirmation response, keeping the branch picker and Git real.
    const dialogs = [];
    const pickers = require('../dist/ui/pickers');
    const originalConfirm = pickers.confirmRebase;
    pickers.confirmRebase = async (title, detail, action) => {
      dialogs.push({ title, detail, action });
      return dialogs.length !== 1;
    };
    await pick('#rebase', 'base');
    await loc('#rebase:enabled').waitFor();
    assert.equal(localGit('rev-parse', 'HEAD'), original);
    const startRebase = async () => {
      await pick('#rebase', 'base');
      await loc('#rebaseAbort:enabled').waitFor();
      assert.equal(await loc('#rebaseTitle').textContent(), 'Rebasing trunk');
      assert.ok(await loc('#rebaseContinue').isDisabled());
      assert.ok(await loc('#commit').isHidden());
    };
    await startRebase();
    await capture('rebase');
    await loc('#rebaseAbort').click();
    await loc('#rebase:enabled').waitFor();
    assert.equal(localGit('rev-parse', 'HEAD'), original);
    assert.equal(localGit('status', '--porcelain'), '');
    await startRebase();
    fs.writeFileSync(path.join(empty, 'hello.txt'), 'Resolved\n');
    localGit('add', 'hello.txt');
    await refresh();
    await loc('#rebaseContinue:enabled').click();
    await loc('#rebase:enabled').waitFor();
    pickers.confirmRebase = originalConfirm;
    assert.deepEqual(dialogs.map(item => item.action), ['Rebase', 'Rebase', 'Abort Rebase', 'Rebase', 'Continue Rebase']);
    assert.equal(dialogs[0].title, 'Rebase trunk onto base?');
    assert.match(dialogs[0].detail, /rewrites local commit history/);
    assert.match(dialogs[2].detail, /will be lost/);
    assert.equal(localGit('rev-parse', 'HEAD^'), localGit('rev-parse', 'base'));
    assert.equal(localGit('branch', '--show-current'), 'trunk');
    assert.equal(localGit('show', 'HEAD:hello.txt'), 'Resolved');
    await graph('.commit:has(.head) .hash:text-is("' + localGit('rev-parse', 'HEAD').slice(0, 8) + '")').waitFor();
    await graph('.commit:has(.head)').click();
    await graph('#changedFiles button').click();
    await wait(600);
    const diff = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.ok(diff instanceof vscode.TabInputTextDiff);
    assert.equal((await vscode.workspace.openTextDocument(diff.original)).getText().trim(), 'New base');
    assert.equal((await vscode.workspace.openTextDocument(diff.modified)).getText().trim(), 'Resolved');
    console.log('✓ Cancelled, aborted and continued a conflicting rebase, then reviewed the rewritten commit diff');

    assert.ok(vscode.workspace.updateWorkspaceFolders(1, 0, ...['web', 'api', 'another'].map(name => ({
      uri: vscode.Uri.file(path.join(fixture, name))
    }))));
    await loc('#repositories:enabled').waitFor();
    const initialize = () => vscode.commands.executeCommand('git-ultra.initialize');
    await Promise.all([initialize(), quickPick(undefined, true)]);
    assert.deepEqual(fs.readdirSync(path.join(fixture, 'another')), []);
    await Promise.all([initialize(), quickPick('another')]);
    await loc('#repoName:text-is("another")').waitFor();
    assert.ok(fs.existsSync(path.join(fixture, 'another', '.git')));
    assert.equal(localGit('rev-list', '--count', 'HEAD'), '3');
    console.log('✓ Cancelling initialization is safe and a multi-folder selection opens the right repository');
    await choose('web');
    await loc('#count:text-is("5")').waitFor();
    await checkActions(false);
    await loc('#all').click();
    assert.equal(await count(), 5);
    await checkActions(false);
    await loc('#message').fill('   ');
    await checkActions(false);
    await loc('#message').pressSequentially('Update files');
    await checkActions(true);
    await loc('#all').click();
    assert.equal(await count(), 0);
    await checkActions(false);
    await loc('#message').fill('');
    await loc('#filter').click();
    await loc('#search').fill('src');
    await loc('#all').click();
    await loc('#filter').click();
    assert.equal(await count(), 1);
    await loc('[aria-label="Include styles.css"]').click();
    assert.ok(await loc('#partial').isVisible());
    await loc('#message').fill('Update layout and entry point');
    await checkActions(true);
    await capture('dark');
    await vscode.workspace.getConfiguration('workbench').update('colorTheme', 'Default Light Modern', true);
    await capture('light');
    await choose('api');
    assert.equal(await loc('#message').inputValue(), '');
    await choose('web');
    assert.equal(await loc('#message').inputValue(), 'Update layout and entry point');
    assert.equal(await count(), 2);
    console.log('✓ Verified selection, file filtering, themes and per-repository drafts');
    await loc('#commit').click();
    await loc('#notice[data-level="success"]').waitFor({ state: 'visible' });
    assert.equal(await loc('#message').inputValue(), '');
    assert.equal(await count(), 0);
    assert.equal(await loc('.file-row').count(), 4);
    await loc('button.file').first().click();
    await wait(650);
    assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputTextDiff)));
    console.log('✓ Committed two files and opened a diff by clicking a file');
    // An already running development host can serve a newer JS file to the
    // previous sidebar markup when VS Code restores the webview.
    await loc('#hiddenSelection').evaluate(hint => hint.remove());
    await loc('[aria-label="Include package.json"]').click();
    await checkActions(false);
    await loc('#message').pressSequentially('Include package manifest');
    await checkActions(true);
    console.log('✓ Both actions enable with a valid selection and message on the earlier layout');
    await pick('#commitPush');
    await loc('#noticeText').filter({ hasText: 'and pushed' }).waitFor();
    const git = (...args) => execFileSync('git', args, { cwd: path.join(fixture, 'web'), encoding: 'utf8' }).trim();
    assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'));
    assert.equal(git('diff', '--cached', '--name-only'), 'README.md');
    assert.equal(git('show', 'HEAD:src/index.ts'), 'staged');
    assert.equal(git('show', 'HEAD:package.json'), '{}');
    console.log('✓ Commit & Push published only checked changes to the local test remote');
    await loc('#tree').click();
    const webTree = await findWebview(page, '.ref.remote:text-is("origin/main")');
    assert.equal(await webTree.locator('.commit:has(.head) .title').textContent(), 'Include package manifest');
    await choose('empty');
    const addCommit = (file, contents, subject) => {
      fs.writeFileSync(path.join(empty, file), contents + '\n');
      localGit('add', file);
      localGit('commit', '-qm', subject);
    };
    localGit('switch', '-qc', 'docs');
    addCommit('README.md', 'Setup', 'Write setup instructions');
    addCommit('examples.md', 'Hello', 'Add usage examples');
    localGit('switch', '-q', 'trunk');
    addCommit('index.js', 'export const hello = "Hello";', 'Export the greeting');
    localGit('merge', '-q', '--no-ff', 'docs', '-m', 'Merge documentation');
    localGit('switch', '-qc', 'translations');
    addCommit('es.txt', 'Hola', 'Add Spanish greeting');
    localGit('switch', '-q', 'trunk');
    addCommit('test.js', 'import { hello } from "./index.js";', 'Test the greeting');
    await refresh();
    await loc('#tree').click();
    const merged = await findWebview(page, '.ref.branch:text-is("translations")');
    const row = merged.locator('.commit').filter({ hasText: 'Merge documentation' });
    await row.click();
    await merged.locator('#filesTitle:text-is("2 changed files against first parent")').waitFor();
    assert.equal(await merged.locator('#changedFiles .status:text-is("A")').count(), 2);
    assert.equal(await merged.locator('.commit:has(.head) .title').textContent(), 'Test the greeting');
    await vscode.commands.executeCommand('notifications.clearAll');
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    await capture('tree-light', merged);
    await vscode.workspace.getConfiguration('workbench').update('colorTheme', 'Default Dark Modern', true);
    await capture('tree-dark', merged);
    console.log('✓ Kept repository trees separate and inspected a merge against its first parent in both themes');
  } finally {
    await browser.close();
  }
};
