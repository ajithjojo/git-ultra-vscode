import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API, Repository } from '../git/git';
import { changesFor, headKey } from '../git/changes';
import { BranchChoice, currentBranch, GitRepository } from '../git/repository';

export async function chooseInitFolder(api: API, folders: readonly vscode.WorkspaceFolder[]) {
  const available = folders.filter(folder => folder.uri.scheme === 'file' && !api.getRepository(folder.uri));
  if (!available.length) { throw new Error('No workspace folder is available to initialize. Open a folder outside an existing repository.'); }
  if (folders.length === 1) { return available[0]; }
  const choice = await vscode.window.showQuickPick(available.map(folder => ({
    label: folder.name, description: folder.uri.fsPath, folder
  })), {
    title: 'Git Ultra • Initialize Repository', placeHolder: 'Choose a workspace folder to initialize'
  });
  return choice?.folder;
}

export async function chooseRepository(repos: Repository[], active: Repository) {
  const items = repos.map(repo => ({
    label: (repo === active ? '$(check) ' : '$(repo) ') + path.basename(repo.rootUri.fsPath),
    description: currentBranch(repo), detail: repo.rootUri.fsPath, repo
  }));
  const selected = await vscode.window.showQuickPick(items, {
    title: 'Git Ultra • Repositories', placeHolder: 'Find a repository', matchOnDetail: true
  });
  return selected?.repo;
}

export async function confirmWorktree(repo: Repository, action: string): Promise<boolean> {
  if (!changesFor(repo).length) { return true; }
  const detail = action === 'Pull'
    ? 'Pull can merge or rebase remote changes and may cause conflicts. Review or stash your local changes first if needed.'
    : 'Git will carry compatible local changes to the new branch. It will stop if tracked changes would be overwritten.';
  return await vscode.window.showWarningMessage(
    path.basename(repo.rootUri.fsPath) + ' has uncommitted changes.', { modal: true, detail }, action
  ) === action;
}

interface BranchItem extends vscode.QuickPickItem {
  branch?: BranchChoice;
}

function branchItems(branches: BranchChoice[], current?: string) {
  const items: BranchItem[] = [];
  for (const remote of [false, true]) {
    const group = branches.filter(item => Boolean(item.remote) === remote);
    if (!group.length) { continue; }
    items.push({ label: remote ? 'Remote branches' : 'Local branches', kind: vscode.QuickPickItemKind.Separator });
    for (const branch of group) {
      const active = !remote && branch.name === current;
      items.push({
        label: (active ? '$(check) ' : remote ? '$(cloud) ' : '$(git-branch) ') + branch.name,
        description: active ? 'Current' : branch.commit?.slice(0, 8), branch
      });
    }
  }
  return items;
}

export async function chooseRebaseTarget(service: GitRepository, current: string) {
  const choices = (await service.branches()).filter(item => item.remote || item.name !== current);
  if (!choices.length) { throw new Error('Create or fetch another branch to rebase onto.'); }
  const choice = await vscode.window.showQuickPick(branchItems(choices), {
    title: 'Rebase ' + current + ' onto…',
    placeHolder: 'Choose a local or last fetched remote branch', matchOnDescription: true
  });
  return choice?.branch;
}

export async function confirmRebase(title: string, detail: string, action: string) {
  return await vscode.window.showWarningMessage(title, { modal: true, detail }, action) === action;
}

export async function chooseBranch(service: GitRepository): Promise<string | undefined> {
  const { repo } = service;
  const previous = headKey(repo);
  const current = currentBranch(repo);
  const branches = await service.branches();
  const items: BranchItem[] = [{ label: '$(add) Create new branch…', alwaysShow: true }, ...branchItems(branches, current)];
  const choice = await vscode.window.showQuickPick(items, {
    title: 'Git Ultra • ' + path.basename(repo.rootUri.fsPath),
    placeHolder: 'Search branches or create a new one', matchOnDescription: true
  });
  if (!choice) { return; }
  const branch = choice.branch;
  const create = !branch || Boolean(branch.remote);
  let name = branch?.name;
  if (create) {
    const local = branches.filter(item => !item.remote).map(item => item.name);
    name = await vscode.window.showInputBox({
      title: branch ? 'Track ' + branch.name : 'Create and switch to a branch',
      prompt: branch ? 'Local name for the tracking branch' : 'New branch from ' + (current ?? 'HEAD'),
      placeHolder: 'feature/my-change', value: branch?.name.slice((branch.remote?.length ?? 0) + 1),
      validateInput: value => local.includes(value) ? 'A local branch already has this name.' : service.validateBranch(value)
    });
  }
  if (!name || name === current) { return; }
  await repo.status();
  if (!await confirmWorktree(repo, 'Switch Branch')) { return; }
  if (previous !== headKey(repo)) { throw new Error('The current branch changed. Choose a branch again.'); }
  await service.switchBranch(name, create, branch?.remote ? branch.name : undefined);
  return 'Switched to ' + name + '.';
}

export async function publishTarget(repo: Repository): Promise<string | undefined | false> {
  const branch = currentBranch(repo);
  if (!branch) { throw new Error('Switch to a local branch before pushing.'); }
  if (repo.state.HEAD?.upstream) { return undefined; }
  const remotes = repo.state.remotes.filter(remote => !remote.isReadOnly);
  if (!remotes.length) { throw new Error('No writable Git remote. Add one in Source Control or use Commit to save locally.'); }
  const result = await vscode.window.showQuickPick(remotes.map(remote => ({
    label: '$(cloud-upload) ' + remote.name + '/' + branch, remote: remote.name
  })), { title: 'Publish ' + branch, placeHolder: 'Choose a remote to push to and set as upstream' });
  return result?.remote ?? false;
}
