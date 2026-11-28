'use strict';
/* Git Face UI — vanilla JS, talks to the local server in server.js. */

// ---------- token & api ----------
const params = new URLSearchParams(location.search);
let TOKEN = params.get('t');
try {
  if (TOKEN) sessionStorage.setItem('gitface-token', TOKEN);
  else TOKEN = sessionStorage.getItem('gitface-token');
} catch {}
if (params.has('t')) history.replaceState(null, '', location.pathname);

async function api(method, path, body) {
  const opts = { method, headers: { 'x-gitface-token': TOKEN || '' } };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opts); }
  catch { throw new Error('Git Face server is not running. Run `git open` again in your repository.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const GET = (p, q) => api('GET', q ? `${p}?${new URLSearchParams(q)}` : p);
const POST = (p, b = {}) => api('POST', p, b);

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

function ago(unix) {
  const s = Math.max(0, Date.now() / 1000 - unix);
  if (s < 60) return 'just now';
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [n, u] of units) if (s >= n) { const v = Math.floor(s / n); return `${v} ${u}${v > 1 ? 's' : ''} ago`; }
}
const fullDate = (unix) => new Date(unix * 1000).toLocaleString();

function toast(title, detail, kind = 'info', ms = 5000) {
  const el = h(`<div class="toast ${kind}"><div class="t-title">${esc(title)}</div>${detail ? `<pre>${esc(detail)}</pre>` : ''}</div>`);
  $('#toasts').appendChild(el);
  const kill = () => el.remove();
  el.addEventListener('click', kill);
  setTimeout(kill, kind === 'error' ? Math.max(ms, 12000) : ms);
}

// Run an action, show errors, refresh afterwards.
let busy = 0;
async function act(fn, { okMsg, refresh = true } = {}) {
  busy++;
  try {
    const r = await fn();
    if (okMsg) { toast(okMsg, r && r.output, 'ok'); GF.log('OP', okMsg); }
    return r;
  } catch (e) {
    toast('Git said:', e.message, 'error');
    GF.log('ALERT', e.message);
    return null;
  } finally {
    busy--;
    if (refresh) await refreshAll();
  }
}

// Simple modal: fields = [{name,label,value,type,placeholder}]
function modal({ title, text, fields = [], okText = 'OK', danger = false, cancelText = 'Cancel' }) {
  return new Promise((resolve) => {
    const back = h(`<div class="modal-back"><form class="modal">
      <h3>${esc(title)}</h3>
      <div class="body">${text ? `<p>${text}</p>` : ''}${fields.map((f) => f.type === 'checkbox'
        ? `<label class="check"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label>`
        : f.type === 'textarea'
          ? `<label>${esc(f.label)}<textarea name="${f.name}" rows="3" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea></label>`
          : `<label>${esc(f.label)}<input name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off"></label>`).join('')}</div>
      <div class="foot"><button type="button" data-cancel>${esc(cancelText)}</button><button type="submit" class="${danger ? 'danger' : 'primary'}">${esc(okText)}</button></div>
    </form></div>`);
    const form = back.querySelector('form');
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    back.querySelector('[data-cancel]').onclick = () => close(null);
    form.onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) { const el = form.elements[f.name]; out[f.name] = f.type === 'checkbox' ? el.checked : el.value; }
      close(out);
    };
    $('#modal-root').appendChild(back);
    const first = form.querySelector('input:not([type=checkbox]), textarea') || form.querySelector('button[type=submit]');
    first.focus();
    if (first.select) first.select();
  });
}
const confirmBox = (title, text, okText = 'OK', danger = false) => modal({ title, text, okText, danger }).then((r) => r !== null);

// ---------- state ----------
const S = {
  rebased: new Set(), // branches rebased in this session (offer force push instead of pull)
  info: null,
  status: null,
  tab: 'changes',
  selected: null,       // { kind: 'file', path, staged, untracked } | { kind: 'commit', sha } | { kind: 'stash', ref }
  commits: [],
  commitsDone: false,
  historySearch: '',
  branches: null,
  stashes: [],
  lastStatusKey: '',
};

// ---------- tabs ----------
function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tab}`));
  if (tab === 'history' && !S.commits.length) loadHistory(true);
  if (tab === 'branches') loadBranches();
  if (tab === 'stash') loadStashes();
  try { localStorage.setItem('gitface-tab', tab); } catch {}
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));

// ---------- top bar ----------
function renderTopbar() {
  const st = S.status;
  const info = S.info;
  if (info) {
    $('#repo-name').textContent = info.name;
    $('.tb-repo').title = info.path;
    document.title = `${info.name} · Git Face`;
  }
  if (!st) return;
  $('#branch-name').textContent = st.branch || (st.state === 'rebasing' ? `rebasing${S.rebase && S.rebase.head ? ' ' + S.rebase.head : ''}…` : `detached at ${(st.oid || '').slice(0, 7)}`);

  const remote = info && info.remotes.length ? (st.upstream ? st.upstream.split('/')[0] : (info.remotes.find((r) => r.name === 'origin') || info.remotes[0]).name) : null;
  const label = $('#sync-label');
  const value = $('#sync-value');
  const btn = $('#sync-btn');
  btn.disabled = !remote;
  if (!remote) { label.textContent = 'No remote'; value.textContent = 'Local only'; btn.dataset.action = ''; return; }
  if (!st.upstream && st.branch) {
    label.textContent = 'Not on the remote yet';
    value.textContent = `Publish branch`;
    btn.dataset.action = 'push';
  } else if (st.behind > 0 && st.ahead > 0 && S.rebased.has(st.branch)) {
    label.textContent = 'Rebased: remote has the old commits';
    value.innerHTML = `Force push <span class="badge">↑${st.ahead}</span>`;
    btn.dataset.action = 'forcepush';
  } else if (st.behind > 0) {
    label.textContent = st.ahead > 0 ? `${st.ahead} to push, ${st.behind} to pull` : `${st.behind} new from ${remote}`;
    value.innerHTML = `Pull ${esc(remote)} <span class="badge">↓${st.behind}</span>${st.ahead ? `<span class="badge">↑${st.ahead}</span>` : ''}`;
    btn.dataset.action = 'pull';
  } else if (st.ahead > 0) {
    label.textContent = `${st.ahead} commit${st.ahead > 1 ? 's' : ''} to push`;
    value.innerHTML = `Push ${esc(remote)} <span class="badge">↑${st.ahead}</span>`;
    btn.dataset.action = 'push';
  } else {
    label.textContent = S.lastFetch ? `Last fetched ${ago(S.lastFetch / 1000)}` : 'Up to date';
    value.textContent = `Fetch ${remote}`;
    btn.dataset.action = 'fetch';
  }

  // remote links
  const links = $('#tb-links');
  links.innerHTML = '';
  if (info && info.web) {
    const hostName = info.host === 'github' ? 'GitHub' : info.host === 'gitlab' ? 'GitLab' : 'remote';
    links.appendChild(h(`<a href="${esc(info.web)}" target="_blank" rel="noopener">Open on ${hostName}</a>`));
    if (st.branch && st.upstream) {
      const b = encodeURIComponent(st.branch);
      let url = null;
      let txt = null;
      if (info.host === 'github') { url = `${info.web}/compare/${b}?expand=1`; txt = 'Create pull request'; }
      else if (info.host === 'gitlab') { url = `${info.web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${b}`; txt = 'Create merge request'; }
      if (url) links.appendChild(h(`<a href="${esc(url)}" target="_blank" rel="noopener">${txt}</a>`));
    }
  }
}

$('#sync-btn').addEventListener('click', async () => {
  const btn = $('#sync-btn');
  const action = btn.dataset.action;
  if (!action) return;
  const v = $('#sync-value');
  v.innerHTML = `<span class="spin"></span> ${action === 'fetch' ? 'Fetching' : action === 'pull' ? 'Pulling' : action === 'forcepush' ? 'Force pushing' : 'Pushing'}…`;
  btn.disabled = true;
  if (action === 'fetch') {
    const r = await act(() => POST('/api/fetch'));
    if (r) { S.lastFetch = Date.now(); GF.log('SYNC', r.output ? `FETCH ${r.output.split('\n').length} ref update(s)` : 'FETCH complete, no changes'); }
  } else if (action === 'pull') {
    await act(() => POST('/api/pull'), { okMsg: 'Pulled' });
    S.lastFetch = Date.now();
    S.commits = []; if (S.tab === 'history') loadHistory(true);
  } else if (action === 'forcepush') {
    if (await confirmBox('Force push rebased branch?', `You rebased <b>${esc(S.status.branch)}</b>, so its commits have new IDs and the copy on the remote still has the old ones. <b>Force push (with lease)</b> replaces the remote branch with yours. It refuses if someone else pushed to it since you last fetched, so their work can't be lost silently.<br><br>Don't Pull here: that would merge the old commits back in.`, 'Force push', true)) {
      const r = await act(() => POST('/api/push', { force: true }), { okMsg: 'Force pushed (with lease)' });
      if (r) S.rebased.delete(S.status.branch);
    }
  } else if (action === 'push') {
    let failed = '';
    const r = await act(() => POST('/api/push').catch((e) => { failed = e.message; throw e; }), { okMsg: 'Pushed' });
    if (!r && /rejected|non-fast-forward|fetch first|stale info/i.test(failed)
      && await confirmBox('Push was rejected', `The remote has commits your branch doesn't, which is normal after a rebase or amend. <b>Force push (with lease)</b> replaces the remote branch with yours, but refuses if someone else pushed to it since you last fetched. If you haven't rebased, Pull instead.`, 'Force push', true)) {
      await act(() => POST('/api/push', { force: true }), { okMsg: 'Force pushed (with lease)' });
      S.rebased.delete(S.status.branch);
    }
  }
  btn.disabled = false;
  renderTopbar();
});

// Branch switcher: a dropdown under the header button that works from every view.
let branchMenu = null;
function closeBranchMenu() { if (branchMenu) { branchMenu.remove(); branchMenu = null; document.removeEventListener('mousedown', onMenuOutside, true); } }
function onMenuOutside(e) { if (branchMenu && !branchMenu.contains(e.target) && !e.target.closest('#branch-btn')) closeBranchMenu(); }
async function openBranchMenu() {
  if (branchMenu) { closeBranchMenu(); return; }
  const btn = $('#branch-btn');
  const r = btn.getBoundingClientRect();
  branchMenu = h(`<div class="branch-menu" role="dialog" aria-label="Switch branch" style="left:${Math.max(8, r.left)}px;top:${r.bottom + 4}px">
    <div class="bm-head"><input id="bm-filter" placeholder="Filter or type a new branch name" autocomplete="off"><button class="primary" id="bm-new">New</button></div>
    <div class="bm-list"><div class="empty" style="height:80px"><span class="spin"></span></div></div></div>`);
  document.body.appendChild(branchMenu);
  document.addEventListener('mousedown', onMenuOutside, true);
  const input = branchMenu.querySelector('#bm-filter');
  input.focus();
  let data;
  try { data = await GET('/api/branches'); } catch (e) { branchMenu.querySelector('.bm-list').innerHTML = `<div class="bm-empty">${esc(e.message)}</div>`; return; }
  S.branches = data;
  const localNames = new Set(data.local.map((b) => b.name));
  const render = () => {
    if (!branchMenu) return;
    const f = input.value.trim().toLowerCase();
    const m = (n) => !f || n.toLowerCase().includes(f);
    const loc = data.local.filter((b) => m(b.name));
    const rem = data.remote.filter((b) => m(b.name) && !localNames.has(b.name.split('/').slice(1).join('/')));
    const row = (b, remote) => `<div class="bm-item ${b.current ? 'current' : ''}" role="button" tabindex="${b.current ? -1 : 0}" data-name="${esc(b.name)}" data-remote="${remote ? 1 : 0}">
      <span class="bm-check">${b.current ? '●' : ''}</span><span class="bm-name">${esc(b.name)}</span><span class="bm-track">${esc(trackText(b.track))}</span><span class="bm-when">${ago(b.time)}</span>${b.current ? '<span></span>' : `<button class="bm-rebase" data-rebase title="Rebase ${esc(S.status && S.status.branch || 'the current branch')} onto ${esc(b.name)}">Rebase onto</button>`}</div>`;
    branchMenu.querySelector('.bm-list').innerHTML =
      `<div class="bm-sec">LOCAL</div>${loc.map((b) => row(b, false)).join('') || '<div class="bm-empty">No match</div>'}` +
      (rem.length ? `<div class="bm-sec">REMOTE ONLY</div>${rem.map((b) => row(b, true)).join('')}` : '');
  };
  render();
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeBranchMenu();
    if (e.key === 'Enter') { const first = branchMenu.querySelector('.bm-item:not(.current)'); if (first) first.click(); else branchMenu.querySelector('#bm-new').click(); }
  });
  branchMenu.querySelector('.bm-list').addEventListener('click', async (e) => {
    const it = e.target.closest('.bm-item');
    if (!it || it.classList.contains('current')) return;
    const name = it.dataset.name;
    const remote = it.dataset.remote === '1';
    closeBranchMenu();
    if (e.target.closest('[data-rebase]')) await startRebase(name);
    else await switchBranch(name, remote);
  });
  branchMenu.querySelector('.bm-list').addEventListener('keydown', (e) => {
    const it = e.target.closest('.bm-item');
    if (it && e.target === it && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); it.click(); }
  });
  branchMenu.querySelector('#bm-new').addEventListener('click', async () => {
    const typed = input.value.trim();
    closeBranchMenu();
    const res = await modal({ title: 'Create a branch', text: `Based on <b>${esc(S.status.branch || 'HEAD')}</b>. Uncommitted changes come with you.`, fields: [{ name: 'name', label: 'Name', value: typed, placeholder: 'feature/my-branch' }], okText: 'Create branch' });
    if (res && res.name.trim()) {
      const ok = await act(() => POST('/api/branch/create', { name: res.name.trim().replace(/\s+/g, '-') }), { okMsg: `Created and switched to ${res.name.trim()}` });
      if (ok) { S.commits = []; if (S.tab === 'branches') loadBranches(); }
    }
  });
}
$('#branch-btn').addEventListener('click', openBranchMenu);
window.addEventListener('resize', closeBranchMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && branchMenu) closeBranchMenu(); });

