'use strict';

/**
 * ZVXAY Panel — GitHub backup / restore.
 *
 * Problem it fixes: on Render's free tier the panel runs on an ephemeral
 * disk, so every restart wipes DATA_DIR — the panel database (db.json),
 * the bot's database (bot-database/*.json: users, servers, settings,
 * codes) and the uploaded bot files under servers/<id>/. A restore done
 * by hand is wiped again by the next restart.
 *
 * This script copies those files into a PRIVATE GitHub repo every few
 * minutes (backup) and puts them back when they are missing (restore).
 * It uses only the GitHub Contents API and Node's built-in fetch — no
 * new dependency. It never prints the token.
 *
 * Usage (env first):
 *   BACKUP_GITHUB_TOKEN=ghp_... BACKUP_GITHUB_REPO=owner/repo \
 *     node scripts/github-backup.js backup    # one backup pass now
 *   BACKUP_GITHUB_TOKEN=... BACKUP_GITHUB_REPO=owner/repo \
 *     node scripts/github-backup.js restore   # restore missing files only
 *   BACKUP_GITHUB_TOKEN=... BACKUP_GITHUB_REPO=owner/repo \
 *     node scripts/github-backup.js loop      # backup every N minutes
 *
 * Env vars:
 *   BACKUP_GITHUB_TOKEN    (required) classic PAT or fine-grained token
 *                          with Contents read+write on the backup repo.
 *   BACKUP_GITHUB_REPO     (required) "owner/repo" — MUST be private:
 *                          db.json holds password hashes + the ptla_ key.
 *   BACKUP_BRANCH          default "main"
 *   BACKUP_PREFIX          default "panel-backup" (folder inside the repo)
 *   BACKUP_INTERVAL_MINUTES default 5
 *   DATA_DIR               same resolution as start.sh (env, else /data
 *                          if it exists, else ./data next to server.js)
 *
 * Safety rules:
 *   - restore NEVER overwrites a file that already exists locally.
 *   - backup NEVER deletes anything from the repo.
 *   - server.log, .local (pip venv), node_modules, __pycache__ and
 *     files over 2 MB are skipped (logs/venvs are re-created on start).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN = (process.env.BACKUP_GITHUB_TOKEN || '').trim();
const REPO = (process.env.BACKUP_GITHUB_REPO || '').trim();
const BRANCH = (process.env.BACKUP_BRANCH || 'main').trim();
const PREFIX = (process.env.BACKUP_PREFIX || 'panel-backup').replace(/^\/+|\/+$/g, '');
const INTERVAL_MIN = Math.max(1, Number(process.env.BACKUP_INTERVAL_MINUTES || 5) || 5);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

const API_BASE = process.env.BACKUP_GITHUB_API || 'https://api.github.com';

function resolveDataDir() {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (fs.existsSync('/data')) return '/data';
  return path.join(__dirname, '..', 'data');
}
const DATA_DIR = resolveDataDir();

const SKIP_DIRS = new Set(['.local', 'node_modules', '__pycache__', '.git']);
const SKIP_FILES = new Set(['server.log', 'db.json.tmp']);

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/* Collect the files worth backing up, as { repoPath, localPath }. */
function collectFiles() {
  const out = [];
  const add = (localPath, repoPath) => {
    try {
      const st = fs.statSync(localPath);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
      if (SKIP_FILES.has(path.basename(localPath))) return;
      out.push({ localPath, repoPath });
    } catch { /* missing file: nothing to back up */ }
  };

  add(path.join(DATA_DIR, 'db.json'), `${PREFIX}/db.json`);
  for (const name of ['users.json', 'servers.json', 'settings.json', 'codes.json']) {
    add(path.join(DATA_DIR, 'bot-database', name), `${PREFIX}/bot-database/${name}`);
  }

  // Uploaded bot code, one folder per server identifier.
  const serversRoot = path.join(DATA_DIR, 'servers');
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(full, relPath);
      else if (e.isFile()) add(full, `${PREFIX}/servers/${relPath}`);
    }
  };
  walk(serversRoot, '');
  return out;
}

