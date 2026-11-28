'use strict';
// Git Face server: a tiny local HTTP server that runs the user's own git CLI
// inside one repository and serves the web UI. No dependencies beyond Node.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { makeOwnership } = require('./ownership');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_OUTPUT = 20 * 1024 * 1024; // 20 MB cap on any single git output
const IDLE_SHUTDOWN_MS = 3 * 60 * 1000; // quit when no tab has pinged for 3 min

// Never let git block waiting for a password on a terminal nobody can see.
// Credential helpers, SSH agents and keychains still work as normal.
const GIT_ENV = Object.assign({}, process.env, {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
});

function runGit(cwd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, env: opts.env ? Object.assign({}, GIT_ENV, opts.env) : GIT_ENV, windowsHide: true });
    const out = [];
    const err = [];
    let size = 0;
    let truncated = false;
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > MAX_OUTPUT) { truncated = true; child.kill(); return; }
      out.push(d);
    });
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => resolve({ code: -1, stdout: '', stderr: String(e), truncated }));
    child.on('close', (code) => resolve({
      code,
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'),
      truncated,
    }));
    if (opts.input != null) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

class GitError extends Error {
  constructor(res, args) {
    super((res.stderr || res.stdout || `git ${args[0]} failed`).trim());
    this.status = 400;
  }
}

async function git(cwd, args, opts = {}) {
  const res = await runGit(cwd, args, opts);
  const ok = opts.okCodes || [0];
  if (!ok.includes(res.code)) throw new GitError(res, args);
  return res;
}

// ---------- parsers ----------

function parseStatus(raw) {
  const result = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [, key, ...rest] = line.split(' ');
      const val = rest.join(' ');
      if (key === 'branch.head') result.branch = val === '(detached)' ? null : val;
      else if (key === 'branch.oid') result.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.upstream') result.upstream = val;
      else if (key === 'branch.ab') {
        const m = val.match(/\+(\d+) -(\d+)/);
        if (m) { result.ahead = +m[1]; result.behind = +m[2]; }
      }
      continue;
    }
    const type = line[0];
    if (type === '1') {
      const f = line.split(' ');
      result.files.push({ x: f[1][0], y: f[1][1], path: f.slice(8).join(' ') });
    } else if (type === '2') {
      const f = line.split(' ');
      const orig = parts[++i];
      result.files.push({ x: f[1][0], y: f[1][1], path: f.slice(9).join(' '), orig });
    } else if (type === 'u') {
      const f = line.split(' ');
      result.files.push({ x: 'U', y: 'U', conflict: true, code: f[1], path: f.slice(10).join(' ') });
    } else if (type === '?') {
      result.files.push({ x: '.', y: '?', untracked: true, path: line.slice(2) });
    }
  }
  return result;
}

const FS = '\x1f';
const RS = '\x1e';

function parseLog(raw) {
  return raw.split(RS).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
    const [sha, short, author, email, time, refs, parents, subject] = r.split(FS);
    return {
      sha, short, author, email, time: +time,
      refs: refs ? refs.split(', ').filter(Boolean) : [],
      parents: parents ? parents.split(' ') : [],
      subject,
    };
  });
}

// Turn a remote URL (ssh or https) into a browsable https URL.
function remoteWebUrl(url) {
  if (!url) return null;
  let m;
  url = url.trim();
  if ((m = url.match(/^[\w.-]+@([^:/]+):(.+)$/))) {           // git@host:group/repo.git
    url = `https://${m[1]}/${m[2]}`;
  } else if ((m = url.match(/^ssh:\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+)$/))) { // ssh://git@host:2222/group/repo.git
    url = `https://${m[1]}/${m[2]}`;
  } else if ((m = url.match(/^(https?):\/\/(?:[^@/]+@)?(.+)$/))) {  // strip credentials
    url = `${m[1]}://${m[2]}`;
  } else {
    return null;
  }
  return url.replace(/\.git\/?$/, '').replace(/\/$/, '');
}

// ---------- API ----------

