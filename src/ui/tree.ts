// Standalone browser script. Repository strings only enter the DOM as text.
(() => {
  type TreeCommit = import('../treeProtocol').TreeCommit;
  type TreeResponse = import('../treeProtocol').TreeResponse;
  const host = acquireVsCodeApi<{ selected?: string; scroll: number }, import('../treeProtocol').TreeRequest>();
  const el = (id: string) => document.getElementById(id)!;
  const button = (id: string) => el(id) as HTMLButtonElement;
  const scope = el('scope') as HTMLSelectElement;
  const history = el('history');
  const rows = el('rows');
  const saved = host.getState();
  let selected = saved?.selected;
  let initialScroll = saved?.scroll;
  let items: TreeCommit[] = [];
  const formatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const save = () => host.setState({ selected, scroll: history.scrollTop });

  function span(className: string, text: string) {
    const item = document.createElement('span');
    item.className = className;
    item.textContent = text;
    return item;
  }

  function draw(commit: TreeCommit, width: number) {
    const graph = commit.graph;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', '36');
    svg.setAttribute('viewBox', '0 0 ' + width + ' 36');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const x = (column: number) => 12 + column * 16;
    const stroke = (color: number, d: string) => {
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute('class', 'lane' + color);
      line.setAttribute('d', d);
      svg.append(line);
    };
    const center = x(graph.column);
    if (graph.incoming) { stroke(graph.color, 'M' + center + ' 0V18'); }
    for (const edge of graph.edges) {
      const start = x(edge.from);
      const end = x(edge.to);
      const y = edge.parent ? 18 : 0;
      const bend = (y + 36) / 2;
      stroke(edge.color, 'M' + start + ' ' + y + 'C' + start + ' ' + bend + ' ' + end + ' ' + bend + ' ' + end + ' 36');
    }
    const node = document.createElementNS(svg.namespaceURI, 'circle');
    node.setAttribute('cx', String(center));
    node.setAttribute('cy', '18');
    node.setAttribute('r', commit.head ? '6' : '4');
    node.setAttribute('class', 'lane' + graph.color + (commit.head || commit.parents.length > 1 ? ' ring' : ''));
    svg.append(node);
    return svg;
  }

  function select(commit?: TreeCommit, reveal = true) {
    rows.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    selected = commit?.hash;
    el('detail').hidden = !commit;
    save();
    if (!commit) { return; }
    const row = rows.children[items.indexOf(commit)] as HTMLButtonElement;
    el('error').hidden = true;
    row.setAttribute('aria-pressed', 'true');
    if (reveal) { row.scrollIntoView({ block: 'nearest' }); }
    el('subject').textContent = commit.subject;
    el('subject').title = commit.subject;
    el('shortHash').textContent = commit.hash.slice(0, 8);
    el('author').textContent = [commit.author, commit.date === undefined ? '' : new Date(commit.date).toLocaleString()].filter(Boolean).join(' • ');
    el('parents').textContent = commit.parents.length
      ? (commit.parents.length > 1 ? 'Parents ' : 'Parent ') + commit.parents.map(p => p.slice(0, 8)).join(', ')
      : 'Start of available history';
    el('body').textContent = '';
    el('filesTitle').textContent = 'Loading files…';
    el('changedFiles').replaceChildren();
    host.postMessage({ type: 'details', hash: commit.hash });
  }

  function render(data: Extract<TreeResponse, { type: 'history' }>) {
    const scroll = initialScroll ?? history.scrollTop;
    initialScroll = undefined;
    items = data.commits;
    el('error').hidden = true;
    el('total').textContent = items.length + (data.more ? '+' : '') + (items.length === 1 ? ' commit' : ' commits');
    scope.value = data.currentOnly ? 'current' : 'all';
    scope.options[1].text = data.branch ?? 'Current HEAD';
    button('more').hidden = !data.more;
    el('emptyTree').hidden = items.length !== 0;
    const fragment = document.createDocumentFragment();
    const width = items.reduce((max, item) => Math.max(max, item.graph.column + 1,
      ...item.graph.edges.map(edge => Math.max(edge.from, edge.to) + 1)), 2) * 16 + 10;
    for (const item of items) {
      const row = document.createElement('button');
      row.className = 'commit';
      row.setAttribute('aria-pressed', 'false');
      const summary = span('summary', '');
      if (item.head) { summary.append(span('ref head', 'HEAD')); }
      const refs = span('refs', '');
      for (const ref of item.refs) {
        const tag = span('ref ' + ref.kind, ref.name);
        const icon = ref.kind === 'tag' ? 'tag' : ref.kind === 'remote' ? 'cloud' : 'git-branch';
        tag.prepend(span('codicon codicon-' + icon, ''));
        refs.append(tag);
      }
      summary.append(refs, span('title', item.subject));
      const date = item.date === undefined ? '' : formatter.format(item.date);
      row.append(draw(item, width), summary, span('author', item.author), span('date', date), span('hash', item.hash.slice(0, 8)));
      row.title = [item.subject, item.refs.map(ref => ref.name).join(', '), item.author, date, item.hash].filter(Boolean).join('\n');
      row.onclick = () => select(item);
      fragment.append(row);
    }
    rows.replaceChildren(fragment);
    history.scrollTop = scroll;
    if (selected) { select(items.find(item => item.hash === selected), false); }
  }

  function renderFiles(data: Extract<TreeResponse, { type: 'details' }>) {
    if (selected !== data.hash) { return; }
    el('body').textContent = data.message.split('\n').slice(1).join('\n').trim();
    const merge = items.find(item => item.hash === data.hash)!.parents.length > 1;
    el('filesTitle').textContent = data.files.length + (data.files.length === 1 ? ' changed file' : ' changed files') +
      (merge ? ' against first parent' : '');
    const fragment = document.createDocumentFragment();
    data.files.forEach((file, index) => {
      const entry = document.createElement('button');
      entry.title = 'Open commit diff';
      entry.append(span('status ' + file.status, file.status), span('path', file.from ? file.from + ' → ' + file.path : file.path));
      entry.onclick = () => host.postMessage({ type: 'diff', hash: data.hash, index });
      fragment.append(entry);
    });
    el('changedFiles').replaceChildren(fragment);
  }

  history.onscroll = save;
  rows.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') { return; }
    event.preventDefault();
    const row = document.activeElement;
    const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling;
    if (next instanceof HTMLButtonElement) { next.focus(); next.click(); }
  };
  scope.onchange = () => {
    select();
    history.scrollTop = 0;
    host.postMessage({ type: 'scope', currentOnly: scope.value === 'current' });
  };
  button('refresh').onclick = () => host.postMessage({ type: 'refresh' });
  button('more').onclick = () => host.postMessage({ type: 'more' });
  button('close').onclick = () => {
    rows.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    select();
  };
  button('copy').onclick = () => {
    if (selected) { host.postMessage({ type: 'copy', hash: selected }); }
  };
  window.addEventListener('message', (event: MessageEvent<TreeResponse>) => {
    const data = event.data;
    if (data.type === 'details') { renderFiles(data); return; }
    const busy = data.type === 'busy';
    button('more').disabled = button('refresh').disabled = scope.disabled = busy;
    if (busy) { el('total').textContent = 'Loading commits…'; }
    else if (data.type === 'history') { render(data); }
    else if (data.type === 'error' && (!data.hash || data.hash === selected)) {
      el('error').hidden = false;
      el('error').textContent = data.message;
      if (data.hash) { el('filesTitle').textContent = 'Unable to load files'; }
      else { el('total').textContent = 'Refresh to retry'; }
    }
  });
  host.postMessage({ type: 'ready' });
})();
