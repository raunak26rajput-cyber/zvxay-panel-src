'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ------------------------------------------------------------------ *
 * Static panel catalogue: locations, nests and eggs.
 * The bot discovers eggs by NAME (case-insensitive) when no egg-id
 * env var is configured, so these names must stay exactly as below.
 * ------------------------------------------------------------------ */
const LOCATIONS = [
  { id: 1, short: 'main', long: 'Main Location' },
];

const NODEJS_ENV_DEFAULTS = {
  CMD_RUN: 'npm start',
  AUTO_UPDATE: '0',
  GIT_ADDRESS: '',
  BRANCH: '',
  USER_UPLOAD: '0',
  USERNAME: '',
  ACCESS_TOKEN: '',
};

const PYTHON_ENV_DEFAULTS = {
  PY_FILE: 'app.py',
  GIT_ADDRESS: '',
  BRANCH: '',
  USER_UPLOAD: '0',
  AUTO_UPDATE: '0',
  USERNAME: '',
  ACCESS_TOKEN: '',
  REQUIREMENTS_FILE: 'requirements.txt',
};

// Gmail-only login: exactly one owner Gmail gets the admin panel.
// Pinned on purpose: a wrong OWNER_EMAIL env value on the host must
// never change who the owner is.
const OWNER_EMAIL = 'raunak26rajput@gmail.com';
function isOwnerEmail(email) {
  return String(email || '').trim().toLowerCase() === OWNER_EMAIL;
}

const EGGS = [
  {
    id: 1,
    nest: 1,
    name: 'NODE JS',
    key: 'nodejs',
    description: 'Node.js bot server',
    docker_image: 'ghcr.io/parkervcp/yolks:nodejs_22',
    startup:
      'if [[ -d .git ]] && [[ {{AUTO_UPDATE}} == "1" ]]; then git pull; fi; ' +
      'if [ -f package.json ]; then npm install; fi; ${CMD_RUN}',
    env_defaults: NODEJS_ENV_DEFAULTS,
  },
  {
    id: 2,
    nest: 1,
    name: 'Python Engine',
    key: 'python',
    description: 'Python bot server',
    docker_image: 'ghcr.io/parkervcp/yolks:python_3.12',
    startup:
      'if [[ -d .git ]] && [[ "{{AUTO_UPDATE}}" == "1" ]]; then git pull; fi; ' +
      'if [[ -f ${REQUIREMENTS_FILE} ]]; then pip install -U --prefix .local -r ${REQUIREMENTS_FILE}; fi; ' +
      'python3 {{PY_FILE}}',
    env_defaults: PYTHON_ENV_DEFAULTS,
  },
];

const NESTS = [{ id: 1, name: 'ZVXAY Bots', author: 'zvxay', description: 'Bot hosting eggs' }];

/* ------------------------------------------------------------------ *
 * Password hashing (scrypt from node:crypto)
 * ------------------------------------------------------------------ */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * JSON-file store with atomic writes (tmp + rename)
 * ------------------------------------------------------------------ */
