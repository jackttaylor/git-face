'use strict';
/* Ops: a command-centre dashboard. Borrows the live Replay and Branch map stages,
   and adds an event feed, telemetry readouts, commit rate and operators. */
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => GF.esc(s);
  const O = { running: false, started: Date.now(), stats: null, renderedFeed: 0 };

  // ---------- borrow the canvases from their own views ----------
  function borrow() {
    $('#slot-replay').appendChild($('#tm-stage'));
    $('#slot-map').appendChild($('#map-stage'));
  }
  function giveBack() {
    const time = $('#view-time');
    time.insertBefore($('#tm-stage'), time.querySelector('.tm-scrub'));
    $('#view-map').appendChild($('#map-stage'));
  }

  // ---------- event feed ----------
  function feedRow(e) {
    const today = new Date().toISOString().slice(0, 10) === new Date(e.time).toISOString().slice(0, 10);
    const stamp = today ? GF.hhmmss(e.time) : new Date(e.time).toISOString().slice(2, 16).replace('T', ' ');
    return `<li class="ev ev-${e.kind}"><time title="${new Date(e.time).toISOString()}">${stamp}</time><span class="tag">${e.kind}</span><span class="txt" title="${esc(e.text)}">${esc(e.text)}</span></li>`;
  }
  function renderFeed() {
    const ul = $('#ops-feed');
    ul.innerHTML = GF.events.slice(0, 120).map(feedRow).join('');
    $('#ops-feed-n').textContent = `${GF.events.length} EVT`;
  }
  function onEvent(e) {
    if (!O.running) return;
    const ul = $('#ops-feed');
    // newest events arrive at the top with a flash
    if (GF.events[0] === e) {
      const li = document.createElement('div');
      li.innerHTML = feedRow(e);
      const row = li.firstElementChild;
      row.classList.add('fresh');
      ul.insertBefore(row, ul.firstChild);
      while (ul.children.length > 120) ul.removeChild(ul.lastChild);
      $('#ops-feed-n').textContent = `${GF.events.length} EVT`;
    } else renderFeed();
  }

  // ---------- telemetry ----------
  const age = (ms) => {
    if (ms == null) return '—';
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `T+${s}s`;
    if (s < 3600) return `T+${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
    if (s < 86400) return `T+${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
    return `T+${Math.floor(s / 86400)}d`;
  };
  function renderTelemetry() {
    const S = GF.state;
    const st = S.status || {};
    const info = S.info || {};
    const files = st.files || [];
    const staged = files.filter((f) => !f.conflict && f.x !== '.').length;
    const conflicts = files.filter((f) => f.conflict).length;
    const stats = O.stats;
    const lastCommit = stats && stats.commits.length ? Math.max(...stats.commits.map((c) => c[0])) * 1000 : null;
    const host = info.web ? info.web.replace(/^https?:\/\//, '').split('/')[0] : 'LOCAL';
    const watching = document.querySelector('#tb-live') && document.querySelector('#tb-live').dataset.state;
    const rows = [
      ['TARGET', (info.name || '—').toUpperCase(), ''],
      ['PATH', info.path || '—', 'dim path'],
      ['BRANCH', st.branch || 'DETACHED', 'hi'],
      ['HEAD', st.oid ? st.oid.slice(0, 12) : '—', ''],
      ['UPSTREAM', st.upstream || 'NONE', st.upstream ? '' : 'warn'],
      ['AHEAD / BEHIND', `+${st.ahead || 0} / -${st.behind || 0}`, st.behind ? 'warn' : st.ahead ? 'hi' : ''],
      ['WORKTREE', `${files.length} PATH(S)`, files.length ? 'warn' : 'ok'],
      ['STAGED', String(staged), staged ? 'hi' : ''],
      ['CONFLICTS', String(conflicts), conflicts ? 'alert' : 'ok'],
      ['STASH', String(st.stashCount || 0), ''],
      ['STATE', (st.state || 'NOMINAL').toUpperCase(), st.state ? 'alert' : 'ok'],
      ['REMOTE', host, ''],
      ['PLATFORM', (info.host || 'other').toUpperCase(), ''],
      ['OPERATOR', info.user || 'UNSET', info.user ? '' : 'alert'],
      ['COMMITS', stats ? stats.commits.length.toLocaleString() : '…', ''],
      ['LAST COMMIT', lastCommit ? age(Date.now() - lastCommit) : '—', ''],
      ['LAST FETCH', S.lastFetch ? age(Date.now() - S.lastFetch) : 'NOT THIS SESSION', S.lastFetch ? '' : 'dim'],
      ['WATCHER', watching === 'on' || watching === 'flash' ? 'ACTIVE' : watching === 'poll' ? 'POLLING' : 'OFFLINE', watching === 'on' || watching === 'flash' ? 'ok' : 'warn'],
      ['SESSION', age(Date.now() - O.started), ''],
    ];
    $('#ops-kv').innerHTML = rows.map(([k, v, c]) => `<dt>${k}</dt><dd class="${c}">${esc(v)}</dd>`).join('');
    $('#ops-clock').textContent = new Date().toISOString().slice(11, 19) + 'Z';
  }

  // ---------- rate + operators ----------
  function renderRate() {
    const stats = O.stats;
    if (!stats) return;
    const now = Date.now() / 1000;
    const within = (d) => stats.commits.filter((c) => c[0] > now - d * 86400).length;
    const days = 60;
    const start = Math.floor(now / 86400) * 86400 - (days - 1) * 86400;
    const counts = new Array(days).fill(0);
    for (const [t] of stats.commits) { const d = Math.floor((t - start) / 86400); if (d >= 0 && d < days) counts[d]++; }
    const max = Math.max(1, ...counts);
    const W = 300, H = 46;
    const bw = W / days;
    const bars = counts.map((c, i) => { const h = c ? Math.max(2, (c / max) * (H - 2)) : 1; return `<rect x="${(i * bw).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, bw - 1.2).toFixed(1)}" height="${h.toFixed(1)}" opacity="${c ? 1 : 0.25}"><title>${c} commit(s), ${new Date((start + i * 86400) * 1000).toISOString().slice(0, 10)}</title></rect>`; }).join('');
    $('#ops-rate').innerHTML = `<div class="rate-nums"><div><span>24H</span><b>${within(1)}</b></div><div><span>7D</span><b>${within(7)}</b></div><div><span>30D</span><b>${within(30)}</b></div><div><span>ALL</span><b>${GF.fmtNum(stats.commits.length)}</b></div></div>
      <svg class="rate-bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg><div class="rate-axis"><span>-60D</span><span>NOW</span></div>`;

    const agg = stats.authors.map((name) => ({ name, n: 0, last: 0 }));
    for (const [t, a] of stats.commits) { agg[a].n++; agg[a].last = Math.max(agg[a].last, t); }
    agg.sort((a, b) => b.last - a.last);
    $('#ops-crew').innerHTML = agg.slice(0, 12).map((a) => {
      const active = now - a.last < 7 * 86400;
      return `<li><span class="led ${active ? 'on' : ''}"></span><span class="nm">${esc(a.name.toUpperCase())}</span><span class="n">${a.n}</span><span class="seen">${esc(GF.ago(a.last))}</span></li>`;
    }).join('');
  }

  async function loadStats(force) {
    try { O.stats = await GF.getStats(force); } catch { return; }
    renderRate();
    renderTelemetry();
  }

  let tick = null;
  GF.views.ops = {
    show() {
      O.running = true;
      borrow();
      GF.views.time.show();
      GF.views.map.show();
      renderFeed();
      renderTelemetry();
      loadStats(false);
      clearInterval(tick);
      tick = setInterval(renderTelemetry, 1000);
    },
    hide() {
      O.running = false;
      clearInterval(tick);
      GF.views.time.hide();
      GF.views.map.hide();
      giveBack();
    },
    onEvent,
    onRepoChange() { if (O.running) loadStats(true); },
  };
})();
