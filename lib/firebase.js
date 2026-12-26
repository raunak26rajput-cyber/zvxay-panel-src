'use strict';

/**
 * Firebase Authentication (Google provider) for the panel login.
 *
 * Browser side uses the Firebase JS SDK (loaded from Google's CDN on the
 * login page) with the project's *public* web config. The browser sends
 * the resulting Firebase ID token to POST /auth/firebase, and this module
 * verifies it on the server against Google's published JWKS for
 * securetoken — no service-account key / secret is needed on the host,
 * and no extra npm dependency (Node 18+ crypto + fetch only).
 *
 * Required env (Firebase console > Project settings > Your apps > Web):
 *   FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID,
 *   FIREBASE_APP_ID
 * Optional: FIREBASE_STORAGE_BUCKET, FIREBASE_MESSAGING_SENDER_ID,
 * or one FIREBASE_CONFIG JSON blob with the same fields.
 * Also enable Authentication > Sign-in method > Google and add the
 * panel domains under Authentication > Settings > Authorized domains.
 */

const crypto = require('crypto');

const DEFAULT_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

function firebaseConfig() {
  let cfg = {};
  const raw = (process.env.FIREBASE_CONFIG || '').trim();
  if (raw) {
    try { cfg = JSON.parse(raw) || {}; } catch { cfg = {}; }
  }
  const pick = (envName, key) => String(process.env[envName] || cfg[key] || '').trim();
  const config = {
    apiKey: pick('FIREBASE_API_KEY', 'apiKey'),
    authDomain: pick('FIREBASE_AUTH_DOMAIN', 'authDomain'),
    projectId: pick('FIREBASE_PROJECT_ID', 'projectId'),
    appId: pick('FIREBASE_APP_ID', 'appId'),
    storageBucket: pick('FIREBASE_STORAGE_BUCKET', 'storageBucket'),
    messagingSenderId: pick('FIREBASE_MESSAGING_SENDER_ID', 'messagingSenderId'),
  };
  for (const k of Object.keys(config)) if (!config[k]) delete config[k];
  return config;
}

function firebaseEnabled() {
  const c = firebaseConfig();
  return Boolean(c.apiKey && c.authDomain && c.projectId && c.appId);
}

/* ------------------------- ID token verification ------------------------ */

let jwksCache = { keys: null, expiresAt: 0 };

async function fetchJwks() {
  const now = Date.now();
  if (jwksCache.keys && jwksCache.expiresAt > now) return jwksCache.keys;
  const url = (process.env.FIREBASE_JWKS_URL || '').trim() || DEFAULT_JWKS_URL;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`JWKS fetch failed (${res.status})`);
  const body = await res.json().catch(() => ({}));
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (!keys.length) throw new Error('JWKS fetch returned no keys');
  const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
  const ttlMs = Math.min(Math.max((maxAge ? Number(maxAge[1]) : 3600) * 1000, 60_000), 6 * 3600_000);
  jwksCache = { keys, expiresAt: now + ttlMs };
  return keys;
}

function b64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Verify a Firebase ID token the way Firebase Admin SDK does:
 * RS256 signature against Google's securetoken JWKS, iss/aud bound to
 * the project, exp/iat/auth_time sane, non-empty sub.
 * Returns the decoded claims, or throws.
 */
async function verifyFirebaseIdToken(idToken, projectId) {
  const token = String(idToken || '');
  if (!token || token.length > 8192) throw new Error('missing token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('unexpected token header');

  let keys = await fetchJwks();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Key rotation: force one refresh before giving up.
    jwksCache = { keys: null, expiresAt: 0 };
    keys = await fetchJwks();
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('unknown signing key');

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], 'base64url'),
  );
  if (!ok) throw new Error('bad signature');

  const nowSec = Math.floor(Date.now() / 1000);
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('bad issuer');
  if (claims.aud !== projectId) throw new Error('bad audience');
  if (!claims.sub || typeof claims.sub !== 'string' || claims.sub.length > 128) throw new Error('bad subject');
  if (!Number.isFinite(claims.exp) || claims.exp <= nowSec) throw new Error('token expired');
  if (!Number.isFinite(claims.iat) || claims.iat > nowSec + 300) throw new Error('token issued in future');
  if (!Number.isFinite(claims.auth_time) || claims.auth_time > nowSec + 300) throw new Error('bad auth_time');
  return claims;
}

module.exports = { firebaseConfig, firebaseEnabled, verifyFirebaseIdToken };
