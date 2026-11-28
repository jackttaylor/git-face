'use strict';
// Code ownership for Git Face.
//
// Two sources, combined in the UI:
//  1. History (fast, whole repo): one streamed `git log --numstat` pass gives, per file,
//     commits, churn, recent churn and a "knowledge" weight per author. Knowledge is churn
//     decayed with a one-year half-life, so people who touched code recently count more.
//     Renames are followed. The result is cached per HEAD and updated incrementally when
//     HEAD moves forward, so only new commits are read.
//  2. Blame (accurate, on demand): for the file or folder you select, `git blame` counts
//     who wrote the lines that are alive today. Folders sample their busiest files.

const { spawn } = require('child_process');

const FS = '\x1f';
const RS = '\x1e';
const MAX_COMMITS = 30000;        // history window for a full scan
const INCREMENTAL_MAX = 5000;     // more new commits than this → rescan from scratch
const KNOW_HALF_LIFE = 365 * 86400;
const HOT_HALF_LIFE = 90 * 86400;
const T0 = 1.6e9;                 // reference time for the decayed sums (keeps exponents small)
const BLAME_FILES = 24;           // files blamed per folder
const BLAME_MAX_BYTES = 768 * 1024;
const BLAME_CONCURRENCY = 4;
const BLAME_BUDGET_MS = 15000;

// Run git and hand each stdout line to onLine without holding the whole output in memory.
function streamGit(cwd, args, env, onLine) {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, env, windowsHide: true });
    let rest = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop();
      for (const l of parts) onLine(l);
    });
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    child.on('error', (e) => resolve({ code: -1, stderr: String(e) }));
    child.on('close', (code) => { if (rest) onLine(rest); resolve({ code, stderr: err }); });
    child.stdin.end();
  });
}