// ---------- changes ----------
function fileStatusLetter(f, staged) {
  if (f.conflict) return 'U';
  if (f.untracked) return '?';
  const c = staged ? f.x : f.y;
  return c === '.' ? ' ' : c;
}
const ST_TITLE = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', U: 'Conflicted', '?': 'New file', T: 'Type changed' };

function fileRow(f, staged) {
  const letter = fileStatusLetter(f, staged);
  const slash = f.path.lastIndexOf('/');
  const dir = slash >= 0 ? f.path.slice(0, slash + 1) : '';
  const base = f.path.slice(slash + 1);
  const sel = S.selected && S.selected.kind === 'file' && S.selected.path === f.path && !!S.selected.staged === staged;
  const li = h(`<li class="${sel ? 'sel' : ''}" title="${esc((ST_TITLE[letter] || '') + ': ' + f.path + (f.orig ? ` (from ${f.orig})` : ''))}">
    <span class="st st-${letter === '?' ? 'N' : letter}">${letter === '?' ? '+' : esc(letter)}</span>
    <span class="fname"><span><span class="dir">${esc(dir)}</span>${esc(base)}</span></span>
    <span class="row-actions">
      ${staged
        ? `<button class="icon-btn" data-a="unstage" title="Unstage">−</button>`
        : f.conflict
          ? `<button class="icon-btn" data-a="stage" title="Mark resolved">✓</button>`
          : `<button class="icon-btn" data-a="discard" title="Discard changes">↺</button><button class="icon-btn" data-a="stage" title="Stage">+</button>`}
    </span></li>`);
  li.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (a) { e.stopPropagation(); fileAction(a.dataset.a, f); return; }
    selectFile(f, staged);
  });
  li.addEventListener('dblclick', () => fileAction(staged ? 'unstage' : 'stage', f));
  return li;
}

