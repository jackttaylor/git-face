'use strict';
/* Branch map: a live, pannable metro-style map of every branch and commit. */
(function () {
  const DX = 30;   // world units between commits (time flows left -> right)
  const DY = 34;   // world units between lanes
  const $ = (s) => document.querySelector(s);
  const canvas = $('#map-canvas');
  const mini = $('#map-mini');
  const stage = $('#map-stage');
  const tip = $('#map-tip');
  const ctx = canvas.getContext('2d');
  const mctx = mini.getContext('2d');

  const M = {
    limit: 1500,
    data: null,          // { commits, head }
    nodes: [],           // { c, x, y, col, merge, born, refs }
    edges: [],           // { pts: [[x,y]...], col, len }
    bySha: new Map(),
    maxCols: 1,
    cam: { x: 0, y: 0, s: 1 },
    target: null,        // camera tween target
    vel: { x: 0, y: 0 },
    drag: null,
    hover: null,
    running: false,
    t0: performance.now(),
    revealStart: 0,
    userMovedAt: 0,
    known: new Set(),
    loading: false,
  };

  // ---------- data ----------
  async function load(keepCamera) {
    if (M.loading) return;
    M.loading = true;
    let data;
    try { data = await GF.api.GET('/api/graph', { limit: M.limit }); }
    catch (e) { $('#map-sub').textContent = e.message; M.loading = false; return; }
    M.loading = false;
    const first = !M.data;
    const fresh = [];
    for (const c of data.commits) if (!M.known.has(c.sha)) fresh.push(c.sha);
    M.data = data;
    build();
    const now = performance.now();
    if (!first && fresh.length && fresh.length < 50) {
      for (const sha of fresh) { const n = M.bySha.get(sha); if (n) n.born = now; }
      // Fly to the newest arrival unless the user is exploring.
      const newest = M.bySha.get(fresh[0]);
      if (newest && now - M.userMovedAt > 8000) flyTo(newest.x - 160 / M.cam.s, newest.y, M.cam.s);
    }
    M.known = new Set(data.commits.map((c) => c.sha));
    const branches = new Set();
    data.commits.forEach((c) => c.refs.forEach((r) => { if (!r.startsWith('tag: ') && r !== 'HEAD') branches.add(r.replace('HEAD -> ', '')); }));
    $('#map-sub').textContent = `${data.commits.length.toLocaleString()} commits${data.limited ? ' (most recent)' : ''} · ${branches.size} branch refs · ${M.maxCols} lanes`;
    if (first || !keepCamera) { M.revealStart = now; jumpHead(true); }
  }

  function build() {
    const commits = M.data.commits;
    const { rows, maxCols } = GF.computeLanes(commits);
    M.maxCols = maxCols;
    const N = commits.length;
    const old = M.bySha;
    M.bySha = new Map();
    M.nodes = commits.map((c, i) => {
      const r = rows[i];
      const n = { c, i, x: (N - 1 - i) * DX, y: r.col * DY, col: r.col, merge: c.parents.length > 1, row: r, born: 0, head: c.sha === M.data.head };
      const prev = old.get(c.sha);
      if (prev) n.born = prev.born;
      M.bySha.set(c.sha, n);
      return n;
    });
    // Route each edge like a metro line: leave the child, travel in the lane
    // that carries this parent, then join the parent's lane right before it.
    M.edges = [];
    for (const n of M.nodes) {
      n.c.parents.forEach((p, k) => {
        const lane = n.row.parentCols[k];
        const pn = M.bySha.get(p);
        const pts = [[n.x, n.y]];
        const ly = lane * DY;
        if (lane !== n.col) pts.push([n.x - DX, ly]);
        if (pn) {
          if (pn.col !== lane) { pts.push([pn.x + DX, ly]); pts.push([pn.x, pn.y]); }
          else pts.push([pn.x, pn.y]);
        } else {
          pts.push([n.x - DX * 3, ly]); // parent beyond the loaded range: fade off to the left
        }
        let len = 0;
        for (let q = 1; q < pts.length; q++) len += Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]);
        M.edges.push({ pts, col: k === 0 ? n.col : lane, len, minX: Math.min(pts[0][0], pts[pts.length - 1][0]), maxX: Math.max(pts[0][0], pts[pts.length - 1][0]), open: !pn, child: n });
      });
    }
  }

  // ---------- camera ----------
  function view() { return GF.fitCanvas(canvas); }
  const toScreen = (x, y, v) => [(x - M.cam.x) * M.cam.s + v.w / 2, (y - M.cam.y) * M.cam.s + v.h / 2];
  const toWorld = (sx, sy, v) => [(sx - v.w / 2) / M.cam.s + M.cam.x, (sy - v.h / 2) / M.cam.s + M.cam.y];
  function flyTo(x, y, s) { M.target = { x, y, s, t: performance.now() }; }
  function jumpHead(instant) {
    const v = view();
    const head = M.data && (M.bySha.get(M.data.head) || M.nodes[0]);
    if (!head) return;
    const s = 1;
    const x = head.x - (v.w * 0.3) / s;
    const y = Math.min((M.maxCols - 1) * DY / 2, head.y + 40);
    if (instant) { M.cam = { x, y, s }; M.target = null; } else flyTo(x, y, s);
  }
  function fitAll() {
    const v = view();
    if (!M.nodes.length) return;
    const W = M.nodes[0].x + DX * 2;
    const H = (M.maxCols) * DY + 40;
    const s = Math.max(0.03, Math.min(1.5, (v.w - 80) / W, (v.h - 80) / H));
    flyTo(W / 2 - DX, (M.maxCols - 1) * DY / 2, s);
  }

  // ---------- drawing ----------
  function polyPoint(pts, t, len) {
    let d = t * len;
    for (let q = 1; q < pts.length; q++) {
      const seg = Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1]);
      if (d <= seg || q === pts.length - 1) { const f = seg ? Math.min(1, d / seg) : 0; return [pts[q - 1][0] + (pts[q][0] - pts[q - 1][0]) * f, pts[q - 1][1] + (pts[q][1] - pts[q - 1][1]) * f]; }
      d -= seg;
    }
    return pts[pts.length - 1];
  }

  function frame(now) {
    if (!M.running) return;
    requestAnimationFrame(frame);
    const v = view();
    const dpr = v.dpr;
    // camera motion: tween or inertia
    if (M.target) {
      const k = 0.12;
      M.cam.x += (M.target.x - M.cam.x) * k;
      M.cam.y += (M.target.y - M.cam.y) * k;
      M.cam.s += (M.target.s - M.cam.s) * k;
      if (Math.abs(M.target.x - M.cam.x) < 0.5 && Math.abs(M.target.s - M.cam.s) < 0.001) M.target = null;
    } else if (!M.drag && (Math.abs(M.vel.x) > 0.01 || Math.abs(M.vel.y) > 0.01)) {
      M.cam.x -= M.vel.x / M.cam.s; M.cam.y -= M.vel.y / M.cam.s;
      M.vel.x *= 0.92; M.vel.y *= 0.92;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(stage);
    const bg = css.getPropertyValue('--stage-bg').trim() || '#0b0f17';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, v.w, v.h);

    // map grid that pans with the world
    const grid = 60 * M.cam.s;
    if (grid > 8) {
      const ox = ((-M.cam.x * M.cam.s + v.w / 2) % grid + grid) % grid;
      const oy = ((-M.cam.y * M.cam.s + v.h / 2) % grid + grid) % grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = ox; x < v.w; x += grid) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, v.h); }
      for (let y = oy; y < v.h; y += grid) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(v.w, Math.round(y) + 0.5); }
      ctx.strokeStyle = 'rgba(0,229,160,.06)';
      ctx.stroke();
      ctx.fillStyle = 'rgba(0,229,160,.35)';
      for (let x = ox; x < v.w; x += grid * 4) for (let y = oy; y < v.h; y += grid * 4) ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    // slow horizontal scan beam
    const scanY = ((now / 22) % (v.h + 200)) - 100;
    const beam = ctx.createLinearGradient(0, scanY - 60, 0, scanY + 2);
    beam.addColorStop(0, 'rgba(0,229,160,0)');
    beam.addColorStop(1, 'rgba(0,229,160,.06)');
    ctx.fillStyle = beam;
    ctx.fillRect(0, scanY - 60, v.w, 62);
    if (!M.nodes.length) {
      ctx.fillStyle = '#00e5a0'; ctx.font = `700 13px ${GF.DISPLAY}`; ctx.textAlign = 'center';
      ctx.fillText(M.loading ? 'Loading…' : 'No commits yet', v.w / 2, v.h / 2);
      drawMini(v);
      return;
    }

    const series = GF.NEON;
    const [wx0] = toWorld(-50, 0, v);
    const [wx1] = toWorld(v.w + 50, 0, v);
    const N = M.nodes.length;
    const reveal = Math.min(1, (now - M.revealStart) / 1400);
    const revealX = M.nodes[0].x * (1 - Math.pow(1 - reveal, 3)) + 1;  // sweep from oldest to newest

    // edges
    ctx.lineWidth = Math.max(1.5, 3 * M.cam.s);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const visibleEdges = [];
    for (const e of M.edges) {
      if (e.maxX < wx0 || e.minX > wx1) continue;
      if (e.child.x > revealX) continue;
      visibleEdges.push(e);
      ctx.strokeStyle = series[e.col % 8];
      ctx.shadowColor = series[e.col % 8];
      ctx.shadowBlur = 10;
      ctx.globalAlpha = e.open ? 0.35 : 0.9;
      ctx.beginPath();
      const p = e.pts.map(([x, y]) => toScreen(x, y, v));
      ctx.moveTo(p[0][0], p[0][1]);
      for (let q = 1; q < p.length; q++) {
        const [ax, ay] = p[q - 1];
        const [bx, by] = p[q];
        if (ay === by) ctx.lineTo(bx, by);
        else { const mx = (ax + bx) / 2; ctx.bezierCurveTo(mx, ay, mx, by, bx, by); }
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;

    // flowing particles along visible edges: history streaming toward the tips
    if (visibleEdges.length < 1500 && M.cam.s > 0.25) {
      const time = now / 1000;
      ctx.fillStyle = '#e8fff4';
      ctx.shadowColor = '#00e5a0';
      ctx.shadowBlur = 8;
      for (const e of visibleEdges) {
        if (e.open) continue;
        const per = Math.max(1, Math.round(e.len / 140));
        for (let k = 0; k < per; k++) {
          const t = 1 - (((time * 40) / e.len + (k / per) + (GF.hash(e.child.c.sha) % 100) / 100) % 1);
          const [x, y] = polyPoint(e.pts, t, e.len);
          const [sx, sy] = toScreen(x, y, v);
          ctx.globalAlpha = 0.35 + 0.4 * Math.sin(t * Math.PI);
          ctx.beginPath(); ctx.arc(sx, sy, Math.max(1, 1.8 * M.cam.s), 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
    }

    // nodes
    const r = Math.max(2, 6 * M.cam.s);
    const labels = [];
    for (const n of M.nodes) {
      if (n.x < wx0 || n.x > wx1 || n.x > revealX) continue;
      const [sx, sy] = toScreen(n.x, n.y, v);
      if (sy < -20 || sy > v.h + 20) continue;
      let scale = 1;
      if (n.born) {
        const age = (now - n.born) / 1000;
        if (age < 2.5) {
          scale = age < 0.4 ? 0.3 + (age / 0.4) * 1.1 : 1.4 - Math.min(0.4, (age - 0.4));
          ctx.strokeStyle = series[n.col % 8];
          ctx.globalAlpha = Math.max(0, 1 - age / 2.5);
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(sx, sy, r + age * 40, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      const color = series[n.col % 8];
      if (n.head) {
        const pulse = (now / 1000) % 1.6 / 1.6;
        ctx.strokeStyle = color;
        ctx.globalAlpha = 1 - pulse;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sx, sy, r + 4 + pulse * 22, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      ctx.arc(sx, sy, r * scale * (n.head ? 1.35 : 1), 0, Math.PI * 2);
      ctx.shadowColor = color;
      ctx.shadowBlur = n.head ? 24 : 12;
      if (n.merge) { ctx.fillStyle = bg; ctx.fill(); ctx.lineWidth = Math.max(1.5, 2.5 * M.cam.s); ctx.strokeStyle = color; ctx.stroke(); }
      else { ctx.fillStyle = color; ctx.fill(); ctx.shadowBlur = 0; ctx.lineWidth = 2; ctx.strokeStyle = bg; ctx.stroke(); if (r > 4) { ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.beginPath(); ctx.arc(sx, sy, r * 0.32, 0, Math.PI * 2); ctx.fill(); } }
      ctx.shadowBlur = 0;
      if (M.hover === n) { ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(sx, sy, r * 1.8, 0, Math.PI * 2); ctx.stroke(); }
      if (n.c.refs.length) labels.push([n, sx, sy]);
      else if (M.cam.s > 0.9 && sx > 0 && sx < v.w) {
        // commit subjects when zoomed in
        ctx.fillStyle = 'rgba(165,243,252,.5)';
        ctx.font = `600 12px ${GF.FONT}`;
        ctx.textAlign = 'left';
        ctx.save(); ctx.translate(sx + r + 2, sy + r + 4); ctx.rotate(0.9);
        ctx.fillText(n.c.subject.length > 28 ? n.c.subject.slice(0, 27) + '…' : n.c.subject, 0, 0);
        ctx.restore();
      }
    }

    // ref pills (branches, tags) above their commits
    ctx.font = `700 12px ${GF.FONT}`;
    ctx.textAlign = 'left';
    for (const [n, sx, sy] of labels) {
      let y = sy - r - 10;
      for (const ref of n.c.refs.slice(0, 4)) {
        const isHead = ref.startsWith('HEAD -> ') || ref === 'HEAD';
        const isTag = ref.startsWith('tag: ');
        const text = ref.replace('HEAD -> ', '').replace('tag: ', '');
        const remote = !isTag && !isHead && ref.includes('/') && !M.localNames.has(ref);
        const w = ctx.measureText(text).width + (isHead ? 26 : 14);
        const x = sx - w / 2;
        ctx.globalAlpha = remote ? 0.75 : 1;
        const lc = isTag ? '#fbbf24' : remote ? '#5b6b88' : series[n.col % 8];
        ctx.fillStyle = 'rgba(3,8,18,.88)';
        ctx.strokeStyle = lc;
        ctx.lineWidth = 1.2;
        ctx.shadowColor = lc; ctx.shadowBlur = remote ? 0 : 10;
        chip(ctx, x, y - 15, w, 18); ctx.fill(); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = remote ? '#9fb2d0' : lc;
        ctx.fillText((isHead ? '★ ' : '') + text, x + 7, y - 2);
        ctx.globalAlpha = 1;
        y -= 22;
      }
    }

    // date ruler along the top
    ctx.fillStyle = 'rgba(3,8,18,.85)';
    ctx.fillRect(0, 0, v.w, 22);
    ctx.fillStyle = 'rgba(0,229,160,.4)';
    ctx.fillRect(0, 22, v.w, 1);
    ctx.font = `500 10.5px ${GF.MONO}`;
    ctx.fillStyle = 'rgba(165,243,252,.8)';
    ctx.textAlign = 'center';
    const stepPx = 140;
    let lastLabel = '';
    for (let sx = 70; sx < v.w; sx += stepPx) {
      const [wx] = toWorld(sx, 0, v);
      const idx = N - 1 - Math.round(wx / DX);
      if (idx < 0 || idx >= N) continue;
      const d = new Date(M.nodes[idx].c.time * 1000);
      const label = M.cam.s < 0.3 ? d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
      if (label === lastLabel) continue;
      lastLabel = label;
      ctx.fillText(label, sx, 15);
      ctx.fillRect(sx - 0.5, 20, 1, 4);
    }
    drawMini(v);
  }

  // angled HUD chip
  function chip(c, x, y, w, h) {
    const k = 5;
    c.beginPath(); c.moveTo(x + k, y); c.lineTo(x + w, y); c.lineTo(x + w, y + h - k); c.lineTo(x + w - k, y + h); c.lineTo(x, y + h); c.lineTo(x, y + k); c.closePath();
  }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }

  function miniGeom() {
    const mv = GF.fitCanvas(mini);
    const W = (M.nodes.length ? M.nodes[0].x : 1) + DX * 2;
    const H = Math.max(1, M.maxCols) * DY + DY;
    const s = Math.min((mv.w - 8) / W, (mv.h - 8) / H);
    return { mv, s, ox: 4 + DX * s, oy: 4 + (mv.h - 8 - H * s) / 2 + DY * s / 2 };
  }
  function drawMini(v) {
    const g = miniGeom();
    const { mv, s, ox, oy } = g;
    mctx.setTransform(mv.dpr, 0, 0, mv.dpr, 0, 0);
    mctx.clearRect(0, 0, mv.w, mv.h);
    mctx.fillStyle = 'rgba(3,8,18,.9)';
    mctx.fillRect(0, 0, mv.w, mv.h);
    const series = GF.NEON;
    const step = Math.max(1, Math.floor(M.nodes.length / 3000));
    for (let i = 0; i < M.nodes.length; i += step) {
      const n = M.nodes[i];
      mctx.fillStyle = series[n.col % 8];
      mctx.fillRect(ox + n.x * s - 0.75, oy + n.y * s - 0.75, 1.5, 1.5);
    }
    const [ax, ay] = toWorld(0, 0, v);
    const [bx, by] = toWorld(v.w, v.h, v);
    mctx.strokeStyle = '#00e5a0';
    mctx.lineWidth = 1;
    mctx.strokeRect(ox + ax * s, oy + ay * s, (bx - ax) * s, (by - ay) * s);
  }

  // ---------- interaction ----------
  function hit(sx, sy) {
    const v = view();
    const [wx, wy] = toWorld(sx, sy, v);
    let best = null;
    let bd = (14 / M.cam.s) ** 2;
    const i0 = M.nodes.length - 1 - Math.round(wx / DX);
    for (let i = Math.max(0, i0 - 3); i <= Math.min(M.nodes.length - 1, i0 + 3); i++) {
      const n = M.nodes[i];
      const d = (n.x - wx) ** 2 + (n.y - wy) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    M.drag = { x: e.offsetX, y: e.offsetY, moved: 0, lx: e.offsetX, ly: e.offsetY, t: performance.now() };
    M.target = null;
    M.vel = { x: 0, y: 0 };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (M.drag) {
      const dx = e.offsetX - M.drag.lx;
      const dy = e.offsetY - M.drag.ly;
      M.drag.moved += Math.abs(dx) + Math.abs(dy);
      M.cam.x -= dx / M.cam.s;
      M.cam.y -= dy / M.cam.s;
      M.vel = { x: dx, y: dy };
      M.drag.lx = e.offsetX; M.drag.ly = e.offsetY;
      M.userMovedAt = performance.now();
      GF.hideTip(tip);
      return;
    }
    const n = hit(e.offsetX, e.offsetY);
    M.hover = n;
    canvas.style.cursor = n ? 'pointer' : 'grab';
    if (n) {
      const c = n.c;
      GF.showTip(tip, `<div class="tip-title">${GF.esc(c.subject)}</div>
        <div class="tip-meta">${GF.esc(c.author)} · ${GF.esc(GF.ago(c.time))}</div>
        <div class="tip-meta"><code>${c.sha.slice(0, 10)}</code>${c.parents.length > 1 ? ' · merge' : ''}</div>
        ${c.refs.length ? `<div class="tip-meta">${c.refs.map((r) => GF.esc(r)).join(', ')}</div>` : ''}`, e.offsetX, e.offsetY, stage.getBoundingClientRect());
    } else GF.hideTip(tip);
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = M.drag;
    M.drag = null;
    if (d && d.moved < 5) {
      M.vel = { x: 0, y: 0 };
      const n = hit(e.offsetX, e.offsetY);
      if (n) GF.openCommit(n.c.sha);
    }
  });
  canvas.addEventListener('pointerleave', () => { M.hover = null; GF.hideTip(tip); });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const v = view();
    const [wx, wy] = toWorld(e.offsetX, e.offsetY, v);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const base = M.target ? M.target.s : M.cam.s;
    const s = Math.max(0.02, Math.min(4, base * factor));
    M.target = null;
    M.cam.s = s;
    M.cam.x = wx - (e.offsetX - v.w / 2) / s;
    M.cam.y = wy - (e.offsetY - v.h / 2) / s;
    M.userMovedAt = performance.now();
  }, { passive: false });

  function miniJump(e) {
    const { s, ox, oy } = miniGeom();
    M.target = null;
    M.cam.x = (e.offsetX - ox) / s;
    M.cam.y = (e.offsetY - oy) / s;
    M.userMovedAt = performance.now();
  }
  mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); miniJump(e); mini.onpointermove = miniJump; });
  mini.addEventListener('pointerup', () => { mini.onpointermove = null; });

  $('#map-head').onclick = () => jumpHead(false);
  $('#map-fit').onclick = fitAll;
  document.querySelectorAll('#map-range button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#map-range button').forEach((x) => x.classList.toggle('on', x === b));
    M.limit = +b.dataset.n;
    M.data = null;
    M.known = new Set();
    load(false);
  }));

  $('#map-legend').innerHTML = `<span><i class="lg-dot"></i>commit</span><span><i class="lg-ring"></i>merge</span><span><i class="lg-pill"></i>branch</span><span><i class="lg-tag"></i>tag</span><span><i class="lg-head"></i>you are here</span>`;

  M.localNames = new Set();
  async function loadLocalNames() {
    try { const b = await GF.api.GET('/api/branches'); M.localNames = new Set(b.local.map((x) => x.name)); } catch {}
  }

  GF.views.map = {
    show() {
      M.running = true;
      loadLocalNames();
      load(!!M.data);
      requestAnimationFrame(frame);
    },
    hide() { M.running = false; GF.hideTip(tip); },
    onRepoChange() { if (M.running) { loadLocalNames(); load(true); } else M.stale = true; },
  };
})();
