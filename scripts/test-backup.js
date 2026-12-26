'use strict';

/**
 * Test for scripts/github-backup.js against a fake GitHub Contents API
 * running on localhost (no network, no token, no real repo).
 *
 * Checks:
 *  1. backup uploads db.json + bot-database/*.json + server files, skips
 *     server.log / .local / node_modules, writes a manifest.
 *  2. a second backup uploads nothing (manifest dedup).
 *  3. after wiping the local data dir, restore brings every file back
 *     byte-identical.
 *  4. restore never overwrites an existing local file.
 *
 * Run:  node scripts/test-backup.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');

// ---- fake GitHub Contents API (in-memory) ------------------------------
const remote = new Map(); // repoPath -> { sha, contentBase64 }
let putCount = 0;

function fakeSha(s) { return `fake-${Buffer.from(s).toString('hex').slice(0, 12)}`; }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const m = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
  if (!m) { res.writeHead(404); return res.end('{}'); }
  const repoPath = decodeURIComponent(m[1]);
  if (req.method === 'GET') {
    const rec = remote.get(repoPath);
    if (!rec) { res.writeHead(404); return res.end(JSON.stringify({ message: 'Not Found' })); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ sha: rec.sha, content: rec.contentBase64 }));
  }
  if (req.method === 'PUT') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { content, sha } = JSON.parse(body);
      if (sha && (!remote.get(repoPath) || remote.get(repoPath).sha !== sha)) {
        res.writeHead(409); return res.end(JSON.stringify({ message: 'sha mismatch' }));
      }
      putCount++;
      remote.set(repoPath, { sha: fakeSha(content + putCount), contentBase64: content });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: { sha: remote.get(repoPath).sha } }));
    });
    return;
  }
  res.writeHead(405); res.end('{}');
});

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  // Fake data dir shaped like a real panel DATA_DIR.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zvxay-backup-test-'));
  const dataDir = path.join(tmp, 'data');
  const db = { settings: { panel_name: 'ZVXAY Panel' }, users: Array.from({ length: 280 }, (_, i) => ({ id: i + 1, username: `user${i + 1}` })), servers: [{ id: 1, identifier: 'abc12345' }] };
  fs.mkdirSync(path.join(dataDir, 'bot-database'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'servers', 'abc12345', '.local', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(db));
  fs.writeFileSync(path.join(dataDir, 'bot-database', 'users.json'), JSON.stringify({ '111': { points: 3 } }));
  fs.writeFileSync(path.join(dataDir, 'bot-database', 'servers.json'), JSON.stringify({ '111': ['abc12345'] }));
  fs.writeFileSync(path.join(dataDir, 'bot-database', 'settings.json'), JSON.stringify({ refsNeeded: 10 }));
  fs.writeFileSync(path.join(dataDir, 'bot-database', 'codes.json'), JSON.stringify({}));
  fs.writeFileSync(path.join(dataDir, 'servers', 'abc12345', 'app.py'), 'print("hello bot")\n');
  fs.writeFileSync(path.join(dataDir, 'servers', 'abc12345', 'server.log'), 'lots of logs\n');
  fs.writeFileSync(path.join(dataDir, 'servers', 'abc12345', '.local', 'lib', 'venv-file'), 'venv\n');

  process.env.DATA_DIR = dataDir;
  process.env.BACKUP_GITHUB_TOKEN = 'test-token';
  process.env.BACKUP_GITHUB_REPO = 'owner/panel-backup-private';
  process.env.BACKUP_GITHUB_API = `http://127.0.0.1:${port}`;

  // Fresh require so it picks up the env above.
  const backup = require('./github-backup.js');

  // 1. first backup
  const r1 = await backup.backupOnce();
  assert.strictEqual(r1.uploaded, 6, `expected 6 uploads, got ${r1.uploaded}`); // db + 4 bot jsons + app.py
  assert.ok(remote.has('panel-backup/db.json'), 'db.json not in remote');
  assert.ok(!remote.has('panel-backup/servers/abc12345/server.log'), 'server.log must be skipped');
  assert.ok(![...remote.keys()].some((k) => k.includes('.local')), '.local must be skipped');
  assert.ok(remote.has('panel-backup/manifest.json'), 'manifest missing');

  // 2. second backup: nothing new
  putCount = 0;
  const r2 = await backup.backupOnce();
  assert.strictEqual(r2.uploaded, 0, `second backup should upload 0, got ${r2.uploaded}`);
  assert.strictEqual(r2.skipped, 6, `second backup should skip 6, got ${r2.skipped}`);

  // 3. wipe local data, restore
  const originals = {};
  for (const p of ['db.json', 'bot-database/users.json', 'bot-database/servers.json', 'bot-database/settings.json', 'bot-database/codes.json', 'servers/abc12345/app.py']) {
    originals[p] = fs.readFileSync(path.join(dataDir, p));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  const r3 = await backup.restoreOnce();
  assert.strictEqual(r3.restored, 6, `expected 6 restored, got ${r3.restored}`);
  for (const [p, buf] of Object.entries(originals)) {
    assert.ok(fs.readFileSync(path.join(dataDir, p)).equals(buf), `${p} differs after restore`);
  }
  const restoredDb = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
  assert.strictEqual(restoredDb.users.length, 280, '280 users must survive the round trip');

  // 4. restore must not overwrite existing local data
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ settings: {}, users: [{ id: 999, username: 'local-new' }], servers: [] }));
  const r4 = await backup.restoreOnce();
  assert.strictEqual(r4.restored, 0, 'restore must not overwrite existing files');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8')).users[0].id, 999);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ALL BACKUP TESTS PASSED (6 files, 280-user round trip, no-overwrite guard)');
}

main().catch((e) => { console.error('TEST FAILED:', e); server.close(); process.exit(1); });