async function fileAction(a, f) {
  if (a === 'stage' && f.conflict) {
    const file = await GET('/api/file', { path: f.path }).catch(() => ({ text: '' }));
    if (file.text && /^(<{7}|>{7})( |$)/m.test(file.text)
      && !(await confirmBox('Conflict markers still present', `<code>${esc(f.path)}</code> still contains <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> / <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> markers. Mark it resolved anyway?`, 'Mark resolved', true))) return;
    await act(() => POST('/api/stage', { paths: [f.path] }));
  } else if (a === 'ours' || a === 'theirs') {
    // In a rebase git's "ours" is the branch being rebased onto and "theirs" is your commit being replayed, so swap.
    const rebasing = S.status.state === 'rebasing';
    const side = rebasing ? (a === 'ours' ? 'theirs' : 'ours') : a;
    const onto = (S.rebase && S.rebase.onto) || 'the target branch';
    const who = rebasing
      ? (a === 'ours' ? 'the version from your commit' : `the version from <b>${esc(onto)}</b>`)
      : (a === 'ours' ? `your version (${esc(S.status.branch || 'HEAD')})` : 'the incoming version');
    if (await confirmBox('Resolve whole file?', `Replace <code>${esc(f.path)}</code> with ${who} and mark it resolved. The other side's changes to this file are dropped.`, 'Resolve')) {
      await act(() => POST('/api/resolve', { path: f.path, side }));
    }
  } else if (a === 'stage') await act(() => POST('/api/stage', { paths: [f.path] }));
  else if (a === 'unstage') await act(() => POST('/api/unstage', { paths: f.orig ? [f.path, f.orig] : [f.path] }));
  else if (a === 'discard') {
    const ok = await confirmBox('Discard changes?', `This permanently throws away the unstaged changes to <code>${esc(f.path)}</code>${f.untracked ? ' and deletes the file' : ''}.`, 'Discard', true);
    if (!ok) return;
    await act(() => POST('/api/discard', { paths: [f.path], untracked: f.untracked ? [f.path] : [] }));
  }
}

function renderChanges() {
  const st = S.status;
  if (!st) return;
  const staged = st.files.filter((f) => !f.conflict && f.x !== '.');
  const unstaged = st.files.filter((f) => f.conflict || f.untracked || f.y !== '.');
  const sl = $('#staged-list');
  const ul = $('#unstaged-list');
  sl.innerHTML = '';
  ul.innerHTML = '';
  staged.forEach((f) => sl.appendChild(fileRow(f, true)));
  unstaged.forEach((f) => ul.appendChild(fileRow(f, false)));
  if (!staged.length) sl.appendChild(h(`<li class="empty-row">${unstaged.length ? 'Nothing staged. Click + or double-click a file to stage it.' : 'Nothing staged'}</li>`));
  if (!unstaged.length) ul.appendChild(h(`<li class="empty-row">No changes in the working tree</li>`));
  $('#staged-n').textContent = staged.length ? `(${staged.length})` : '';
  $('#unstaged-n').textContent = unstaged.length ? `(${unstaged.length})` : '';
  $('#unstage-all').disabled = !staged.length;
  $('#stage-all').disabled = !unstaged.length;
  $('#stash-all').disabled = !st.files.length;
  const total = new Set(st.files.map((f) => f.path)).size;
  $('#changes-count').textContent = total || '';
  $('#stash-count').textContent = st.stashCount || '';

  // banner for merge / rebase in progress
  const banner = $('#op-banner');
  const conflicts = st.files.filter((f) => f.conflict).length;
  if (st.state) {
    banner.classList.remove('hidden');
    if (st.state === 'merging') {
      banner.innerHTML = `<div><b>Merge in progress.</b> ${conflicts ? `${conflicts} conflicted file${conflicts > 1 ? 's' : ''}: fix them in your editor, then stage them.` : 'All conflicts resolved. Commit to finish the merge.'}</div>
        <div class="actions"><button class="primary" id="merge-continue" ${conflicts ? 'disabled' : ''}>Commit merge</button><button id="merge-abort">Abort merge</button></div>`;
      $('#merge-continue').onclick = () => act(() => POST('/api/merge/continue'), { okMsg: 'Merge committed' });
      $('#merge-abort').onclick = async () => { if (await confirmBox('Abort merge?', 'Your branch goes back to how it was before the merge.', 'Abort merge', true)) act(() => POST('/api/merge/abort')); };
    } else if (st.state === 'rebasing') {
      renderRebaseBanner(banner, conflicts);
    } else {
      banner.innerHTML = `<div><b>${st.state === 'rebasing' ? 'Rebase' : 'Cherry-pick'} in progress.</b> Finish or abort it from the terminal (<code>git ${st.state === 'rebasing' ? 'rebase' : 'cherry-pick'} --continue</code> / <code>--abort</code>).</div>`;
    }
  } else banner.classList.add('hidden');

  // commit box
  const branch = st.branch || 'detached HEAD';
  const amend = $('#commit-amend').checked;
  $('#commit-btn').textContent = amend ? `Amend last commit` : `Commit ${staged.length ? `${staged.length} file${staged.length > 1 ? 's' : ''} ` : ''}to ${branch}`;
  updateCommitBtn();

  const foot = $('#commit-foot');
  if (st.oid) {
    foot.innerHTML = `<span class="last muted">Last commit: <code>${esc(st.oid.slice(0, 7))}</code></span>${st.ahead > 0 || !st.upstream ? '<button type="button" class="link-btn" id="undo-commit">Undo last commit</button>' : ''}`;
    const undo = $('#undo-commit');
    if (undo) undo.onclick = async () => {
      if (await confirmBox('Undo last commit?', 'The commit is removed and its changes go back to Staged, so nothing is lost. Only do this for commits you have not pushed.', 'Undo commit')) {
        const msg = await GET('/api/last-commit-message').catch(() => ({ message: '' }));
        const r = await act(() => POST('/api/undo-commit'));
        if (r && msg.message) { const [sum, ...rest] = msg.message.split('\n'); $('#commit-summary').value = sum; $('#commit-desc').value = rest.join('\n').trim(); updateCommitBtn(); }
      }
    };
  } else foot.innerHTML = '<span class="muted">No commits yet</span>';
}

function updateCommitBtn() {
  const st = S.status;
  if (!st) return;
  const staged = st.files.filter((f) => !f.conflict && f.x !== '.').length;
  const amend = $('#commit-amend').checked;
  const hasMsg = $('#commit-summary').value.trim().length > 0;
  const merging = st.state === 'merging';
  $('#commit-btn').disabled = merging || (amend ? !st.oid : !(staged && hasMsg));
}
$('#commit-summary').addEventListener('input', updateCommitBtn);
$('#commit-amend').addEventListener('change', async (e) => {
  if (e.target.checked && !$('#commit-summary').value.trim()) {
    const r = await GET('/api/last-commit-message').catch(() => null);
    if (r && r.message) { const [sum, ...rest] = r.message.split('\n'); $('#commit-summary').value = sum; $('#commit-desc').value = rest.join('\n').trim(); }
  }
  renderChanges();
});
$('#commit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#commit-btn').disabled) return;
  const summary = $('#commit-summary').value.trim();
  const desc = $('#commit-desc').value.trim();
  const amend = $('#commit-amend').checked;
  const message = summary + (desc ? `\n\n${desc}` : '');
  const r = await act(() => POST('/api/commit', { message, amend }));
  if (r) {
    $('#commit-summary').value = '';
    $('#commit-desc').value = '';
    $('#commit-amend').checked = false;
    toast(amend ? 'Commit amended' : 'Committed', r.output.split('\n')[0], 'ok');
    S.commits = [];
    renderChanges();
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && S.tab === 'changes') { e.preventDefault(); $('#commit-form').requestSubmit(); }
});
$('#stage-all').onclick = () => act(() => POST('/api/stage', { all: true }));
$('#unstage-all').onclick = () => act(() => POST('/api/unstage', { all: true }));
$('#stash-all').onclick = () => stashChanges();

async function selectFile(f, staged) {
  S.selected = { kind: 'file', path: f.path, staged, untracked: !!f.untracked, conflict: !!f.conflict, orig: f.orig };
  renderChanges();
  await showFileDiff();
}

async function showFileDiff() {
  const sel = S.selected;
  if (!sel || sel.kind !== 'file') return;
  const main = $('#main');
  let data;
  try {
    data = await GET('/api/diff', { path: sel.path, staged: sel.staged ? '1' : '0', untracked: sel.untracked ? '1' : '0' });
  } catch (e) { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.selected !== sel) return;
  const head = h(`<div class="view-head"><div class="title">${esc(sel.path)}${sel.orig ? ` <span class="muted">(renamed from ${esc(sel.orig)})</span>` : ''} <span class="muted">· ${sel.staged ? 'staged' : sel.untracked ? 'new file' : sel.conflict ? 'conflicted' : 'unstaged'}</span></div>
    <div class="actions">${sel.staged
      ? '<button data-a="unstage">Unstage file</button>'
      : sel.conflict
        ? (S.status && S.status.state === 'rebasing'
          ? `<button data-a="ours">Use my commit's version</button><button data-a="theirs">Use ${esc((S.rebase && S.rebase.onto) || 'target')}'s version</button><button class="primary" data-a="stage">Mark resolved</button>`
          : '<button data-a="ours">Use my version</button><button data-a="theirs">Use their version</button><button class="primary" data-a="stage">Mark resolved</button>')
        : '<button data-a="discard">Discard</button><button class="primary" data-a="stage">Stage file</button>'}</div></div>`);
  head.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (a) fileAction(a.dataset.a, { path: sel.path, untracked: sel.untracked, orig: sel.orig, conflict: sel.conflict });
  });
  main.innerHTML = '';
  main.scrollTop = 0;
  main.appendChild(head);
  if (sel.conflict) { await renderConflict(main, sel); return; }
  if (!data.diff.trim()) {
    main.appendChild(h(`<div class="empty">${sel.conflict ? 'This file has merge conflicts. Open it in your editor, fix the <<<<<<< sections, then click Mark resolved.' : 'No text changes (the file mode may have changed, or the file is empty).'}</div>`));
    return;
  }
  const hunkMode = sel.untracked || sel.conflict ? null : sel.staged ? 'unstage' : 'stage';
  const files = parseDiff(data.diff);
  files.forEach((df) => main.appendChild(renderDiffFile(df, { hunkMode, collapsible: false })));
  if (data.truncated) main.appendChild(h('<div class="truncated">Diff truncated: it is too large to show in full.</div>'));
}

