# <img src="https://raw.githubusercontent.com/ajithjojo/testrepo/refs/heads/main/icon.png" width="40" height="40" align="middle" alt=""> Git Ultra

**Check the files you want to commit. Leave everything else staged or unstaged as it was.**

Git Ultra adds a Git sidebar to VS Code where you can review diffs, commit selected files, explore the commit graph, and rebase branches across multiple repositories. It works alongside the built-in Source Control view.

## Start a repository in an empty folder

Open the folder in VS Code, select **Git Ultra** in the Activity Bar, and click **Initialize Repository**. Git Ultra uses VS Code’s Git settings for the initial branch and opens the local repository automatically. Initialization creates no commit or remote. Save a file to see it in **Changes**.

In a workspace with several folders, run **Git Ultra: Initialize Repository** from the Command Palette and choose the folder. You can also find the action in the sidebar’s **…** menu. Use **Open Repository** to work with an existing repository.

## Make your first selective commit

1. Open a Git repository in VS Code and click **Git Ultra** in the Activity Bar. If your workspace has several repositories, choose one at the top of the sidebar.
2. Click a file name to review its changes in VS Code’s diff editor. Check the box beside each file you want in the commit.
3. Review the selected count and enter a commit message. Choose **Commit** to save locally or **Commit & Push** to push the branch as well.

To commit locally from the message field, press **Cmd+Enter** on macOS or **Ctrl+Enter** on Windows and Linux.

### A selective commit in dark and light themes

In this example, two of five files are checked. **Commit** includes the staged changes in `src/index.ts` and all the saved changes in `styles.css`. Later edits to `src/index.ts` stay in the working tree, and the unchecked `README.md` stays staged.

|                                                                                                                                 Dark theme                                                                                                                                  |                                                                                                                                     Light theme                                                                                                                                     |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [<img src="https://raw.githubusercontent.com/ajithjojo/testrepo/refs/heads/main/dark.png" width="297" alt="Git Ultra in dark mode with index.ts marked Staged only and styles.css checked">](https://raw.githubusercontent.com/ajithjojo/testrepo/refs/heads/main/dark.png) | [<img src="https://raw.githubusercontent.com/ajithjojo/testrepo/refs/heads/main/light.png" width="297" alt="Git Ultra in light mode with the same two files checked and a commit message entered">](https://raw.githubusercontent.com/ajithjojo/testrepo/refs/heads/main/light.png) |

## What gets committed?

Checking a box selects a file without changing its staging state. Unchecked files stay out of the commit.

| Checked file          | Included in the commit                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| Modified or untracked | The saved file contents. Git Ultra prompts you to save unsaved edits first.                        |
| Staged                | The version in Git’s index.                                                                        |
| Partially staged      | **Only the staged changes.** The diff shows that version. Later edits remain in your working tree. |
| Deleted or renamed    | The deletion or both sides of the rename.                                                          |
| Conflicted            | Committing is blocked until you resolve the conflict in Source Control.                            |

To include more lines from a partially staged file, stage those lines in Source Control, review the diff, and recheck the file if needed.

## Work with a long change list

- Click the checkbox beside **Changes** to select or clear all visible files.
- Filter by file name or path to narrow the list. If checked files are hidden by the filter, they stay selected and the sidebar shows how many are hidden.
- Read the status letters beside each path. **M** means modified, **A** added, **D** deleted, **U** untracked, **R** renamed, **C** copied, and **!** conflicted.

Git Ultra follows VS Code’s Git refresh events. New files start unchecked. Use **Git Ultra: Refresh Changes** in the Command Palette to refresh manually.

## Branches and repositories

Click the branch name to search local and remote branches, switch branches, or create one from the current commit. Choosing a remote branch lets you create a local tracking branch. Git Ultra warns before switching branches or pulling with local changes.

Each repository has its own draft message and checked files. Switching branches or moving HEAD clears the selection so you can review the new changes.

| Action    | What it does                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------- |
| **Fetch** | Updates remote references for all configured remotes.                                              |
| **Pull**  | Brings changes from the current branch’s upstream into your local branch.                          |
| **Push**  | Sends local commits to the upstream. If the branch has no upstream, choose a remote to publish it. |

**Commit & Push** also pushes earlier unpushed commits on the branch. If a push fails after the commit succeeds, your commit is saved locally. Resolve the remote issue and click **Push** to retry.

## Explore the Git Tree

Click **Git Tree** beside the repository name or run **Git Ultra: Show Git Tree**. The graph opens in an editor tab for that repository. Each dot represents a commit. Follow the colored lines to see where branches diverge and merge. **HEAD** marks the checked-out commit.

- Switch between **All branches** and the current branch. Use **Load older commits** to see the next 100 commits.
- Click a commit to see its message, author, parents, and changed files. Click a file to open its historical diff. A merge shows changes against its first parent.
- Click the short commit ID in the details pane to copy the full ID. The tree refreshes as the repository changes.

## Rebase a branch

1. Check out the branch you want to update, for example `feature`. Save open edits and commit or stash pending changes, including untracked files.
2. Click **Fetch** first if you want the latest remote commits. Click **Rebase** beside the branch name and search for a local or remote-tracking branch such as `origin/main`.
3. Check the direction in the confirmation. **Rebase feature onto origin/main** replays the feature commits on top of the last fetched `origin/main`. This can rewrite commit IDs. Coordinate before rebasing a shared branch. Git Ultra does not push automatically.

If Git pauses, resolve conflicts in VS Code and stage the resolutions in **Source Control**. Review **all staged files** before choosing **Continue**. Git uses the staged changes and keeps the original commit message. Repeat if another commit conflicts. **Abort** restores the original branch state and discards edits made to resolve the conflicts.

You can also run **Git Ultra: Rebase Current Branch Onto…**, **Git Ultra: Continue Rebase**, and **Git Ultra: Abort Rebase** from the Command Palette.

## Troubleshooting

- **The commit buttons are disabled.** Check at least one file, enter a message containing more than whitespace, and wait for any running Git operation to finish. Resolve conflicts in Source Control.
- **The repository is missing.** Check that the workspace is trusted, Git is installed, and VS Code’s built-in Git extension is enabled. Open the repository folder and refresh.
- **Git reports an operation in progress.** Complete or abort the rebase in Git Ultra. Finish other operations in Source Control before making a selective commit.
- **A Git hook changed the selection.** Git Ultra stops the commit if a hook changes the proposed file contents. Review the working files before retrying.

## Requirements

Use VS Code 1.96 or newer with the built-in Git extension enabled, Git 2.36 or newer, and a trusted, file-backed workspace. Git Ultra requires no separate account or server. Private remotes use your existing Git credentials.

## License and credits

Git Ultra is licensed under MIT. It uses Microsoft’s VS Code Git API declarations and [Codicons](https://github.com/microsoft/vscode-codicons). The extension includes the applicable MIT and CC BY 4.0 license texts.
