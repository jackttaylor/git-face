'use strict';
/* Shared helpers for the visual views: lane layout for commit graphs, palettes. */
window.GF = window.GF || {};

// Categorical palette (fixed order, never cycled). Dark-surface steps, because
// the visual stages are always dark "map" surfaces.
GF.SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
GF.SERIES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
GF.OTHER = '#5b6b88';
// Neon lane colours for branch lines (decoration, not data categories).
GF.NEON = ['#00e5a0', '#ffb020', '#3ad1ff', '#ff5c8a', '#b388ff', '#c6ff3d', '#ff8a3d', '#5ce1e6'];
GF.FONT = '"JetBrains Mono", Consolas, monospace';
GF.DISPLAY = '"JetBrains Mono", Consolas, monospace';
GF.MONO = '"JetBrains Mono", Consolas, monospace';
GF.isDark = () => true; // the Neon HUD theme is always dark
GF.series = () => (GF.isDark() ? GF.SERIES_DARK : GF.SERIES_LIGHT);

/**
 * Assign every commit a column ("lane"). Commits must be ordered children-first
 * (git log --date-order / --topo-order). Columns are stable: a lane keeps its
 * column until its branch line ends, then the column is reused.
 * Returns rows: { col, lanesIn, lanesOut, parentCols, mergeIn }.
 */
GF.computeLanes = function computeLanes(commits) {
  const lanes = [];
  const rows = [];
  let maxCols = 0;
  for (const c of commits) {
    const lanesIn = lanes.slice();
    let col = lanes.indexOf(c.sha);
    const hasChild = col !== -1;
    if (col === -1) {
      col = lanes.indexOf(null);
      if (col === -1) { col = lanes.length; lanes.push(null); }
    }
    const mergeIn = [];
    for (let i = 0; i < lanes.length; i++) if (i !== col && lanes[i] === c.sha) { mergeIn.push(i); lanes[i] = null; }
    const parentCols = [];
    if (c.parents.length) {
      lanes[col] = c.parents[0];
      parentCols.push(col);
      for (const p of c.parents.slice(1)) {
        let pc = lanes.indexOf(p);
        if (pc === -1) {
          pc = lanes.indexOf(null);
          if (pc === -1) { pc = lanes.length; lanes.push(null); }
          lanes[pc] = p;
        }
        parentCols.push(pc);
      }
    } else {
      lanes[col] = null;
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({ col, hasChild, lanesIn, lanesOut: lanes.slice(), parentCols, mergeIn });
    maxCols = Math.max(maxCols, lanesIn.length, lanes.length, col + 1);
  }
  return { rows, maxCols };
};

GF.hash = function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

GF.initials = (name) => (name || '?').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

GF.fmtNum = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
GF.fmtBytes = (n) => (n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B');

// Canvas sized for the device pixel ratio.
GF.fitCanvas = function fitCanvas(canvas) {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return { w: r.width, h: r.height, dpr };
};

// Tooltip helper: position a .viz-tip near the pointer inside its container.
GF.showTip = function showTip(tip, html, x, y, bounds) {
  tip.innerHTML = html;
  tip.classList.remove('hidden');
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const W = bounds ? bounds.width : window.innerWidth;
  const H = bounds ? bounds.height : window.innerHeight;
  let left = x + 14;
  let top = y + 14;
  if (left + tw > W - 8) left = x - tw - 14;
  if (top + th > H - 8) top = y - th - 14;
  tip.style.left = Math.max(8, left) + 'px';
  tip.style.top = Math.max(8, top) + 'px';
};
GF.hideTip = (tip) => tip.classList.add('hidden');