// Show a conflicted file with its conflict blocks highlighted.
async function renderConflict(main, sel) {
  let file;
  try { file = await GET('/api/file', { path: sel.path }); } catch (e) { main.appendChild(h(`<div class="empty">${esc(e.message)}</div>`)); return; }
  if (file.text == null) { main.appendChild(h('<div class="empty">File too large to show. Resolve it in your editor.</div>')); return; }
  const lines = file.text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let zone = null;
  let blocks = 0;
  const rows = lines.map((line, i) => {
    let cls = zone || '';
    if (/^<{7}( |$)/.test(line)) { zone = 'ours'; blocks++; cls = 'marker'; }
    else if (/^\|{7}( |$)/.test(line) && zone) { zone = 'base'; cls = 'marker'; }
    else if (/^={7}$/.test(line) && zone) { zone = 'theirs'; cls = 'marker'; }
    else if (/^>{7}( |$)/.test(line) && zone) { zone = null; cls = 'marker'; }
    return `<tr class="cf-${cls}"><td class="ln">${i + 1}</td><td class="code">${esc(line)}</td></tr>`;
  });
  main.appendChild(h(`<div class="cf-help">${blocks
    ? `${blocks} conflict${blocks > 1 ? 's' : ''} in this file. ${S.status && S.status.state === 'rebasing' ? `<span class="cf-key cf-ours">Blue</span> is ${esc((S.rebase && S.rebase.onto) || 'the branch you are rebasing onto')}, <span class="cf-key cf-theirs">green</span> is your commit being replayed.` : '<span class="cf-key cf-ours">Blue</span> is your branch, <span class="cf-key cf-theirs">green</span> is the incoming change.'} Edit the file in your editor to keep what you want and delete the marker lines, or take one whole side with the buttons above.`
    : 'No conflict markers left in this file. Click Mark resolved when you are happy with it.'}</div>`));
  const wrap = h('<div class="dfile"><div class="dbody"></div></div>');
  wrap.querySelector('.dbody').appendChild(h(`<table class="diff"><tbody>${rows.join('')}</tbody></table>`));
  main.appendChild(wrap);
}

// ---------- diff parsing / rendering ----------
function parseDiff(text) {
  const files = [];
  let cur = null;
  let hunk = null;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      cur = { header: [line], hunks: [], binary: false, oldPath: null, newPath: null, add: 0, del: 0 };
      const m = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      if (m) { cur.oldPath = m[1]; cur.newPath = m[2]; }
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('@@')) {
      hunk = { header: line, lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      cur.header.push(line);
      if (line.startsWith('--- ')) { const p = line.slice(4); if (p !== '/dev/null') cur.oldPath = p.replace(/^a\//, ''); else cur.isNew = true; }
      else if (line.startsWith('+++ ')) { const p = line.slice(4); if (p !== '/dev/null') cur.newPath = p.replace(/^b\//, ''); else cur.isDeleted = true; }
      else if (line.startsWith('Binary files') || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('new file mode')) cur.isNew = true;
      else if (line.startsWith('deleted file mode')) cur.isDeleted = true;
      else if (line.startsWith('rename from ')) cur.oldPath = line.slice(12);
      else if (line.startsWith('rename to ')) cur.newPath = line.slice(10);
      continue;
    }
    hunk.lines.push(line);
    if (line[0] === '+') cur.add++;
    else if (line[0] === '-') cur.del++;
  }
  for (const f of files) {
    f.path = f.isDeleted ? f.oldPath : f.newPath || f.oldPath;
    // `git diff --no-index /dev/null file` reports paths like b/file; strip if needed
    if (f.path && f.path.startsWith('/dev/null')) f.path = f.newPath;
  }
  return files;
}

function renderDiffFile(df, { hunkMode, collapsible }) {
  const wrap = h(`<div class="dfile" id="df-${esc(encodeURIComponent(df.path || ''))}"><div class="dfile-head">${collapsible ? '<span class="caret">▾</span>' : ''}<span>${esc(df.oldPath && df.newPath && df.oldPath !== df.newPath ? `${df.oldPath} → ${df.newPath}` : df.path)}</span>
    ${df.isNew ? '<span class="ref">new</span>' : ''}${df.isDeleted ? '<span class="ref">deleted</span>' : ''}
    <span class="stat"><span class="plus">+${df.add}</span> <span class="minus">−${df.del}</span></span></div><div class="dbody"></div></div>`);
  if (collapsible) wrap.querySelector('.dfile-head').addEventListener('click', () => wrap.classList.toggle('collapsed'));
  else wrap.querySelector('.dfile-head').style.cursor = 'default';
  const body = wrap.querySelector('.dbody');
  if (df.binary) { body.appendChild(h('<div class="binary">Binary file changed</div>')); return wrap; }
  if (!df.hunks.length) { body.appendChild(h('<div class="binary">No content changes</div>')); return wrap; }

  const rows = [];
  df.hunks.forEach((hk, i) => {
    const m = hk.header.match(/^@@+ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@+(.*)$/) || hk.header.match(/^@@@ -(\d+)(?:,\d+)? -\d+(?:,\d+)? \+(\d+)/);
    let o = m ? +m[1] : 0;
    let n = m ? +m[2] : 0;
    const btn = hunkMode ? `<button data-hunk="${i}">${hunkMode === 'stage' ? 'Stage hunk' : 'Unstage hunk'}</button>` : '';
    rows.push(`<tr class="hunk"><td class="ln"></td><td class="ln"></td><td class="code"><span>${esc(hk.header)}</span>${btn}</td></tr>`);
    for (const line of hk.lines) {
      const c = line[0];
      const text = esc(line.slice(1));
      if (c === '+') rows.push(`<tr class="add"><td class="ln"></td><td class="ln">${n++}</td><td class="code">+${text}</td></tr>`);
      else if (c === '-') rows.push(`<tr class="del"><td class="ln">${o++}</td><td class="ln"></td><td class="code">-${text}</td></tr>`);
      else if (c === '\\') rows.push(`<tr class="nonl"><td class="ln"></td><td class="ln"></td><td class="code">${esc(line)}</td></tr>`);
      else rows.push(`<tr><td class="ln">${o++}</td><td class="ln">${n++}</td><td class="code"> ${text}</td></tr>`);
    }
  });
  const table = h(`<table class="diff"><tbody>${rows.join('')}</tbody></table>`);
  if (hunkMode) {
    table.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-hunk]');
      if (!b) return;
      const hk = df.hunks[+b.dataset.hunk];
      const patch = df.header.join('\n') + '\n' + hk.header + '\n' + hk.lines.join('\n') + '\n';
      await act(() => POST('/api/apply-hunk', { patch, reverse: hunkMode === 'unstage' }));
    });
  }
  body.appendChild(table);
  return wrap;
}

function renderMultiFileDiff(container, diffText, truncated) {
  const files = parseDiff(diffText);
  if (!files.length) { container.appendChild(h('<div class="empty">No file changes</div>')); return; }
  const summary = h(`<div class="file-summary"><b>${files.length} file${files.length > 1 ? 's' : ''} changed</b></div>`);
  files.forEach((f) => {
    const a = h(`<a href="#"><span class="plus" style="color:var(--green)">+${f.add}</span> <span style="color:var(--red)">−${f.del}</span> ${esc(f.path)}</a>`);
    a.onclick = (e) => { e.preventDefault(); const el = document.getElementById(`df-${encodeURIComponent(f.path || '')}`); if (el) el.scrollIntoView({ block: 'start' }); };
    summary.appendChild(a);
  });
  container.appendChild(summary);
  const big = files.length > 30;
  files.forEach((f) => {
    const el = renderDiffFile(f, { hunkMode: null, collapsible: true });
    if (big || f.add + f.del > 1500) el.classList.add('collapsed');
    container.appendChild(el);
  });
  if (truncated) container.appendChild(h('<div class="truncated">Diff truncated: it is too large to show in full.</div>'));
}

