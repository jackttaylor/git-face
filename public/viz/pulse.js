'use strict';
/* Pulse: activity heatmap, commit rhythm, contributors, hot files and a code map. */
(function () {
  const $ = (s) => document.querySelector(s);
  const root = $('#pulse');
  const tip = $('#chart-tip');
  const esc = (s) => GF.esc(s);
  const SEQ_LIGHT = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];
  const SEQ_DARK = ['#06322a', '#0a5c45', '#0d8f68', '#00e5a0', '#a8ffd9'];
  const seq = () => (GF.isDark() ? SEQ_DARK : SEQ_LIGHT);
  const accent = () => '#00e5a0';
  const P = { stats: null, tree: null, treePath: [], loaded: false, running: false };

  // Hover tooltips: any element with data-tip shows it.
  root.addEventListener('pointermove', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t) { GF.hideTip(tip); return; }
    GF.showTip(tip, t.dataset.tip, e.clientX, e.clientY);
  });
  root.addEventListener('pointerleave', () => GF.hideTip(tip));

  const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function card(title, sub, body, cls = '') {
    return `<section class="card ${cls}"><header><h3>${title}</h3>${sub ? `<span class="muted">${sub}</span>` : ''}</header><div class="card-body">${body}</div></section>`;
  }

  // ---------- KPI tiles ----------
  function kpis(st, tree) {
    const n = st.commits.length;
    let ins = 0, del = 0;
    for (const c of st.commits) { ins += c[2]; del += c[3]; }
    const first = n ? Math.min(...st.commits.map((c) => c[0])) : null;
    const ageDays = first ? Math.max(1, Math.round((Date.now() / 1000 - first) / 86400)) : 0;
    const age = ageDays > 730 ? `${(ageDays / 365).toFixed(1)} yrs` : ageDays > 60 ? `${Math.round(ageDays / 30)} mo` : `${ageDays} d`;
    const bytes = tree.files.reduce((a, f) => a + f[1], 0);
    const last30 = st.commits.filter((c) => c[0] > Date.now() / 1000 - 30 * 86400).length;
    const tiles = [
      ['Commits', GF.fmtNum(n), `${last30} in the last 30 days`],
      ['Contributors', st.authors.length, 'distinct author names'],
      ['Files', GF.fmtNum(tree.files.length), GF.fmtBytes(bytes) + ' in HEAD'],
      ['Lines added', '+' + GF.fmtNum(ins), `−${GF.fmtNum(del)} removed`],
      ['Project age', age, first ? `since ${new Date(first * 1000).toLocaleDateString()}` : '—'],
    ];
    return `<div class="kpis">${tiles.map(([l, v, s]) => `<div class="kpi"><div class="kpi-label">${l}</div><div class="kpi-value">${v}</div><div class="kpi-sub">${esc(s)}</div></div>`).join('')}</div>`;
  }

  // ---------- calendar heatmap (last 53 weeks) ----------
  function calendar(st) {
    const counts = new Map();
    for (const [t] of st.commits) { const k = dayKey(new Date(t * 1000)); counts.set(k, (counts.get(k) || 0) + 1); }
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const start = new Date(today); start.setDate(start.getDate() - 52 * 7 - today.getDay());
    const cells = [];
    let max = 0;
    for (let d = new Date(start), i = 0; d <= today; d.setDate(d.getDate() + 1), i++) {
      const c = counts.get(dayKey(d)) || 0;
      max = Math.max(max, c);
      cells.push([new Date(d), c, Math.floor(i / 7), d.getDay()]);
    }
    const S = 12, G = 3, L = 28, Tp = 18;
    const weeks = cells[cells.length - 1][2] + 1;
    const W = L + weeks * (S + G);
    const H = Tp + 7 * (S + G);
    const ramp = seq();
    const level = (c) => (c === 0 ? -1 : Math.min(4, Math.floor((c / Math.max(1, max)) * 4.999)));
    let total = 0;
    const rects = cells.map(([d, c, w, dow]) => {
      total += c;
      const lv = level(c);
      return `<rect x="${L + w * (S + G)}" y="${Tp + dow * (S + G)}" width="${S}" height="${S}" rx="2.5" fill="${lv < 0 ? 'var(--bg-3)' : ramp[lv]}" data-tip="<b>${c} commit${c === 1 ? '' : 's'}</b><br>${esc(d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}"/>`;
    }).join('');
    const months = [];
    let lastM = -1;
    for (const [d, , w, dow] of cells) if (dow === 0 && d.getMonth() !== lastM) { lastM = d.getMonth(); months.push(`<text x="${L + w * (S + G)}" y="11">${d.toLocaleDateString(undefined, { month: 'short' })}</text>`); }
    const dl = [1, 3, 5].map((i) => `<text x="0" y="${Tp + i * (S + G) + 10}">${DAYS[i]}</text>`).join('');
    const legend = `<div class="heat-legend">Less ${['var(--bg-3)', ...ramp].map((c) => `<i style="background:${c}"></i>`).join('')} More</div>`;
    return card('Activity', `${total.toLocaleString()} commits in the last year`, `<div class="hscroll"><svg class="chart heat" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${months.join('')}${dl}${rects}</svg></div>${legend}`, 'wide');
  }

  // ---------- commits over time ----------
  function timeline(st) {
    if (!st.commits.length) return card('Commits over time', '', '<div class="muted">No commits yet</div>', 'wide');
    const times = st.commits.map((c) => c[0]);
    const t0 = Math.min(...times), t1 = Math.max(...times);
    const spanDays = (t1 - t0) / 86400;
    const unit = spanDays > 900 ? 'month' : spanDays > 60 ? 'week' : 'day';
    const keyOf = (t) => {
      const d = new Date(t * 1000);
      if (unit === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
      if (unit === 'week') { d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - d.getDay()); return d.getTime(); }
      d.setHours(0, 0, 0, 0); return d.getTime();
    };
    const buckets = new Map();
    const first = keyOf(t0), last = keyOf(t1);
    for (let k = first; k <= last;) {
      buckets.set(k, 0);
      const d = new Date(k);
      if (unit === 'month') d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + (unit === 'week' ? 7 : 1));
      k = keyOf(d.getTime() / 1000);
    }
    for (const t of times) { const k = keyOf(t); buckets.set(k, (buckets.get(k) || 0) + 1); }
    const entries = [...buckets.entries()];
    const max = Math.max(1, ...entries.map((e) => e[1]));
    const W = 900, H = 200, L = 36, B = 22, Tp = 10;
    const bw = (W - L) / entries.length;
    const yTicks = niceTicks(max, 4);
    const ymax = yTicks[yTicks.length - 1];
    const y = (v) => Tp + (H - Tp - B) * (1 - v / ymax);
    const grid = yTicks.map((v) => `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
    const fmt = (k) => new Date(k).toLocaleDateString(undefined, unit === 'month' ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short', year: 'numeric' });
    const bars = entries.map(([k, v], i) => {
      const x = L + i * bw;
      const h = Math.max(v ? 2 : 0, y(0) - y(v));
      return `<g data-tip="<b>${v} commit${v === 1 ? '' : 's'}</b><br>${unit === 'week' ? 'Week of ' : ''}${esc(fmt(k))}"><rect class="hit" x="${x}" y="${Tp}" width="${bw}" height="${H - Tp - B}"/>${v ? `<rect x="${x + Math.min(1, bw * 0.15)}" y="${y(0) - h}" width="${Math.max(1, bw - Math.min(2, bw * 0.3))}" height="${h}" rx="${Math.min(3, bw / 3)}" fill="${accent()}"/>` : ''}</g>`;
    }).join('');
    const labels = [];
    const every = Math.max(1, Math.ceil(entries.length / 8));
    entries.forEach(([k], i) => { if (i % every === 0) labels.push(`<text x="${L + i * bw}" y="${H - 6}">${esc(new Date(k).toLocaleDateString(undefined, unit === 'day' ? { day: 'numeric', month: 'short' } : { month: 'short', year: '2-digit' }))}</text>`); });
    return card('Commits over time', `per ${unit}`, `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px">${grid}${bars}<line x1="${L}" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="axis"/>${labels.join('')}</svg>`, 'wide');
  }

  function niceTicks(max, n) {
    const raw = max / n;
    const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
    const out = [];
    for (let v = 0; v <= max + step * 0.999; v += step) out.push(Math.round(v));
    if (out.length < 2) out.push(step);
    return out;
  }

  // ---------- punchcard: weekday x hour ----------
  function punchcard(st) {
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const [t] of st.commits) { const d = new Date(t * 1000); grid[d.getDay()][d.getHours()]++; }
    const max = Math.max(1, ...grid.flat());
    const C = 22, L = 34, Tp = 6, B = 18;
    const W = L + 24 * C, H = Tp + 7 * C + B;
    const order = [1, 2, 3, 4, 5, 6, 0];
    let dots = '';
    order.forEach((dow, r) => {
      dots += `<text x="0" y="${Tp + r * C + C / 2 + 4}">${DAYS[dow]}</text><line x1="${L}" x2="${W}" y1="${Tp + r * C + C / 2}" y2="${Tp + r * C + C / 2}" class="grid"/>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[dow][h];
        const rad = v ? 2 + Math.sqrt(v / max) * (C / 2 - 2) : 0;
        dots += `<g data-tip="<b>${v} commit${v === 1 ? '' : 's'}</b><br>${DAYS[dow]} ${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59"><rect class="hit" x="${L + h * C}" y="${Tp + r * C}" width="${C}" height="${C}"/>${v ? `<circle cx="${L + h * C + C / 2}" cy="${Tp + r * C + C / 2}" r="${rad.toFixed(1)}" fill="${accent()}"/>` : ''}</g>`;
      }
    });
    for (let h = 0; h < 24; h += 3) dots += `<text x="${L + h * C + C / 2}" y="${H - 4}" text-anchor="middle">${h === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : (h - 12) + 'p'}</text>`;
    return card('When work happens', 'local time', `<div class="hscroll"><svg class="chart fixed" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${dots}</svg></div>`);
  }

  // ---------- horizontal bar list ----------
  function barList(title, sub, rows, fmtTip) {
    if (!rows.length) return card(title, sub, '<div class="muted">Nothing yet</div>');
    const max = Math.max(...rows.map((r) => r.value));
    const body = rows.map((r, i) => `<div class="bar-row" data-tip="${fmtTip(r)}"><div class="bar-label" title="${esc(r.label)}">${r.icon || ''}<span>${esc(r.label)}</span></div><div class="bar-track"><div class="bar" style="width:${Math.max(1.5, (r.value / max) * 100)}%;background:${accent()}"></div></div><div class="bar-val">${GF.fmtNum(r.value)}</div></div>`).join('');
    return card(title, sub, `<div class="bars">${body}</div>`);
  }

  function contributors(st) {
    const agg = st.authors.map((name) => ({ label: name, value: 0, ins: 0, del: 0, last: 0 }));
    for (const [t, a, ins, del] of st.commits) { const r = agg[a]; r.value++; r.ins += ins; r.del += del; r.last = Math.max(r.last, t); }
    const rows = agg.sort((a, b) => b.value - a.value).slice(0, 10).map((r) => Object.assign(r, { icon: `<span class="avatar" style="background:${GF.SERIES_DARK[GF.hash(r.label) % 8]}">${esc(GF.initials(r.label))}</span>` }));
    return barList('Top contributors', 'by commits', rows, (r) => `<b>${esc(r.label)}</b><br>${r.value} commits · +${GF.fmtNum(r.ins)} / −${GF.fmtNum(r.del)} lines<br>last commit ${esc(GF.ago(r.last))}`);
  }

  function hotFiles(st) {
    const rows = st.hot.map(([p, n]) => ({ label: p, value: n }));
    return barList('Hot files', 'most often changed', rows, (r) => `<b>${esc(r.label)}</b><br>changed in ${r.value} commits`);
  }

  // ---------- code map (squarified treemap of HEAD by file size) ----------
  function buildTree(files) {
    const rootNode = { name: '', path: '', size: 0, kids: new Map(), ext: null };
    for (const [p, size] of files) {
      const parts = p.split('/');
      let n = rootNode;
      n.size += size;
      parts.forEach((part, i) => {
        let k = n.kids.get(part);
        if (!k) { k = { name: part, path: parts.slice(0, i + 1).join('/'), size: 0, kids: new Map(), ext: i === parts.length - 1 ? extOf(part) : null }; n.kids.set(part, k); }
        k.size += size;
        n = k;
      });
    }
    return rootNode;
  }
  function extOf(name) { const d = name.lastIndexOf('.'); return d > 0 ? name.slice(d + 1).toLowerCase() : '(none)'; }

  function squarify(items, x, y, w, h) {
    // items: [{value, ...}] sorted desc; returns [{item, x, y, w, h}]
    const out = [];
    const total = items.reduce((a, b) => a + b.value, 0);
    if (!total || w <= 0 || h <= 0) return out;
    const scale = (w * h) / total;
    let rest = items.map((it) => ({ it, a: it.value * scale })).filter((r) => r.a > 0);
    while (rest.length) {
      const short = Math.min(w, h);
      let row = [];
      let best = Infinity;
      for (let i = 0; i < rest.length; i++) {
        const cand = row.concat(rest[i]);
        const s = cand.reduce((a, b) => a + b.a, 0);
        const worst = Math.max(...cand.map((r) => Math.max((short * short * r.a) / (s * s), (s * s) / (short * short * r.a))));
        if (worst > best) break;
        best = worst;
        row = cand;
      }
      const s = row.reduce((a, b) => a + b.a, 0);
      const thick = s / short;
      let off = 0;
      for (const r of row) {
        const len = r.a / thick;
        if (w >= h) out.push({ item: r.it, x, y: y + off, w: thick, h: len });
        else out.push({ item: r.it, x: x + off, y, w: len, h: thick });
        off += len;
      }
      if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
      rest = rest.slice(row.length);
    }
    return out;
  }

  function codeMap() {
    const host = root.querySelector('#codemap');
    if (!host || !P.tree) return;
    let node = P.treeRoot;
    for (const name of P.treePath) node = node.kids.get(name) || node;
    // extension colors by total bytes, fixed order, top 8 + Other
    const extSize = new Map();
    for (const [p, s] of P.tree.files) { const e = extOf(p.split('/').pop()); extSize.set(e, (extSize.get(e) || 0) + s); }
    const topExt = [...extSize.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e]) => e);
    const series = GF.series();
    const colorOf = (e) => { const i = topExt.indexOf(e); return i >= 0 ? series[i] : GF.OTHER; };

    const W = host.clientWidth || 800;
    const H = 420;
    const groups = [...node.kids.values()].sort((a, b) => b.size - a.size).map((k) => ({ value: k.size, node: k }));
    let html = '';
    for (const g of squarify(groups, 0, 0, W, H)) {
      const k = g.item.node;
      const isDir = k.kids.size > 0;
      if (!isDir) {
        html += `<div class="tm-cell" style="left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px;--c:${colorOf(k.ext)}" data-tip="<b>${esc(k.path)}</b><br>${GF.fmtBytes(k.size)}">${g.w > 60 && g.h > 18 ? `<span>${esc(k.name)}</span>` : ''}</div>`;
        continue;
      }
      // folder: header + its files flattened inside
      const head = g.h > 40 && g.w > 50 ? 18 : 0;
      html += `<div class="tm-group" data-dir="${esc(k.name)}" style="left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px" data-tip="<b>${esc(k.path)}/</b><br>${GF.fmtBytes(k.size)} · click to zoom">${head ? `<div class="tm-head">${esc(k.name)}/</div>` : ''}</div>`;
      const leaves = [];
      (function collect(n) { for (const c of n.kids.values()) { if (c.kids.size) collect(c); else leaves.push({ value: c.size, node: c }); } })(k);
      leaves.sort((a, b) => b.value - a.value);
      const capped = leaves.slice(0, 400);
      for (const l of squarify(capped, g.x + 2, g.y + head + 2, g.w - 4, g.h - head - 4)) {
        const f = l.item.node;
        if (l.w < 1 || l.h < 1) continue;
        html += `<div class="tm-cell" style="left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h}px;--c:${colorOf(f.ext)}" data-tip="<b>${esc(f.path)}</b><br>${GF.fmtBytes(f.size)}">${l.w > 70 && l.h > 18 ? `<span>${esc(f.name)}</span>` : ''}</div>`;
      }
    }
    host.style.height = H + 'px';
    host.innerHTML = html || '<div class="muted" style="padding:16px">No files</div>';
    const crumbs = ['<button data-crumb="-1">root</button>'].concat(P.treePath.map((p, i) => `<button data-crumb="${i}">${esc(p)}</button>`)).join('<span>/</span>');
    root.querySelector('#codemap-crumbs').innerHTML = crumbs;
    root.querySelector('#codemap-legend').innerHTML = topExt.map((e, i) => `<span><i style="background:${series[i]}"></i>.${esc(e)}</span>`).join('') + `<span><i style="background:${GF.OTHER}"></i>other</span>`;
  }

  root.addEventListener('click', (e) => {
    const g = e.target.closest('.tm-group');
    if (g) { P.treePath.push(g.dataset.dir); codeMap(); return; }
    const c = e.target.closest('[data-crumb]');
    if (c) { P.treePath = P.treePath.slice(0, +c.dataset.crumb + 1); codeMap(); }
  });

  // ---------- render ----------
  async function load(force) {
    root.innerHTML = '<div class="empty"><span class="spin"></span></div>';
    try {
      const [st, tree] = await Promise.all([GF.getStats(force), GF.api.GET('/api/tree')]);
      P.stats = st; P.tree = tree; P.treeRoot = buildTree(tree.files);
    } catch (e) { root.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    P.loaded = true;
    render();
  }
  function render() {
    const st = P.stats;
    $('#pulse-sub').textContent = `${st.commits.length.toLocaleString()} commits on ${GF.state.status && GF.state.status.branch ? GF.state.status.branch : 'HEAD'}`;
    root.innerHTML = kpis(st, P.tree) +
      `<div class="cards">${calendar(st)}${timeline(st)}${punchcard(st)}${contributors(st)}${hotFiles(st)}` +
      card('Code map', 'files in HEAD sized by bytes', `<div class="crumbs" id="codemap-crumbs"></div><div class="codemap" id="codemap"></div><div class="viz-legend static" id="codemap-legend"></div>`, 'wide') +
      `</div>`;
    codeMap();
  }
  let rt;
  window.addEventListener('resize', () => { if (P.running && P.loaded) { clearTimeout(rt); rt = setTimeout(codeMap, 150); } });

  GF.squarify = squarify;
  GF.views.pulse = {
    show() { P.running = true; if (!P.loaded || P.stale) { P.stale = false; load(true); } },
    hide() { P.running = false; GF.hideTip(tip); },
    onRepoChange() { if (P.running) load(true); else P.stale = true; },
  };
})();
