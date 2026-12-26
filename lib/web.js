'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const views = require('./views');
const { EGGS, OWNER_EMAIL, isOwnerEmail } = require('./store');
const lifecycle = require('./lifecycle');
const { firebaseConfig, firebaseEnabled, verifyFirebaseIdToken } = require('./firebase');

const SESSION_COOKIE = 'zvxay_session';
const MAX_EDIT_BYTES = 512 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function createWeb(store, engine) {
  const app = express();
  const sessions = new Map(); // token -> userId

  app.disable('x-powered-by');
  app.use(express.json({ limit: '12mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const settings = () => store.db.settings;
  const panelName = () => settings().panel_name || 'ZVXAY Panel';
  const announcement = () => String(settings().announcement || '').trim() || null;
  const maxBots = () => Math.max(1, Math.min(100, parseInt(settings().max_bots,10) || 2));
  // PIN-login users carry their PIN's bot limit: it caps BOTH how many
  // bots they can create and how many they can run at the same time.
  // Normal Gmail users keep the panel-wide limits (create: settings,
  // run: 2 at the same time).
  const hasBotLimit = (user) => !!user && user.bot_limit !== null && user.bot_limit !== undefined;
  const clampBotLimit = (user) => Math.max(0, Math.min(100, parseInt(user.bot_limit, 10) || 0));
  const userBotLimit = (user) => (hasBotLimit(user) ? clampBotLimit(user) : maxBots());
  const userRunningLimit = (user) => (hasBotLimit(user) ? clampBotLimit(user) : 2);
  const loginPageView = (opts) => views.loginPage({ ...opts, firebaseConfig: firebaseEnabled() ? firebaseConfig() : null });

  /* ----------------------------- sessions ----------------------------- */
  function sign(token) {
    return crypto.createHmac('sha256', settings().session_secret).update(token).digest('base64url');
  }

  function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, userId);
    return `${token}.${sign(token)}`;
  }

  function readSession(req) {
    const raw = (req.headers.cookie || '')
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    if (!raw) return null;
    const value = decodeURIComponent(raw.slice(SESSION_COOKIE.length + 1));
    const [token, sig] = value.split('.');
    if (!token || !sig) return null;
    const expected = sign(token);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const userId = sessions.get(token);
    if (!userId) return null;
    return { token, userId };
  }

  // Gmail-only auth: the owner Gmail is the ONLY admin. Sync on every
  // request so an old password-admin session can never reach the
  // admin panel after this change.
  function syncOwnerRole(user) {
    if (!user) return user;
    let changed = false;
    if (isOwnerEmail(user.email)) {
      if (!user.is_admin) { user.is_admin = true; changed = true; }
      if (user.expires_at) { user.expires_at = null; changed = true; }
      if (user.status !== 'active') { user.status = 'active'; changed = true; }
    } else if (user.is_admin) {
      user.is_admin = false;
      if (!user.expires_at) {
        const validityDays = Number(settings().validity_days) || 7;
        const created = Date.parse(user.created_at) || Date.now();
        user.expires_at = new Date(created + validityDays * 86400_000).toISOString();
      }
      changed = true;
    }
    if (changed) store.save();
    return user;
  }

  function attachUser(req, res, next) {
    const sess = readSession(req);
    req.session = sess;
    req.user = sess ? syncOwnerRole(store.findUserById(sess.userId)) : null;
    if (sess && !req.user) sessions.delete(sess.token);
    next();
  }

  function setSessionCookie(res, value) {
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`;
    const existing = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', existing ? [].concat(existing, cookie) : cookie);
  }

  function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }

  function requireAuth(req, res, next) {
    const isApi = req.path.startsWith('/api/client/');
    if (!req.user) {
      if (isApi) return res.status(401).json({ error: 'Not logged in' });
      return res.redirect('/login');
    }
    if (req.user.status === 'banned') {
      sessions.delete(req.session.token);
      clearSessionCookie(res);
      if (isApi) return res.status(403).json({ error: 'This account has been banned.' });
      return res.redirect('/login');
    }
    if (lifecycle.applyExpiry(store, engine, req.user)) {
      sessions.delete(req.session.token);
      clearSessionCookie(res);
      if (isApi) return res.status(403).json({ error: 'Your account has expired' });
      return res.redirect('/login?expired=1');
    }
    next();
  }

  app.use(attachUser);

  /* ------------------------------- auth ------------------------------- */
  app.get('/login', (req, res) => {
    if (req.user) return res.redirect('/');
    res.send(loginPageView({ panelName: panelName(), error: null, expired: req.query.expired === '1' }));
  });

  /* --------------------------- Login with PIN --------------------------- */
  // Admin creates PINs in Pin Control (expiry days + max users + bot
  // limit). Each person logging in with a PIN gets their OWN account:
  // it expires after the PIN's expiry days, counts as one of the PIN's
  // max users, and can create/run at most the PIN's bot limit. A
  // long-lived device cookie remembers that account on this browser, so
  // logging in again with the same PIN reopens the same account instead
  // of eating another user slot.
  const PIN_DEVICE_COOKIE = 'zvxay_pin_device';
  const pinAttempts = new Map(); // ip -> { count, resetAt }
  function pinClientIp(req) {
    const cf = String(req.headers['cf-connecting-ip'] || '').trim();
    if (cf) return cf;
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xff || req.ip || 'unknown';
  }
  function readPinDeviceToken(req) {
    const raw = (req.headers.cookie || '')
      .split(';').map((c) => c.trim())
      .find((c) => c.startsWith(`${PIN_DEVICE_COOKIE}=`));
    return raw ? decodeURIComponent(raw.slice(PIN_DEVICE_COOKIE.length + 1)) : '';
  }
  const pinDeviceHash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

  app.post('/auth/pin', async (req, res) => {
    const fail = (msg, status = 401) => res.status(status)
      .send(loginPageView({ panelName: panelName(), error: msg }));
    if (req.user) return res.redirect('/');
    const ip = pinClientIp(req);
    const now = Date.now();
    const attempt = pinAttempts.get(ip);
    if (attempt && attempt.resetAt > now && attempt.count >= 10) {
      return fail('Too many PIN attempts. Please try again later.', 429);
    }
    const pinValue = String((req.body || {}).pin || '').trim();
    const pin = store.findPinByValue(pinValue);
    if (!pin) {
      const rec = attempt && attempt.resetAt > now ? attempt : { count: 0, resetAt: now + 15 * 60 * 1000 };
      rec.count += 1;
      pinAttempts.set(ip, rec);
      await new Promise((r) => setTimeout(r, 500)); // slow down guessing
      return fail('Invalid PIN. Please try again.');
    }
    if (pin.status === 'disabled') return fail('This PIN is disabled. Please contact the admin.', 403);
    pinAttempts.delete(ip);

    // Returning browser: same PIN + device cookie = same account.
    const deviceToken = readPinDeviceToken(req);
    let user = null;
    if (deviceToken) {
      const hash = pinDeviceHash(deviceToken);
      user = store.db.users.find((u) => u.pin_id === pin.id && u.pin_device_hash === hash) || null;
    }
    if (!user) {
      const used = Array.isArray(pin.used_user_ids) ? pin.used_user_ids : (pin.used_user_ids = []);
      if (used.length >= pin.max_users) {
        return fail('This PIN has reached its user limit. Please contact the admin.', 403);
      }
      let username;
      do { username = `pin_${crypto.randomBytes(3).toString('hex')}`; } while (store.findUserByUsername(username));
      const newDeviceToken = crypto.randomBytes(32).toString('hex');
      user = store.createUser({
        username,
        email: `${username}@pin.zvxay.local`,
        first_name: 'PIN User',
        last_name: '',
        validity_days: pin.expiry_days,
        bot_limit: pin.bot_limit,
        pin_id: pin.id,
        login_type: 'pin',
        pin_device_hash: pinDeviceHash(newDeviceToken),
      });
      used.push(user.id);
      store.save();
      res.setHeader('Set-Cookie',
        `${PIN_DEVICE_COOKIE}=${encodeURIComponent(newDeviceToken)}; Path=/auth/pin; HttpOnly; SameSite=Lax; Max-Age=${365 * 24 * 60 * 60}`);
    }
    if (user.status === 'banned') return fail('This account has been banned. Please contact the admin.', 403);
    lifecycle.applyExpiry(store, engine, user);
    if (user.status === 'expired') {
      return res.send(loginPageView({ panelName: panelName(), error: null, expired: true }));
    }
    setSessionCookie(res, createSession(user.id));
    return res.redirect('/');
  });

  /* ----------------------- Firebase Google login ----------------------- */
  // Browser signs in with Firebase Auth (Google provider) and posts the
  // Firebase ID token here; it is verified server-side (see
  // lib/firebase.js). Verified Gmail = account created immediately with
  // the panel's normal validity, no approval. Expired accounts get the
  // big "Your account has expired" page and no features.
  app.post('/auth/firebase', async (req, res) => {
    try {
      if (!firebaseEnabled()) return res.status(503).json({ error: 'Google login is not set up yet. Please contact the admin.' });
      const origin = req.headers.origin || req.headers.referer || '';
      if (origin) {
        try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Google login failed. Please try again.' }); }
        catch { return res.status(403).json({ error: 'Google login failed. Please try again.' }); }
      }
      const claims = await verifyFirebaseIdToken(req.body && req.body.idToken, firebaseConfig().projectId);
      const email = String(claims.email || '').trim().toLowerCase();
      const provider = claims.firebase && claims.firebase.sign_in_provider;
      if (!email || claims.email_verified !== true || provider !== 'google.com') {
        return res.status(401).json({ error: 'Google login failed. A verified Gmail address is required.' });
      }
      const googleSub = claims.firebase && claims.firebase.identities &&
        Array.isArray(claims.firebase.identities['google.com'])
        ? String(claims.firebase.identities['google.com'][0] || '') : '';
      let user = store.findUserByFirebaseUid(claims.sub) ||
        (googleSub ? store.findUserByGoogleSub(googleSub) : null) ||
        store.findUserByEmail(email);
      if (user && (!user.firebase_uid || (googleSub && !user.google_sub) || user.email !== email)) {
        user.firebase_uid = String(claims.sub);
        if (googleSub) user.google_sub = googleSub;
        if (!store.findUserByEmail(email) || store.findUserByEmail(email).id === user.id) user.email = email;
        store.save();
      }
      if (!user) {
        let base = email.split('@')[0].replace(/[^a-z0-9_.-]/gi, '').slice(0, 24) || 'user';
        let username = base;
        for (let n = 2; store.findUserByUsername(username); n += 1) username = `${base}${n}`;
        const nameParts = String(claims.name || '').trim().split(/\s+/).filter(Boolean);
        user = store.createUser({
          username,
          email,
          first_name: nameParts[0] || username,
          last_name: nameParts.slice(1).join(' ') || '',
          google_sub: googleSub || null,
          firebase_uid: String(claims.sub),
        });
      }
      syncOwnerRole(user); // owner Gmail -> admin, everyone else normal user
      if (user.status === 'banned') return res.status(403).json({ error: 'This account has been banned. Please contact the admin.' });
      lifecycle.applyExpiry(store, engine, user);
      if (user.status === 'expired') return res.status(403).json({ error: 'Your account has expired', expired: true });
      setSessionCookie(res, createSession(user.id));
      return res.json({ ok: true, redirect: '/' });
    } catch (e) {
      console.error('[panel] Firebase login error:', e && e.message);
      return res.status(401).json({ error: 'Google login failed. Please try again.' });
    }
  });

  /* ------------------------- Google sign-in (fallback) ------------------------ */
  // OAuth 2.0 authorization-code flow, no extra dependency (Node 18+
  // global fetch). Needs GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET env
  // vars from a Google Cloud "Web application" OAuth client whose
  // authorized redirect URI is <panel-origin>/auth/google/callback
  // (GOOGLE_REDIRECT_URI env can pin it explicitly). A verified Gmail
  // signs straight in: first time, the account is created on the spot
  // with the panel's normal validity — no admin approval step.
  const googleCfg = () => ({
    id: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    secret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
  });
  const googleRedirectUri = (req) => {
    const pinned = (process.env.GOOGLE_REDIRECT_URI || '').trim();
    if (pinned) return pinned;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    return `${proto}://${req.headers.host}/auth/google/callback`;
  };
  const googleFail = (res, msg) => res.send(loginPageView({ panelName: panelName(), error: msg }));

  app.get('/auth/google', (req, res) => {
    if (req.user) return res.redirect('/');
    const cfg = googleCfg();
    if (!cfg.id || !cfg.secret) {
      return googleFail(res, 'Google login is not set up yet. Please contact the admin.');
    }
    const state = crypto.randomBytes(24).toString('hex');
    res.setHeader('Set-Cookie', `zvxay_oauth_state=${state}.${sign(state)}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600`);
    const params = new URLSearchParams({
      client_id: cfg.id,
      redirect_uri: googleRedirectUri(req),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  app.get('/auth/google/callback', async (req, res) => {
    const cfg = googleCfg();
    const clearState = () => res.setHeader('Set-Cookie', 'zvxay_oauth_state=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0');
    try {
      if (!cfg.id || !cfg.secret) return googleFail(res, 'Google login is not set up yet. Please contact the admin.');
      if (req.query.error) { clearState(); return googleFail(res, 'Google login was cancelled.'); }
      const raw = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith('zvxay_oauth_state='));
      const [state, sig] = raw ? decodeURIComponent(raw.slice('zvxay_oauth_state='.length)).split('.') : [];
      clearState();
      if (!state || !sig || sig !== sign(state) || req.query.state !== state || !req.query.code) {
        return googleFail(res, 'Google login failed. Please try again.');
      }
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code),
          client_id: cfg.id,
          client_secret: cfg.secret,
          redirect_uri: googleRedirectUri(req),
          grant_type: 'authorization_code',
        }),
      });
      const tokens = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokens.access_token) return googleFail(res, 'Google login failed. Please try again.');
      const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const info = await infoRes.json().catch(() => ({}));
      const email = String(info.email || '').trim().toLowerCase();
      if (!infoRes.ok || !info.sub || !email || info.email_verified !== true) {
        return googleFail(res, 'Google login failed. A verified Gmail address is required.');
      }
      let user = store.findUserByGoogleSub(info.sub) || store.findUserByEmail(email);
      if (user && (!user.google_sub || user.email !== email)) {
        user.google_sub = String(info.sub);
        if (!store.findUserByEmail(email) || store.findUserByEmail(email).id === user.id) user.email = email;
        store.save();
      }
      if (!user) {
        // No approval: verified Gmail = account created immediately.
        let base = email.split('@')[0].replace(/[^a-z0-9_.-]/gi, '').slice(0, 24) || 'user';
        let username = base;
        for (let n = 2; store.findUserByUsername(username); n += 1) username = `${base}${n}`;
        const nameParts = String(info.name || '').trim().split(/\s+/).filter(Boolean);
        user = store.createUser({
          username,
          email,
          first_name: info.given_name || nameParts[0] || username,
          last_name: info.family_name || nameParts.slice(1).join(' ') || '',
          google_sub: String(info.sub),
        });
      }
      syncOwnerRole(user); // owner Gmail -> admin, everyone else normal user
      if (user.status === 'banned') return googleFail(res, 'This account has been banned. Please contact the admin.');
      lifecycle.applyExpiry(store, engine, user);
      if (user.status === 'expired') return res.send(loginPageView({ panelName: panelName(), error: null, expired: true }));
      setSessionCookie(res, createSession(user.id));
      return res.redirect('/');
    } catch (e) {
      console.error('[panel] Google login error:', e && e.message);
      return googleFail(res, 'Google login failed. Please try again.');
    }
  });

  app.post('/logout', (req, res) => {
    if (req.session) sessions.delete(req.session.token);
    clearSessionCookie(res);
    res.redirect('/login');
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  /* ---------------------------- dashboard ----------------------------- */
  function serversFor(user) {
    // The admin account gets the owner view: every user's servers.
    let servers = user.is_admin ? store.db.servers : store.serversOfUser(user.id);
    if (user.is_admin) {
      servers = servers.map((s) => ({
        ...s,
        owner_name: (store.findUserById(s.user_id) || {}).username || '?',
      }));
    }
    return servers;
  }

  // Dashboard is clean/premium only (greeting + stats). All bot
  // run/stop/view controls live in the separate Bot Control section
  // (/bots), opened from the hamburger menu.
  app.get('/', requireAuth, (req, res) => {
    res.send(views.dashboardPage({ panelName: panelName(), user: req.user, servers: serversFor(req.user), message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  });

  app.get('/bots', requireAuth, (req, res) => {
    res.send(views.botsPage({ panelName: panelName(), user: req.user, servers: serversFor(req.user), message: req.query.msg || null, error: req.query.err || null, announcement: announcement(), statusFilter: req.query.status || 'all' }));
  });
  app.get('/bots/create', requireAuth, (req, res) => {
    res.send(views.createBotPage({ panelName: panelName(), user: req.user, message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  });
  app.get('/bots/bulk', requireAuth, (req, res) => {
    res.send(views.bulkPage({ panelName: panelName(), user: req.user, message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  });



  /* --------------------------- user bots ---------------------------- */
  // Shared bot creation used by BOTH the user panel and the admin panel,
  // so a normal user gets exactly the same create flow as the owner.
  function createBotFor(owner, name, eggKey) {
    const eggDef = EGGS.find((e) => e.key === String(eggKey || 'python')) || EGGS.find((e) => e.key === 'python') || EGGS[0];
    const server = store.createServer({
      identifier: crypto.randomBytes(4).toString('hex'),
      user_id: owner.id,
      name,
      egg: eggDef.key,
      egg_id: eggDef.id,
      nest_id: eggDef.nest,
      docker_image: eggDef.docker_image,
      startup_raw: eggDef.startup,
      environment: { ...eggDef.env_defaults },
      limits: { memory: 0, swap: 0, disk: 0, io: 500, cpu: 0 },
      feature_limits: { databases: 1, allocations: 1, backups: 1 },
      status: 'offline',
      created_at: new Date().toISOString(),
    });
    // Seed a starter file so Start/Logs work immediately; user can replace via Upload.
    try {
      const dir = store.serverDir(server.identifier);
      fs.mkdirSync(dir, { recursive: true });
      if (eggDef.key === 'python') {
        if (!fs.existsSync(path.join(dir, 'app.py'))) fs.writeFileSync(path.join(dir, 'app.py'), "print('Hello from ZVXAY Panel bot')\n");
      } else {
        if (!fs.existsSync(path.join(dir, 'index.js'))) fs.writeFileSync(path.join(dir, 'index.js'), "console.log('Hello from ZVXAY Panel bot');\n");
        if (!fs.existsSync(path.join(dir, 'package.json'))) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bot', version: '1.0.0', main: 'index.js', scripts: { start: 'node index.js' } }, null, 2));
      }
    } catch { /* starter file is best-effort */ }
    return server;
  }

  // User creates their OWN bot from their dashboard (max 2 per user).
  app.post('/bots', requireAuth, (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (!name) return res.redirect('/bots/create?err=' + encodeURIComponent('Bot name required.'));
    if (!req.user.is_admin && store.serversOfUser(req.user.id).length >= userBotLimit(req.user)) {
      return res.redirect('/bots/create?err=' + encodeURIComponent(`You already have ${userBotLimit(req.user)} bots (max). Delete one first.`));
    }
    const server = createBotFor(req.user, name, req.body.egg);
    return res.redirect(`/server/${server.identifier}/files`);
  });

  /* ----------------------------- admin ------------------------------ */
  function requireAdmin(req, res, next) {
    if (!req.user || !req.user.is_admin || !isOwnerEmail(req.user.email)) return res.status(403).send('Admin only');
    next();
  }

  function adminData(req) {
    const servers = store.db.servers.map((srv) => ({
      ...srv,
      owner_name: (store.findUserById(srv.user_id) || {}).username || '?',
    }));
    const users = store.db.users.map((u) => ({ ...u, bot_count: store.serversOfUser(u.id).length, running_count: store.serversOfUser(u.id).filter((x)=>x.status==='running').length }));
    return { panelName: panelName(), user: req.user, servers, users,
      settings: settings(), message: req.query.msg || null, error: req.query.err || null,
      announcement: announcement(), system: systemInfo(), ownerFilter: req.query.owner || '', statusFilter: req.query.status || 'all', searchFilter: req.query.q || '' };
  }
  // Separate sections: Admin Dashboard only stats + section links,
  // User Control / All Bots / System / Settings each on its own page.
  app.get('/admin', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminDashboardPage(adminData(req)));
  });
  app.get('/admin/bots', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminBotsPage(adminData(req)));
  });
  app.get('/admin/users', requireAuth, requireAdmin, (req, res) => {
    const data = adminData(req);
    // All Users list shows normal users only — admin/owner never listed.
    data.users = data.users.filter((u) => !u.is_admin && !isOwnerEmail(u.email));
    res.send(views.adminUsersPage(data));
  });
  app.get('/admin/system', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminSystemPage(adminData(req)));
  });
  app.get('/admin/settings', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminSettingsPage(adminData(req)));
  });
  app.get('/admin/bots/create', requireAuth, requireAdmin, (req, res) => { res.send(views.adminCreateBotPage(adminData(req))); });
  app.get('/admin/bulk', requireAuth, requireAdmin, (req, res) => { res.send(views.adminBulkPage(adminData(req))); });
  app.get('/admin/export', requireAuth, requireAdmin, (req, res) => { res.send(views.adminExportPage(adminData(req))); });
  app.get('/admin/users/create', requireAuth, requireAdmin, (req, res) => { res.send(views.adminCreateUserPage(adminData(req))); });

  /* ------------------------------ Pin Control ------------------------------ */
  // Separate admin section: create / list / edit / disable / delete PINs
  // and see each PIN's users — all PIN features live only here.
  function pinData(req, pin) {
    const pinUsers = (pin.used_user_ids || [])
      .map((id) => store.findUserById(id)).filter(Boolean)
      .map((u) => ({ ...u, bot_count: store.serversOfUser(u.id).length, running_count: store.serversOfUser(u.id).filter((x) => x.status === 'running').length }));
    return { panelName: panelName(), user: req.user, pin, pinUsers,
      message: req.query.msg || null, error: req.query.err || null, announcement: announcement() };
  }
  function readPinForm(req, existing) {
    const pin = String(req.body.pin || '').trim();
    const expiry_days = parseInt(req.body.expiry_days, 10);
    const max_users = parseInt(req.body.max_users, 10);
    const bot_limit = parseInt(req.body.bot_limit, 10);
    if (pin.length < 4 || pin.length > 64) return { error: 'PIN must be 4 to 64 characters.' };
    const duplicate = store.findPinByValue(pin);
    if (duplicate && (!existing || duplicate.id !== existing.id)) return { error: 'This PIN already exists. Choose another PIN.' };
    if (!Number.isFinite(expiry_days) || expiry_days < 1 || expiry_days > 3650) return { error: 'Expiry must be 1 to 3650 days.' };
    if (!Number.isFinite(max_users) || max_users < 1 || max_users > 10000) return { error: 'Max users must be 1 to 10000.' };
    if (existing && max_users < (existing.used_user_ids || []).length) {
      return { error: `Max users cannot be less than ${(existing.used_user_ids || []).length} (already used).` };
    }
    if (!Number.isFinite(bot_limit) || bot_limit < 0 || bot_limit > 100) return { error: 'Bot limit must be 0 to 100.' };
    return { pin, expiry_days, max_users, bot_limit };
  }
  app.get('/admin/pins', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminPinsPage({ panelName: panelName(), user: req.user, pins: store.db.pins || [],
      message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  });
  app.get('/admin/pins/create', requireAuth, requireAdmin, (req, res) => {
    res.send(views.adminCreatePinPage({ panelName: panelName(), user: req.user,
      message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  });
  app.post('/admin/pins', requireAuth, requireAdmin, (req, res) => {
    const form = readPinForm(req, null);
    if (form.error) return res.redirect('/admin/pins/create?err=' + encodeURIComponent(form.error));
    store.createPin(form);
    return res.redirect('/admin/pins?msg=' + encodeURIComponent('PIN created. Share it with your users.'));
  });
  app.get('/admin/pins/:id', requireAuth, requireAdmin, (req, res) => {
    const pin = store.findPinById(req.params.id);
    if (!pin) return res.redirect('/admin/pins?err=' + encodeURIComponent('PIN not found.'));
    return res.send(views.adminPinPage(pinData(req, pin)));
  });
  app.get('/admin/pins/:id/:action', requireAuth, requireAdmin, (req, res) => {
    const pin = store.findPinById(req.params.id);
    if (!pin) return res.redirect('/admin/pins?err=' + encodeURIComponent('PIN not found.'));
    if (!['edit', 'toggle', 'delete'].includes(req.params.action)) return res.status(404).send('Not found');
    return res.send(views.adminPinActionPage({ ...pinData(req, pin), action: req.params.action }));
  });
  app.post('/admin/pins/:id/edit', requireAuth, requireAdmin, (req, res) => {
    const pin = store.findPinById(req.params.id);
    if (!pin) return res.redirect('/admin/pins?err=' + encodeURIComponent('PIN not found.'));
    const form = readPinForm(req, pin);
    if (form.error) return res.redirect(`/admin/pins/${pin.id}/edit?err=` + encodeURIComponent(form.error));
    pin.pin = form.pin;
    pin.expiry_days = form.expiry_days; // applies to new logins
    pin.max_users = form.max_users;
    pin.bot_limit = form.bot_limit;
    // Bot limit edit applies to this PIN's existing users too.
    for (const uid of pin.used_user_ids || []) {
      const u = store.findUserById(uid);
      if (u) u.bot_limit = form.bot_limit;
    }
    store.save();
    return res.redirect(`/admin/pins/${pin.id}?msg=` + encodeURIComponent('PIN saved.'));
  });
  app.post('/admin/pins/:id/toggle', requireAuth, requireAdmin, (req, res) => {
    const pin = store.findPinById(req.params.id);
    if (!pin) return res.redirect('/admin/pins?err=' + encodeURIComponent('PIN not found.'));
    pin.status = pin.status === 'disabled' ? 'active' : 'disabled';
    store.save();
    return res.redirect(`/admin/pins/${pin.id}?msg=` + encodeURIComponent(pin.status === 'disabled' ? 'PIN disabled.' : 'PIN enabled.'));
  });
  app.post('/admin/pins/:id/delete', requireAuth, requireAdmin, (req, res) => {
    const pin = store.findPinById(req.params.id);
    if (!pin) return res.redirect('/admin/pins?err=' + encodeURIComponent('PIN not found.'));
    store.deletePin(pin.id);
    return res.redirect('/admin/pins?msg=' + encodeURIComponent('PIN deleted. Existing PIN users keep their account.'));
  });
  function sendAdminUser(req, res, action) {
    const t = store.findUserById(req.params.id);
    if (!t) return res.redirect('/admin/users?err=' + encodeURIComponent('User not found.'));
    const target = { ...t, bot_count: store.serversOfUser(t.id).length, running_count: store.serversOfUser(t.id).filter((x) => x.status === 'running').length };
    const base = { panelName: panelName(), user: req.user, target, message: req.query.msg || null, error: req.query.err || null, announcement: announcement() };
    res.send(action ? views.adminUserActionPage({ ...base, action }) : views.adminUserPage(base));
  }
  app.get('/admin/users/:id', requireAuth, requireAdmin, (req, res) => sendAdminUser(req, res, null));
  app.get('/admin/users/:id/:action', requireAuth, requireAdmin, (req, res) => {
    const actions = ['ban','extend','edit','force-logout','bots-power','bots-delete','delete'];
    if (!actions.includes(req.params.action)) return res.status(404).send('Not found');
    return sendAdminUser(req, res, req.params.action);
  });

  app.post('/admin/bots', requireAuth, requireAdmin, (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 60);
    const owner = store.findUserById(req.body.owner_id) || req.user;
    if (!name) return res.redirect('/admin/bots/create?err=' + encodeURIComponent('Bot name required.'));
    if (!owner.is_admin && store.serversOfUser(owner.id).length >= userBotLimit(owner)) {
      return res.redirect('/admin/bots/create?err=' + encodeURIComponent(`This user already has ${userBotLimit(owner)} bots (max).`));
    }
    const server = createBotFor(owner, name, req.body.egg);
    return res.redirect(`/server/${server.identifier}/files`);
  });

  app.post('/admin/bots/:identifier/delete', requireAuth, requireAdmin, async (req, res) => {
    const server = store.findServerByIdentifier(req.params.identifier);
    if (server) await engine.deleteServer(server.identifier);
    return res.redirect('/admin/bots?msg=' + encodeURIComponent('Bot deleted.'));
  });

  app.post('/admin/users', requireAuth, requireAdmin, (req, res) => {
    // Gmail-only accounts: admin pre-creates by Gmail, the user then
    // signs in with that same Gmail (no username/password anywhere).
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.redirect('/admin/users/create?err=' + encodeURIComponent('Valid Gmail required.'));
    if (store.findUserByEmail(email)) return res.redirect('/admin/users/create?err=' + encodeURIComponent('Email already taken.'));
    let base = email.split('@')[0].replace(/[^a-z0-9_.-]/gi, '').slice(0, 24) || 'user';
    let username = base;
    for (let n = 2; store.findUserByUsername(username); n += 1) username = `${base}${n}`;
    store.createUser({ username, email, first_name: username, last_name: '' });
    return res.redirect('/admin/users?msg=' + encodeURIComponent(`User ${email} created. They can sign in with this Gmail.`));
  });

  app.post('/admin/users/:id/ban', requireAuth, requireAdmin, async (req, res) => {
    const target = store.findUserById(req.params.id);
    if (!target || target.is_admin) return res.redirect('/admin/users?err=' + encodeURIComponent('Cannot ban this user.'));
    target.status = target.status === 'banned' ? 'active' : 'banned';
    store.save();
    if (target.status === 'banned') {
      for (const srv of store.serversOfUser(target.id)) await engine.stopServer(srv.identifier, 'user banned');
    }
    return res.redirect(`/admin/users/${target.id}?msg=` + encodeURIComponent(`User ${target.username} ${target.status === 'banned' ? 'banned' : 'unbanned'}.`));
  });

  app.post('/admin/users/:id/delete', requireAuth, requireAdmin, async (req, res) => {
    const target = store.findUserById(req.params.id);
    if (!target || target.is_admin) return res.redirect('/admin/users?err=' + encodeURIComponent('Cannot delete this user.'));
    for (const srv of [...store.serversOfUser(target.id)]) await engine.deleteServer(srv.identifier);
    store.deleteUser(target.id);
    return res.redirect('/admin/users?msg=' + encodeURIComponent('User deleted.'));
  });

  app.post('/admin/settings', requireAuth, requireAdmin, (req, res) => {
    const name = String(req.body.panel_name || '').trim().slice(0, 60);
    const days = Math.max(1, Math.min(3650, parseInt(req.body.validity_days, 10) || 7));
    if (name) settings().panel_name = name;
    settings().validity_days = days;
    settings().max_bots = Math.max(1, Math.min(100, parseInt(req.body.max_bots,10) || 2));
    settings().announcement = String(req.body.announcement || '').trim().slice(0,200);
    store.save();
    return res.redirect('/admin/settings?msg=' + encodeURIComponent('Settings saved.'));
  });


  function systemInfo(){
    const up=Math.floor(process.uptime()); const h=Math.floor(up/3600),m=Math.floor(up%3600/60),sec=up%60;
    return { node: process.version, uptime: `${h}h ${m}m ${sec}s`, memory: Math.round(process.memoryUsage().rss/1048576)+' MB', platform: process.platform+' '+process.arch };
  }
  async function bulkPower(servers, action, runningLimit = null){
    let ok=0;
    // User bulk start must respect the same running cap as single start
    // (PIN bot limit / 2 for Gmail users). Admin bulk passes no limit.
    let running = servers.filter((s) => s.status === 'running').length;
    for(const srv of servers){
      try{
        if(action==='start' && srv.status!=='running'){
          if(runningLimit !== null && running >= runningLimit) continue;
          await engine.startServer(srv.identifier); ok++; running++;
        }
        else if(action==='stop' && srv.status==='running'){ await engine.stopServer(srv.identifier); ok++; running--; }
        else if(action==='restart'){
          if(srv.status!=='running' && runningLimit !== null && running >= runningLimit) continue;
          const wasRunning = srv.status === 'running';
          await engine.restartServer(srv.identifier); ok++;
          if(!wasRunning) running++;
        }
      }catch{ /* continue */ }
    }
    return ok;
  }
  // User bulk control own bots (5+ bot control: start/stop/restart all + search/filter/copy in UI)
  app.post('/bots/bulk', requireAuth, async (req,res)=>{
    const action=String(req.body.action||'');
    if(!['start','stop','restart'].includes(action)) return res.redirect('/bots/bulk?err='+encodeURIComponent('Unknown action'));
    const mine = req.user.is_admin ? store.db.servers : store.serversOfUser(req.user.id);
    const n=await bulkPower(mine, action, req.user.is_admin ? null : userRunningLimit(req.user));
    return res.redirect('/bots/bulk?msg='+encodeURIComponent(`Bulk ${action}: ${n} bot(s) done.`));
  });
  app.get('/account', requireAuth, (req,res)=>{
    const servers = req.user.is_admin ? store.db.servers : store.serversOfUser(req.user.id);
    res.send(views.accountPage({ panelName: panelName(), user:req.user, servers, message:req.query.msg||null, error:req.query.err||null, announcement:announcement() }));
  });
  app.post('/admin/bulk', requireAuth, requireAdmin, async (req,res)=>{
    const action=String(req.body.action||'');
    if(!['start','stop','restart'].includes(action)) return res.redirect('/admin/bulk?err='+encodeURIComponent('Unknown action'));
    const n=await bulkPower(store.db.servers, action);
    return res.redirect('/admin/bulk?msg='+encodeURIComponent(`Bulk ${action}: ${n} bot(s) done.`));
  });
  app.get('/admin/export.csv', requireAuth, requireAdmin, (req,res)=>{
    const escCsv=(v)=>'"'+String(v??'').replace(/"/g,'""')+'"';
    const lines=['type,username,email,status,is_admin,created_at,expires_at,bot_name,bot_id,egg,bot_status,pin_id,bot_limit'];
    for(const u of store.db.users){
      const bots=store.serversOfUser(u.id);
      if(!bots.length) lines.push(['user',u.username,u.email,u.status,u.is_admin?1:0,u.created_at,u.expires_at||'','','','',u.pin_id||'',u.bot_limit ?? ''].map(escCsv).join(','));
      for(const b of bots) lines.push(['user_bot',u.username,u.email,u.status,u.is_admin?1:0,u.created_at,u.expires_at||'',b.name,b.identifier,b.egg,b.status,u.pin_id||'',u.bot_limit ?? ''].map(escCsv).join(','));
    }
    res.setHeader('Content-Type','text/csv'); res.setHeader('Content-Disposition','attachment; filename="zvxay-export.csv"');
    res.send(lines.join('\n'));
  });
  function adminTarget(req,res){
    const t=store.findUserById(req.params.id);
    if(!t){ res.redirect('/admin/users?err='+encodeURIComponent('User not found.')); return null; }
    return t;
  }
  app.post('/admin/users/:id/extend', requireAuth, requireAdmin, (req,res)=>{
    const t=adminTarget(req,res); if(!t) return;
    const days=Math.max(1,Math.min(3650,parseInt(req.body.days,10)||10));
    const base=t.expires_at && new Date(t.expires_at)>new Date() ? new Date(t.expires_at) : new Date();
    t.expires_at=new Date(base.getTime()+days*864e5).toISOString(); if(t.status==='expired') t.status='active';
    store.save(); return res.redirect(`/admin/users/${t.id}?msg=`+encodeURIComponent(`Extended ${t.username} by ${days} days.`));
  });
  app.post('/admin/users/:id/edit', requireAuth, requireAdmin, (req,res)=>{
    const t=adminTarget(req,res); if(!t) return;
    const email=String(req.body.email||'').trim().toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.redirect('/admin/users?err='+encodeURIComponent('Valid email required.'));
    if(isOwnerEmail(t.email) && email!==OWNER_EMAIL) return res.redirect('/admin/users?err='+encodeURIComponent('Owner Gmail cannot be changed.'));
    if(email===OWNER_EMAIL && !isOwnerEmail(t.email)) return res.redirect('/admin/users?err='+encodeURIComponent('Owner Gmail is reserved.'));
    const other=store.findUserByEmail(email); if(other && other.id!==t.id) return res.redirect('/admin/users?err='+encodeURIComponent('Email already taken.'));
    t.email=email; store.save(); return res.redirect(`/admin/users/${t.id}?msg=`+encodeURIComponent(`Email updated for ${t.username}.`));
  });
  app.post('/admin/users/:id/force-logout', requireAuth, requireAdmin, (req,res)=>{
    const t=adminTarget(req,res); if(!t) return;
    for(const [tok,uid] of [...sessions.entries()]) if(uid===t.id) sessions.delete(tok);
    return res.redirect(`/admin/users/${t.id}?msg=`+encodeURIComponent(`Forced logout: ${t.username}`));
  });
  app.post('/admin/users/:id/bots-power', requireAuth, requireAdmin, async (req,res)=>{
    const t=adminTarget(req,res); if(!t) return;
    const action=String(req.body.action||'');
    if(!['start','stop','restart'].includes(action)) return res.redirect('/admin/users?err='+encodeURIComponent('Unknown action'));
    const n=await bulkPower(store.serversOfUser(t.id), action);
    return res.redirect(`/admin/users/${t.id}?msg=`+encodeURIComponent(`${action} ${n} bot(s) of ${t.username}.`));
  });
  app.post('/admin/users/:id/bots-delete', requireAuth, requireAdmin, async (req,res)=>{
    const t=adminTarget(req,res); if(!t) return;
    for(const srv of [...store.serversOfUser(t.id)]) await engine.deleteServer(srv.identifier);
    return res.redirect(`/admin/users/${t.id}?msg=`+encodeURIComponent(`All bots deleted for ${t.username}.`));
  });

  /* --------------------------- server page ---------------------------- */
  function loadOwnedServer(req, res) {
    const server = store.findServerByIdentifier(req.params.identifier);
    if (!server) { res.status(404).send('Server not found'); return null; }
    if (!req.user.is_admin && server.user_id !== req.user.id) {
      res.status(403).send('Forbidden');
      return null;
    }
    return server;
  }

  const serverSections = ['power','files','startup','settings','delete'];
  function sendServerPage(req, res, section) {
    const server = loadOwnedServer(req, res);
    if (!server) return;
    res.send(views.serverPage({ panelName: panelName(), user: req.user, server, section,
      message: req.query.msg || null, error: req.query.err || null, announcement: announcement() }));
  }
  app.get('/server/:identifier', requireAuth, (req, res) => sendServerPage(req, res, 'overview'));
  app.get('/server/:identifier/:section', requireAuth, (req, res) => {
    if (req.params.section === 'console') return res.redirect(`/server/${req.params.identifier}/power`);
    if (!serverSections.includes(req.params.section)) return res.status(404).send('Not found');
    return sendServerPage(req, res, req.params.section);
  });

  app.post('/server/:identifier/rename', requireAuth, (req, res) => {
    const server = loadOwnedServer(req, res);
    if (!server) return;
    const name = String(req.body.name || '').trim();
    if (name) { server.name = name.slice(0, 60); store.save(); }
    res.redirect(`/server/${server.identifier}/settings?msg=${encodeURIComponent('Server renamed.')}`);
  });

  // User deletes their OWN bot (admin can delete any). Ownership is
  // enforced by loadOwnedServer, same as every other server action.
  app.post('/server/:identifier/delete', requireAuth, async (req, res) => {
    const server = loadOwnedServer(req, res);
    if (!server) return;
    await engine.deleteServer(server.identifier);
    return res.redirect('/bots?msg=' + encodeURIComponent('Bot deleted.'));
  });

  app.post('/server/:identifier/startup', requireAuth, (req, res) => {
    const server = loadOwnedServer(req, res);
    if (!server) return;
    for (const key of Object.keys(server.environment || {})) {
      const field = `env_${key}`;
      if (req.body[field] !== undefined) server.environment[key] = String(req.body[field]);
    }
    store.save();
    res.redirect(`/server/${server.identifier}/startup?msg=${encodeURIComponent('Startup variables saved. Restart the server to apply.')}`);
  });


  /* ---------------------------- client API ---------------------------- */
  function clientServer(req, res) {
    const server = store.findServerByIdentifier(req.params.identifier);
    if (!server) { res.status(404).json({ error: 'Server not found' }); return null; }
    if (!req.user.is_admin && server.user_id !== req.user.id) {
      res.status(403).json({ error: 'Forbidden' });
      return null;
    }
    return server;
  }

  app.get('/api/client/server/:identifier/console', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    res.json(engine.getConsole(server.identifier));
  });


  app.post('/api/client/server/:identifier/power', requireAuth, async (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    // Account validity is enforced on every server action.
    if (lifecycle.applyExpiry(store, engine, req.user)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    if (req.user.status === 'banned') return res.status(403).json({ error: 'Account banned.' });
    const action = (req.body || {}).action;
    // Per-user running cap: PIN users get their PIN's bot limit, Gmail
    // users at most 2 bots at the same time (admins exempt). Applies
    // when the action would bring another server online.
    if (action === 'start' || (action === 'restart' && server.status !== 'running')) {
      const owner = store.findUserById(server.user_id);
      if (owner && !owner.is_admin) {
        const limit = userRunningLimit(owner);
        const runningCount = store.serversOfUser(owner.id).filter((s) => s.status === 'running').length;
        if (runningCount >= limit) {
          return res.status(403).json({ error: `You can run at most ${limit} bot${limit === 1 ? '' : 's'} at the same time.` });
        }
      }
    }
    try {
      if (action === 'start') return res.json(await engine.startServer(server.identifier));
      if (action === 'stop') return res.json(await engine.stopServer(server.identifier));
      if (action === 'restart') return res.json(await engine.restartServer(server.identifier));
      return res.status(400).json({ error: 'Unknown action' });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  function safeFilePath(server, name) {
    const dir = store.serverDir(server.identifier);
    const rel = String(name || '');
    if (!rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
    const resolved = path.resolve(dir, rel);
    if (resolved !== dir && !resolved.startsWith(dir + path.sep)) return null;
    // Symlink defence: a bot can create link -> ../../db.json inside its
    // folder; the panel (unsandboxed) must never follow it out. Resolve
    // the real path of the target (or its parent for new files) and
    // require it to stay inside the bot folder.
    try {
      const realDir = fs.realpathSync(dir);
      let probe = resolved;
      while (!fs.existsSync(probe) && probe !== dir) probe = path.dirname(probe);
      const real = fs.realpathSync(probe);
      if (real !== realDir && !real.startsWith(realDir + path.sep)) return null;
      if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
        const realTarget = fs.realpathSync(resolved);
        if (realTarget !== realDir && !realTarget.startsWith(realDir + path.sep)) return null;
      }
    } catch { return null; }
    return resolved;
  }

  app.get('/api/client/server/:identifier/files', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    const dir = store.serverDir(server.identifier);
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
        let size = 0;
        try { size = fs.lstatSync(path.join(dir, e.name)).size; } catch { /* ignore */ }
        return { name: e.name, is_dir: e.isDirectory(), size };
      }).sort((a, b) => (a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1));
    } catch { /* empty dir */ }
    res.json({ files: entries });
  });

  app.post('/api/client/server/:identifier/files/upload', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    const { name, content_base64 } = req.body || {};
    const target = safeFilePath(server, path.basename(String(name || '')));
    if (!target || !content_base64) return res.status(400).json({ error: 'Invalid upload' });
    const data = Buffer.from(String(content_base64), 'base64');
    if (data.length > MAX_UPLOAD_BYTES) return res.status(413).json({ error: 'File too large (max 10 MB)' });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    res.json({ ok: true, message: `Uploaded ${path.basename(target)} (${data.length} bytes)` });
  });

  app.get('/api/client/server/:identifier/files/content', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    const target = safeFilePath(server, req.query.name);
    if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }
    const buf = fs.readFileSync(target);
    if (buf.length > MAX_EDIT_BYTES) return res.status(413).json({ error: 'File is too large to edit in the browser' });
    if (buf.includes(0)) return res.status(415).json({ error: 'Binary files cannot be edited' });
    res.json({ name: req.query.name, content: buf.toString('utf8') });
  });

  app.post('/api/client/server/:identifier/files/save', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    const { name, content } = req.body || {};
    const target = safeFilePath(server, name);
    if (!target) return res.status(400).json({ error: 'Invalid file name' });
    const data = Buffer.from(String(content ?? ''), 'utf8');
    if (data.length > MAX_UPLOAD_BYTES) return res.status(413).json({ error: 'File too large' });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    res.json({ ok: true, message: `Saved ${name}` });
  });

  app.post('/api/client/server/:identifier/files/delete', requireAuth, (req, res) => {
    const server = clientServer(req, res);
    if (!server) return;
    const target = safeFilePath(server, (req.body || {}).name);
    if (!target || target === store.serverDir(server.identifier)) {
      return res.status(400).json({ error: 'Invalid file name' });
    }
    fs.rmSync(target, { recursive: true, force: true });
    res.json({ ok: true, message: 'Deleted' });
  });

  return app;
}

module.exports = { createWeb };
