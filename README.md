# Git Face

**A git client in your browser, opened from any repo with `git open`.**

Git Face is a friendly front end for git in the spirit of GitHub Desktop, wrapped in a live "intel console" dashboard. It runs your own `git` command under the hood, so it works with **any remote**: GitHub, GitLab.com, a **self-hosted GitLab**, Bitbucket or a plain SSH server. It uses whatever sign-in git already uses (SSH keys, Git Credential Manager, your keychain) and never sees or stores a password.

![Ops command centre](docs/ops.png)

---

## Contents

1. [Requirements](#requirements)
2. [Install](#install)
3. [Opening a repo](#opening-a-repo)
4. [The screen at a glance](#the-screen-at-a-glance)
5. [Ops](#ops)
6. [Work: changes, commits, history, branches, stash](#work)
7. [Replay](#replay)
8. [Map](#map)
9. [Pulse](#pulse)
10. [Ownership](#ownership)
11. [Switching branches from anywhere](#switching-branches-from-anywhere)
12. [Rebase](#rebase)
13. [Push, pull and fetch](#push-pull-and-fetch)
14. [Live watching](#live-watching)
15. [GitHub, GitLab and self-hosted remotes](#github-gitlab-and-self-hosted-remotes)
16. [Passwords, tokens and SSH](#passwords-tokens-and-ssh)
17. [Keyboard and mouse](#keyboard-and-mouse)
18. [Updating](#updating)
19. [Troubleshooting](#troubleshooting)
20. [Security](#security)
21. [How it works and project layout](#how-it-works-and-project-layout)

---

## Requirements

- **Node.js 18 or newer** ([nodejs.org](https://nodejs.org), the LTS version is fine). npm comes with it.
- **git** ([git-scm.com](https://git-scm.com); on Windows this is Git for Windows).
- Any modern browser (Chrome, Edge, Firefox, Safari).

Check them with:

```sh
node -v
git --version
```

Git Face has **no other dependencies**. There is nothing to `npm install` and no build step.

---

## Install

Unzip `git-face.zip` somewhere permanent, for example `C:\Users\you\Documents\Projects\git-face` or `~/tools/git-face`. The installer links the `git open` command to that folder, so if you move it later, run the installer again.

### Windows (Command Prompt or PowerShell)

```bat
cd C:\Users\you\Documents\Projects\git-face
install.cmd
```

Or just double-click `install.cmd` in Explorer.

It checks for Node and git, then runs `npm install -g` on the folder, which puts a `git-open` command in npm's global folder (already on your PATH if Node was installed normally). **Open a new terminal** afterwards so the PATH change is picked up.

> `./install.sh` does not work in Command Prompt. That script is for macOS and Linux.

### macOS and Linux

```sh
cd ~/tools/git-face
sh install.sh
```

It links `bin/git-open` into a folder already on your PATH (`~/.local/bin`, `~/bin`, `/opt/homebrew/bin` or `/usr/local/bin`). If none is suitable, it uses `~/.local/bin` and adds that to your shell's startup file. Open a new terminal, or run the `source` command it prints.

To choose the folder yourself: `sh install.sh /some/dir/on/path`.

### Any OS with npm

From inside the `git-face` folder:

```sh
npm install -g .
```

### Check it worked

```sh
git open --help
```

Because the command is called `git-open` and it's on your PATH, git treats it as a git subcommand, so `git open` works just like `git status`.

---

## Opening a repo

```sh
cd path/to/any/repo
git open
```

A browser tab opens on Git Face for that repository. It works from any sub-folder of the repo.

| Command | What it does |
|---|---|
| `git open` | Open Git Face for the repo you're in |
| `git open path/to/repo` | Open a different repo |
| `git open --no-browser` | Start it and print the URL instead of opening a browser |
| `git open --fg` | Run in the foreground in this terminal (Ctrl+C to stop). Useful if git needs to ask you for a password |
| `git open --port 4321` | Use a fixed port instead of a random free one |
| `git open --help` | Show help |

**One server per repo.** Running `git open` again in the same repo reuses the server that's already running. Each repo you open gets its own server and tab, so you can have several open at once.

**It stops by itself.** The server runs in the background and quits about **3 minutes after you close its tab**. There's nothing to shut down.

---

## The screen at a glance

- **Top bar:** repository name, **current branch** (click to switch, see below), the **sync button** (Fetch / Pull / Push / Publish), a sparkline of commits over the last 30 days, the **Live** indicator, and links to open the repo or create a merge request on GitLab/GitHub.
- **Left rail:** switches between the six views, **Ops**, **Work**, **Map**, **Replay**, **Pulse** and **Own**.
- **Bottom status bar:** the remote host (**LINK**), branch and HEAD with ahead/behind counts, a **scrolling ticker** of the latest events, a UTC clock, and the **Git Face version** that's running.

The app remembers which view and tab you were on last time.

---

## Ops

![Ops](docs/ops.png)

The command centre, and the first screen you see. Five panels, all live:

| Panel | Shows |
|---|---|
| **Event feed** (FD-01) | A timestamped log of everything that happens: `COMMIT`, `FS` (file changes on disk), `REF` (branch switches, ref updates), `SYNC` (fetch, incoming commits), `OP` (actions you took), `ALERT` (errors from git), `SYS` (session info). It starts with the last 20 commits. New events flash in at the top. |
| **Repo growth // Replay** (RP-02) | The Replay view, showing the repo as it is now. See [Replay](#replay). |
| **Telemetry** (TL-03) | A readout of the repo's state: branch, HEAD, upstream, ahead/behind, changed and staged files, conflicts, stashes, merge/rebase state, remote host, platform, your git identity, total commits, time since the last commit and last fetch, watcher status and session time. Values turn amber or red when something needs attention. |
| **Branch network** (BN-04) | The Map view in miniature. See [Map](#map). |
| **Commit rate / operators** (OP-05) | Commits in the last 24 hours, 7 days, 30 days and all time, a 60-day bar chart, and every contributor with their commit count and when they were last active (green light = active in the last week). |

Everything you need to actually *do* git things is in **Work**.

---

## Work

![Work: history](docs/work-history.png)

The everyday git screen. It has four tabs.

### Changes

- **Staged** and **Changes** lists, with a status badge on each file: **M** modified, **A**/**+** new, **D** deleted, **R** renamed, **U** conflicted.
- Click a file to see its diff with line numbers.
- **Stage** a file with **+**, by double-clicking it, or with **Stage file** above the diff. **Unstage** with **−**.
- **Stage hunk / Unstage hunk** buttons on each block of the diff let you commit only part of a file.
- **Discard** (↺) throws away a file's unstaged changes. It asks first, because this can't be undone.
- **Stage all**, **Unstage all** and **Stash** (stash everything) sit on the list headers.

**Committing:** write a summary (required) and an optional description, then click **Commit to ‹branch›** or press **Ctrl+Enter** (**Cmd+Enter** on Mac).

- **Amend last commit** fills in the previous message and replaces that commit.
- **Undo last commit** (shown when the last commit hasn't been pushed) removes the commit and puts its changes back in Staged, so nothing is lost. The message is restored too.

**Merge conflicts:** while a merge is in progress, a banner shows how many files are conflicted.

- Click a conflicted file to see it with **your side** and the **incoming side** highlighted.
- Fix it in your editor and click **Mark resolved**. It warns you if conflict markers are still in the file.
- Or take a whole side with **Use my version** / **Use their version**.
- When every file is resolved, **Commit merge** finishes it. **Abort merge** puts everything back as it was.

Rebases and cherry-picks in progress are detected too. Finish those from the terminal.

### History

- Every commit on the current branch, with **branch lines drawn alongside** so merges and forks are visible. Each row shows the author, age, short SHA and any branch or tag labels.
- **Search** commit messages.
- Click a commit to see its full message, author and every file it changed.
- Commit actions: **Create branch from here**, **Add tag**, **Cherry-pick onto current branch**, **Revert this commit**, and **View on GitLab/GitHub**. Click the SHA to copy it.

### Branches

- Local branches (with ahead/behind counts against their upstream) and remote branches, newest first, with a filter box.
- Click a branch to switch to it. Clicking a remote branch creates a local tracking branch.
- Hover a branch to **rebase the current branch onto it** (⤴, see [Rebase](#rebase)), **merge it into the current branch** (⤵), **rename** it or **delete** it. Delete only removes the local copy, and it refuses to delete unmerged work unless you tick the box.
- **New branch** creates a branch from where you are and switches to it. Uncommitted changes come with you.

### Stash

- **Stash changes** puts all uncommitted work aside, including new files, with an optional message.
- Click a stash to see what's in it, then choose **Pop** (restore and remove), **Apply** (restore and keep) or **Delete**.

---

## Replay

![Replay](docs/replay.png)

The history of the repo as a living network:

- Each **folder** is a node, linked to its parent folder.
- Each **file** is a dot circling its folder, coloured by file type (see the legend).
- Each **author** is a labelled marker that moves to the files they touch, with beams showing what changed: **green** added, **amber** changed, **red** deleted.

**It opens on the present**, with every commit already applied and nothing moving. To watch it grow:

- **↺ Replay** rewinds to the first commit and plays forward. **❚❚ Pause** / **▶ Play** pause and resume.
- **½× 1× 4× 16×** change the speed.
- **Drag the timeline** at the bottom to jump to any point. The bars show how much changed at each point, with the year marked.
- **Drag** to pan and **scroll** to zoom. **Fit** re-centres the view.
- Hover a dot to see the file's path. Click a commit in the feed (bottom left) to open it in History.

The layout settles and then stays still. It only moves while something is changing. When you're at the present and you commit, the new commit animates in. Files you're editing but haven't committed light up live too.

Replay follows the current branch (up to the 10,000 most recent commits) and skips merge commits, since their changes are already shown by the commits they merge.

---

## Map

![Map](docs/map.png)

Every branch and commit in the repo, laid out like a metro map with time running left to right.

- Each **lane** is a line of work. Lines fork where branches start and join where they merge.
- **Filled dots** are commits, **hollow dots** are merges, and the **★ pulsing dot** is where you are (HEAD).
- **Labels** mark local branches, remote branches (dimmer) and tags (amber).
- The **date ruler** along the top shows when commits happened. Zoom in to see commit messages.
- **Drag** to pan, **scroll** to zoom, **click** a commit to open it in History.
- **Jump to HEAD** and **Fit all** move the camera. The **minimap** (bottom right) shows the whole graph. Click or drag in it to move around.
- **300 / 1.5k / 6k** choose how many recent commits to load.

New commits, from you or arriving through a fetch, pop in with a ripple and the camera glides to them (unless you've just moved it yourself).

---

## Pulse

![Pulse](docs/pulse.png)

Statistics for the current branch. Hover anything for exact numbers.

- **Headline numbers:** commits, contributors, files and size in HEAD, lines added and removed, and project age.
- **Activity:** a calendar heatmap of commits per day over the last year.
- **Commits over time:** per day, week or month depending on how old the repo is.
- **When work happens:** commits by weekday and hour, in your local time.
- **Top contributors** and **Hot files** (the files changed most often).
- **Code map:** every file in HEAD as a box sized by bytes and coloured by type, grouped by folder. Click a folder to zoom in and use the breadcrumb to go back up.

---

## Ownership

![Ownership heatmap](docs/ownership.png)

**Own** in the left rail shows who knows which parts of the code, where the code is changing most, and where only one person understands it. It combines two sources:

- **History (the whole repo, fast).** One pass over the commit history gives each file a *knowledge* score per person: the lines they added and changed, with recent work counting more (a one-year half-life, so a file you rewrote last month is "yours" more than one you wrote five years ago). Renames are followed. It also counts *churn*, with the last 90 days weighted most.
- **Blame (what you select, accurate).** For the file or folder you pick, `git blame` counts who wrote the lines that exist today, and how old those lines are. Folders blame their 24 busiest files so it stays quick.

**Heatmap.** Files are boxes sized by bytes and grouped by folder, like the Pulse code map. Click a folder's name to zoom in, click a file to select it, and use the breadcrumb to go back. The buttons in the toolbar change what the colour means:

| Mode | Colour shows |
|---|---|
| **Hotspots** | Recent churn, from cool green to red. Hot files are where bugs and merge conflicts tend to happen. |
| **Bus factor** | How many people hold over half the knowledge. **Red = 1** (one person; stronger red means more dominant), amber = 2, green = 3 or more. Folder headers show their own bus factor. |
| **Owners** | Who knows each file best, one colour per person, brighter when they dominate it. |
| **Knowledge loss** | How much of the knowledge sits with people who haven't committed for a year (relative to the newest commit), so nobody active may understand it. |
| **One person** | Pick someone from the drop-down (or click their name under *Who knows what*) to see how much of each file they know. |

**Side panel** (for the selected file, folder or the whole repo): bus factor, hotness, size, number of changes, last change; **Knowledge** per person from history; **Lines alive today** from blame, with an age bar; and **Activity**, a monthly commit chart for the last two years coloured by the most active people.

**Lists underneath:**

- **Hotspots:** the busiest files lately, with their main owner and bus factor.
- **Bus factor risks:** folders where one person holds over half the knowledge, most important first (bigger, busier, more one-sided).
- **Who knows what:** the top people, their share of all knowledge, when they last committed, and the folders they know best. Click a folder to jump to it.

Headline numbers along the top: the repo's bus factor, the share of files with a single owner, knowledge held by inactive people, the top expert, and how many commits were scanned.

![Ownership lists](docs/ownership-lists.png)

**Speed on large repos.** The history pass reads the latest 30,000 commits once and is then cached for that HEAD. When you commit or pull, only the new commits are read. As a guide, a repo with 40,000 commits and 10,600 files takes about 3 seconds the first time and 0.1 seconds after a new commit. Blame runs only for what you select, is capped at 24 files and 15 seconds, and is cached too.

**Good to know**

- Names come from the commit author, after your `.mailmap`. If someone commits under two names, add a `.mailmap` to merge them.
- Knowledge is an estimate from who changed what, not a measure of skill. Bulk changes (formatting, generated files, vendored code) inflate it. Blame ignores whitespace-only changes.
- Binary files are counted in history but skipped by blame.

---

## Switching branches from anywhere

![Branch switcher](docs/branch-switcher.png)

Click the **Current branch** box in the top bar, from any view.

- Type to filter, then click a branch or press **Enter**.
- **Remote only** branches are listed too. Picking one checks it out as a local tracking branch.
- **New** creates a branch with the name you typed and switches to it.
- Hover a branch and click **Rebase onto** to rebase the current branch onto it (see [Rebase](#rebase)).
- **Esc** or clicking outside closes the menu.

If switching would overwrite uncommitted changes, Git Face offers to **stash them and switch**. Get them back later from Work → Stash.

---

## Rebase

Rebasing moves your branch so it starts from the tip of another branch. Your commits are replayed one by one on top of it, giving a straight history with no merge commit. A typical use: your feature branch is behind `main`, and you want it up to date before opening a merge request.

![Rebase onto, in the branch switcher](docs/rebase-menu.png)

**Start a rebase** from either place:

- **Branch switcher** (top bar, any view): hover the branch to rebase onto, such as `main`, and click **Rebase onto**.
- **Work → Branches:** hover the branch and click **⤴**. Remote branches work too (for example `origin/main` after a Fetch).

Git Face explains what will happen and asks you to confirm. Uncommitted changes are stashed for the rebase and put back afterwards (`git rebase --autostash`).

**If a commit conflicts**, the rebase pauses and Git Face opens Work → Changes with a banner:

![A rebase paused on a conflict](docs/rebase-conflict.png)

> **Rebase in progress.** feature/login onto main, commit 2 of 5. Replaying: "Add login form"

- Click a conflicted file to see it. During a rebase, **blue** is the branch you're rebasing onto and **green** is your commit being replayed (git swaps "ours" and "theirs" in a rebase; Git Face handles that for you).
- Fix it in your editor, or click **Use my commit's version** / **Use main's version**, then **Mark resolved**.
- **Continue** replays the next commit. It's greyed out until every conflict is resolved.
- **Skip commit** leaves that one commit out and carries on.
- **Abort rebase** puts your branch back exactly as it was before you started.

**After rebasing a branch you'd already pushed**, its commits have new IDs, so the remote still has the old ones. The sync button changes to **Force push** instead of Pull (pulling would merge the old commits back in). Force push uses `--force-with-lease`, which refuses if someone else pushed to that branch since your last fetch. If you push normally and the remote rejects it, Git Face also offers a force push.

Only rebase branches that you alone work on. Rebasing a shared branch rewrites history other people have built on.

---

## Push, pull and fetch

The **sync button** in the top bar changes to fit the situation:

| It says | Because | Clicking it runs |
|---|---|---|
| **Fetch origin** | You're up to date | `git fetch --all --prune` |
| **Pull origin ↓n** | The remote has commits you don't | `git pull` |
| **Push origin ↑n** | You have commits the remote doesn't | `git push` |
| **Publish branch** | The branch isn't on the remote yet | `git push -u origin HEAD` |
| **Force push ↑n** | You rebased a branch that was already pushed | `git push --force-with-lease` |
| **No remote** | The repo has no remote | nothing |

- **Pull** uses your own git settings (`pull.rebase`, `pull.ff`). If git refuses because the branches have diverged, the message tells you what to set, or pull from the terminal.
- Git Face also **fetches in the background every 5 minutes** while the tab is visible, so the ahead/behind counts stay current.
- Output and errors from git appear as pop-up messages (click to dismiss) and in the Ops event feed.

---

## Live watching

Git Face watches the repo's folder on disk. The **Live** light in the top bar is green while it's watching, and it flashes with the name of the file that just changed.

Changes made **anywhere** show up within about a second: saving in your editor, committing or switching branches in the terminal, a fetch, a merge. The file lists, telemetry, ticker, Map, Replay and Pulse all update without a refresh.

`node_modules` folders are ignored. If the system can't watch the folder, the light turns amber (**Polling**) and Git Face falls back to checking every few seconds.

---

## GitHub, GitLab and self-hosted remotes

Git Face reads the `origin` remote (or the first remote if there's no `origin`) and turns it into a web link. SSH, `ssh://` with a custom port, and HTTPS URLs all work, and any username or token in the URL is stripped:

| Remote URL | Web link |
|---|---|
| `git@gitlab.mycorp.io:team/app.git` | `https://gitlab.mycorp.io/team/app` |
| `ssh://git@gitlab.mycorp.io:2222/team/sub/app.git` | `https://gitlab.mycorp.io/team/sub/app` |
| `https://user:token@gitlab.mycorp.io/team/app.git` | `https://gitlab.mycorp.io/team/app` |
| `git@github.com:me/app.git` | `https://github.com/me/app` |

These links appear in the top bar (**Open on GitLab**, **Create merge request** for the current branch) and on each commit (**View on GitLab**).

**Which site is it?** A host with "github" in its name is treated as GitHub, and one with "gitlab" as GitLab. **Any other host is assumed to be a self-hosted GitLab.** To override that for a repo:

```sh
git config gitface.hosttype gitlab    # GitLab links (merge requests, /-/commit/...)
git config gitface.hosttype github    # GitHub links (pull requests, /commit/...)
git config gitface.hosttype other     # no merge/pull request link
```

Add `--global` to set it for every repo.

---

## Passwords, tokens and SSH

Git Face runs git in the background with no terminal attached, so **git can't stop and ask you for a password**. It's told not to try, so an operation that needs a password fails with a clear message instead of hanging.

Set up sign-in once and pushes and pulls just work:

**HTTPS with a token (common for self-hosted GitLab)**
- **Windows:** Git for Windows includes Git Credential Manager. Push once from a terminal (`git push`), sign in, and it's remembered. Check it's on with `git config --global credential.helper` (it should say `manager`).
- **macOS:** `git config --global credential.helper osxkeychain`
- **Linux:** `git config --global credential.helper libsecret` (or `store`, which saves in plain text)
- For GitLab, use a **personal access token** with `read_repository` and `write_repository` scopes as the password.

**SSH keys**
- Load your key into the SSH agent (`ssh-add ~/.ssh/id_ed25519`). On Windows, start the "OpenSSH Authentication Agent" service first. On macOS, add `UseKeychain yes` to `~/.ssh/config`.
- Keys without a passphrase work with no extra setup.

**Or** run `git open --fg`, so the server shares your terminal and git can prompt you there.

---

## Keyboard and mouse

| Where | Action | Does |
|---|---|---|
| Work → Changes | **Ctrl/Cmd + Enter** | Commit |
| Work → Changes | Double-click a file | Stage / unstage it |
| Branch menu | Type, then **Enter** | Switch to the first match, or create a branch |
| Anywhere | **Esc** | Close a dialog or the branch menu |
| Map, Replay | Drag / scroll | Pan / zoom |
| Map | Click a commit | Open it in History |
| Map | Click/drag the minimap | Jump around |
| Pulse code map | Click a folder | Zoom in |
| Bottom ticker | Hover | Pause the scrolling |

---

## Updating

1. Unzip the new `git-face.zip` **over your existing folder**, replacing the files.
2. Run `git open` in your repo.

You don't need to reinstall. If an older version's server is still running for that repo, `git open` notices the version is different, stops it and starts the new one. The version that's running is shown at the bottom right of the status bar (**GIT FACE v…**).

Run the installer again only if you moved the folder.

---

## Troubleshooting

**`git: 'open' is not a git command`**
The installer hasn't put `git-open` on your PATH, or the terminal was opened before it did. Open a new terminal and try `git-open --help`. On Windows, re-run `install.cmd` and check `npm prefix -g` is on your PATH. On macOS/Linux, check the folder `install.sh` printed is on your PATH.

**`'.' is not recognized` / `'bash' is not recognized` on Windows**
You ran `./install.sh` in Command Prompt. Use `install.cmd` instead.

**"Git Face needs Node.js 18 or newer"**
Install the LTS version from nodejs.org, open a new terminal and run the installer again.

**I updated but still see the old version**
Check the version in the bottom-right corner. If it's old, close every Git Face tab for that repo, wait about 3 minutes for the old server to stop, and run `git open` again. Files are always served fresh, so a browser refresh isn't needed.

**"Git Face server is not running" / Disconnected**
The server stopped (the tab was closed for a few minutes, or the computer slept). Run `git open` again.

**Push or pull fails with an authentication error**
See [Passwords, tokens and SSH](#passwords-tokens-and-ssh). Pushing once from a terminal usually stores the credentials. Or use `git open --fg`.

**Pull says the branches have diverged**
Git needs to know whether to merge or rebase. Pick one once: `git config --global pull.rebase false` (merge) or `true` (rebase).

**"Git identity not set" message**
Git doesn't know who you are for commits:
```sh
git config --global user.name "Your Name"
git config --global user.email you@example.com
```

**The Live light is amber ("Polling")**
Your system couldn't watch the folder (very large repos can hit OS limits on Linux). Everything still works, it just updates every few seconds instead of instantly.

**Fonts look different offline**
The monospace font (JetBrains Mono) loads from Google Fonts when you're online. Offline, it falls back to Consolas or your system's monospace font. Nothing else needs the internet.

**Map or Replay is slow on a huge repo**
Choose **300** on the Map. Replay loads up to the 10,000 most recent commits on the current branch.

**I want the plain, light look back**
Remove the `theme.css` line from `public/index.html`.

---

## Security

- The server listens on **127.0.0.1 only**, so other computers can't reach it.
- Every request needs a **random token** created for that session. It's passed to your browser in the URL and kept in that tab only.
- Requests with an unexpected `Host` header are refused, which blocks DNS-rebinding attacks from websites.
- Git Face runs the same git commands you would. It doesn't send your code or credentials anywhere. The only outside request is the Google Fonts stylesheet.

---

## How it works and project layout

`git open` finds the repo root, starts a small Node HTTP server in the background (or reuses the one already running, recorded in `.git/gitface.json`), and opens your browser. Every button in the UI calls the server, which runs the matching `git` command in your repo and returns the result. A file watcher pushes change events to the page over Server-Sent Events.

```
git-face/
├── bin/git-open        the `git open` command: start or reuse the server, open the browser
├── server.js           local HTTP server: runs git, serves the UI, watches files
├── ownership.js        code ownership: history scan (cached, incremental) and blame
├── public/
│   ├── index.html      page layout
│   ├── app.js          Work view, top bar, branch menu, live updates, event log
│   ├── style.css       base styles
│   ├── theme.css       the black monospace console theme
│   └── viz/
│       ├── lanes.js    shared helpers: branch-lane layout, colours
│       ├── ops.js      Ops command centre
│       ├── replay.js   Replay network animation
│       ├── map.js      branch/commit map
│       ├── pulse.js    statistics and code map
│       └── own.js      ownership heatmap, bus factor, who knows what
├── docs/               screenshots used in this README
├── install.cmd         Windows installer
├── install.sh          macOS / Linux installer
└── package.json        name, version and the `git-open` command for npm
```

There are no dependencies and no build step. Edit a file in `public/` and reload the tab to see the change. Changes to `server.js` take effect the next time the server starts.
