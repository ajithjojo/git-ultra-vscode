const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { runTests } = require('@vscode/test-electron');

async function run() {
  const ui = process.argv.includes("--ui");
  const local = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-ultra-host-'));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  try {
    for (const name of ['web', 'api']) {
      const repo = path.join(root, name);
      fs.mkdirSync(repo);
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'user.name', 'Git Ultra Test');
      git(repo, 'config', 'user.email', 'test@example.invalid');
      git(repo, 'config', 'commit.gpgsign', 'false');
      git(repo, 'config', 'core.hooksPath', path.join(repo, '.git/hooks'));
      fs.mkdirSync(path.join(repo, 'src'));
      for (const file of ['src/index.ts', 'README.md', 'old.txt', 'styles.css']) {
        fs.writeFileSync(path.join(repo, file), 'original\n');
      }
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      git(repo, 'branch', 'feature/design');
      fs.writeFileSync(path.join(repo, 'src/index.ts'), 'staged\n');
      fs.writeFileSync(path.join(repo, 'README.md'), 'docs\n');
      git(repo, 'add', 'src/index.ts', 'README.md');
      fs.writeFileSync(path.join(repo, 'src/index.ts'), 'working\n');
      fs.writeFileSync(path.join(repo, 'styles.css'), 'body {}\n');
      fs.writeFileSync(path.join(repo, 'package.json'), '{}\n');
      fs.unlinkSync(path.join(repo, 'old.txt'));
    }
    git(root, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
    git(path.join(root, 'web'), 'remote', 'add', 'origin', path.join(root, 'remote.git'));
    fs.mkdirSync(path.join(root, 'empty'));
    fs.mkdirSync(path.join(root, 'another'));
    const workspace = path.join(root, 'testing.code-workspace');
    fs.writeFileSync(workspace, JSON.stringify({
      folders: ui ? [{ path: 'empty' }] : [{ path: 'web' }, { path: 'api' }], settings: {
        'git.defaultBranchName': 'trunk',
        'git.autofetch': false, 'git.untrackedChanges': 'separate', 'git.openRepositoryInParentFolders': 'never',
        'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false
      }
    }));
    if (ui) {
      // Playwright can only interact with menus rendered in the workbench.
      fs.mkdirSync(path.join(root, 'data/User'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data/User/settings.json'), JSON.stringify({ 'window.menuStyle': 'custom' }));
    }
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || (fs.existsSync(local) ? local : undefined),
      extensionDevelopmentPath: path.resolve(__dirname, '..'),
      extensionTestsPath: path.resolve(__dirname, ui ? '../test/webview.cjs' : '../test/host.cjs'),
      extensionTestsEnv: { GIT_ULTRA_FIXTURE: root },
      launchArgs: [workspace, ...(ui ? ['--remote-debugging-port=0'] : []), '--user-data-dir=' + path.join(root, 'data'), '--extensions-dir=' + path.join(root, 'extensions'),
        '--disable-telemetry', '--disable-updates', '--disable-extensions', '--skip-welcome', '--disable-gpu']
    });
  } finally {
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 4 });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