// ---------- history ----------
let historyLoading = false;
async function loadHistory(reset) {
  if (historyLoading) return;
  historyLoading = true;
  if (reset) { S.commits = []; S.commitsDone = false; }
  try {
    const q = { skip: S.commits.length, limit: 100 };
    if (S.historySearch) q.search = S.historySearch;
    const { commits } = await GET('/api/log', q);
    S.commits.push(...commits);
    if (commits.length < 100) S.commitsDone = true;
  } catch (e) { toast('Could not load history', e.message, 'error'); }
  historyLoading = false;
  renderHistory();
}

function refChips(refs) {
  return refs.map((r) => {
    if (r.startsWith('HEAD -> ')) return `<span class="ref head">${esc(r.slice(8))}</span>`;
    if (r === 'HEAD') return '<span class="ref head">HEAD</span>';
    if (r.startsWith('tag: ')) return `<span class="ref tag">${esc(r.slice(5))}</span>`;
    if (r.includes('/')) return `<span class="ref remote">${esc(r)}</span>`;
    return `<span class="ref">${esc(r)}</span>`;
  }).join('');
}

// One small SVG per row that draws the branch lines through that commit.
function laneSvg(row, cols) {
  const W = Math.min(cols, 8) * 14 + 10;
  const H = 54;
  const mid = H / 2;
  const X = (c) => 9 + Math.min(c, 7) * 14;
  const col = (c) => GF.NEON[c % 8];
  const curve = (x1, y1, x2, y2) => (x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`);
  const paths = [];
  row.lanesIn.forEach((sha, l) => { if (sha && l !== row.col && !row.mergeIn.includes(l)) paths.push(`<path d="M${X(l)} 0V${H}" stroke="${col(l)}"/>`); });
  if (row.hasChild) paths.push(`<path d="M${X(row.col)} 0V${mid}" stroke="${col(row.col)}"/>`);
  row.mergeIn.forEach((l) => paths.push(`<path d="${curve(X(l), 0, X(row.col), mid)}" stroke="${col(l)}"/>`));
  row.parentCols.forEach((pc, i) => paths.push(`<path d="${curve(X(row.col), mid, X(pc), H)}" stroke="${col(i === 0 ? row.col : pc)}"/>`));
  const isMerge = row.parentCols.length > 1;
  return `<svg class="lane-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><g fill="none" stroke-width="2" style="filter:drop-shadow(0 0 2px rgba(0,229,160,.6))">${paths.join('')}</g>
    <circle cx="${X(row.col)}" cy="${mid}" r="${isMerge ? 4 : 4.5}" fill="${isMerge ? '#050810' : col(row.col)}" stroke="${isMerge ? col(row.col) : '#050810'}" stroke-width="2" style="filter:drop-shadow(0 0 4px ${col(row.col)})"/></svg>`;
}

function renderHistory() {
  const ul = $('#commit-list');
  ul.innerHTML = '';
  if (!S.commits.length) { ul.appendChild(h(`<li class="muted" style="cursor:default">${S.historySearch ? 'No matching commits' : 'No commits yet'}</li>`)); return; }
  const graph = !S.historySearch ? GF.computeLanes(S.commits) : null;
  S.commits.forEach((c, i) => {
    const sel = S.selected && S.selected.kind === 'commit' && S.selected.sha === c.sha;
    const li = h(`<li class="${sel ? 'sel' : ''} ${graph ? 'g' : ''}">${graph ? laneSvg(graph.rows[i], graph.maxCols) : ''}<div class="ctext"><div class="subj" title="${esc(c.subject)}">${esc(c.subject)}</div>
      <div class="meta"><span class="avatar" style="background:${GF.SERIES_DARK[GF.hash(c.author) % 8]}">${esc(GF.initials(c.author))}</span><span>${esc(c.author)}</span><span title="${esc(fullDate(c.time))}">${ago(c.time)}</span><code>${esc(c.short)}</code>${refChips(c.refs)}</div></div></li>`);
    li.onclick = () => showCommit(c.sha);
    ul.appendChild(li);
  });
  if (!S.commitsDone) {
    const more = h('<li class="load-more">Load more</li>');
    more.onclick = () => loadHistory(false);
    ul.appendChild(more);
  }
}
$('#commit-list').addEventListener('scroll', (e) => {
  const el = e.target;
  if (!S.commitsDone && el.scrollTop + el.clientHeight > el.scrollHeight - 200) loadHistory(false);
});
let searchTimer;
$('#history-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { S.historySearch = e.target.value.trim(); loadHistory(true); }, 300);
});

async function showCommit(sha) {
  S.selected = { kind: 'commit', sha };
  renderHistory();
  const main = $('#main');
  main.innerHTML = '<div class="empty"><span class="spin"></span></div>';
  let c;
  try { c = await GET('/api/commit', { sha }); } catch (e) { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!S.selected || S.selected.sha !== sha) return;
  const [subject, ...rest] = c.message.split('\n');
  const body = rest.join('\n').trim();
  const info = S.info;
  const webLink = info && info.web ? (info.host === 'gitlab' ? `${info.web}/-/commit/${c.sha}` : `${info.web}/commit/${c.sha}`) : null;
  main.innerHTML = '';
  main.scrollTop = 0;
  const head = h(`<div class="commit-head"><h2>${esc(subject)}</h2>${body ? `<pre>${esc(body)}</pre>` : ''}
    <div class="meta"><span><b>${esc(c.author)}</b> &lt;${esc(c.email)}&gt;</span><span title="${esc(fullDate(c.time))}">${ago(c.time)}</span>
      <code title="Click to copy" data-copy="${esc(c.sha)}" style="cursor:pointer">${esc(c.sha.slice(0, 10))}</code>
      ${c.parents.length > 1 ? `<span>Merge of ${c.parents.map((p) => `<code>${esc(p.slice(0, 7))}</code>`).join(' + ')}</span>` : ''}</div>
    <div class="actions">
      <button data-a="branch">Create branch from here</button>
      <button data-a="tag">Add tag</button>
      <button data-a="cherry">Cherry-pick onto current branch</button>
      <button data-a="revert">Revert this commit</button>
      ${webLink ? `<a href="${esc(webLink)}" target="_blank" rel="noopener"><button type="button">View on ${info.host === 'github' ? 'GitHub' : info.host === 'gitlab' ? 'GitLab' : 'remote'}</button></a>` : ''}
    </div></div>`);
  head.addEventListener('click', async (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { navigator.clipboard.writeText(cp.dataset.copy).then(() => toast('Copied commit SHA', null, 'ok', 1500)).catch(() => {}); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const short = c.sha.slice(0, 7);
    if (a.dataset.a === 'branch') {
      const r = await modal({ title: `New branch from ${short}`, fields: [{ name: 'name', label: 'Branch name', placeholder: 'feature/my-branch' }, { name: 'checkout', label: 'Switch to it now', type: 'checkbox', value: true }], okText: 'Create branch' });
      if (r && r.name.trim()) await act(() => POST('/api/branch/create', { name: r.name.trim(), from: c.sha, checkout: r.checkout }), { okMsg: `Created ${r.name.trim()}` });
    } else if (a.dataset.a === 'tag') {
      const r = await modal({ title: `Tag ${short}`, fields: [{ name: 'name', label: 'Tag name', placeholder: 'v1.0.0' }, { name: 'message', label: 'Message (optional, makes an annotated tag)', type: 'textarea' }], okText: 'Create tag' });
      if (r && r.name.trim()) { await act(() => POST('/api/tag', { name: r.name.trim(), message: r.message.trim(), sha: c.sha }), { okMsg: `Tagged ${r.name.trim()} (push to share it)` }); loadHistory(true); }
    } else if (a.dataset.a === 'cherry') {
      if (await confirmBox('Cherry-pick?', `Copy commit <code>${short}</code> onto <b>${esc(S.status.branch || 'HEAD')}</b> as a new commit.`, 'Cherry-pick')) { await act(() => POST('/api/cherry-pick', { sha: c.sha }), { okMsg: 'Cherry-picked' }); loadHistory(true); }
    } else if (a.dataset.a === 'revert') {
      if (await confirmBox('Revert commit?', `Create a new commit on <b>${esc(S.status.branch || 'HEAD')}</b> that undoes <code>${short}</code>. History is kept.`, 'Revert')) { await act(() => POST('/api/revert', { sha: c.sha }), { okMsg: 'Reverted' }); loadHistory(true); }
    }
  });
  main.appendChild(head);
  renderMultiFileDiff(main, c.diff, c.truncated);
}

// ---------- branches ----------
async function loadBranches() {
  try { S.branches = await GET('/api/branches'); } catch (e) { toast('Could not load branches', e.message, 'error'); return; }
  renderBranches();
}

function trackText(t) {
  if (!t) return '';
  if (t === '[gone]') return 'upstream deleted';
  const a = t.match(/ahead (\d+)/);
  const b = t.match(/behind (\d+)/);
  return [a && `↑${a[1]}`, b && `↓${b[1]}`].filter(Boolean).join(' ');
}

function renderBranches() {
  const b = S.branches;
  if (!b) return;
  const filter = $('#branch-filter').value.trim().toLowerCase();
  const match = (n) => !filter || n.toLowerCase().includes(filter);
  const localNames = new Set(b.local.map((x) => x.name));
  const ll = $('#local-branches');
  const rl = $('#remote-branches');
  ll.innerHTML = '';
  rl.innerHTML = '';
  for (const br of b.local.filter((x) => match(x.name))) {
    const li = h(`<li class="${br.current ? 'current sel' : ''}" title="${esc(br.subject)}">
      <span>${br.current ? '✓' : '&nbsp;&nbsp;'}</span><span class="bname">${esc(br.name)}</span>
      <span class="track">${esc(trackText(br.track))}</span><span class="when">${ago(br.time)}</span>
      <span class="row-actions">${br.current ? '' : '<button class="icon-btn" data-a="rebase" title="Rebase current branch onto this">⤴</button><button class="icon-btn" data-a="merge" title="Merge into current branch">⤵</button>'}
        <button class="icon-btn" data-a="rename" title="Rename">✎</button>
        ${br.current ? '' : '<button class="icon-btn" data-a="delete" title="Delete">🗑</button>'}</span></li>`);
    li.onclick = (e) => {
      const a = e.target.closest('[data-a]');
      if (a) { e.stopPropagation(); branchAction(a.dataset.a, br); return; }
      if (!br.current) switchBranch(br.name, false);
    };
    ll.appendChild(li);
  }
  if (!ll.children.length) ll.appendChild(h('<li class="muted" style="cursor:default">No local branches match</li>'));
  for (const br of b.remote.filter((x) => match(x.name))) {
    const local = br.name.split('/').slice(1).join('/');
    const li = h(`<li title="${esc(br.subject)}"><span>&nbsp;&nbsp;</span><span class="bname">${esc(br.name)}</span>
      ${localNames.has(local) ? '<span class="track">has local</span>' : ''}<span class="when">${ago(br.time)}</span>
      <span class="row-actions"><button class="icon-btn" data-a="rebase" title="Rebase current branch onto this">⤴</button><button class="icon-btn" data-a="merge" title="Merge into current branch">⤵</button></span></li>`);
    li.onclick = (e) => {
      const a = e.target.closest('[data-a]');
      if (a) { e.stopPropagation(); branchAction(a.dataset.a, br); return; }
      switchBranch(br.name, true);
    };
    rl.appendChild(li);
  }
  if (!rl.children.length) rl.appendChild(h(`<li class="muted" style="cursor:default">${b.remote.length ? 'No remote branches match' : 'No remote branches (try Fetch)'}</li>`));
}
$('#branch-filter').addEventListener('input', renderBranches);
$('#branch-filter').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const first = $('#local-branches li:not(.current) .bname') || $('#remote-branches li .bname'); if (first) first.closest('li').click(); }
});

async function switchBranch(name, remote) {
  const dirty = S.status && S.status.files.some((f) => !f.untracked);
  const r = await act(() => POST('/api/checkout', { name, remote }), { okMsg: null });
  if (r) {
    toast(`Switched to ${remote ? name.split('/').slice(1).join('/') : name}`, null, 'ok', 2500);
    S.commits = [];
    S.selected = null;
    $('#main').innerHTML = '<div class="empty">Select a file to see its changes.</div>';
    if (S.tab === 'branches') loadBranches();
    if (S.tab === 'history') loadHistory(true);
  } else if (dirty) {
    const ok = await confirmBox('Stash and switch?', 'Your uncommitted changes would be overwritten by switching. Stash them first? You can bring them back from the Stash tab.', 'Stash and switch');
    if (ok) {
      const s = await act(() => POST('/api/stash/push', { message: `Auto-stash before switching to ${name}` }), { refresh: false });
      if (s) return switchBranch(name, remote);
    }
  }
}

// ---------- rebase ----------
async function startRebase(onto) {
  const cur = S.status && S.status.branch;
  if (!cur) { toast('Can\'t rebase here', 'You are not on a branch (detached HEAD). Switch to a branch first.', 'error'); return; }
  if (S.status.state) { toast('Finish the current operation first', `A ${S.status.state.replace(/ing$/, '')} is already in progress. Finish or abort it in Work › Changes.`, 'error'); setView('workspace'); setTab('changes'); return; }
  const pushed = !!S.status.upstream;
  const ok = await confirmBox(`Rebase ${cur} onto ${onto}?`,
    `Your commits on <b>${esc(cur)}</b> that aren't on <b>${esc(onto)}</b> are replayed, one by one, on top of <b>${esc(onto)}</b>. This rewrites them with new IDs, giving a straight history without a merge commit.` +
    (S.status.files.length ? '<br><br>Uncommitted changes are stashed for the rebase and put back afterwards.' : '') +
    (pushed ? `<br><br><b>Heads up:</b> ${esc(cur)} has an upstream. If it's already pushed, you will need to force push afterwards (Git Face offers this when you push).` : '') +
    '<br><br>If a commit conflicts, the rebase pauses so you can fix it, skip it, or abort and go back to exactly where you started.',
    'Rebase');
  if (!ok) return;
  GF.log('OP', `REBASE ${cur} onto ${onto} started`);
  const r = await act(() => POST('/api/rebase', { onto }));
  S.commits = [];
  if (S.tab === 'branches') loadBranches();
  if (S.tab === 'history') loadHistory(true);
  if (r && r.conflict) rebasePaused();
  else if (r) {
    const up = /is up to date/i.test(r.output || '');
    if (!up) { S.rebased.add(cur); renderTopbar(); }
    toast(up ? `${cur} is already up to date with ${onto}` : `Rebased ${cur} onto ${onto}`, r.output, 'ok');
    GF.log('OP', up ? `REBASE ${cur} already on ${onto}` : `REBASE ${cur} onto ${onto} complete`);
  }
}
function rebasePaused() {
  toast('Rebase paused on a conflict', 'Fix the conflicted files in Work › Changes and mark them resolved, then press Continue. Or skip that commit, or abort to go back.', 'error');
  GF.log('ALERT', 'REBASE paused: conflict needs resolving');
  setView('workspace');
  setTab('changes');
}
async function rebaseStep(kind) {
  const r = await act(() => POST(`/api/rebase/${kind}`));
  S.commits = [];
  if (!r) return;
  if (r.conflict) return rebasePaused();
  const p = await GET('/api/rebase/progress').catch(() => ({ active: false }));
  if (!p.active) { if (S.rebase && S.rebase.head) { S.rebased.add(S.rebase.head); renderTopbar(); } toast('Rebase complete', null, 'ok', 3000); GF.log('OP', `REBASE complete${S.rebase && S.rebase.head ? ` (${S.rebase.head} onto ${S.rebase.onto})` : ''}`); S.rebase = null; }
}
let rebaseBannerSeq = 0;
async function renderRebaseBanner(banner, conflicts) {
  const seq = ++rebaseBannerSeq;
  const p = await GET('/api/rebase/progress').catch(() => ({ active: false }));
  if (seq !== rebaseBannerSeq || !S.status || S.status.state !== 'rebasing') return;
  S.rebase = p.active ? p : null;
  if (p.active && p.head && !S.status.branch) $('#branch-name').textContent = `rebasing ${p.head}…`;
  const where = p.active ? `<b>${esc(p.head || 'HEAD')}</b> onto <b>${esc(p.onto || '?')}</b>${p.total ? `, commit ${p.step} of ${p.total}` : ''}` : '';
  const msg = p.active && p.message ? `<div class="rb-msg muted">Replaying: “${esc(p.message)}”</div>` : '';
  banner.innerHTML = `<div><b>Rebase in progress.</b> ${where}${msg}
      <div>${conflicts ? `${conflicts} conflicted file${conflicts > 1 ? 's' : ''}: fix them (or pick a side), mark them resolved, then Continue.` : 'No conflicts left. Continue to replay the next commit.'}</div></div>
    <div class="actions"><button class="primary" id="rebase-continue" ${conflicts ? 'disabled' : ''}>Continue</button><button id="rebase-skip" title="Drop this commit and carry on">Skip commit</button><button id="rebase-abort">Abort rebase</button></div>`;
  $('#rebase-continue').onclick = () => rebaseStep('continue');
  $('#rebase-skip').onclick = async () => { if (await confirmBox('Skip this commit?', `The commit ${p.message ? `“${esc(p.message)}” ` : ''}is left out of the rebased branch and its changes are dropped.`, 'Skip commit', true)) rebaseStep('skip'); };
  $('#rebase-abort').onclick = async () => {
    if (await confirmBox('Abort rebase?', 'Your branch goes back to exactly how it was before the rebase started.', 'Abort rebase', true)) {
      const r = await act(() => POST('/api/rebase/abort'), { okMsg: 'Rebase aborted' });
      if (r) { S.rebase = null; S.commits = []; }
    }
  };
}