function makeApi(repo) {
  repo = path.resolve(repo);
  const g = (args, opts) => git(repo, args, opts);
  const ownership = makeOwnership(repo, GIT_ENV);

  async function hostType(webUrl) {
    const cfg = await runGit(repo, ['config', '--get', 'gitface.hosttype']);
    const v = cfg.stdout.trim().toLowerCase();
    if (v === 'github' || v === 'gitlab' || v === 'other') return v;
    if (!webUrl) return 'other';
    if (/github/i.test(webUrl)) return 'github';
    if (/gitlab/i.test(webUrl)) return 'gitlab';
    if (/bitbucket/i.test(webUrl)) return 'other';
    return 'gitlab'; // GUESS: self-hosted remotes with unknown names are assumed GitLab
  }

  return {
    async 'GET /api/info'() {
      const name = path.basename(repo);
      const remotes = (await g(['remote', '-v'])).stdout.split('\n').filter((l) => l.endsWith('(fetch)')).map((l) => {
        const [rname, url] = l.split(/\s+/);
        return { name: rname, url, web: remoteWebUrl(url) };
      });
      const primary = remotes.find((r) => r.name === 'origin') || remotes[0] || null;
      const user = (await runGit(repo, ['config', 'user.name'])).stdout.trim();
      const email = (await runGit(repo, ['config', 'user.email'])).stdout.trim();
      return { version: require('./package.json').version, name, path: repo, remotes, web: primary && primary.web, host: await hostType(primary && primary.web), user, email };
    },

    async 'GET /api/status'() {
      const res = await g(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
      const st = parseStatus(res.stdout);
      const gitDir = (await g(['rev-parse', '--git-dir'])).stdout.trim();
      const abs = path.resolve(repo, gitDir);
      st.state = fs.existsSync(path.join(abs, 'MERGE_HEAD')) ? 'merging'
        : fs.existsSync(path.join(abs, 'rebase-merge')) || fs.existsSync(path.join(abs, 'rebase-apply')) ? 'rebasing'
        : fs.existsSync(path.join(abs, 'CHERRY_PICK_HEAD')) ? 'cherry-picking'
        : null;
      const stashCount = (await runGit(repo, ['stash', 'list'])).stdout.split('\n').filter(Boolean).length;
      st.stashCount = stashCount;
      return st;
    },

    async 'GET /api/diff'(q) {
      const file = q.path;
      if (!file) throw Object.assign(new Error('path required'), { status: 400 });
      let res;
      if (q.untracked === '1') {
        res = await g(['diff', '--no-color', '--no-index', '--', '/dev/null', file], { okCodes: [0, 1] });
      } else if (q.staged === '1') {
        res = await g(['diff', '--no-color', '--cached', '--', file]);
      } else {
        res = await g(['diff', '--no-color', '--', file]);
      }
      return { diff: res.stdout, truncated: res.truncated };
    },

    async 'POST /api/stage'(b) {
      if (b.all) await g(['add', '-A']);
      else await g(['add', '--', ...b.paths]);
      return { ok: true };
    },

    async 'POST /api/unstage'(b) {
      const head = await runGit(repo, ['rev-parse', '--verify', 'HEAD']);
      const paths = b.all ? ['.'] : b.paths;
      if (head.code === 0) await g(['reset', '-q', 'HEAD', '--', ...paths]);
      else await g(['rm', '-r', '-q', '--cached', '--', ...paths]); // no commits yet
      return { ok: true };
    },

    // Stage or unstage a single hunk by applying a patch to the index.
    async 'POST /api/apply-hunk'(b) {
      const args = ['apply', '--cached', '--whitespace=nowarn'];
      if (b.reverse) args.push('-R');
      args.push('-');
      await g(args, { input: b.patch });
      return { ok: true };
    },

    // Raw working-tree file, used to show conflict markers.
    async 'GET /api/file'(q) {
      const full = path.resolve(repo, q.path || '');
      if (!full.startsWith(repo + path.sep)) throw Object.assign(new Error('bad path'), { status: 400 });
      const stat = fs.statSync(full);
      if (stat.size > 2 * 1024 * 1024) return { text: null, tooBig: true };
      return { text: fs.readFileSync(full, 'utf8') };
    },

    // Resolve a conflicted file by taking one whole side.
    async 'POST /api/resolve'(b) {
      if (b.side !== 'ours' && b.side !== 'theirs') throw Object.assign(new Error('side must be ours or theirs'), { status: 400 });
      await g(['checkout', `--${b.side}`, '--', b.path]);
      await g(['add', '--', b.path]);
      return { ok: true };
    },

    async 'POST /api/discard'(b) {
      const tracked = b.paths.filter((p) => !b.untracked || !b.untracked.includes(p));
      const untracked = b.untracked || [];
      if (tracked.length) await g(['checkout', '--', ...tracked]);
      if (untracked.length) await g(['clean', '-f', '-q', '--', ...untracked]);
      return { ok: true };
    },

    async 'POST /api/commit'(b) {
      const msg = String(b.message || '').trim();
      if (!msg && !b.amend) throw Object.assign(new Error('Commit message is required'), { status: 400 });
      const args = ['commit', '--cleanup=strip'];
      if (b.amend) args.push('--amend');
      if (b.amend && !msg) args.push('--no-edit');
      else args.push('-F', '-');
      const res = await g(args, { input: msg + '\n' });
      return { ok: true, output: res.stdout.trim() };
    },

    async 'GET /api/last-commit-message'() {
      const res = await runGit(repo, ['log', '-1', '--format=%B']);
      return { message: res.code === 0 ? res.stdout.trim() : '' };
    },

    async 'POST /api/undo-commit'() {
      await g(['reset', '--soft', 'HEAD~1']);
      return { ok: true };
    },

    async 'POST /api/fetch'() {
      const res = await g(['fetch', '--all', '--prune']);
      return { ok: true, output: (res.stderr + res.stdout).trim() };
    },

    async 'POST /api/pull'() {
      // Respects the user's own pull.rebase / pull.ff config.
      const res = await g(['pull']);
      return { ok: true, output: (res.stdout + res.stderr).trim() };
    },

    async 'POST /api/push'(b) {
      const st = parseStatus((await g(['status', '--porcelain=v2', '--branch', '-z'])).stdout);
      let args;
      if (!st.upstream) {
        const remotes = (await g(['remote'])).stdout.split('\n').filter(Boolean);
        if (!remotes.length) throw Object.assign(new Error('This repository has no remote to push to.'), { status: 400 });
        const remote = remotes.includes('origin') ? 'origin' : remotes[0];
        args = ['push', '-u', remote, 'HEAD'];
      } else {
        args = ['push'];
      }
      if (b && b.force) args.splice(1, 0, '--force-with-lease');
      const res = await g(args);
      return { ok: true, output: (res.stdout + res.stderr).trim() };
    },

    async 'GET /api/branches'() {
      const fmt = ['%(refname)', '%(refname:short)', '%(upstream:short)', '%(upstream:track)', '%(committerdate:unix)', '%(HEAD)', '%(subject)'].join(FS);
      const res = await g(['for-each-ref', `--format=${fmt}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes']);
      const local = [];
      const remote = [];
      for (const line of res.stdout.split('\n')) {
        if (!line) continue;
        const [ref, name, upstream, track, time, head, subject] = line.split(FS);
        const item = { name, upstream, track, time: +time, current: head === '*', subject };
        if (ref.startsWith('refs/heads/')) local.push(item);
        else if (!ref.endsWith('/HEAD')) remote.push(item);
      }
      return { local, remote };
    },

    async 'POST /api/checkout'(b) {
      if (b.remote) {
        // Remote branch like origin/feature: create a local tracking branch.
        const localName = b.name.split('/').slice(1).join('/');
        const exists = await runGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`]);
        if (exists.code === 0) await g(['switch', localName]);
        else await g(['switch', '--track', b.name]);
      } else {
        await g(['switch', b.name]);
      }
      return { ok: true };
    },

    async 'POST /api/branch/create'(b) {
      const name = String(b.name || '').trim();
      if (!name) throw Object.assign(new Error('Branch name is required'), { status: 400 });
      await g(['check-ref-format', '--branch', name]);
      const args = b.checkout === false ? ['branch', name] : ['switch', '-c', name];
      if (b.from) args.push(b.from);
      await g(args);
      return { ok: true };
    },

    async 'POST /api/branch/delete'(b) {
      await g(['branch', b.force ? '-D' : '-d', b.name]);
      return { ok: true };
    },

    async 'POST /api/branch/rename'(b) {
      await g(['branch', '-m', b.name, b.newName]);
      return { ok: true };
    },

    async 'POST /api/merge'(b) {
      const res = await runGit(repo, ['merge', '--no-edit', b.name]);
      if (res.code !== 0) {
        const conflict = /CONFLICT/.test(res.stdout);
        if (conflict) return { ok: false, conflict: true, output: res.stdout.trim() };
        throw new GitError(res, ['merge']);
      }
      return { ok: true, output: res.stdout.trim() };
    },

    async 'POST /api/merge/abort'() {
      await g(['merge', '--abort']);
      return { ok: true };
    },

    // ---- rebase ----
    // Replays the current branch's commits on top of `onto`. Uncommitted work is
    // stashed and restored automatically (--autostash).
    async 'POST /api/rebase'(b) {
      const onto = String(b.onto || '').trim();
      if (!onto || onto.startsWith('-')) throw Object.assign(new Error('Pick a branch to rebase onto'), { status: 400 });
      await g(['rev-parse', '--verify', '--quiet', `${onto}^{commit}`]);
      const res = await runGit(repo, ['rebase', '--autostash', onto], { env: { GIT_EDITOR: 'true' } });
      if (res.code !== 0) {
        if (/CONFLICT|could not apply|Resolve all conflicts/i.test(res.stdout + res.stderr)) return { ok: false, conflict: true, output: (res.stdout + res.stderr).trim() };
        throw new GitError(res, ['rebase']);
      }
      return { ok: true, output: (res.stdout + res.stderr).trim() };
    },

    async 'GET /api/rebase/progress'() {
      const gitDir = path.resolve(repo, (await g(['rev-parse', '--git-dir'])).stdout.trim());
      const dir = ['rebase-merge', 'rebase-apply'].map((d) => path.join(gitDir, d)).find((d) => fs.existsSync(d));
      if (!dir) return { active: false };
      const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch { return ''; } };
      const step = parseInt(read('msgnum') || read('next'), 10) || 0;
      const total = parseInt(read('end') || read('last'), 10) || 0;
      const head = read('head-name').replace(/^refs\/heads\//, '');
      const ontoSha = read('onto');
      let onto = ontoSha.slice(0, 7);
      if (ontoSha) {
        const n = await runGit(repo, ['name-rev', '--name-only', '--exclude=tags/*', ontoSha]);
        if (n.code === 0 && n.stdout.trim() && n.stdout.trim() !== 'undefined') onto = n.stdout.trim().replace(/^remotes\//, '');
      }
      const msg = read('message').split('\n')[0];
      return { active: true, step, total, head, onto, message: msg };
    },

    async 'POST /api/rebase/continue'() {
      const res = await runGit(repo, ['rebase', '--continue'], { env: { GIT_EDITOR: 'true' } });
      if (res.code !== 0) {
        if (/CONFLICT|could not apply|Resolve all conflicts/i.test(res.stdout + res.stderr)) return { ok: false, conflict: true, output: (res.stdout + res.stderr).trim() };
        throw new GitError(res, ['rebase']);
      }
      return { ok: true, output: (res.stdout + res.stderr).trim() };
    },

    async 'POST /api/rebase/skip'() {
      const res = await runGit(repo, ['rebase', '--skip'], { env: { GIT_EDITOR: 'true' } });
      if (res.code !== 0) {
        if (/CONFLICT|could not apply/i.test(res.stdout + res.stderr)) return { ok: false, conflict: true, output: (res.stdout + res.stderr).trim() };
        throw new GitError(res, ['rebase']);
      }
      return { ok: true };
    },

    async 'POST /api/rebase/abort'() {
      await g(['rebase', '--abort']);
      return { ok: true };
    },

    async 'POST /api/merge/continue'() {
      await g(['commit', '--no-edit']);
      return { ok: true };
    },

    async 'GET /api/log'(q) {
      const skip = parseInt(q.skip || '0', 10) || 0;
      const limit = Math.min(parseInt(q.limit || '100', 10) || 100, 500);
      const fmt = ['%H', '%h', '%an', '%ae', '%at', '%D', '%P', '%s'].join(FS) + RS;
      const args = ['log', '--date-order', `--format=${fmt}`, `--skip=${skip}`, `-n`, String(limit)];
      if (q.ref) args.push(q.ref);
      if (q.search) args.push('-i', `--grep=${q.search}`);
      if (q.path) args.push('--', q.path);
      const res = await runGit(repo, args);
      if (res.code !== 0) {
        if (/does not have any commits|bad default revision/.test(res.stderr)) return { commits: [] };
        throw new GitError(res, args);
      }
      return { commits: parseLog(res.stdout) };
    },

    async 'GET /api/commit'(q) {
      if (!/^[0-9a-f]{4,64}$/i.test(q.sha || '')) throw Object.assign(new Error('bad sha'), { status: 400 });
      const fmt = ['%H', '%an', '%ae', '%at', '%P', '%B'].join(FS);
      const meta = await g(['show', '-s', `--format=${fmt}`, q.sha]);
      const [sha, author, email, time, parents, body] = meta.stdout.split(FS);
      // For merges, show the diff against the first parent.
      const diff = await g(['show', '--no-color', '--format=', '-m', '--first-parent', '--patch', q.sha]);
      return { sha, author, email, time: +time, parents: parents.split(' ').filter(Boolean), message: body.trim(), diff: diff.stdout, truncated: diff.truncated };
    },

    async 'POST /api/revert'(b) {
      await g(['revert', '--no-edit', b.sha]);
      return { ok: true };
    },

    async 'POST /api/cherry-pick'(b) {
      await g(['cherry-pick', b.sha]);
      return { ok: true };
    },

    async 'POST /api/tag'(b) {
      const args = ['tag'];
      if (b.message) args.push('-a', b.name, '-m', b.message);
      else args.push(b.name);
      args.push(b.sha);
      await g(args);
      return { ok: true };
    },

    // ---- visual data ----

    // All branches, newest first, for the branch map.
    async 'GET /api/graph'(q) {
      const limit = Math.min(parseInt(q.limit || '1500', 10) || 1500, 20000);
      const fmt = ['%H', '%P', '%an', '%at', '%D', '%s'].join(FS) + RS;
      const res = await runGit(repo, ['log', '--all', '--date-order', `--format=${fmt}`, '-n', String(limit)]);
      if (res.code !== 0) return { commits: [], head: null };
      const commits = res.stdout.split(RS).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
        const [sha, parents, author, time, refs, subject] = r.split(FS);
        return { sha, parents: parents ? parents.split(' ') : [], author, time: +time, refs: refs ? refs.split(', ').filter(Boolean) : [], subject };
      });
      const head = (await runGit(repo, ['rev-parse', 'HEAD'])).stdout.trim() || null;
      return { commits, head, limited: commits.length >= limit };
    },

    // Every commit on HEAD, oldest first, with the files it touched. Drives the time machine.
    async 'GET /api/timeline'(q) {
      const limit = Math.min(parseInt(q.limit || '10000', 10) || 10000, 50000);
      const res = await runGit(repo, ['log', 'HEAD', '--no-merges', '--no-renames', '--name-status', `--format=${RS}%H${FS}%an${FS}%ae${FS}%at${FS}%s`, '-n', String(limit)]);
      if (res.code !== 0) return { commits: [] };
      const commits = [];
      for (const block of res.stdout.split(RS)) {
        if (!block.trim()) continue;
        const lines = block.split('\n');
        const [sha, author, email, time, subject] = lines[0].split(FS);
        const changes = [];
        for (let i = 1; i < lines.length; i++) {
          const l = lines[i];
          if (!l) continue;
          const tab = l.indexOf('\t');
          if (tab < 0) continue;
          changes.push([l[0], l.slice(tab + 1)]);
        }
        commits.push({ sha: sha.slice(0, 10), author, email, time: +time, subject, changes });
      }
      commits.reverse();
      return { commits, truncated: commits.length >= limit };
    },

    // Compact per-commit stats + hot files, for the Pulse dashboard.
    async 'GET /api/stats'() {
      const res = await runGit(repo, ['log', 'HEAD', '--no-merges', '--numstat', `--format=${RS}%at${FS}%an`, '-n', '20000']);
      if (res.code !== 0) return { commits: [], authors: [], hot: [] };
      const authorIdx = new Map();
      const authors = [];
      const fileCount = new Map();
      const commits = [];
      for (const block of res.stdout.split(RS)) {
        if (!block.trim()) continue;
        const lines = block.split('\n');
        const [time, author] = lines[0].split(FS);
        if (!authorIdx.has(author)) { authorIdx.set(author, authors.length); authors.push(author); }
        let ins = 0;
        let del = 0;
        for (let i = 1; i < lines.length; i++) {
          const parts = lines[i].split('\t');
          if (parts.length < 3) continue;
          ins += parseInt(parts[0], 10) || 0;
          del += parseInt(parts[1], 10) || 0;
          const f = parts.slice(2).join('\t');
          if (f.includes(' => ')) continue;
          fileCount.set(f, (fileCount.get(f) || 0) + 1);
        }
        commits.push([+time, authorIdx.get(author), ins, del]);
      }
      const hot = [...fileCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
      return { commits, authors, hot };
    },

    // Current tree with file sizes, for the code map.
    async 'GET /api/tree'() {
      const res = await runGit(repo, ['ls-tree', '-r', '-l', '-z', 'HEAD']);
      if (res.code !== 0) return { files: [] };
      const files = [];
      for (const entry of res.stdout.split('\0')) {
        if (!entry) continue;
        const tab = entry.indexOf('\t');
        const meta = entry.slice(0, tab).split(/\s+/);
        if (meta[1] !== 'blob') continue;
        files.push([entry.slice(tab + 1), parseInt(meta[3], 10) || 0]);
      }
      return { files };
    },

    // Code ownership: knowledge/churn per file from history (cached per HEAD, incremental).
    async 'GET /api/ownership'() { return ownership.get(); },
    // Blame + commit timeline for one file or folder ('' = whole repo).
    async 'GET /api/ownership/detail'(q) {
      const p = String(q.path || '').replace(/^\/+/, '');
      if (p.startsWith('-') || p.split('/').includes('..')) throw Object.assign(new Error('bad path'), { status: 400 });
      return ownership.detail(p);
    },

    async 'GET /api/stash'() {
      const res = await runGit(repo, ['stash', 'list', `--format=%gd${FS}%gs${FS}%at`]);
      const stashes = res.stdout.split('\n').filter(Boolean).map((l) => {
        const [ref, subject, time] = l.split(FS);
        return { ref, subject, time: +time };
      });
      return { stashes };
    },

    async 'GET /api/stash/show'(q) {
      if (!/^stash@\{\d+\}$/.test(q.ref || '')) throw Object.assign(new Error('bad ref'), { status: 400 });
      const res = await g(['stash', 'show', '-p', '--include-untracked', '--no-color', q.ref]);
      return { diff: res.stdout };
    },

    async 'POST /api/stash/push'(b) {
      const args = ['stash', 'push', '--include-untracked'];
      if (b.message) args.push('-m', b.message);
      await g(args);
      return { ok: true };
    },

    async 'POST /api/stash/apply'(b) { await g(['stash', 'apply', b.ref]); return { ok: true }; },
    async 'POST /api/stash/pop'(b) { await g(['stash', 'pop', b.ref]); return { ok: true }; },
    async 'POST /api/stash/drop'(b) { await g(['stash', 'drop', b.ref]); return { ok: true }; },
  };
}

