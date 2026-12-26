# ZVXAY Panel

A Pterodactyl-style bot-hosting panel (Node.js + Express, JSON-file store)
with a **Pterodactyl-compatible Application API**, so the existing Telegram
bot in `bot/` works against it with **zero code changes** — it only needs a
new `PTERODACTYL_URL` and `PTERODACTYL_API_KEY`.

## What it does

- Web panel: Continue with Google or Login with PIN (no
  username/password login), dashboard, and a
  server page at `/server/<identifier>` with **Console** (live logs +
  Start/Stop/Restart), **Files** (upload / edit / delete), **Startup**
  (egg variables) and **Settings** (rename, change password) tabs.
- Only the owner Gmail (`raunak26rajput@gmail.com`, pinned in
  `lib/store.js`) gets the admin panel when it signs in with Google;
  every other Gmail is a normal user account (created on first Google
  sign-in, no approval).
- Hosting engine: user bots run as plain child processes — Python
  (`pip install` from requirements, then `python3 <file>`) and Node.js
  (`npm install`, then the configured run command). Logs are captured to
  `server.log` in each server directory and streamed to the console.
- Accounts are valid for **7 days** by default. Expired accounts cannot
  log in (the big "Your account has expired" notice) and their servers
  are stopped automatically (hourly sweeper + checks on login and on
  every power action). Normal users see a small expiry countdown
  (hours:minutes:seconds) at the top of the dashboard.
- Each Gmail user can own at most **2 bots** by default (Panel Settings)
  and run at most **2 bots** at the same time (the admin account is
  exempt).
- **Login with PIN:** the admin creates PINs in the separate **Pin
  Control** section (`/admin/pins`) — PIN value (anything), expiry days,
  max users and bot limit. Each person logging in with a PIN gets their
  own account that expires after the PIN's expiry days, counts as one of
  the PIN's max users, and can create/run at most the PIN's bot limit.
  The same browser logging in again with the same PIN reopens the same
  account (device cookie) without eating another user slot. PINs can be
  edited, disabled/enabled and deleted in Pin Control; deleting or
  disabling a PIN stops new PIN logins, existing PIN users keep their
  account, expiry and bot limit.

## Application API (for the bot)

Base URL: `<panel-url>/api/application`, header `Authorization: Bearer <key>`.

Implemented: `GET /locations`, `POST /users`, `GET /users/:id`,
`DELETE /users/:id` (also deletes the user's servers), `GET /nests`,
`GET /nests/:id/eggs` (eggs named exactly **NODE JS** and **Python Engine**),
`POST /servers`. Responses and errors use Pterodactyl's shapes
(`attributes` on single objects, `data` + `meta.pagination` on lists,
`{ errors: [{ code, status, detail }] }` on failures).

## Environment variables

| Variable         | Purpose                                              | Default        |
| ---------------- | ---------------------------------------------------- | -------------- |
| `PORT`           | Port the panel listens on (set by Render)            | `8080`         |
| `DATA_DIR`       | Where `db.json` and server files live                | `./data` (or `/data` if it exists) |
| `FIREBASE_API_KEY` | Firebase web app config (enables Firebase Google login) | — |
| `FIREBASE_AUTH_DOMAIN` | Firebase auth domain, e.g. `<project>.firebaseapp.com` | — |
| `FIREBASE_PROJECT_ID` | Firebase project ID (ID tokens are verified against it) | — |
| `FIREBASE_APP_ID` | Firebase web app ID | — |
| `GOOGLE_CLIENT_ID` | Direct Google OAuth client ID (fallback login) | — |
| `GOOGLE_CLIENT_SECRET` | Direct Google OAuth client secret | — |
| `GOOGLE_REDIRECT_URI` | Pin the OAuth redirect URI (default: `<origin>/auth/google/callback`) | — |

Google sign-in (Firebase, preferred): in the Firebase console enable
Authentication > Sign-in method > Google, add `www.zvxay.dpdns.org` (and
the canonical apps.bot-hosting.cloud host if used) under Authentication >
Settings > Authorized domains, register a Web app in Project settings and
copy its public config into the four `FIREBASE_*` env vars above, then
restart. No service-account secret is needed: the browser gets a Firebase
ID token and the panel verifies it against Google's securetoken JWKS.
A verified Gmail creates its account immediately (no approval) with the
panel's normal validity days; after expiry, Google login shows
"Your account has expired" and no panel features. The direct Google
OAuth env vars remain as a fallback when Firebase is not configured
(authorized redirect URI `<origin>/auth/google/callback`).

The bot additionally needs its usual env: `BOT_TOKEN`, `PTERODACTYL_URL`
(this panel's public URL), `PTERODACTYL_API_KEY` (see below), `OWNER_ID`.

## The application API key

On first boot the panel generates an application API key (prefixed
`ptla_`), stores it in `db.json`, and prints it **once** in the log:

```
APP_API_KEY=ptla_...
```

Alternatively, set the `APP_API_KEY` environment variable to fix the key
across restarts; the panel then uses that value instead of generating
one. Give this value to the bot as `PTERODACTYL_API_KEY`.

## Running

Locally:

```bash
npm install
ADMIN_USERNAME=admin ADMIN_PASSWORD=changeme PORT=8080 node server.js
```

On Render: deploy the Docker service from this repo. `start.sh` runs the
panel (on `$PORT`) and the bot side by side, keeps both data stores on
`DATA_DIR`, and symlinks `bot/database` to `$DATA_DIR/bot-database` so the
bot's own database persists on the same disk.
