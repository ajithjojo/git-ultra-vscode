import { randomBytes } from 'node:crypto';
import { Uri, Webview } from 'vscode';

const icon = (id: string) => '<span aria-hidden="true" class="codicon codicon-' + id + '"></span>';

function page(webview: Webview, extension: Uri, entry: 'sidebar' | 'tree', content: string): string {
  const resource = (file: string) => webview.asWebviewUri(Uri.joinPath(extension, file)).toString();
  const nonce = randomBytes(18).toString('base64');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="${resource('dist/ui/codicon.css')}">
  <link rel="stylesheet" href="${resource('media/' + entry + '.css')}">
  <title>Git Ultra</title>
</head>
<body>
  ${content}
  <script nonce="${nonce}" src="${resource('dist/ui/' + entry + '.js')}"></script>
</body>
</html>`;
}

export function sidebarHtml(webview: Webview, extension: Uri): string {
  return page(webview, extension, 'sidebar', `
  <div id="progress" role="progressbar" aria-label="Working" hidden></div>
  <section id="empty" class="placeholder">
    ${icon('repo')}
    <strong id="emptyTitle">Finding repositories…</strong>
    <div id="repositoryActions" hidden>
      <button id="initialize" class="primary">${icon('repo-create')}Initialize Repository</button>
      <button id="openRepository" class="secondary">${icon('folder-opened')}Open Repository</button>
    </div>
  </section>
  <main id="workspace" hidden>
    <header>
      <div class="header-row">
        <button id="repositories" class="selector" aria-label="Select repository">
          ${icon('repo')}<span class="truncate" id="repoName"></span><span class="spacer"></span>
          <span id="repoArrow">${icon('chevron-down')}</span>
        </button>
        <button id="tree" class="header-action" title="Show the Git Tree in an editor">${icon('repo-forked')}Git Tree</button>
      </div>
      <div class="header-row">
        <button id="branches" class="selector" aria-label="Search, switch or create branch">
          ${icon('git-branch')}<span class="truncate" id="branch"></span>
          <span class="spacer"></span><span id="tracking"></span>${icon('chevron-down')}
        </button>
        <button id="rebase" class="header-action" title="Rebase the current branch onto another branch…">${icon('git-compare')}Rebase</button>
      </div>
      <nav aria-label="Remote actions">
        <button id="pull" title="Pull from upstream">${icon('arrow-down')}Pull<span id="behind"></span></button>
        <button id="push" title="Push current branch">${icon('arrow-up')}Push<span id="ahead"></span></button>
        <button id="fetch" title="Fetch all remotes">${icon('git-fetch')}Fetch</button>
      </nav>
    </header>
    <div id="warning" role="alert" hidden>${icon('warning')}<span></span></div>
    <section id="rebasing" aria-label="Rebase in progress" hidden>
      <strong>${icon('git-compare')}<span id="rebaseTitle"></span></strong>
      <div id="rebaseHint" role="status"></div>
      <div class="actions">
        <button id="rebaseContinue" class="primary">Continue</button>
        <button id="rebaseAbort" class="secondary">Abort…</button>
      </div>
    </section>
    <section id="changes" aria-label="Changed files">
      <div class="section-bar">
        <label class="toggle"><input id="all" type="checkbox" aria-label="Select all changes"><strong>Changes</strong></label>
        <span id="count" class="badge"></span>
        <span class="spacer"></span>
        <span id="selected"></span>
        <button id="filter" class="icon-button" title="Filter files" aria-label="Filter files" aria-expanded="false">${icon('filter')}</button>
      </div>
      <div id="searchBox" hidden>
        <input type="search" id="search" aria-label="Filter by path" placeholder="Filter by path">
        <div id="hiddenSelection" class="hint" hidden></div>
      </div>
      <div id="files" role="list" aria-label="Changes"></div>
      <div id="clean" class="placeholder" hidden>
        ${icon('pass')}<strong id="cleanTitle">Working tree clean</strong><span id="cleanInfo">No pending changes</span>
      </div>
    </section>
    <footer>
      <div id="partial" class="hint" hidden>${icon('info')}Only staged changes will be committed for partially staged files.</div>
      <div class="label-line">
        <label for="message">Commit message</label>
        <kbd id="shortcut"></kbd>
      </div>
      <textarea rows="4" id="message" aria-label="Commit message" placeholder="Describe your changes…" spellcheck="true"></textarea>
      <div class="actions">
        <button id="commit" class="primary" disabled>${icon('check')}Commit</button>
        <button id="commitPush" class="secondary" disabled>${icon('cloud-upload')}Commit &amp; Push</button>
      </div>
    </footer>
  </main>
  <div id="notice" role="status" aria-live="polite" hidden>
    <span id="noticeIcon" aria-hidden="true"></span><span id="noticeText"></span>
    <button id="dismiss" class="icon-button" title="Dismiss" aria-label="Dismiss">${icon('close')}</button>
  </div>`);
}

export function treeHtml(webview: Webview, extension: Uri): string {
  return page(webview, extension, 'tree', `
  <header>
    <strong>${icon('repo-forked')}Git Tree</strong>
    <select id="scope" aria-label="Show history for">
      <option value="all">All branches</option>
      <option value="current">Current branch</option>
    </select>
    <span id="total" role="status">Loading commits…</span>
    <button id="refresh" title="Refresh history" aria-label="Refresh history">${icon('refresh')}</button>
  </header>
  <div id="error" role="alert" hidden></div>
  <main aria-label="Commit history" id="history">
    <div id="columns"><span class="summary">Graph &amp; commit</span><span class="author">Author</span><span class="date">Date</span><span class="hash">Commit ID</span></div>
    <div id="rows"></div>
    <div id="emptyTree" hidden>No commits yet</div>
    <button id="more" hidden>Load older commits</button>
  </main>
  <section id="detail" aria-label="Commit details" hidden>
    <div class="detail-bar">
      <strong id="subject"></strong>
      <button id="copy" title="Copy full commit ID">${icon('copy')}<span id="shortHash"></span></button>
      <button id="close" title="Close details" aria-label="Close details">${icon('close')}</button>
    </div>
    <div class="details">
      <div class="metadata">
        <div id="author"></div>
        <div id="parents"></div>
        <div id="body"></div>
      </div>
      <div class="files">
        <strong id="filesTitle" role="status"></strong>
        <div id="changedFiles"></div>
      </div>
    </div>
  </section>`);
}