// ---------- HTTP ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 10 * 1024 * 1024) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function startServer({ repo, port = 0, onListening }) {
  const token = crypto.randomBytes(24).toString('hex');
  const api = makeApi(repo);
  let lastPing = Date.now();
  let actualPort;

  // ---- live updates: watch the repo and push events to open tabs (Server-Sent Events) ----
  const clients = new Set();
  let pending = { worktree: false, git: false, files: new Set() };
  let flushTimer = null;
  function queueEvent(kind, file) {
    pending[kind] = true;
    if (file && pending.files.size < 20) pending.files.add(file);
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      const payload = JSON.stringify({ worktree: pending.worktree, git: pending.git, files: [...pending.files], at: Date.now() });
      pending = { worktree: false, git: false, files: new Set() };
      for (const c of clients) c.write(`data: ${payload}\n\n`);
    }, 250);
  }
  let watcher = null;
  function startWatching() {
    if (watcher || !clients.size) return;
    try {
      watcher = fs.watch(repo, { recursive: true }, (evt, name) => {
        if (!name) return queueEvent('worktree');
        const f = String(name).split(path.sep).join('/');
        if (f === '.git' || f.startsWith('.git/')) {
          // Only care about things that change what the UI shows.
          if (/^\.git\/(HEAD|index|refs\/|packed-refs|MERGE_HEAD|logs\/HEAD)/.test(f) && !f.endsWith('.lock')) queueEvent('git');
          return;
        }
        if (/(^|\/)node_modules\//.test(f)) return;
        queueEvent('worktree', f);
      });
      watcher.on('error', () => { try { watcher.close(); } catch {} watcher = null; });
    } catch {
      watcher = null; // recursive watch unsupported: the UI falls back to polling
    }
  }
  function stopWatchingIfIdle() {
    if (!clients.size && watcher) { try { watcher.close(); } catch {} watcher = null; }
  }

  const server = http.createServer(async (req, res) => {
    // Block DNS-rebinding: only accept our own loopback host names.
    const host = (req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${actualPort}` && host !== `localhost:${actualPort}`) return send(res, 403, { error: 'forbidden host' });

    const url = new URL(req.url, `http://${host}`);
    if (url.pathname === '/api/events') {
      // EventSource cannot send headers, so this one endpoint takes the token as a query value.
      if (url.searchParams.get('t') !== token) return send(res, 401, { error: 'bad token' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ hello: true, watching: true })}\n\n`);
      clients.add(res);
      startWatching();
      if (!watcher) res.write(`data: ${JSON.stringify({ watching: false })}\n\n`);
      const keep = setInterval(() => { res.write(': keep-alive\n\n'); lastPing = Date.now(); }, 20000);
      req.on('close', () => { clearInterval(keep); clients.delete(res); stopWatchingIfIdle(); });
      lastPing = Date.now();
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-gitface-token'] !== token) return send(res, 401, { error: 'bad token' });
      lastPing = Date.now();
      if (url.pathname === '/api/ping') return send(res, 200, { ok: true });
      if (url.pathname === '/api/quit' && req.method === 'POST') { send(res, 200, { ok: true }); setTimeout(() => process.exit(0), 100); return; }
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: 'not found' });
      try {
        const input = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
        if (input.paths && (!Array.isArray(input.paths) || input.paths.some((p) => typeof p !== 'string'))) throw Object.assign(new Error('bad paths'), { status: 400 });
        const out = await handler(input);
        return send(res, 200, out);
      } catch (e) {
        return send(res, e.status || 500, { error: e.message || String(e) });
      }
    }

    // Static files
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.normalize(path.join(PUBLIC_DIR, file));
    if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(full, (err, data) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      send(res, 200, data, MIME[path.extname(full)] || 'application/octet-stream');
    });
  });

  server.listen(port, '127.0.0.1', () => {
    actualPort = server.address().port;
    const url = `http://127.0.0.1:${actualPort}/?t=${token}`;
    if (onListening) onListening(url, actualPort);
  });

  return {
    server,
    token,
    idleCheck(ms = IDLE_SHUTDOWN_MS) {
      setInterval(() => { if (Date.now() - lastPing > ms) process.exit(0); }, 15000).unref();
    },
  };
}

module.exports = { startServer, parseStatus, parseLog, remoteWebUrl, runGit };