async function branchAction(a, br) {
  const cur = S.status.branch;
  if (a === 'rebase') { await startRebase(br.name); return; }
  if (a === 'merge') {
    if (!(await confirmBox('Merge branch?', `Merge <b>${esc(br.name)}</b> into <b>${esc(cur || 'HEAD')}</b>.`, 'Merge'))) return;
    const r = await act(() => POST('/api/merge', { name: br.name }));
    if (r && r.conflict) { toast('Merge has conflicts', 'Resolve the conflicted files in the Changes tab, then commit the merge.', 'error'); setTab('changes'); }
    else if (r) toast('Merged', r.output, 'ok');
    S.commits = [];
  } else if (a === 'rename') {
    const r = await modal({ title: `Rename ${br.name}`, fields: [{ name: 'newName', label: 'New name', value: br.name }], okText: 'Rename' });
    if (r && r.newName.trim() && r.newName.trim() !== br.name) await act(() => POST('/api/branch/rename', { name: br.name, newName: r.newName.trim() }));
  } else if (a === 'delete') {
    const r = await modal({ title: `Delete ${br.name}?`, text: 'This deletes the local branch only. The remote copy, if any, is kept.', fields: [{ name: 'force', label: 'Delete even if it has unmerged commits', type: 'checkbox' }], okText: 'Delete branch', danger: true });
    if (r) await act(() => POST('/api/branch/delete', { name: br.name, force: r.force }), { okMsg: `Deleted ${br.name}` });
  }
  loadBranches();
}

