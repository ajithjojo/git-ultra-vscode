// Browser entry point. Keep runtime imports out of this file so the compiler
// emits a standalone script with no Node or extension-host dependencies.
type State = import('../protocol').Snapshot;
type Row = import('../protocol').FileChange;
type HostMessage = import('../protocol').Response;
type Draft = { ids: string[]; message: string; head: string };
type Drafts = Record<string, Draft>;
(() => {
  const host = acquireVsCodeApi<Drafts, import('../protocol').Request>();
  const drafts = host.getState() ?? {};
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const button = (id: string) => byId<HTMLButtonElement>(id);
  const all = byId<HTMLInputElement>('all');
  const search = byId<HTMLInputElement>('search');
  const message = byId<HTMLTextAreaElement>('message');
  const files = byId('files');
  const repositoryActions = document.getElementById('repositoryActions');
  const initialize = document.querySelector<HTMLButtonElement>('#initialize');
  const checked = new Set<string>();
  let state: State | undefined;
  let busy = '';
  let noticeTimeout: ReturnType<typeof setTimeout> | undefined;
  let visible: Row[] = [];
  let lastList = '';
  const statusLabels = { A: 'Added', M: 'Modified', D: 'Deleted', U: 'Untracked', R: 'Renamed', C: 'Copied', '!': 'Conflict' };

  function persist() {
    if (!state) { return; }
    drafts[state.repo] = { ids: [...checked], message: message.value, head: state.head };
    host.setState(drafts);
  }

  function commitBlocker() {
    if (!state) { return 'Open a repository'; }
    if (state.warning || busy) { return state.warning || busy; }
    if (!checked.size) { return 'Select files to commit'; }
    return message.value.trim() ? '' : 'Enter a commit message';
  }

  function updateCommitActions() {
    const reason = commitBlocker();
    for (const id of ['commit', 'commitPush']) {
      button(id).disabled = Boolean(reason);
      button(id).title = reason || (id === 'commit' ? 'Commit selected files' : 'Commit selected files and push this branch');
    }
  }

  function updateControls() {
    updateCommitActions();
    const selectable = visible.filter(row => row.status !== '!');
    const count = selectable.filter(row => checked.has(row.id)).length;
    all.checked = count > 0 && count === selectable.length;
    all.indeterminate = count > 0 && count < selectable.length;
    all.disabled = !selectable.length || Boolean(busy || state?.rebase);
    all.title = (all.checked ? 'Deselect' : 'Select') + (search.value ? ' filtered changes' : ' all changes');
    all.setAttribute('aria-label', all.title);
    byId('selected').textContent = busy || (state?.rebase ? 'Rebasing' : checked.size + ' selected');
    // An older view restored during development can lack this optional hint.
    const hint = document.getElementById('hiddenSelection');
    if (hint) {
      const hidden = checked.size - count;
      hint.hidden = !hidden;
      hint.textContent = hidden + ' selected ' + (hidden === 1 ? 'file is' : 'files are') + ' outside this filter.';
    }
    byId('partial').hidden = !state?.changes.some(row => row.partial && checked.has(row.id));
  }

  function element(tag: string, className: string, text?: string) {
    const result = document.createElement(tag);
    result.className = className;
    if (text !== undefined) { result.textContent = text; }
    return result;
  }

  function icon(name: string) {
    const result = element('span', 'codicon codicon-' + name);
    result.setAttribute('aria-hidden', 'true');
    return result;
  }

  function fileIcon(name: string) {
    if (/\.(jsonc?|ya?ml|toml)$/i.test(name)) { return 'json'; }
    if (/\.(md|mdx)$/i.test(name)) { return 'markdown'; }
    if (/\.(png|gif|jpe?g|svg|webp|ico)$/i.test(name)) { return 'file-media'; }
    if (/\.(tsx?|jsx?|php|css|scss|html|py|rs|go|java|rb|vue|svelte|cpp|cs|c|sh)$/i.test(name)) { return 'file-code'; }
    return 'file';
  }

  function fileRow(row: Row) {
    const wrapper = element('div', 'file-row');
    wrapper.setAttribute('role', 'listitem');
    wrapper.dataset.vscodeContext = JSON.stringify({
      webviewSection: 'gitUltraFile', preventDefaultContextMenuItems: true,
      repo: state?.repo, id: row.id
    });
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = checked.has(row.id);
    checkbox.disabled = row.status === '!';
    checkbox.setAttribute('aria-label', 'Include ' + row.path + (row.partial ? ' (staged only)' : ''));
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) { checked.add(row.id); } else { checked.delete(row.id); }
      updateControls();
      persist();
    });

    const diff = document.createElement('button');
    diff.className = 'file';
    const slash = row.path.lastIndexOf('/');
    const name = row.path.slice(slash + 1);
    const folder = row.path.slice(0, Math.max(0, slash));
    const status = statusLabels[row.status];
    const location = row.from ? row.from + ' → ' + row.path : row.path;
    const source = row.partial ? 'Partially staged • only staged changes will be committed' : row.staged ? 'Staged' : '';
    diff.title = [location, status, source, 'Open diff'].filter(Boolean).join('\n');
    diff.setAttribute('aria-label', diff.title);
    diff.append(icon(fileIcon(name)), element('span', 'filename truncate', name));
    if (folder) { diff.append(element('span', 'folder truncate', folder)); }
    diff.append(element('span', 'spacer'));
    if (row.partial) { diff.append(element('span', 'partial-tag', 'Staged only')); }
    else if (row.staged) {
      const stage = icon('git-commit');
      stage.title = 'Staged';
      diff.append(stage);
    }
    const marker = element('span', 'status', row.status);
    marker.dataset.status = row.status;
    marker.title = status;
    diff.append(marker);
    diff.addEventListener('click', () => {
      if (state && !busy) { host.postMessage({ type: 'diff', repo: state.repo, id: row.id }); }
    });
    wrapper.append(checkbox, diff);
    return wrapper;
  }

  function renderFiles() {
    if (!state) { return; }
    const query = search.value.trim().toLowerCase();
    visible = state.changes.filter(row => !query || row.path.toLowerCase().includes(query));
    const listKey = JSON.stringify([state.repo, query, visible.map(row => row.id)]);
    if (listKey !== lastList) {
      const fragment = document.createDocumentFragment();
      for (const row of visible) { fragment.append(fileRow(row)); }
      files.replaceChildren(fragment);
      lastList = listKey;
    } else {
      files.querySelectorAll('input').forEach((box, i) => { box.checked = checked.has(visible[i].id); });
    }
    byId('count').textContent = String(state.changes.length);
    byId('clean').hidden = visible.length !== 0;
    files.hidden = visible.length === 0;
    byId('cleanTitle').textContent = query ? 'No matching files' : state.unborn ? 'No commits yet' : 'Working tree clean';
    byId('cleanInfo').textContent = query ? 'Try another file name or path' :
      state.unborn ? 'Create a file to make your first commit.' : 'No pending changes';
    updateControls();
  }

  function render(snapshot: State | undefined, empty?: string, showRepositoryActions = false) {
    const switched = snapshot?.repo !== state?.repo;
    state = snapshot;
    byId('empty').hidden = !!state;
    byId('workspace').hidden = !state;
    byId('progress').hidden = !busy;
    byId('progress').setAttribute('aria-label', busy || 'Working');
    byId('workspace').setAttribute('aria-busy', String(Boolean(busy)));
    if (!state) {
      byId('emptyTitle').textContent = busy || empty || 'Finding repositories…';
      if (repositoryActions) { repositoryActions.hidden = !showRepositoryActions; }
      if (initialize) { initialize.disabled = Boolean(busy); }
      button('openRepository').hidden = !showRepositoryActions;
      button('openRepository').disabled = Boolean(busy);
      return;
    }
    const draft = drafts[state.repo];
    if (switched) {
      message.value = draft?.message ?? '';
      search.value = '';
      byId('searchBox').hidden = true;
      button('filter').setAttribute('aria-expanded', 'false');
      files.scrollTop = 0;
    }
    checked.clear();
    if (draft?.head === state.head) {
      const ids = new Set(draft.ids);
      for (const row of state.changes) {
        if (row.status !== '!' && ids.has(row.id)) { checked.add(row.id); }
      }
    }
    persist();
    byId('repoName').textContent = state.name;
    byId('repositories').title = state.multiple ? 'Select repository • ' + state.root : state.root;
    byId('repoArrow').hidden = !state.multiple;
    button('repositories').disabled = !!busy || !state.multiple;
    byId('branch').textContent = state.rebase?.branch ?? state.branch;
    byId('branches').title = 'Switch or create branch • ' + state.branch + (state.upstream ? ' → ' + state.upstream : '');
    byId('tracking').textContent = state.upstream || state.rebase ? '' : 'Local';
    byId('ahead').textContent = state.ahead ? String(state.ahead) : '';
    byId('behind').textContent = state.behind ? String(state.behind) : '';
    const banner = document.getElementById('rebasing');
    byId('warning').hidden = !state.warning || Boolean(banner && state.rebase);
    byId('warning').lastElementChild!.textContent = state.warning ?? '';
    if (banner) {
      const rebase = state.rebase;
      banner.hidden = !rebase;
      byId('workspace').classList.toggle('rebasing', !!rebase);
      button('tree').disabled = !!busy;
      button('rebase').disabled = !!busy || !state.canRebase;
      if (rebase) {
        byId('rebaseTitle').textContent = rebase.branch ? 'Rebasing ' + rebase.branch : 'Rebase in progress';
        byId('rebaseHint').textContent = rebase.conflicts
          ? 'Resolve conflicts and stage the files in Source Control, then continue.'
          : 'Review the staged changes in Source Control before continuing.';
        button('rebaseContinue').disabled = !!busy || rebase.conflicts > 0;
        button('rebaseAbort').disabled = !!busy;
      }
    }
    for (const id of ['branches', 'pull', 'push', 'fetch']) {
      button(id).disabled = !!busy || (!!state.warning && ['branches', 'pull'].includes(id)) || (!!state.rebase && id === 'push');
    }
    message.readOnly = Boolean(busy);
    files.inert = Boolean(busy);
    renderFiles();
  }

  function commit(push: boolean) {
    if (!state || commitBlocker()) { return; }
    host.postMessage({ type: 'commit', repo: state.repo, head: state.head, files: [...checked], message: message.value, push });
  }

  for (const type of ['repositories', 'branches', 'pull', 'push', 'fetch', 'tree', 'rebase', 'rebaseContinue', 'rebaseAbort'] as const) {
    button(type)?.addEventListener('click', () => {
      if (state && !busy) { host.postMessage({ type, repo: state.repo }); }
    });
  }
  button('openRepository').onclick = () => host.postMessage({ type: 'openRepository' });
  initialize?.addEventListener('click', () => host.postMessage({ type: 'initialize' }));
  button('commit').onclick = () => commit(false);
  button('commitPush').onclick = () => commit(true);
  button('dismiss').onclick = () => { byId('notice').hidden = true; };
  byId('shortcut').textContent = /mac/i.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter';
  message.oninput = () => { updateCommitActions(); persist(); };
  message.onkeydown = event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
      event.preventDefault();
      commit(false);
    }
  };
  all.onchange = () => {
    for (const row of visible) {
      if (row.status === '!') { continue; }
      if (all.checked) { checked.add(row.id); } else { checked.delete(row.id); }
    }
    renderFiles();
    persist();
  };
  button('filter').onclick = () => {
    const box = byId('searchBox');
    box.hidden = !box.hidden;
    button('filter').setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden) { search.focus(); }
    else { search.value = ''; renderFiles(); button('filter').focus(); }
  };
  search.oninput = renderFiles;
  search.onkeydown = event => { if (event.key === 'Escape') { button('filter').click(); } };

  window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
    const data = event.data;
    if (data.type === 'state') {
      busy = data.busy ?? '';
      render(data.snapshot, data.empty, data.repositoryActions);
      if (busy) { byId('notice').hidden = true; }
    } else if (data.type === 'committed') {
      delete drafts[data.repo];
      host.setState(drafts);
      if (state?.repo === data.repo) {
        message.value = '';
        checked.clear();
        renderFiles();
      }
    } else if (data.type === 'notice') {
      clearTimeout(noticeTimeout);
      const notice = byId('notice');
      notice.hidden = false;
      notice.dataset.level = data.level;
      byId('noticeIcon').className = 'codicon codicon-' + (data.level === 'error' ? 'error' : data.level === 'success' ? 'pass' : 'info');
      byId('noticeText').textContent = data.message;
      if (data.level !== 'error') { noticeTimeout = setTimeout(() => { notice.hidden = true; }, 4500); }
    }
  });
  host.postMessage({ type: 'ready' });
})();
