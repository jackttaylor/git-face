'use strict';
/* Replay: watch the repository grow commit by commit. Folders are nodes in a
   force-directed map, files orbit their folder, and authors fly between the
   files they touch. */
(function () {
  const $ = (s) => document.querySelector(s);
  const canvas = $('#tm-canvas');
  const stage = $('#tm-stage');
  const ctx = canvas.getContext('2d');
  const hist = $('#tm-hist');
  const hctx = hist.getContext('2d');
  const range = $('#tm-range');
  const tip = $('#tm-tip');

  const ACTION = { A: '#34d399', M: '#fbbf24', D: '#fb7185' };
  const T = {
    commits: [],
    idx: -1,              // last applied commit index
    playing: false,
    speed: 1,
    acc: 0,
    files: new Map(),
    dirs: new Map(),
    authors: new Map(),
    beams: [],
    extColor: new Map(),
    extOrder: [],
    cam: { x: 0, y: 0, s: 1 },
    auto: true,
    running: false,
    last: 0,
    drag: null,
    hoverFile: null,
    loaded: false,
    hotUntil: 0,          // physics only runs until this time, then the map freezes
  };

  // ---------- model ----------
  function extOf(p) {
    const base = p.slice(p.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : base.toLowerCase() === 'makefile' || base.toLowerCase() === 'dockerfile' ? base.toLowerCase() : '(none)';
  }

  function computeExtColors() {
    const counts = new Map();
    for (const c of T.commits) for (const [s, p] of c.changes) if (s === 'A') { const e = extOf(p); counts.set(e, (counts.get(e) || 0) + 1); }
    T.extOrder = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e]) => e);
    T.extColor = new Map(T.extOrder.map((e, i) => [e, GF.SERIES_DARK[i]]));
    $('#tm-legend').innerHTML = T.extOrder.map((e) => `<span><i style="background:${T.extColor.get(e)}"></i>.${GF.esc(e)}</span>`).join('') +
      `<span><i style="background:${GF.OTHER}"></i>other</span><span class="lg-sep"></span>` +
      `<span><i class="lg-line" style="background:${ACTION.A}"></i>added</span><span><i class="lg-line" style="background:${ACTION.M}"></i>changed</span><span><i class="lg-line" style="background:${ACTION.D}"></i>deleted</span>`;
  }

  function getDir(path) {
    let d = T.dirs.get(path);
    if (d) return d;
    const slash = path.lastIndexOf('/');
    const parent = path === '' ? null : getDir(slash >= 0 ? path.slice(0, slash) : '');
    let x = 0;
    let y = 0;
    if (parent) {
      // spawn just outside the parent, pointing away from the grandparent
      const gp = parent.parent;
      const base = gp ? Math.atan2(parent.y - gp.y, parent.x - gp.x) : (GF.hash(path) % 628) / 100;
      const a = base + ((GF.hash(path) % 100) / 100 - 0.5) * 1.6;
      x = parent.x + Math.cos(a) * 40;
      y = parent.y + Math.sin(a) * 40;
    }
    d = { path, name: path.slice(slash + 1) || '/', parent, depth: parent ? parent.depth + 1 : 0, x, y, vx: 0, vy: 0, files: [], r: 8, kids: 0, active: false };
    if (parent) parent.kids++;
    T.dirs.set(path, d);
    return d;
  }

  function addFile(path) {
    let f = T.files.get(path);
    if (f && f.alive) return f;
    const slash = path.lastIndexOf('/');
    const dir = getDir(slash >= 0 ? path.slice(0, slash) : '');
    if (!f) {
      const ext = extOf(path);
      f = { path, name: path.slice(slash + 1), dir, ext, color: T.extColor.get(ext) || GF.OTHER, alive: true, touched: 0, action: 'A', x: dir.x, y: dir.y };
      T.files.set(path, f);
    }
    f.alive = true;
    dir.files.push(f);
    return f;
  }
  function removeFile(path) {
    const f = T.files.get(path);
    if (!f || !f.alive) return f;
    f.alive = false;
    const i = f.dir.files.indexOf(f);
    if (i >= 0) f.dir.files.splice(i, 1);
    return f;
  }

  function refreshActive() {
    for (const d of T.dirs.values()) d.active = false;
    for (const d of T.dirs.values()) {
      if (!d.files.length) continue;
      for (let p = d; p && !p.active; p = p.parent) p.active = true;
    }
    const root = T.dirs.get('');
    if (root) root.active = true;
    for (const d of T.dirs.values()) d.r = 10 + Math.sqrt(d.files.length) * 6;
  }

  // Apply one commit. animate=false is used when scrubbing.
  function apply(k, animate) {
    T.hotUntil = performance.now() + 2500;
    const c = T.commits[k];
    const now = performance.now();
    const touched = [];
    for (const [s, p] of c.changes) {
      let f;
      if (s === 'D') f = removeFile(p);
      else f = addFile(p);
      if (f) { f.touched = now; f.action = s === 'D' ? 'D' : s === 'A' ? 'A' : 'M'; touched.push(f); }
    }
    refreshActive();
    if (!animate) return;
    let a = T.authors.get(c.author);
    if (!a) {
      const slot = T.authors.size;
      a = { name: c.author, x: T.cam.x, y: T.cam.y - 200, tx: 0, ty: 0, color: GF.SERIES_LIGHT[GF.hash(c.author) % 8], last: now, slot };
      T.authors.set(c.author, a);
    }
    a.last = now;
    if (touched.length) {
      let sx = 0, sy = 0;
      const pts = touched.slice(0, 40).map((f) => filePos(f));
      for (const [x, y] of pts) { sx += x; sy += y; }
      a.tx = sx / pts.length + 30;
      a.ty = sy / pts.length - 40;
    }
    for (const f of touched.slice(0, 60)) T.beams.push({ a, f, start: now, action: f.action });
    pushFeed(c);
  }

  function jumpTo(k) {
    // rebuild file state from scratch (folder positions are kept)
    for (const f of T.files.values()) f.alive = false;
    for (const d of T.dirs.values()) d.files = [];
    T.beams = [];
    for (let i = 0; i <= k; i++) apply(i, false);
    T.idx = k;
    $('#tm-feed').innerHTML = '';
    for (let i = Math.max(0, k - 5); i <= k; i++) pushFeed(T.commits[i]);
    settle(160);
    T.hotUntil = 0;
    for (const d of T.dirs.values()) { d.vx = 0; d.vy = 0; }
    updateHud();
  }

  function filePos(f) {
    const i = f.dir.files.indexOf(f);
    const n = Math.max(0, i);
    const a = n * 2.39996;
    const r = f.dir === T.dirs.get('') ? 22 + 5.2 * Math.sqrt(n + 1) : 6 + 5.2 * Math.sqrt(n + 1);
    return [f.dir.x + Math.cos(a) * r, f.dir.y + Math.sin(a) * r];
  }

  // ---------- physics ----------
  function step() {
    const act = [];
    for (const d of T.dirs.values()) if (d.active) act.push(d);
    // spatial hash for repulsion
    const cell = 160;
    const grid = new Map();
    for (const d of act) {
      const key = Math.floor(d.x / cell) + ',' + Math.floor(d.y / cell);
      let b = grid.get(key); if (!b) grid.set(key, b = []); b.push(d);
    }
    for (const d of act) {
      const cx = Math.floor(d.x / cell);
      const cy = Math.floor(d.y / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const b = grid.get(gx + ',' + gy);
        if (!b) continue;
        for (const o of b) {
          if (o === d) continue;
          let dx = d.x - o.x;
          let dy = d.y - o.y;
          let dist2 = dx * dx + dy * dy;
          if (dist2 < 0.01) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; dist2 = 0.5; }
          const want = d.r + o.r + 24;
          if (dist2 > want * want * 4) continue;
          const dist = Math.sqrt(dist2);
          const f = Math.min(6, (want * want) / dist2) * 0.6;
          d.vx += (dx / dist) * f;
          d.vy += (dy / dist) * f;
        }
      }
      if (d.parent) {
        const p = d.parent;
        const dx = d.x - p.x;
        const dy = d.y - p.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const rest = p.r + d.r + 30;
        const f = (dist - rest) * 0.04;
        d.vx -= (dx / dist) * f;
        d.vy -= (dy / dist) * f;
        // equal and opposite pull on the parent, so the network can't start rotating
        p.vx += (dx / dist) * f * 0.5;
        p.vy += (dy / dist) * f * 0.5;
      }
    }
    for (const d of act) {
      if (!d.parent) { d.x = 0; d.y = 0; d.vx = d.vy = 0; continue; }
      d.vx *= 0.82; d.vy *= 0.82;
      const sp = Math.hypot(d.vx, d.vy);
      if (sp > 12) { d.vx *= 12 / sp; d.vy *= 12 / sp; }
      d.x += d.vx; d.y += d.vy;
    }
  }
  function settle(n) { for (let i = 0; i < n; i++) step(); }

  // ---------- camera ----------
  function view() { return GF.fitCanvas(canvas); }
  const toScreen = (x, y, v) => [(x - T.cam.x) * T.cam.s + v.w / 2, (y - T.cam.y) * T.cam.s + v.h / 2];
  const toWorld = (sx, sy, v) => [(sx - v.w / 2) / T.cam.s + T.cam.x, (sy - v.h / 2) / T.cam.s + T.cam.y];
  function bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const d of T.dirs.values()) {
      if (!d.active) continue;
      const r = d.r + 30;
      x0 = Math.min(x0, d.x - r); y0 = Math.min(y0, d.y - r); x1 = Math.max(x1, d.x + r); y1 = Math.max(y1, d.y + r);
    }
    if (x0 === Infinity) return [-100, -100, 100, 100];
    return [x0, y0, x1, y1];
  }
  function autoCam(v, k) {
    const [x0, y0, x1, y1] = bounds();
    const s = Math.max(0.05, Math.min(2.2, (v.w - 120) / (x1 - x0), (v.h - 160) / (y1 - y0)));
    T.cam.x += ((x0 + x1) / 2 - T.cam.x) * k;
    T.cam.y += ((y0 + y1) / 2 - T.cam.y) * k;
    T.cam.s += (s - T.cam.s) * k;
  }

  // ---------- render ----------
  function frame(now) {
    if (!T.running) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - (T.last || now)) / 1000);
    T.last = now;

    // advance playback
    if (T.playing && T.commits.length) {
      const base = Math.max(1.5, Math.min(40, T.commits.length / 60));
      T.acc += dt * base * T.speed;
      let n = 0;
      while (T.acc >= 1 && T.idx < T.commits.length - 1 && n < 20) { T.acc -= 1; T.idx++; apply(T.idx, true); n++; }
      if (n) { range.value = T.idx; updateHud(); }
      if (T.idx >= T.commits.length - 1) { setPlaying(false); T.acc = 0; }
    }

    if (now < T.hotUntil) step();
    const v = view();
    if (T.auto) autoCam(v, 0.04);
    const dpr = v.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(stage);
    const bg = css.getPropertyValue('--stage-bg').trim() || '#0b0f17';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, v.w, v.h);
    // HUD grid that pans with the world
    const grid = 80 * T.cam.s;
    if (grid > 10) {
      const ox = ((-T.cam.x * T.cam.s + v.w / 2) % grid + grid) % grid;
      const oy = ((-T.cam.y * T.cam.s + v.h / 2) % grid + grid) % grid;
      ctx.beginPath();
      for (let x = ox; x < v.w; x += grid) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, v.h); }
      for (let y = oy; y < v.h; y += grid) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(v.w, Math.round(y) + 0.5); }
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(0,229,160,.05)'; ctx.stroke();
    }
    // glow, range rings and a radar sweep around the root
    const [rx, ry] = toScreen(0, 0, v);
    const glow = ctx.createRadialGradient(rx, ry, 0, rx, ry, Math.max(v.w, v.h) * 0.6);
    glow.addColorStop(0, 'rgba(0,229,160,.13)');
    glow.addColorStop(0.5, 'rgba(139,92,246,.05)');
    glow.addColorStop(1, 'rgba(0,229,160,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, v.w, v.h);
    const maxR = Math.hypot(v.w, v.h) * 0.6;
    ctx.lineWidth = 1;
    for (let k = 1; k <= 6; k++) {
      const rr = (k * 140) * T.cam.s;
      if (rr > maxR) break;
      ctx.strokeStyle = `rgba(0,229,160,${0.10 - k * 0.012})`;
      ctx.setLineDash(k % 2 ? [] : [4, 6]);
      ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setLineDash([]);
    // folder links
    ctx.lineWidth = 1;
    ctx.shadowColor = '#00e5a0'; ctx.shadowBlur = 6;
    ctx.strokeStyle = 'rgba(0,229,160,.28)';
    ctx.beginPath();
    for (const d of T.dirs.values()) {
      if (!d.active || !d.parent) continue;
      const [ax, ay] = toScreen(d.x, d.y, v);
      const [bx, by] = toScreen(d.parent.x, d.parent.y, v);
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    // folder hubs
    for (const d of T.dirs.values()) {
      if (!d.active) continue;
      const [sx, sy] = toScreen(d.x, d.y, v);
      ctx.strokeStyle = 'rgba(0,229,160,.35)';
      ctx.beginPath();
      for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + (k * Math.PI) / 3; const hr = Math.max(2.5, 4 * T.cam.s); const px = sx + Math.cos(a) * hr, py = sy + Math.sin(a) * hr; if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
      ctx.closePath(); ctx.stroke();
    }

    // files
    const fr = Math.max(1.2, 3.2 * T.cam.s);
    for (const d of T.dirs.values()) {
      if (!d.active) continue;
      d.files.forEach((f, i) => {
        const a = i * 2.39996;
        const r = d === T.dirs.get('') ? 22 + 5.2 * Math.sqrt(i + 1) : 6 + 5.2 * Math.sqrt(i + 1);
        f.x = d.x + Math.cos(a) * r;
        f.y = d.y + Math.sin(a) * r;
        const [sx, sy] = toScreen(f.x, f.y, v);
        if (sx < -10 || sy < -10 || sx > v.w + 10 || sy > v.h + 10) return;
        const age = (now - f.touched) / 1000;
        if (age < 1.6) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = ACTION[f.action];
          ctx.shadowColor = ACTION[f.action]; ctx.shadowBlur = 16;
          ctx.globalAlpha = 1 - age / 1.6;
          ctx.beginPath(); ctx.arc(sx, sy, fr * (1.5 + age * 3), 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 1; ctx.shadowBlur = 0;
          ctx.globalCompositeOperation = 'source-over';
        }
        ctx.fillStyle = f.color;
        ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.arc(sx, sy, f === T.hoverFile ? fr * 2 : fr, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      });
    }

    // deleted files fade out where they were
    for (const b of T.beams) {
      if (b.action !== 'D') continue;
      const age = (now - b.start) / 1000;
      if (age > 1.6) continue;
      const [sx, sy] = toScreen(b.f.x, b.f.y, v);
      ctx.strokeStyle = ACTION.D; ctx.globalAlpha = 1 - age / 1.6; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sx, sy, fr * (1 + age * 4), 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // folder labels (bigger folders first)
    ctx.font = `700 9.5px ${GF.DISPLAY}`;
    ctx.textAlign = 'center';
    const showLabels = [...T.dirs.values()].filter((d) => d.active && d.parent && (d.files.length > 2 || d.depth <= 1)).sort((a, b) => b.files.length - a.files.length).slice(0, 40);
    for (const d of showLabels) {
      const [sx, sy] = toScreen(d.x, d.y, v);
      const label = d.name.toUpperCase();
      const w = ctx.measureText(label).width + 12;
      const ly = sy - d.r * T.cam.s - 19;
      ctx.fillStyle = 'rgba(3,8,18,.78)';
      ctx.fillRect(sx - w / 2, ly, w, 15);
      ctx.fillStyle = 'rgba(0,229,160,.8)';
      ctx.fillRect(sx - w / 2, ly, 2, 15);
      ctx.fillStyle = '#c8ffe6';
      ctx.fillText(label, sx + 1, ly + 11);
    }

    // authors and their beams
    T.beams = T.beams.filter((b) => now - b.start < 1600);
    ctx.lineWidth = 1.2;
    for (const b of T.beams) {
      if (b.action === 'D' && !b.a) continue;
      const age = (now - b.start) / 1600;
      const [ax, ay] = toScreen(b.a.x, b.a.y, v);
      const [fx, fy] = toScreen(b.f.x, b.f.y, v);
      ctx.strokeStyle = ACTION[b.action];
      ctx.shadowColor = ACTION[b.action]; ctx.shadowBlur = 8;
      ctx.globalAlpha = (1 - age) * 0.8;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(fx, fy); ctx.stroke();
      // a pulse travelling down the beam
      const tt = Math.min(1, age * 2.2);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(ax + (fx - ax) * tt, ay + (fy - ay) * tt, 1.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    for (const a of T.authors.values()) {
      const idle = (now - a.last) / 1000;
      if (idle > 6) continue;
      a.x += (a.tx - a.x) * 0.06;
      a.y += (a.ty - a.y) * 0.06;
      const [sx, sy] = toScreen(a.x, a.y, v);
      const alpha = idle < 4 ? 1 : 1 - (idle - 4) / 2;
      ctx.globalAlpha = alpha;
      // targeting reticle around each author
      ctx.strokeStyle = a.color; ctx.lineWidth = 1.5;
      ctx.shadowColor = a.color; ctx.shadowBlur = 14;
      for (let k = 0; k < 4; k++) { ctx.beginPath(); ctx.arc(sx, sy, 19, Math.PI / 4 + k * Math.PI / 2 - 0.45, Math.PI / 4 + k * Math.PI / 2 + 0.45); ctx.stroke(); }
      ctx.fillStyle = a.color;
      ctx.beginPath(); ctx.arc(sx, sy, 13, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 2; ctx.strokeStyle = bg; ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = `700 9px ${GF.DISPLAY}`;
      ctx.fillText(GF.initials(a.name), sx, sy + 3.5);
      ctx.font = `700 13px ${GF.FONT}`;
      ctx.fillStyle = '#e8fff4';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
      ctx.fillText(a.name, sx, sy + 34);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
  }

  // ---------- HUD, feed, scrubber ----------
  function updateHud() {
    const c = T.commits[T.idx];
    const dirs = [...T.dirs.values()].filter((d) => d.active).length;
    let files = 0;
    for (const d of T.dirs.values()) files += d.files.length;
    $('#tm-date').textContent = c ? new Date(c.time * 1000).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : 'Before the first commit';
    const authors = new Set();
    for (let i = 0; i <= T.idx; i++) authors.add(T.commits[i].author);
    $('#tm-counts').innerHTML = `<span><b>${(T.idx + 1).toLocaleString()}</b> / ${T.commits.length.toLocaleString()} commits</span><span><b>${files.toLocaleString()}</b> files</span><span><b>${dirs.toLocaleString()}</b> folders</span><span><b>${authors.size}</b> authors</span>`;
    drawHist();
  }

  function pushFeed(c) {
    const feed = $('#tm-feed');
    const li = document.createElement('li');
    li.innerHTML = `<span class="avatar" style="background:${GF.SERIES_LIGHT[GF.hash(c.author) % 8]}">${GF.esc(GF.initials(c.author))}</span><span class="feed-text"><b>${GF.esc(c.author)}</b> ${GF.esc(c.subject)}</span><span class="feed-n">${c.changes.length} file${c.changes.length === 1 ? '' : 's'}</span>`;
    li.title = c.subject;
    li.onclick = () => GF.openCommit(c.sha);
    feed.appendChild(li);
    while (feed.children.length > 6) feed.removeChild(feed.firstChild);
  }

  let histCache = null;
  function drawHist() {
    const v = GF.fitCanvas(hist);
    hctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    hctx.clearRect(0, 0, v.w, v.h);
    const N = T.commits.length;
    if (!N) return;
    const buckets = Math.max(1, Math.min(N, Math.floor(v.w / 4)));
    if (!histCache || histCache.n !== N || histCache.b !== buckets) {
      const vals = new Array(buckets).fill(0);
      T.commits.forEach((c, i) => { vals[Math.min(buckets - 1, Math.floor((i / N) * buckets))] += c.changes.length; });
      const years = [];
      let lastY = null;
      T.commits.forEach((c, i) => { const y = new Date(c.time * 1000).getFullYear(); if (y !== lastY) { years.push([i, y]); lastY = y; } });
      histCache = { n: N, b: buckets, vals, max: Math.max(1, ...vals.map((x) => Math.sqrt(x))), years };
    }
    const bw = v.w / buckets;
    const cur = T.idx / Math.max(1, N - 1);
    histCache.vals.forEach((val, i) => {
      const h = (Math.sqrt(val) / histCache.max) * (v.h - 16);
      hctx.fillStyle = (i + 0.5) / buckets <= cur ? '#00e5a0' : 'rgba(80,120,170,.35)';
      hctx.fillRect(i * bw + 0.5, v.h - h, Math.max(1, bw - 1.5), h);
    });
    hctx.font = `600 10px ${GF.MONO}`;
    hctx.fillStyle = 'rgba(165,243,252,.75)';
    hctx.textAlign = 'left';
    let lastX = -100;
    for (const [i, y] of histCache.years) {
      const x = (i / N) * v.w;
      if (x - lastX < 34) continue;
      lastX = x;
      hctx.fillRect(x, 0, 1, 12);
      hctx.fillText(String(y), x + 3, 10);
    }
  }

  function setPlaying(p) {
    T.playing = p;
    $('#tm-play').textContent = p ? '❚❚ Pause' : T.idx >= T.commits.length - 1 ? '↺ Replay' : '▶ Play';
  }

  $('#tm-play').onclick = () => {
    if (!T.commits.length) return;
    if (!T.playing && T.idx >= T.commits.length - 1) { resetWorld(); T.idx = -1; range.value = 0; }
    setPlaying(!T.playing);
    T.last = performance.now();
  };
  document.querySelectorAll('#tm-speed button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#tm-speed button').forEach((x) => x.classList.toggle('on', x === b));
    T.speed = +b.dataset.s;
  }));
  range.addEventListener('input', () => {
    setPlaying(false);
    jumpTo(+range.value);
    setPlaying(false);
  });
  $('#tm-fit').onclick = () => { T.auto = true; };

  function resetWorld() {
    T.files = new Map(); T.dirs = new Map(); T.authors = new Map(); T.beams = [];
    getDir('');
    $('#tm-feed').innerHTML = '';
  }

  // ---------- pointer ----------
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); T.drag = { x: e.offsetX, y: e.offsetY }; });
  canvas.addEventListener('pointermove', (e) => {
    const v = view();
    if (T.drag) {
      T.auto = false;
      T.cam.x -= (e.offsetX - T.drag.x) / T.cam.s;
      T.cam.y -= (e.offsetY - T.drag.y) / T.cam.s;
      T.drag = { x: e.offsetX, y: e.offsetY };
      GF.hideTip(tip);
      return;
    }
    const [wx, wy] = toWorld(e.offsetX, e.offsetY, v);
    let best = null;
    let bd = (8 / T.cam.s) ** 2;
    for (const d of T.dirs.values()) {
      if (!d.active || Math.abs(d.x - wx) > d.r + 60 || Math.abs(d.y - wy) > d.r + 60) continue;
      for (const f of d.files) { const dd = (f.x - wx) ** 2 + (f.y - wy) ** 2; if (dd < bd) { bd = dd; best = f; } }
    }
    T.hoverFile = best;
    if (best) GF.showTip(tip, `<div class="tip-title">${GF.esc(best.name)}</div><div class="tip-meta">${GF.esc(best.path)}</div>`, e.offsetX, e.offsetY, stage.getBoundingClientRect());
    else GF.hideTip(tip);
  });
  canvas.addEventListener('pointerup', () => { T.drag = null; });
  canvas.addEventListener('pointerleave', () => { T.hoverFile = null; GF.hideTip(tip); });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    T.auto = false;
    const v = view();
    const [wx, wy] = toWorld(e.offsetX, e.offsetY, v);
    T.cam.s = Math.max(0.03, Math.min(6, T.cam.s * Math.exp(-e.deltaY * 0.0015)));
    T.cam.x = wx - (e.offsetX - v.w / 2) / T.cam.s;
    T.cam.y = wy - (e.offsetY - v.h / 2) / T.cam.s;
  }, { passive: false });

  // ---------- loading & live ----------
  async function load() {
    $('#tm-sub').textContent = 'Loading history…';
    let data;
    try { data = await GF.api.GET('/api/timeline'); } catch (e) { $('#tm-sub').textContent = e.message; return; }
    T.commits = data.commits;
    histCache = null;
    range.max = Math.max(0, T.commits.length - 1);
    computeExtColors();
    resetWorld();
    $('#tm-sub').textContent = T.commits.length ? `${T.commits.length.toLocaleString()} commits on this branch${data.truncated ? ' (most recent)' : ''}` : 'No commits yet';
    T.loaded = true;
    // Open on the present: every commit applied, nothing animating.
    // Pressing Replay rewinds to the first commit and plays from there.
    T.idx = -1;
    if (T.commits.length) {
      jumpTo(T.commits.length - 1);
      settle(250);
      T.hotUntil = 0;
      for (const d of T.dirs.values()) { d.vx = 0; d.vy = 0; }
      T.auto = true;
      autoCam(view(), 1);
      range.value = T.idx;
    }
    setPlaying(false);
    updateHud();
  }

  async function onRepoChange() {
    if (!T.loaded) return;
    let data;
    try { data = await GF.api.GET('/api/timeline'); } catch { return; }
    const lastSha = T.commits.length ? T.commits[T.commits.length - 1].sha : null;
    const at = data.commits.findIndex((c) => c.sha === lastSha);
    if (lastSha && at === -1) { T.loaded = false; if (T.running) load(); return; } // history rewritten or branch switched
    const fresh = data.commits.slice(at + 1);
    if (!fresh.length) return;
    const wasAtEnd = T.idx >= T.commits.length - 1;
    T.commits.push(...fresh);
    histCache = null;
    range.max = T.commits.length - 1;
    $('#tm-sub').textContent = `${T.commits.length.toLocaleString()} commits on this branch · ${fresh.length} new`;
    if (wasAtEnd) setPlaying(true); // play the new commits in
    updateHud();
  }

  // Uncommitted edits light up live when you are at the present.
  function onFilesChanged(paths) {
    if (!T.running || T.idx < T.commits.length - 1) return;
    const now = performance.now();
    let a = T.authors.get('You (uncommitted)');
    if (!a) { a = { name: 'You (uncommitted)', x: T.cam.x, y: T.cam.y, tx: 0, ty: 0, color: '#f0f3f6', last: now }; T.authors.set(a.name, a); }
    a.last = now;
    let n = 0;
    for (const p of paths) {
      const f = T.files.get(p);
      if (!f || !f.alive) continue;
      f.touched = now; f.action = 'M';
      T.beams.push({ a, f, start: now, action: 'M' });
      a.tx = f.x + 30; a.ty = f.y - 40;
      n++;
    }
    if (!n) a.last = 0;
  }

  GF._replay = T; // for debugging from the console
  GF.views.time = {
    show() {
      T.running = true;
      T.last = performance.now();
      if (!T.loaded) load();
      requestAnimationFrame(frame);
      drawHist();
    },
    hide() { T.running = false; GF.hideTip(tip); },
    onRepoChange,
    onFilesChanged,
  };
  window.addEventListener('resize', () => { if (T.running) drawHist(); });
})();