$('#new-branch-btn').onclick = async () => {
  const r = await modal({
    title: 'Create a branch',
    text: `Based on <b>${esc(S.status.branch || 'HEAD')}</b>. Uncommitted changes come with you.`,
    fields: [{ name: 'name', label: 'Name', value: $('#branch-filter').value.trim(), placeholder: 'feature/my-branch' }],
    okText: 'Create branch',
  });
  if (r && r.name.trim()) {
    const ok = await act(() => POST('/api/branch/create', { name: r.name.trim().replace(/\s+/g, '-') }), { okMsg: `Created and switched to ${r.name.trim()}` });
    if (ok) { $('#branch-filter').value = ''; loadBranches(); S.commits = []; }
  }
};

// ---------- stash ----------
async function loadStashes() {
  try { S.stashes = (await GET('/api/stash')).stashes; } catch (e) { toast('Could not load stashes', e.message, 'error'); return; }
  renderStashes();
}
function renderStashes() {
  const ul = $('#stash-list');
  ul.innerHTML = '';
  if (!S.stashes.length) { ul.appendChild(h('<li class="muted" style="cursor:default">No stashes. Stashing puts your uncommitted changes aside so you can get them back later.</li>')); return; }
  for (const s of S.stashes) {
    const sel = S.selected && S.selected.kind === 'stash' && S.selected.ref === s.ref;
    const li = h(`<li class="${sel ? 'sel' : ''}"><div class="subj">${esc(s.subject)}</div><div class="meta muted" style="font-size:12px">${esc(s.ref)} · ${ago(s.time)}</div></li>`);
    li.onclick = () => showStash(s);
    ul.appendChild(li);
  }
}
async function showStash(s) {
  S.selected = { kind: 'stash', ref: s.ref };
  renderStashes();
  const main = $('#main');
  main.innerHTML = '<div class="empty"><span class="spin"></span></div>';
  let d;
  try { d = await GET('/api/stash/show', { ref: s.ref }); } catch (e) { main.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  main.innerHTML = '';
  const head = h(`<div class="commit-head"><h2>${esc(s.subject)}</h2><div class="meta"><code>${esc(s.ref)}</code><span>${ago(s.time)}</span></div>
    <div class="actions"><button class="primary" data-a="pop">Restore and remove (pop)</button><button data-a="apply">Restore and keep (apply)</button><button data-a="drop">Delete stash</button></div></div>`);
  head.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'drop' && !(await confirmBox('Delete stash?', 'These stashed changes will be lost.', 'Delete', true))) return;
    const r = await act(() => POST(`/api/stash/${a.dataset.a}`, { ref: s.ref }), { okMsg: a.dataset.a === 'drop' ? 'Stash deleted' : 'Changes restored' });
    if (r) { S.selected = null; main.innerHTML = '<div class="empty">Select a stash to see its changes.</div>'; }
    loadStashes();
  });
  main.appendChild(head);
  renderMultiFileDiff(main, d.diff);
}
async function stashChanges() {
  const message = $('#stash-msg').value.trim();
  const r = await act(() => POST('/api/stash/push', { message }), { okMsg: 'Changes stashed' });
  if (r) { $('#stash-msg').value = ''; loadStashes(); }
}
$('#stash-btn').onclick = stashChanges;