async function gh(method, urlPath, body) {
  const res = await fetch(`${API_BASE}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'zvxay-panel-backup',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  return { status: res.status, json, text };
}

async function getRemoteSha(repoPath) {
  const { status, json } = await gh('GET', `/repos/${REPO}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(BRANCH)}`);
  if (status === 200 && json && json.sha) return json.sha;
  if (status === 404) return null;
  throw new Error(`GitHub GET ${repoPath} failed (${status}): ${(json && json.message) || ''}`);
}

async function getManifest() {
  const { status, json } = await gh('GET', `/repos/${REPO}/contents/${PREFIX}/manifest.json?ref=${encodeURIComponent(BRANCH)}`);
  if (status === 200 && json && json.content) {
    try { return JSON.parse(Buffer.from(json.content, 'base64').toString('utf8')); } catch { return {}; }
  }
  return {};
}

async function putFile(repoPath, contentBase64, sha, message) {
  const body = { message, content: contentBase64, branch: BRANCH };
  if (sha) body.sha = sha;
  const { status, json } = await gh('PUT', `/repos/${REPO}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, '/')}`, body);
  if (status !== 200 && status !== 201) {
    throw new Error(`GitHub PUT ${repoPath} failed (${status}): ${(json && json.message) || ''}`);
  }
  return json;
}

async function backupOnce() {
  const files = collectFiles();
  if (files.length === 0) {
    console.log('[backup] nothing to back up (no db.json / bot database yet)');
    return { uploaded: 0, skipped: 0 };
  }
  const manifest = await getManifest();
  let uploaded = 0, skipped = 0;
  const newManifest = {};
  for (const f of files) {
    const buf = fs.readFileSync(f.localPath);
    const hash = sha256(buf);
    newManifest[f.repoPath] = hash;
    if (manifest[f.repoPath] === hash) { skipped++; continue; }
    const sha = await getRemoteSha(f.repoPath);
    await putFile(f.repoPath, buf.toString('base64'), sha, `panel backup: ${f.repoPath}`);
    uploaded++;
    console.log(`[backup] uploaded ${f.repoPath} (${buf.length} bytes)`);
  }
  // Manifest last, so a partial run never claims files it did not upload.
  const manifestBuf = Buffer.from(JSON.stringify(newManifest, null, 2));
  const manifestSha = await getRemoteSha(`${PREFIX}/manifest.json`);
  await putFile(`${PREFIX}/manifest.json`, manifestBuf.toString('base64'), manifestSha, 'panel backup: manifest');
  console.log(`[backup] done: ${uploaded} uploaded, ${skipped} unchanged`);
  return { uploaded, skipped };
}

async function restoreOnce() {
  const manifest = await getManifest();
  const repoPaths = Object.keys(manifest);
  if (repoPaths.length === 0) {
    console.log('[restore] no backup found in repo (empty manifest) — nothing to restore');
    return { restored: 0, kept: 0 };
  }
  let restored = 0, kept = 0;
  for (const repoPath of repoPaths) {
    const localPath = path.join(DATA_DIR, repoPath.slice(PREFIX.length + 1));
    if (fs.existsSync(localPath)) { kept++; continue; } // never overwrite local data
    const { status, json } = await gh('GET', `/repos/${REPO}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(BRANCH)}`);
    if (status !== 200 || !json || !json.content) {
      console.log(`[restore] SKIP ${repoPath} (GitHub ${status})`);
      continue;
    }
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, Buffer.from(json.content, 'base64'));
    restored++;
    console.log(`[restore] restored ${localPath}`);
  }
  console.log(`[restore] done: ${restored} restored, ${kept} already present locally`);
  return { restored, kept };
}

function requireConfig() {
  if (!TOKEN) throw new Error('BACKUP_GITHUB_TOKEN is not set');
  if (!REPO || !REPO.includes('/')) throw new Error('BACKUP_GITHUB_REPO must be "owner/repo"');
}

async function main() {
  const cmd = process.argv[2] || 'backup';
  requireConfig();
  if (cmd === 'backup') await backupOnce();
  else if (cmd === 'restore') await restoreOnce();
  else if (cmd === 'loop') {
    console.log(`[backup] loop started: every ${INTERVAL_MIN} min -> ${REPO} (${PREFIX}/)`);
    // First pass immediately, so a fresh deploy is backed up within seconds.
    await backupOnce().catch((e) => console.error('[backup] error:', e.message));
    setInterval(() => {
      backupOnce().catch((e) => console.error('[backup] error:', e.message));
    }, INTERVAL_MIN * 60 * 1000).unref();
    // Keep the process alive for the interval timer.
    await new Promise(() => {});
  } else {
    throw new Error(`unknown command "${cmd}" (use backup | restore | loop)`);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(`[backup] FAILED: ${e.message}`); process.exit(1); });
}

module.exports = { collectFiles, backupOnce, restoreOnce, resolveDataDir, sha256 };