class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.db = null;
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(this.dataDir, 'servers'), { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.dataDir, 0o700); } catch { /* best effort */ }
    let firstBoot = false;
    if (fs.existsSync(this.dbPath)) {
      try {
        this.db = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      } catch (e) {
        throw new Error(`db.json is corrupted (${e.message}); refusing to start with an empty database`);
      }
    } else {
      firstBoot = true;
      this.db = {
        settings: {
          validity_days: 7,
          panel_name: 'ZVXAY Panel',
          app_api_key: null,
          session_secret: null,
        },
        users: [],
        servers: [],
        pins: [],
        apiKeys: [],
        seq: { user: 1, server: 1, pin: 1 },
      };
    }
    // Migration for databases created before Login with PIN existed.
    if (!Array.isArray(this.db.pins)) this.db.pins = [];
    if (!this.db.seq || typeof this.db.seq !== 'object') this.db.seq = { user: 1, server: 1, pin: 1 };
    if (!this.db.seq.pin) {
      this.db.seq.pin = this.db.pins.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0) + 1;
    }
    // First-boot secrets
    // An operator-provided key (env APP_API_KEY) always wins: it keeps the
    // bot's PTERODACTYL_API_KEY valid across restarts even before a
    // persistent disk is attached.
    const envKey = (process.env.APP_API_KEY || '').trim();
    if (envKey && this.db.settings.app_api_key !== envKey) {
      this.db.settings.app_api_key = envKey;
      const rec = this.db.apiKeys.find(k => k.id === 1);
      if (rec) rec.key = envKey;
      else this.db.apiKeys.push({ id: 1, key: envKey, memo: 'Primary application API key', created_at: new Date().toISOString() });
      this.save();
      console.log('APP_API_KEY set from environment');
    }
    if (!this.db.settings.app_api_key) {
      const key = 'ptla_' + crypto.randomBytes(24).toString('hex');
      this.db.settings.app_api_key = key;
      this.db.apiKeys.push({ id: 1, key, memo: 'Primary application API key', created_at: new Date().toISOString() });
      // The deployer needs this value to configure the bot (PTERODACTYL_API_KEY).
      console.log(`APP_API_KEY=${key}`);
    }
    if (!this.db.settings.session_secret) {
      this.db.settings.session_secret = crypto.randomBytes(32).toString('hex');
    }
    if (firstBoot) this.save();
    this.normalizeOwnerAdmin();
    return this;
  }

  // Only the owner Gmail is admin. Any older username/password admin
  // (seeded from env) or admin-toggle account is demoted to a normal
  // user on boot; the owner account (once it logs in with Gmail) is
  // promoted, never expires and cannot stay banned/expired.
  normalizeOwnerAdmin() {
    let changed = false;
    const validityDays = Number(this.db.settings.validity_days) || 7;
    for (const user of this.db.users) {
      if (isOwnerEmail(user.email)) {
        if (!user.is_admin || user.expires_at || user.status !== 'active') {
          user.is_admin = true;
          user.expires_at = null;
          user.status = 'active';
          changed = true;
        }
      } else if (user.is_admin) {
        user.is_admin = false;
        if (!user.expires_at) {
          const created = Date.parse(user.created_at) || Date.now();
          user.expires_at = new Date(created + validityDays * 86400_000).toISOString();
        }
        changed = true;
      }
    }
    if (changed) this.save();
  }

  save() {
    const tmp = `${this.dbPath}.tmp`;
    // db.json holds password hashes, session secret and the app API
    // key: owner-only permissions (defence in depth; the Landlock
    // sandbox is the primary barrier for user bots/console).
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.dbPath);
    try { fs.chmodSync(this.dbPath, 0o600); } catch { /* best effort */ }
  }

  /* ------------------------------ users ------------------------------ */
  findUserByUsername(username) {
    const u = String(username || '').toLowerCase();
    return this.db.users.find((x) => x.username.toLowerCase() === u) || null;
  }

  findUserByEmail(email) {
    const e = String(email || '').toLowerCase();
    return this.db.users.find((x) => x.email.toLowerCase() === e) || null;
  }

  findUserByGoogleSub(sub) {
    if (!sub) return null;
    return this.db.users.find((x) => x.google_sub && x.google_sub === String(sub)) || null;
  }

  findUserByFirebaseUid(uid) {
    if (!uid) return null;
    return this.db.users.find((x) => x.firebase_uid && x.firebase_uid === String(uid)) || null;
  }

  findUserById(id) {
    return this.db.users.find((x) => x.id === Number(id)) || null;
  }

  createUser({ username, email, first_name, last_name, password, google_sub = null, firebase_uid = null,
    validity_days = null, bot_limit = null, pin_id = null, login_type = null, pin_device_hash = null }) {
    const now = new Date();
    const validityDays = validity_days !== null && validity_days !== undefined
      ? Number(validity_days) : (Number(this.db.settings.validity_days) || 7);
    // Admin is decided ONLY by the owner Gmail, never by a flag.
    const is_admin = isOwnerEmail(email);
    const user = {
      id: this.db.seq.user++,
      username: String(username),
      email: String(email).trim().toLowerCase(),
      first_name: first_name || String(username),
      last_name: last_name || '',
      // No password login exists; keep an unusable random hash only
      // because old records/API shapes carry the field.
      password_hash: hashPassword(password || crypto.randomBytes(32).toString('hex')),
      is_admin,
      google_sub: google_sub ? String(google_sub) : null,
      firebase_uid: firebase_uid ? String(firebase_uid) : null,
      // PIN-login accounts carry the PIN's own bot limit (snapshot at
      // login; editing the PIN later updates its users too). Null =
      // normal Gmail account, panel-wide limits apply.
      bot_limit: bot_limit !== null && bot_limit !== undefined ? Number(bot_limit) : null,
      pin_id: pin_id !== null && pin_id !== undefined ? Number(pin_id) : null,
      login_type: login_type || null,
      pin_device_hash: pin_device_hash || null,
      status: 'active',
      created_at: now.toISOString(),
      expires_at: is_admin ? null : new Date(now.getTime() + validityDays * 86400_000).toISOString(),
    };
    this.db.users.push(user);
    this.save();
    return user;
  }

  deleteUser(id) {
    this.db.users = this.db.users.filter((x) => x.id !== Number(id));
    // Deleting a PIN user frees that PIN slot for a new user.
    for (const pin of this.db.pins || []) {
      if (Array.isArray(pin.used_user_ids)) {
        pin.used_user_ids = pin.used_user_ids.filter((uid) => uid !== Number(id));
      }
    }
    this.save();
  }

  /* --------------------------- login PINs --------------------------- */
  // A PIN is an access code the admin creates in Pin Control: whoever
  // logs in with it gets their own account that expires after
  // expiry_days, at most max_users accounts can be created from it,
  // and each such account can create/run at most bot_limit bots.
  findPinById(id) {
    return (this.db.pins || []).find((p) => p.id === Number(id)) || null;
  }

  findPinByValue(pin) {
    const value = String(pin || '').trim();
    if (!value) return null;
    return (this.db.pins || []).find((p) => p.pin === value) || null;
  }

  createPin({ pin, expiry_days, max_users, bot_limit }) {
    const record = {
      id: this.db.seq.pin++,
      pin: String(pin).trim(),
      expiry_days: Number(expiry_days),
      max_users: Number(max_users),
      bot_limit: Number(bot_limit),
      used_user_ids: [],
      status: 'active',
      created_at: new Date().toISOString(),
    };
    this.db.pins.push(record);
    this.save();
    return record;
  }

  deletePin(id) {
    // Only stops new PIN logins; accounts already created from the PIN
    // keep their expiry and bot limit until they expire / admin acts.
    this.db.pins = (this.db.pins || []).filter((p) => p.id !== Number(id));
    this.save();
  }

  /* ----------------------------- servers ----------------------------- */
  serverDir(identifier) {
    return path.join(this.dataDir, 'servers', identifier);
  }

  findServerByIdentifier(identifier) {
    return this.db.servers.find((x) => x.identifier === String(identifier)) || null;
  }

  findServerById(id) {
    return this.db.servers.find((x) => x.id === Number(id)) || null;
  }

  serversOfUser(userId) {
    return this.db.servers.filter((x) => x.user_id === Number(userId));
  }

  createServer(fields) {
    const server = { id: this.db.seq.server++, ...fields };
    this.db.servers.push(server);
    fs.mkdirSync(this.serverDir(server.identifier), { recursive: true });
    this.save();
    return server;
  }

  deleteServerRecord(identifier) {
    this.db.servers = this.db.servers.filter((x) => x.identifier !== String(identifier));
    this.save();
  }

  /* --------------------------- api keys ------------------------------ */
  isValidAppKey(key) {
    if (!key) return false;
    if (key === this.db.settings.app_api_key) return true;
    return this.db.apiKeys.some((k) => k.key === key);
  }
}

module.exports = { Store, LOCATIONS, NESTS, EGGS, hashPassword, verifyPassword, OWNER_EMAIL, isOwnerEmail };