// ---------- refresh loop ----------
async function refreshStatus() {
  try {
    const st = await GET('/api/status');
    const prev = S.status;
    if (prev) {
      if (prev.branch !== st.branch) GF.log('REF', `SWITCH ${prev.branch || 'detached'} → ${st.branch || 'detached'}`);
      else if (st.oid && prev.oid !== st.oid) {
        GET('/api/log', { limit: 1 }).then(({ commits }) => { const c = commits[0]; if (c) GF.log('COMMIT', `${c.short} ${c.author.toUpperCase()} :: ${c.subject}`, c.time * 1000 > Date.now() - 60000 ? c.time * 1000 : Date.now()); }).catch(() => {});
      }
      if (prev.behind !== st.behind && st.behind > prev.behind) GF.log('SYNC', `INBOUND ${st.behind} commit(s) on ${st.upstream}`);
      if (prev.files.length !== st.files.length) GF.log('FS', `WORKTREE ${st.files.length} changed path(s)`);
    }
    const key = JSON.stringify(st);
    const changed = key !== S.lastStatusKey;
    const sbHead = document.getElementById('sb-head');
    if (sbHead) sbHead.textContent = `${st.branch || 'DETACHED'}@${st.oid ? st.oid.slice(0, 7) : '—'}${st.ahead ? ' ↑' + st.ahead : ''}${st.behind ? ' ↓' + st.behind : ''}`;
    const sbLink = document.getElementById('sb-link');
    if (sbLink && S.info) sbLink.textContent = S.info.web ? S.info.web.replace(/^https?:\/\//, '').split('/')[0].toUpperCase() : 'LOCAL ONLY';
    S.status = st;
    S.lastStatusKey = key;
    if (changed) {
      renderTopbar();
      renderChanges();
      // keep the open diff in sync
      if (S.selected && S.selected.kind === 'file') {
        const still = st.files.find((f) => f.path === S.selected.path && (S.selected.staged ? (!f.conflict && f.x !== '.') : (f.conflict || f.untracked || f.y !== '.')));
        if (still) showFileDiff();
        else {
          const other = st.files.find((f) => f.path === S.selected.path);
          if (other) selectFile(other, !S.selected.staged);
          else { S.selected = null; $('#main').innerHTML = '<div class="empty">Select a file to see its changes.</div>'; }
        }
      }
    }
    return changed;
  } catch (e) {
    $('#sync-value').textContent = 'Disconnected';
    $('#sync-label').textContent = 'Server stopped';
    return false;
  }
}

async function refreshAll() {
  await refreshStatus();
  if (S.tab === 'branches') loadBranches();
  if (S.tab === 'stash') loadStashes();
  if (S.tab === 'history' && !S.commits.length) loadHistory(true);
}

let pollTick = 0;
setInterval(() => { pollTick++; if (document.hidden || busy) return; if (LIVE.watching && pollTick % 4) return; refreshStatus(); }, 2500);
setInterval(() => { api('GET', '/api/ping').catch(() => {}); }, 20000);
window.addEventListener('focus', () => { if (!busy) refreshAll(); });

// Background fetch every 5 minutes so ahead/behind counts stay honest.
setInterval(async () => {
  if (document.hidden || busy || !S.info || !S.info.remotes.length) return;
  try { await POST('/api/fetch'); S.lastFetch = Date.now(); refreshStatus().then(renderTopbar); } catch {}
}, 5 * 60 * 1000);

// ---------- event log (feeds the Ops panel and the ticker) ----------
GF.events = [];
GF.log = function (kind, text, time) {
  const ev = { kind, text: String(text || '').split('\n')[0].slice(0, 160), time: time || Date.now() };
  GF.events.push(ev);
  GF.events.sort((a, b) => b.time - a.time);
  if (GF.events.length > 300) GF.events.length = 300;
  scheduleTicker();
  if (GF.views.ops && GF.views.ops.onEvent) GF.views.ops.onEvent(ev);
};
let tickerTimer = null;
function scheduleTicker() { clearTimeout(tickerTimer); tickerTimer = setTimeout(renderTicker, 200); }
const hhmmss = (t) => new Date(t).toISOString().slice(11, 19) + 'Z';
GF.hhmmss = hhmmss;
function renderTicker() {
  const track = $('#ticker');
  if (!track) return;
  const items = GF.events.slice(0, 14).map((e) => `<span class="tk tk-${e.kind}"><i>${hhmmss(e.time)}</i><em>${e.kind}</em>${esc(e.text)}</span>`).join('<span class="tk-sep">◆</span>');
  track.innerHTML = `<div class="tk-run">${items}<span class="tk-sep">◆</span></div><div class="tk-run" aria-hidden="true">${items}<span class="tk-sep">◆</span></div>`;
  const w = track.firstElementChild.scrollWidth;
  track.style.setProperty('--tk-dur', `${Math.max(20, w / 60)}s`);
  track.classList.remove('run'); void track.offsetWidth; track.classList.add('run');
}
setInterval(() => {
  const el = $('#sb-utc');
  if (el) el.textContent = new Date().toISOString().slice(0, 19).replace('T', ' ');
}, 1000);

// ---------- views (rail) ----------
GF.views = GF.views || {};
S.view = 'workspace';
function setView(view) {
  if (!document.getElementById(`view-${view}`)) view = 'workspace';
  const prev = S.view;
  S.view = view;
  document.querySelectorAll('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  if (prev !== view && GF.views[prev] && GF.views[prev].hide) GF.views[prev].hide();
  if (GF.views[view] && GF.views[view].show) GF.views[view].show();
  try { localStorage.setItem('gitface-view', view); } catch {}
}
document.querySelectorAll('.rail-btn').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

// Lets the visual views open a commit in the History tab.
GF.openCommit = (sha) => { setView('workspace'); setTab('history'); showCommit(sha); };
GF.api = { GET, POST };
GF.esc = esc;
GF.ago = ago;
GF.fullDate = fullDate;
GF.state = S;

// Shared stats cache (sparkline + Pulse).
GF.getStats = async (force) => {
  if (!force && GF._stats) return GF._stats;
  GF._stats = await GET('/api/stats');
  return GF._stats;
};

function renderSparkline() {
  const el = $('#tb-spark');
  GF.getStats().then((st) => {
    const days = 30;
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const start = now.getTime() / 1000 - (days - 1) * 86400;
    const counts = new Array(days).fill(0);
    for (const [t] of st.commits) { const d = Math.floor((t - start) / 86400); if (d >= 0 && d < days) counts[d]++; }
    const max = Math.max(1, ...counts);
    const total = counts.reduce((a, b) => a + b, 0);
    const W = 120, H = 26;
    const bw = W / days;
    const bars = counts.map((c, i) => { const bh = c ? Math.max(2, (c / max) * (H - 4)) : 1; return `<rect x="${(i * bw + 0.5).toFixed(1)}" y="${(H - bh).toFixed(1)}" width="${(bw - 1.5).toFixed(1)}" height="${bh.toFixed(1)}" rx="1" opacity="${c ? 1 : 0.25}"/>`; }).join('');
    el.innerHTML = `<div class="tb-label">Last 30 days</div><div class="spark-row"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${bars}</svg><b>${total}</b></div>`;
  }).catch(() => { el.innerHTML = ''; });
}

// ---------- live updates (server watches the repo and pushes events) ----------
const LIVE = { es: null, last: null, files: [], watching: false };
function setLive(state, text) {
  const el = $('#tb-live');
  el.dataset.state = state;
  $('#live-text').textContent = text;
}
function renderLiveText() {
  if (!LIVE.es) return;
  if (!LIVE.watching) { setLive('poll', 'Polling'); return; }
  if (!LIVE.last) { setLive('on', 'Live'); return; }
  const secs = Math.round((Date.now() - LIVE.last) / 1000);
  const what = LIVE.files.length ? LIVE.files[0].split('/').pop() : 'repository';
  setLive(secs < 4 ? 'flash' : 'on', secs < 60 ? `${what} changed ${secs < 4 ? 'just now' : secs + 's ago'}` : 'Live');
}
setInterval(renderLiveText, 1000);

let gitChangeTimer = null;
function onRepoEvent(ev) {
  LIVE.last = ev.at || Date.now();
  LIVE.files = ev.files || [];
  renderLiveText();
  (ev.files || []).slice(0, 4).forEach((f) => GF.log('FS', `MOD ${f}`));
  if (ev.git && !(ev.files || []).length) GF.log('REF', 'git refs / index updated');
  if (!busy) refreshStatus();
  if (ev.git) {
    // Commits, branch switches, fetches: refresh history-shaped data once things settle.
    clearTimeout(gitChangeTimer);
    gitChangeTimer = setTimeout(() => {
      GF._stats = null;
      renderSparkline();
      if (S.tab === 'history' && !S.historySearch) loadHistory(true); else S.commits = [];
      if (S.tab === 'branches') loadBranches();
      if (S.tab === 'stash') loadStashes();
      for (const v of Object.values(GF.views)) if (v.onRepoChange) v.onRepoChange();
    }, 400);
  }
  for (const v of Object.values(GF.views)) if (v.onFilesChanged && ev.files && ev.files.length) v.onFilesChanged(ev.files);
}
function connectLive() {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource(`/api/events?t=${encodeURIComponent(TOKEN)}`);
  LIVE.es = es;
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.hello) { LIVE.watching = true; renderLiveText(); return; }
    if (ev.watching === false) { LIVE.watching = false; renderLiveText(); return; }
    onRepoEvent(ev);
  };
  es.onerror = () => setLive('off', 'Reconnecting…');
  es.onopen = () => renderLiveText();
}

// ---------- boot ----------
(async () => {
  if (!TOKEN) { document.body.innerHTML = '<div class="empty">Open Git Face by running <code>git open</code> inside a repository.</div>'; return; }
  try { S.info = await GET('/api/info'); }
  catch (e) { document.body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!S.info.user || !S.info.email) toast('Git identity not set', 'Set it with:\n  git config --global user.name "Your Name"\n  git config --global user.email you@example.com', 'error');
  await refreshStatus();
  let tab = 'changes';
  try { tab = localStorage.getItem('gitface-tab') || 'changes'; } catch {}
  setTab(tab);
  let view = 'ops';
  try {
    if (localStorage.getItem('gitface-ops-seen')) view = localStorage.getItem('gitface-view') || 'ops';
    localStorage.setItem('gitface-ops-seen', '1');
  } catch {}
  if ($('#sb-ver')) $('#sb-ver').textContent = 'v' + (S.info.version || '?');
  GF.log('SYS', `SESSION OPEN :: ${S.info.path}`);
  if (S.info.web) GF.log('SYS', `REMOTE ${S.info.web.replace(/^https?:\/\//, '')} (${S.info.host.toUpperCase()})`);
  GET('/api/log', { limit: 20 }).then(({ commits }) => commits.forEach((c) => GF.log('COMMIT', `${c.short} ${c.author.toUpperCase()} :: ${c.subject}`, c.time * 1000))).catch(() => {});
  setView(view);
  connectLive();
  renderSparkline();
})();