// "src/{old => new}/a.js" or "old.js => new.js" → [old, new]
function renamePair(p) {
  const m = p.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
  if (m) {
    const clean = (s) => s.replace(/\/{2,}/g, '/').replace(/^\//, '');
    return [clean(m[1] + m[2] + m[4]), clean(m[1] + m[3] + m[4])];
  }
  const i = p.indexOf(' => ');
  return i >= 0 ? [p.slice(0, i), p.slice(i + 4)] : null;
}

function makeOwnership(repo, env) {
  // Accumulated history state. Weights are stored as churn * 2^((t - T0) / halfLife) so they
  // add up across incremental updates; they are converted to "as of now" when served.
  let st = null;
  let building = null;
  let served = null; // { head, data }
  const detailCache = new Map();

  const fresh = () => ({ head: null, files: new Map(), authors: [], authorIdx: new Map(), commits: 0, first: 0, last: 0, scanned: 'full' });

  function authorId(s, name, t) {
    let i = s.authorIdx.get(name);
    if (i == null) { i = s.authors.length; s.authorIdx.set(name, i); s.authors.push({ name, commits: 0, first: t, last: t }); }
    return i;
  }

  function rec(s, path) {
    let r = s.files.get(path);
    if (!r) { r = { c: 0, ch: 0, hot: 0, first: 0, last: 0, bin: false, w: new Map() }; s.files.set(path, r); }
    return r;
  }

  function moveRec(s, from, to) {
    const a = s.files.get(from);
    if (!a || from === to) return;
    s.files.delete(from);
    const b = s.files.get(to);
    if (!b) { s.files.set(to, a); return; }
    b.c += a.c; b.ch += a.ch; b.hot += a.hot; b.bin = b.bin || a.bin;
    b.first = b.first && a.first ? Math.min(b.first, a.first) : b.first || a.first;
    b.last = Math.max(b.last, a.last);
    for (const [k, v] of a.w) b.w.set(k, (b.w.get(k) || 0) + v);
  }

  async function scan(s, range, limit) {
    const args = ['-c', 'core.quotePath=false', 'log', '--reverse', '--no-merges', '-M', '--numstat', `--format=${RS}%at${FS}%aN`];
    if (limit) args.push('-n', String(limit));
    args.push(range);
    let cur = null;
    const res = await streamGit(repo, args, env, (line) => {
      if (line.charCodeAt(0) === 0x1e) {
        const [t, name] = line.slice(1).split(FS);
        const time = +t || 0;
        const a = authorId(s, name || '(unknown)', time);
        const au = s.authors[a];
        au.commits++; au.first = Math.min(au.first, time); au.last = Math.max(au.last, time);
        s.commits++;
        if (!s.first || time < s.first) s.first = time;
        if (time > s.last) s.last = time;
        cur = { a, kw: Math.pow(2, (time - T0) / KNOW_HALF_LIFE), hw: Math.pow(2, (time - T0) / HOT_HALF_LIFE), t: time };
        return;
      }
      if (!cur || !line) return;
      const t1 = line.indexOf('\t');
      const t2 = line.indexOf('\t', t1 + 1);
      if (t1 < 0 || t2 < 0) return;
      const insS = line.slice(0, t1);
      const bin = insS === '-';
      const churn = bin ? 1 : (parseInt(insS, 10) || 0) + (parseInt(line.slice(t1 + 1, t2), 10) || 0);
      let p = line.slice(t2 + 1);
      if (p.includes(' => ')) { const pair = renamePair(p); if (pair) { moveRec(s, pair[0], pair[1]); p = pair[1]; } }
      const r = rec(s, p);
      const c = Math.max(1, churn);
      r.c++; r.ch += churn; r.hot += c * cur.hw; r.bin = r.bin || bin;
      if (!r.first) r.first = cur.t;
      r.last = Math.max(r.last, cur.t);
      r.w.set(cur.a, (r.w.get(cur.a) || 0) + c * cur.kw);
    });
    if (res.code !== 0 && !/does not have any commits|bad default revision|unknown revision/.test(res.stderr)) {
      throw Object.assign(new Error(res.stderr.trim() || 'git log failed'), { status: 400 });
    }
  }

  async function headOid() {
    const r = await new Promise((resolve) => {
      let out = '';
      const c = spawn('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: repo, env, windowsHide: true });
      c.stdout.on('data', (d) => (out += d));
      c.on('close', (code) => resolve(code === 0 ? out.trim() : null));
      c.on('error', () => resolve(null));
    });
    return r;
  }

  async function isAncestor(a, b) {
    return new Promise((resolve) => {
      const c = spawn('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo, env, windowsHide: true });
      c.on('close', (code) => resolve(code === 0));
      c.on('error', () => resolve(false));
    });
  }

  async function countRange(range) {
    let n = 0;
    await streamGit(repo, ['rev-list', '--count', '--no-merges', range], env, (l) => { if (l.trim()) n = parseInt(l, 10) || 0; });
    return n;
  }

  async function headTree() {
    const files = [];
    let rest = '';
    await new Promise((resolve) => {
      const c = spawn('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', '-l', '-z', 'HEAD'], { cwd: repo, env, windowsHide: true });
      c.stdout.setEncoding('utf8');
      c.stdout.on('data', (chunk) => {
        const parts = (rest + chunk).split('\0');
        rest = parts.pop();
        for (const e of parts) {
          const tab = e.indexOf('\t');
          if (tab < 0) continue;
          const meta = e.slice(0, tab).split(/\s+/);
          if (meta[1] === 'blob') files.push([e.slice(tab + 1), parseInt(meta[3], 10) || 0]);
        }
      });
      c.on('close', resolve);
      c.on('error', resolve);
    });
    return files;
  }

  async function build() {
    const started = Date.now();
    const head = await headOid();
    if (!head) return { head: null, empty: true, authors: [], files: [] };
    if (served && served.head === head) return served.data;

    if (st && st.head && st.head !== head && await isAncestor(st.head, head) && await countRange(`${st.head}..${head}`) <= INCREMENTAL_MAX) {
      await scan(st, `${st.head}..${head}`, 0);
      st.head = head;
      st.scanned = 'incremental';
    } else if (!st || st.head !== head) {
      const s = fresh();
      await scan(s, head, MAX_COMMITS);
      s.head = head;
      st = s;
    }

    const now = Date.now() / 1000;
    const kNow = Math.pow(2, (T0 - now) / KNOW_HALF_LIFE);
    const hNow = Math.pow(2, (T0 - now) / HOT_HALF_LIFE);
    const tree = await headTree();
    const files = [];
    for (const [p, size] of tree) {
      const r = st.files.get(p);
      if (!r) { files.push([p, size, 0, 0, 0, 0, 0, []]); continue; }
      const ws = [...r.w.entries()].map(([a, w]) => [a, w * kNow]).sort((x, y) => y[1] - x[1]);
      const top = ws.slice(0, 6).map(([a, w]) => [a, +w.toPrecision(4)]);
      const other = ws.slice(6).reduce((s, x) => s + x[1], 0);
      if (other > 0) top.push([-1, +other.toPrecision(4)]);
      files.push([p, size, r.c, r.ch, +(r.hot * hNow).toPrecision(4), r.last, r.bin ? 1 : 0, top]);
    }
    const data = {
      head,
      now: Math.round(now),
      commits: st.commits,
      window: MAX_COMMITS,
      limited: st.commits >= MAX_COMMITS,
      first: st.first,
      last: st.last,
      scanned: st.scanned,
      ms: Date.now() - started,
      authors: st.authors.map((a) => [a.name, a.commits, a.first, a.last]),
      files,
    };
    served = { head, data };
    return data;
  }

  // Concurrent callers share one build.
  function get() {
    if (!building) building = build().finally(() => { building = null; });
    return building;
  }

  async function blameFile(file, deadline, acc) {
    if (Date.now() > deadline) return false;
    let author = null;
    let time = 0;
    let lines = 0;
    const res = await streamGit(repo, ['-c', 'core.quotePath=false', 'blame', '-w', '--line-porcelain', 'HEAD', '--', file], env, (l) => {
      if (l.startsWith('author ')) author = l.slice(7);
      else if (l.startsWith('author-time ')) time = +l.slice(12);
      else if (l.charCodeAt(0) === 9) { // the source line itself: one per blamed line
        lines++;
        acc.authors.set(author, (acc.authors.get(author) || 0) + 1);
        const age = acc.now - time;
        const b = age < 30 * 86400 ? 0 : age < 182 * 86400 ? 1 : age < 365 * 86400 ? 2 : age < 730 * 86400 ? 3 : 4;
        acc.ages[b]++;
      }
    });
    if (res.code !== 0) return true;
    acc.lines += lines;
    acc.files++;
    return true;
  }

  async function detail(target) {
    const data = await get();
    if (!data.head) return { blame: null, timeline: [] };
    const key = `${data.head}\0${target}`;
    if (detailCache.has(key)) return detailCache.get(key);

    const exact = data.files.find((f) => f[0] === target);
    const prefix = target ? target.replace(/\/$/, '') + '/' : '';
    let pick = exact ? [exact] : data.files.filter((f) => !prefix || f[0].startsWith(prefix));
    const totalFiles = pick.length;
    pick = pick.filter((f) => !f[6] && f[1] > 0 && f[1] <= BLAME_MAX_BYTES).sort((a, b) => b[3] - a[3] || b[1] - a[1]).slice(0, BLAME_FILES);

    const acc = { now: data.now, files: 0, lines: 0, authors: new Map(), ages: [0, 0, 0, 0, 0] };
    const deadline = Date.now() + BLAME_BUDGET_MS;
    const queue = pick.map((f) => f[0]);
    await Promise.all(Array.from({ length: BLAME_CONCURRENCY }, async () => {
      while (queue.length) { const f = queue.shift(); if (!(await blameFile(f, deadline, acc))) break; }
    }));

    const timeline = [];
    await streamGit(repo, ['-c', 'core.quotePath=false', 'log', '--no-merges', `--format=%at${FS}%aN`, '-n', '3000', 'HEAD', '--', target || '.'], env, (l) => {
      const [t, n] = l.split(FS);
      if (t) timeline.push([+t, n]);
    });

    const out = {
      path: target,
      blame: {
        files: acc.files,
        totalFiles,
        sampled: acc.files < totalFiles,
        lines: acc.lines,
        authors: [...acc.authors.entries()].sort((a, b) => b[1] - a[1]),
        ages: acc.ages,
      },
      timeline,
    };
    if (detailCache.size > 200) detailCache.clear();
    detailCache.set(key, out);
    return out;
  }

  return { get, detail };
}

module.exports = { makeOwnership };
