'use strict';
/* Own: code ownership heatmap. Hotspots, bus factor, owners, knowledge loss and per-person
   knowledge, from history (fast, whole repo) plus git blame for whatever you select. */
(function () {
  const $ = (s) => document.querySelector(s);
  const root = $('#own');
  const tip = $('#chart-tip');
  const esc = (s) => GF.esc(s);
  const DAY = 86400;
  const GONE_AFTER = 365 * DAY; // no commits for a year (before the repo's latest commit) = gone
  const MAP_H = 460;
  const O = { data: null, tree: null, path: [], sel: '', mode: 'hot', person: -1, running: false, loaded: false, stale: false, seq: 0 };

  const MODES = {
    hot: { label: 'Hotspots', sub: 'recent churn: where code changes most, weighted to the last 90 days' },
    bus: { label: 'Bus factor', sub: 'how many people hold over half the knowledge of each file' },
    owner: { label: 'Owners', sub: 'who knows each file best (colour) and how dominant they are (strength)' },
    loss: { label: 'Knowledge loss', sub: 'share of knowledge held by people with no commits in the last year' },
    person: { label: 'Person', sub: 'how much of each file this person knows' },
  };

  root.addEventListener('pointermove', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t) { GF.hideTip(tip); return; }
    GF.showTip(tip, t.dataset.tip, e.clientX, e.clientY);
  });
  root.addEventListener('pointerleave', () => GF.hideTip(tip));

  // ---------- model ----------
  function build(d) {
    const authors = d.authors.map(([name, commits, first, last], i) => ({ i, name, commits, first, last, gone: d.last && last < d.last - GONE_AFTER, know: 0 }));
    const mk = (name, path) => ({ name, path, size: 0, files: 0, c: 0, ch: 0, hot: 0, last: 0, w: new Map(), kids: new Map(), dir: true });
    const top = mk('', '');
    const hots = [];
    for (const [p, size, c, ch, hot, last, bin, ws] of d.files) {
      const parts = p.split('/');
      const leaf = { name: parts[parts.length - 1], path: p, size, files: 1, c, ch, hot, last, bin: !!bin, w: new Map(ws), kids: null, dir: false };
      if (hot > 0) hots.push(hot);
      for (const [a, w] of ws) if (a >= 0) authors[a].know += w;
      let n = top;
      const add = (x) => {
        x.size += size; x.files++; x.c += c; x.ch += ch; x.hot += hot; x.last = Math.max(x.last, last);
        for (const [a, w] of ws) x.w.set(a, (x.w.get(a) || 0) + w);
      };
      add(n);
      for (let i = 0; i < parts.length - 1; i++) {
        let k = n.kids.get(parts[i]);
        if (!k) { k = mk(parts[i], parts.slice(0, i + 1).join('/')); n.kids.set(parts[i], k); }
        add(k);
        n = k;
      }
      n.kids.set(leaf.name, leaf);
    }
    hots.sort((a, b) => a - b);
    const totalKnow = authors.reduce((s, a) => s + a.know, 0) || 1;
    const ranked = authors.filter((a) => a.know > 0).sort((a, b) => b.know - a.know);
    const series = GF.SERIES_DARK;
    ranked.forEach((a, i) => { a.color = i < 8 ? series[i] : GF.OTHER; a.rank = i; });
    authors.forEach((a) => { if (!a.color) a.color = GF.OTHER; a.share = a.know / totalKnow; });
    return { top, authors, ranked, hots };
  }

  // Ownership metrics for a node, cached on it.
  function m(n) {
    if (n._m) return n._m;
    const A = O.tree.authors;
    let total = 0;
    for (const w of n.w.values()) total += w;
    const ws = [...n.w.entries()].filter(([a]) => a >= 0).sort((x, y) => y[1] - x[1]);
    let cum = 0;
    let bf = 0;
    for (const [, w] of ws) { cum += w; bf++; if (cum > total * 0.5) break; }
    if (total && cum <= total * 0.5) bf++;
    let lost = 0;
    for (const [a, w] of ws) if (A[a].gone) lost += w;
    const owner = ws.length ? ws[0][0] : -1;
    n._m = { total, ws, owner, share: total && ws.length ? ws[0][1] / total : 0, bf: total ? bf : 0, lost: total ? lost / total : 0 };
    return n._m;
  }
  function hotRank(hot) {
    const h = O.tree.hots;
    if (!hot || !h.length) return 0;
    let lo = 0, hi = h.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (h[mid] < hot) lo = mid + 1; else hi = mid; }
    return (lo + 1) / h.length;
  }
  function personShare(n) { const t = m(n).total; return t ? (n.w.get(O.person) || 0) / t : 0; }

  // ---------- colour ----------
  const RAMP = [[12, 26, 36], [13, 143, 104], [0, 229, 160], [232, 180, 0], [255, 122, 26], [255, 59, 59]];
  function ramp(t) {
    t = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
    const i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i;
    const c = RAMP[i].map((v, k) => Math.round(v + (RAMP[i + 1][k] - v) * f));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }
  const NODATA = '#111a24';
  function colorOf(n) {
    const mm = m(n);
    if (!mm.total) return NODATA;
    switch (O.mode) {
      case 'hot': { const r = hotRank(n.hot); return r ? ramp(0.15 + 0.85 * r * r) : NODATA; }
      case 'bus': {
        const base = mm.bf <= 1 ? [255, 59, 59] : mm.bf === 2 ? [255, 176, 32] : [0, 229, 160];
        const a = mm.bf <= 1 ? 0.35 + 0.65 * mm.share : 0.75;
        return `rgba(${base.join(',')},${a.toFixed(2)})`;
      }
      case 'owner': { const a = O.tree.authors[mm.owner]; return mix(a ? a.color : GF.OTHER, 0.3 + 0.7 * mm.share); }
      case 'loss': return mm.lost > 0.01 ? `rgba(255,59,59,${(0.25 + 0.75 * mm.lost).toFixed(2)})` : 'rgba(0,229,160,.22)';
      case 'person': { const s = personShare(n); return s > 0.005 ? mix(O.tree.authors[O.person].color, 0.2 + 0.8 * s) : NODATA; }
    }
    return NODATA;
  }
  function mix(hex, a) {
    const v = parseInt(hex.slice(1), 16);
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a.toFixed(2)})`;
  }

  // ---------- helpers ----------
  const pct = (x) => `${Math.round(x * 100)}%`;
  const nodeAt = (path) => {
    let n = O.tree.top;
    if (!path) return n;
    for (const p of path.split('/')) { const k = n.kids && n.kids.get(p); if (!k) return null; n = k; }
    return n;
  };
  const bfBadge = (bf) => !bf ? '<span class="ow-badge">no data</span>' : `<span class="ow-badge ${bf <= 1 ? 'bad' : bf === 2 ? 'warn' : 'good'}" title="Bus factor: people holding over half the knowledge">BF ${bf >= 3 ? '3+' : bf}</span>`;
  const who = (a) => { const au = O.tree.authors[a]; return au ? `${esc(au.name)}${au.gone ? ' <span class="ow-gone">inactive</span>' : ''}` : 'others'; };
  const avatar = (au) => `<span class="avatar" style="background:${au ? au.color : GF.OTHER}">${esc(au ? GF.initials(au.name) : '…')}</span>`;
  function tipFor(n) {
    const mm = m(n);
    const own = mm.ws.slice(0, 3).map(([a, w]) => `${esc(O.tree.authors[a].name)} ${pct(w / mm.total)}`).join(', ');
    return `<b>${esc(n.path || 'repository')}${n.dir ? '/' : ''}</b><br>${GF.fmtBytes(n.size)}${n.dir ? ` · ${n.files} files` : ''}` +
      (mm.total ? `<br>Knows it: ${own}<br>Bus factor ${mm.bf >= 3 ? '3+' : mm.bf} · hotness ${pct(hotRank(n.hot))}${mm.lost > 0.01 ? ` · ${pct(mm.lost)} with inactive people` : ''}${O.mode === 'person' ? `<br>${esc(O.tree.authors[O.person].name)} knows ${pct(personShare(n))}` : ''}` : '<br>No history in the scanned window');
  }

  // ---------- treemap ----------
  function drawMap() {
    const host = root.querySelector('#own-map');
    if (!host) return;
    let node = O.tree.top;
    for (const name of O.path) node = node.kids.get(name) || node;
    const W = host.clientWidth || 800;
    const sq = GF.squarify;
    const groups = [...node.kids.values()].filter((k) => k.size > 0).sort((a, b) => b.size - a.size).map((k) => ({ value: k.size, node: k }));
    let html = '';
    let cells = 0;
    for (const g of sq(groups, 0, 0, W, MAP_H)) {
      const k = g.item.node;
      const selCls = O.sel === k.path ? ' sel' : '';
      if (!k.dir) {
        html += cell(k, g, selCls);
        continue;
      }
      const head = g.h > 40 && g.w > 50 ? 18 : 0;
      const mm = m(k);
      const hb = head && O.mode === 'bus' && mm.total ? ` <i class="bf bf${Math.min(mm.bf, 3)}">BF ${mm.bf >= 3 ? '3+' : mm.bf}</i>` : '';
      html += `<div class="tm-group ow-group${selCls}" data-dir="${esc(k.name)}" style="left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px" data-tip="${esc(tipFor(k))}<br><i>click to zoom</i>">${head ? `<div class="tm-head">${esc(k.name)}/${hb}</div>` : ''}</div>`;
      const leaves = [];
      (function collect(n) { for (const c of n.kids.values()) { if (c.dir) collect(c); else if (c.size > 0) leaves.push({ value: c.size, node: c }); } })(k);
      leaves.sort((a, b) => b.value - a.value);
      const cap = Math.max(40, Math.min(400, Math.round(3000 * (g.w * g.h) / (W * MAP_H))));
      for (const l of sq(leaves.slice(0, cap), g.x + 2, g.y + head + 2, g.w - 4, g.h - head - 4)) {
        if (l.w < 1 || l.h < 1) continue;
        html += cell(l.item.node, l, O.sel === l.item.node.path ? ' sel' : '');
        if (++cells > 6000) break;
      }
    }
    host.style.height = MAP_H + 'px';
    host.innerHTML = html || '<div class="muted" style="padding:16px">No files</div>';
    root.querySelector('#own-crumbs').innerHTML = ['<button data-crumb="-1">root</button>'].concat(O.path.map((p, i) => `<button data-crumb="${i}">${esc(p)}</button>`)).join('<span>/</span>');
    root.querySelector('#own-legend').innerHTML = legend();
  }
  function cell(n, g, selCls) {
    return `<div class="tm-cell ow-cell${selCls}" data-file="${esc(n.path)}" style="left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px;background:${colorOf(n)}" data-tip="${esc(tipFor(n))}">${g.w > 64 && g.h > 18 ? `<span>${esc(n.name)}</span>` : ''}</div>`;
  }
  function legend() {
    const sw = (c, t) => `<span><i style="background:${c}"></i>${t}</span>`;
    switch (O.mode) {
      case 'hot': return sw(ramp(0.2), 'cool') + sw(ramp(0.55), 'warm') + sw(ramp(0.8), 'hot') + sw(ramp(1), 'hottest') + sw(NODATA, 'no recent history');
      case 'bus': return sw('rgba(255,59,59,.95)', 'BF 1: one person holds over half') + sw('rgba(255,176,32,.75)', 'BF 2') + sw('rgba(0,229,160,.75)', 'BF 3+: shared') + '<span class="muted">stronger red = more dominant owner</span>';
      case 'owner': return O.tree.ranked.slice(0, 8).map((a) => sw(a.color, esc(a.name))).join('') + sw(GF.OTHER, 'others') + '<span class="muted">brighter = more dominant</span>';
      case 'loss': return sw('rgba(0,229,160,.22)', 'held by active people') + sw('rgba(255,59,59,.5)', 'partly with inactive people') + sw('rgba(255,59,59,1)', 'mostly with inactive people');
      case 'person': { const a = O.tree.authors[O.person]; return sw(mix(a.color, 0.3), 'knows a little') + sw(mix(a.color, 1), `${esc(a.name)} knows most of it`); }
    }
    return '';
  }

  // ---------- side lists ----------
  function listRow(n, right, sub) {
    const mm = m(n);
    return `<div class="ow-row" data-goto="${esc(n.path)}" data-tip="${esc(tipFor(n))}"><span class="ow-sw" style="background:${colorOf(n)}"></span><span class="ow-path">${esc(n.path)}${n.dir ? '/' : ''}<small>${sub || (mm.total ? `${who(mm.owner)} ${pct(mm.share)}` : '')}</small></span>${right}</div>`;
  }
  function allNodes(pred, maxDepth = 99) {
    const out = [];
    (function walk(n, d) { for (const k of n.kids.values()) { if (pred(k, d)) out.push(k); if (k.dir && d < maxDepth) walk(k, d + 1); } })(O.tree.top, 1);
    return out;
  }
  function hotspots() {
    const files = allNodes((k) => !k.dir && k.hot > 0).sort((a, b) => b.hot - a.hot).slice(0, 12);
    const max = files.length ? files[0].hot : 1;
    const rows = files.map((f) => listRow(f, `<span class="ow-meter"><b style="width:${Math.max(4, (f.hot / max) * 100)}%"></b></span>${bfBadge(m(f).bf)}`)).join('');
    return card('Hotspots', 'busiest files lately: bugs and conflicts cluster here', rows || '<div class="muted">No recent changes</div>');
  }
  function risks() {
    const minFiles = Math.max(3, Math.round(O.tree.top.files / 400));
    const dirs = allNodes((k, d) => k.dir && k.files >= minFiles && m(k).total > 0, 4)
      .filter((k) => m(k).bf <= 1)
      .sort((a, b) => (m(b).share * Math.log(1 + b.size) * (1 + hotRank(b.hot))) - (m(a).share * Math.log(1 + a.size) * (1 + hotRank(a.hot))));
    // keep the most specific folders: drop a folder when a listed child explains it
    const picked = [];
    for (const d of dirs) { if (picked.some((p) => p.path.startsWith(d.path + '/') || d.path.startsWith(p.path + '/'))) continue; picked.push(d); if (picked.length >= 12) break; }
    const rows = picked.map((d) => listRow(d, `<span class="ow-num">${d.files} files</span>${bfBadge(m(d).bf)}`, `only ${who(m(d).owner)} really knows this (${pct(m(d).share)})`)).join('');
    return card('Bus factor risks', 'folders where one person holds over half the knowledge', rows || '<div class="muted">No single-owner folders. Knowledge is well shared.</div>');
  }
  function experts() {
    const people = O.tree.ranked.slice(0, 10);
    const areas = allNodes((k, d) => k.dir && k.files >= 2 && m(k).total > 0, 3);
    const rows = people.map((a) => {
      const best = areas.map((k) => ({ k, s: (k.w.get(a.i) || 0) / m(k).total })).filter((x) => x.s >= 0.25)
        .sort((x, y) => y.s * Math.log(1 + y.k.size) - x.s * Math.log(1 + x.k.size));
      const shown = [];
      for (const b of best) { if (shown.some((s) => b.k.path.startsWith(s.k.path + '/'))) continue; shown.push(b); if (shown.length >= 3) break; }
      return `<div class="ow-person" data-person="${a.i}">${avatar(a)}<div class="ow-pmain"><div><b>${esc(a.name)}</b>${a.gone ? ' <span class="ow-gone">inactive</span>' : ''} <span class="muted">${pct(a.share)} of all knowledge · last commit ${esc(GF.ago(a.last))}</span></div>
        <div class="ow-areas">${shown.map((s) => `<button class="ow-area" data-goto="${esc(s.k.path)}">${esc(s.k.path)}/ <b>${pct(s.s)}</b></button>`).join('') || '<span class="muted">spread thin, no folder over 25%</span>'}</div></div></div>`;
    }).join('');
    return card('Who knows what', 'top people and the areas they know best (click a name to map their knowledge)', rows || '<div class="muted">No history</div>');
  }
  function card(title, sub, body, cls = '') {
    return `<section class="card ${cls}"><header><h3>${title}</h3>${sub ? `<span class="muted">${sub}</span>` : ''}</header><div class="card-body">${body}</div></section>`;
  }

  function kpis() {
    const t = O.tree.top;
    const mm = m(t);
    const d = O.data;
    const single = allNodes((k) => !k.dir && m(k).total > 0);
    const one = single.filter((k) => m(k).bf <= 1).length;
    const k = (label, value, sub, warn) => `<div class="kpi${warn ? ' warn' : ''}"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div></div>`;
    return `<div class="kpis">${
      k('Repo bus factor', mm.bf >= 10 ? '10+' : mm.bf || '—', mm.bf ? `people who together hold over half the knowledge` : 'no history', mm.bf === 1)}${
      k('Single-owner files', single.length ? pct(one / single.length) : '—', `${one.toLocaleString()} of ${single.length.toLocaleString()} files with history`, single.length && one / single.length > 0.6)}${
      k('Knowledge at risk', pct(mm.lost), `held by people with no commits for a year`, mm.lost > 0.25)}${
      k('Top expert', O.tree.ranked[0] ? `<span class="ow-kname" title="${esc(O.tree.ranked[0].name)}">${esc(O.tree.ranked[0].name)}</span>` : '—', O.tree.ranked[0] ? `${pct(O.tree.ranked[0].share)} of all knowledge` : '')}${
      k('Scanned', d.commits.toLocaleString(), `commits${d.limited ? ` (latest ${d.window.toLocaleString()})` : ''} · ${d.ms < 50 ? 'cached' : (d.ms / 1000).toFixed(1) + 's'}${d.scanned === 'incremental' ? ', incremental' : ''}`)}</div>`;
  }

  // ---------- detail panel ----------
  async function drawDetail() {
    const host = root.querySelector('#own-detail');
    if (!host) return;
    const n = nodeAt(O.sel) || O.tree.top;
    const mm = m(n);
    const seq = ++O.seq;
    const kv = (k, v) => `<div class="ow-kv"><span>${k}</span><b>${v}</b></div>`;
    const bars = (rows, total) => rows.map(([a, w]) => {
      const au = O.tree.authors[a];
      return `<div class="bar-row"><div class="bar-label">${avatar(au)}<span>${au ? esc(au.name) : 'others'}${au && au.gone ? ' <span class="ow-gone">inactive</span>' : ''}</span></div><div class="bar-track"><div class="bar" style="width:${Math.max(1.5, (w / total) * 100)}%;background:${au ? au.color : GF.OTHER}"></div></div><div class="bar-val">${pct(w / total)}</div></div>`;
    }).join('');
    host.innerHTML = `<header><h3>${n.path ? esc(n.path) + (n.dir ? '/' : '') : 'Whole repository'}</h3></header><div class="card-body">
      <div class="ow-badges">${bfBadge(mm.bf)}${mm.total ? `<span class="ow-badge">hotness ${pct(hotRank(n.hot))}</span>` : ''}${mm.lost > 0.01 ? `<span class="ow-badge ${mm.lost > 0.5 ? 'bad' : 'warn'}">${pct(mm.lost)} with inactive people</span>` : ''}</div>
      <div class="ow-kvs">${kv('Size', GF.fmtBytes(n.size))}${n.dir ? kv('Files', n.files.toLocaleString()) : ''}${kv(n.dir ? 'File changes' : 'Commits', n.c.toLocaleString())}${kv('Lines churned', GF.fmtNum(n.ch))}${kv('Last change', n.last ? esc(GF.ago(n.last)) : '—')}</div>
      <h4>Knowledge <span class="muted">from history, recent work counts more</span></h4>
      <div class="bars">${mm.total ? bars(mm.ws.slice(0, 8).concat(n.w.get(-1) ? [[-1, n.w.get(-1)]] : []), mm.total) : '<div class="muted">No commits touch this in the scanned history.</div>'}</div>
      <h4>Lines alive today <span class="muted">git blame</span></h4>
      <div id="ow-blame"><div class="muted"><span class="spin"></span> Running blame…</div></div>
      <h4>Activity <span class="muted">commits per month, last 2 years</span></h4>
      <div id="ow-activity"><div class="muted"><span class="spin"></span></div></div></div>`;
    let det;
    try { det = await GF.api.GET('/api/ownership/detail', { path: n.path }); } catch (e) { if (seq === O.seq) host.querySelector('#ow-blame').innerHTML = `<div class="muted">${esc(e.message)}</div>`; return; }
    if (seq !== O.seq) return;
    const b = det.blame;
    const idx = new Map(O.tree.authors.map((a) => [a.name, a.i]));
    if (!b || !b.lines) host.querySelector('#ow-blame').innerHTML = '<div class="muted">No text lines to blame (binary or empty).</div>';
    else {
      const rows = b.authors.slice(0, 8).map(([name, lines]) => [idx.has(name) ? idx.get(name) : -1, lines, name]);
      const AGES = ['< 1 month', '1–6 months', '6–12 months', '1–2 years', '2+ years'];
      const AGEC = ['#ff3b3b', '#ffb020', '#00e5a0', '#1b9fd8', '#3b4b66'];
      host.querySelector('#ow-blame').innerHTML = `<div class="bars">${rows.map(([a, l, name]) => {
        const au = O.tree.authors[a];
        return `<div class="bar-row"><div class="bar-label">${avatar(au)}<span>${esc(name)}</span></div><div class="bar-track"><div class="bar" style="width:${Math.max(1.5, (l / b.lines) * 100)}%;background:${au ? au.color : GF.OTHER}"></div></div><div class="bar-val">${pct(l / b.lines)}</div></div>`;
      }).join('')}</div>
        <div class="ow-age" title="How old today's lines are">${b.ages.map((v, i) => v ? `<i style="flex:${v};background:${AGEC[i]}" data-tip="<b>${AGES[i]}</b><br>${v.toLocaleString()} lines (${pct(v / b.lines)})"></i>` : '').join('')}</div>
        <div class="ow-agekey">${AGES.map((t, i) => `<span><i style="background:${AGEC[i]}"></i>${t}</span>`).join('')}</div>
        <div class="muted ow-note">${b.lines.toLocaleString()} lines in ${b.files} file${b.files === 1 ? '' : 's'}${b.sampled ? ` (the ${b.files} busiest of ${b.totalFiles.toLocaleString()}, to stay fast)` : ''}.</div>`;
    }
    // activity: monthly commit counts, last 24 months, stacked by the 3 most active people
    const now = new Date();
    const months = Array.from({ length: 24 }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() - 23 + i, 1); return { t: d.getTime() / 1000, label: d.toLocaleString(undefined, { month: 'short', year: '2-digit' }), by: new Map(), n: 0 }; });
    const counts = new Map();
    for (const [t, name] of det.timeline) {
      if (t < months[0].t) continue;
      let i = 23; while (i > 0 && t < months[i].t) i--;
      months[i].n++; months[i].by.set(name, (months[i].by.get(name) || 0) + 1);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    const topP = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([nm]) => nm);
    const colorFor = (nm) => { const a = O.tree.authors[idx.get(nm)]; return a ? a.color : GF.OTHER; };
    const max = Math.max(1, ...months.map((x) => x.n));
    const W = 300, H = 70, bw = W / 24;
    let svg = '';
    months.forEach((mo, i) => {
      let y = H;
      const parts = topP.map((nm) => [nm, mo.by.get(nm) || 0]).concat([['others', mo.n - topP.reduce((s, nm) => s + (mo.by.get(nm) || 0), 0)]]);
      for (const [nm, v] of parts) {
        if (!v) continue;
        const h = (v / max) * (H - 4);
        y -= h;
        svg += `<rect x="${(i * bw + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${nm === 'others' ? GF.OTHER : colorFor(nm)}" data-tip="<b>${esc(mo.label)}</b><br>${mo.n} commit${mo.n === 1 ? '' : 's'}${[...mo.by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([p, c]) => `<br>${esc(p)}: ${c}`).join('')}"></rect>`;
      }
    });
    const recent = det.timeline.filter(([t]) => t > O.data.now - 90 * DAY);
    host.querySelector('#ow-activity').innerHTML = det.timeline.length
      ? `<svg class="ow-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${svg}</svg><div class="ow-agekey">${topP.map((nm) => `<span><i style="background:${colorFor(nm)}"></i>${esc(nm)}</span>`).join('')}</div>
        <div class="muted ow-note">${recent.length ? `${recent.length} commit${recent.length === 1 ? '' : 's'} in the last 90 days.` : 'Nobody has touched this in 90 days.'}</div>`
      : '<div class="muted">No commits.</div>';
  }

  // ---------- render ----------
  function render() {
    const d = O.data;
    $('#own-sub').textContent = d.empty ? 'no commits yet' : `${d.files.length.toLocaleString()} files · ${O.tree.ranked.length} people`;
    if (d.empty) { root.innerHTML = '<div class="empty">No commits yet.</div>'; return; }
    const ms = MODES[O.mode];
    root.innerHTML = kpis() +
      `<div class="ow-main">${card(`Heatmap: ${O.mode === 'person' ? esc(O.tree.authors[O.person].name) : ms.label}`, `area = file size · ${ms.sub}`, '<div class="crumbs" id="own-crumbs"></div><div class="codemap" id="own-map"></div><div class="viz-legend static" id="own-legend"></div>', 'ow-mapcard')}<section class="card ow-detail" id="own-detail"></section></div>` +
      `<div class="cards">${hotspots()}${risks()}${experts()}</div>`;
    drawMap();
    drawDetail();
    syncToolbar();
  }
  function syncToolbar() {
    document.querySelectorAll('#own-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === O.mode));
    const sel = $('#own-person');
    if (O.tree && sel.dataset.head !== O.data.head) {
      sel.dataset.head = O.data.head;
      sel.innerHTML = '<option value="-1">Map one person’s knowledge…</option>' + O.tree.ranked.map((a) => `<option value="${a.i}">${esc(a.name)} (${pct(a.share)})</option>`).join('');
    }
    sel.value = O.mode === 'person' ? String(O.person) : '-1';
  }
  function refreshColours() {
    const head = root.querySelector('.ow-mapcard header h3');
    if (head) head.textContent = `Heatmap: ${O.mode === 'person' ? O.tree.authors[O.person].name : MODES[O.mode].label}`;
    const sub = root.querySelector('.ow-mapcard header .muted');
    if (sub) sub.textContent = `area = file size · ${MODES[O.mode].sub}`;
    root.querySelectorAll('.ow-sw').forEach((s) => { const n = nodeAt(s.closest('[data-goto]').dataset.goto); if (n) s.style.background = colorOf(n); });
    drawMap();
    syncToolbar();
  }

  function goTo(path) {
    const n = nodeAt(path);
    if (!n) return;
    const parts = path.split('/');
    O.path = n.dir ? parts : parts.slice(0, -1);
    O.sel = path;
    drawMap();
    drawDetail();
    root.querySelector('#own-map').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  root.addEventListener('click', (e) => {
    const p = e.target.closest('[data-person]:not([data-goto])');
    const gt = e.target.closest('[data-goto]');
    if (gt) { goTo(gt.dataset.goto); return; }
    if (p) { O.mode = 'person'; O.person = +p.dataset.person; refreshColours(); root.querySelector('#own-map').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    const f = e.target.closest('.ow-cell');
    if (f) { O.sel = f.dataset.file; drawMap(); drawDetail(); return; }
    const g = e.target.closest('.ow-group');
    if (g) { O.path.push(g.dataset.dir); O.sel = O.path.join('/'); drawMap(); drawDetail(); return; }
    const c = e.target.closest('[data-crumb]');
    if (c) { O.path = O.path.slice(0, +c.dataset.crumb + 1); O.sel = O.path.join('/'); drawMap(); drawDetail(); }
  });
  $('#own-mode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b || !O.tree) return;
    O.mode = b.dataset.m;
    refreshColours();
  });
  $('#own-person').addEventListener('change', (e) => {
    const v = +e.target.value;
    if (v >= 0) { O.mode = 'person'; O.person = v; } else if (O.mode === 'person') O.mode = 'hot';
    refreshColours();
  });

  async function load() {
    if (!O.loaded) root.innerHTML = '<div class="empty"><span class="spin"></span>&nbsp; Reading history for ownership…</div>';
    let d;
    try { d = await GF.api.GET('/api/ownership'); } catch (e) { root.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (O.data && O.data.head === d.head && O.loaded) return;
    O.data = d;
    O.tree = build(d);
    if (O.mode === 'person' && !O.tree.authors[O.person]) O.mode = 'hot';
    if (!nodeAt(O.path.join('/'))) O.path = [];
    if (!nodeAt(O.sel)) O.sel = O.path.join('/');
    O.loaded = true;
    if (O.running) render();
  }
  let rt;
  window.addEventListener('resize', () => { if (O.running && O.loaded) { clearTimeout(rt); rt = setTimeout(drawMap, 150); } });

  GF.views.own = {
    show() { O.running = true; if (!O.loaded || O.stale) { O.stale = false; load(); } else if (!root.querySelector('#own-map')) render(); },
    hide() { O.running = false; GF.hideTip(tip); },
    onRepoChange() { if (O.running) load(); else O.stale = true; },
  };
})();
