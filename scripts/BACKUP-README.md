# ZVXAY Panel — automatic GitHub backup (no-card fix for restart data loss)

## Problem

Render free tier has no persistent disk. Every restart wipes `DATA_DIR`:
- panel database `db.json` (panel accounts, servers, `ptla_` API key)
- bot database `bot-database/users.json`, `servers.json`, `settings.json`, `codes.json`
  (this is where the 280 bot users live)
- uploaded bot files under `servers/<id>/`

That is why a manual restore (280 users) was wiped back to 3 users by the
next restart. A persistent disk (card on file) is still the permanent fix —
this backup is the strongest fix that needs no card.

## How it works

`scripts/github-backup.js` (Node built-ins only, no new dependency):
- **backup** — every 5 minutes it uploads changed files to a PRIVATE GitHub
  repo (`panel-backup/db.json`, `panel-backup/bot-database/*.json`,
  `panel-backup/servers/<id>/...`). Unchanged files are skipped via a
  `manifest.json` of sha256 hashes. `server.log`, `.local` venvs,
  `node_modules`, `__pycache__` and files over 2 MB are skipped.
- **restore** — on every container start (`start.sh`, before the bot starts)
  it downloads any file that is **missing locally**. It NEVER overwrites a
  file that already exists.

## Setup (user does these 2 things)

1. **Private repo** — on GitHub, create an EMPTY **private** repo, e.g.
   `raunak26rajput-cyber/zvxay-panel-backup`. It MUST be private: `db.json`
   holds password hashes and the panel API key. Never use the public
   `zvxay-panel-v2` repo for this.
2. **Token** — GitHub → Settings → Developer settings → Personal access
   tokens → **Fine-grained token**: repository access = only the backup
   repo, permissions = Contents: Read and write. (A classic PAT with the
   `repo` scope also works.) Send it via the secure entry — never in chat.

Then set these 3 env vars on the Render service `zvxay-panel-v2`
(Dashboard → Environment, token as a secret):
- `BACKUP_GITHUB_TOKEN` = the token
- `BACKUP_GITHUB_REPO` = `raunak26rajput-cyber/zvxay-panel-backup`
- `BACKUP_BRANCH` = `main` (only if the repo's default branch is `main`)

## Deploy order — important

1. Push this code to GitHub and let Render deploy it. The deploy itself
   wipes the data one last time — that is expected.
2. **Only after the deploy is live**, restore the 280-user database once
   via the bot (Admin Panel → Restore Database → `users.json`, then
   `servers.json`, `settings.json`, `codes.json`).
3. Within 5 minutes the backup loop uploads it to the private repo.
   From then on, every restart auto-restores it — no more manual restores.

Do NOT restore before step 1: a deploy in between would wipe it again.

## Verify it works

- Render logs should show `[backup] uploaded panel-backup/db.json ...`
  within ~5 minutes of the restore, then `[backup] done: 0 uploaded,
  N unchanged` on later passes.
- After the next restart, logs should show `[restore] restored ...`
  and the user count should come back by itself.
- To test safely before trusting it: `node scripts/test-backup.js`
  runs the whole round trip against a fake GitHub API on localhost
  (no network, no token). It passed on 2026-11-11: 6 files backed up,
  280-user `db.json` restored byte-identical, restore refused to
  overwrite an existing local file.
