'use strict';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// PIN-login accounts have a synthetic internal email; never show it.
function isPinUser(user) {
  return !!(user && (user.login_type === 'pin' || user.pin_id));
}
function contactLabel(user) {
  if (!user) return '-';
  if (String(user.email || '').endsWith('@pin.zvxay.local')) return '🔑 PIN login';
  return user.email || '-';
}
function pinBadge(user) {
  return isPinUser(user) ? ' <span class="badge badge-egg">🔑 PIN</span>' : '';
}

const FAVICON = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⚡</text></svg>";
const FONT_LINKS = `
<link rel="icon" href="${FAVICON}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Outfit:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">`;

function brand() {
  return `<a class="brand" href="/">
      <div class="brand-icon">⚡</div>
      <div class="brand-name">ZVXAY <span>PANEL</span></div>
      <div class="brand-badge">PANEL</div>
    </a>`;
}

function layout({ panelName, user, title, body, announcement }) {
  const drawer = user ? `
  <div class="drawer-overlay" id="drawerOverlay"></div>
  <aside class="drawer" id="drawer" aria-label="Main menu">
    <div class="drawer-head">
      <a class="drawer-avatar avatar-link" href="/account" aria-label="Open My Account">${esc(String(user.username||'?').slice(0,1).toUpperCase())}</a>
      <div class="drawer-user"><strong>${esc(user.username)}</strong><span>${user.is_admin ? '👑 Owner / Admin' : '👤 User'} · ${esc(contactLabel(user))}</span></div>
      <button class="drawer-close" id="drawerClose" aria-label="Close menu">✕</button>
    </div>
    <nav class="drawer-nav">
      <div class="drawer-section">Main</div>
      <a href="/">🏠 Dashboard</a>
      <a href="/account">👤 My Account</a>
      <div class="drawer-section">🤖 Bots</div>
      <a href="/bots">🤖 My Bots</a>
      <a href="/bots/create">➕ Create Bot</a>
      <a href="/bots/bulk">⚡ Bulk Actions</a>
      ${user.is_admin ? `
      <div class="drawer-section">👥 Users</div>
      <a href="/admin/users">👥 All Users</a>
      <a href="/admin/users/create">👤 Create User</a>
      <div class="drawer-section">🔑 PIN</div>
      <a href="/admin/pins">🔑 Pin Control</a>
      <a href="/admin/pins/create">➕ Create PIN</a>
      <div class="drawer-section">🛠 Admin</div>
      <a href="/admin">📊 Admin Dashboard</a>
      <a href="/admin/bots">🤖 All Bots</a>
      <a href="/admin/bots/create">➕ Create Bot (any user)</a>
      <a href="/admin/bulk">⚡ Bulk Actions (all)</a>
      <a href="/admin/system">🖥 System Info</a>
      <a href="/admin/settings">⚙ Panel Settings</a>
      <a href="/admin/export">⬇ Export CSV</a>` : ''}
      <div class="drawer-section">Session</div>
      <form method="POST" action="/logout"><button type="submit" class="drawer-logout">🚪 Logout</button></form>
    </nav>
    <div class="drawer-foot">⚡ ZVXAY PANEL · Premium</div>
  </aside>
  <script>
  (function(){var d=document.getElementById('drawer'),o=document.getElementById('drawerOverlay');
  function open(){d.classList.add('open');o.classList.add('show');document.body.style.overflow='hidden';}
  function close(){d.classList.remove('open');o.classList.remove('show');document.body.style.overflow='';}
  var b=document.getElementById('hamburger'); if(b)b.addEventListener('click',open);
  document.getElementById('drawerClose').addEventListener('click',close);
  o.addEventListener('click',close);
  d.querySelectorAll('a').forEach(function(a){a.addEventListener('click',close);});
  document.addEventListener('keydown',function(e){if(e.key==='Escape')close();});
  })();
  </script>` : '';
  const nav = user
    ? `<nav class="nav">
         <a href="/" class="nav-link nav-hide">🏠 Home</a>
         ${user.is_admin ? '<a href="/admin" class="nav-link nav-hide">🛠 Admin</a>' : ''}
         <a class="nav-user mono nav-user-link" href="/account">${esc(user.username)}</a>
         <form method="POST" action="/logout" class="nav-logout"><button class="btn btn-ghost btn-sm" type="submit">Logout</button></form>
       </nav>`
    : `<nav class="nav"><a href="/login" class="btn btn-primary btn-sm">Login</a></nav>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · ${esc(panelName)}</title>
${FONT_LINKS}
</head>
<body>
<header class="site-header">
  <div class="container header-inner">
    <div class="header-left">
      ${user ? '<button class="hamburger" id="hamburger" aria-label="Open menu"><span></span><span></span><span></span></button>' : ''}
      ${brand()}
    </div>
    ${nav}
  </div>
</header>
${drawer}
<main class="container page-content">
${announcement ? `<div class="flash info">📢 <span>${esc(announcement)}</span></div>` : ''}
${body}
</main>
<footer class="site-footer"><div class="container"><span>© 2026 <span class="fx">ZVXAY PANEL</span> · Bot Hosting</span></div></footer>
</body>
</html>`;
}

function loginPage({ panelName, error, expired, firebaseConfig }) {
  const fb = firebaseConfig && firebaseConfig.apiKey ? firebaseConfig : null;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Login · ${esc(panelName)}</title>
${FONT_LINKS}
</head>
<body>
<header class="site-header">
  <div class="container header-inner">
    ${brand()}
  </div>
</header>
<main class="container page-content">
  <div class="auth-wrap">
    <div class="auth-card">
      <div class="auth-logo">
        <div class="logo-icon">⚡</div>
        <h1>ZVXAY <span>PANEL</span></h1>
        <p>Sign in with your Gmail or PIN to access the panel</p>
      </div>
      ${expired ? `<div class="auth-expired"><h2>Your account has expired</h2><p>Please contact the admin to renew your account.</p></div>` : ''}
      ${error ? `<div class="flash error">✗ <span>${esc(error)}</span></div>` : ''}
      <button class="btn btn-google w-full" type="button" id="googleLoginBtn"><svg width="19" height="19" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.7-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.7-.4-3.9z"/></svg> Continue with Google</button>
      <div class="flash error" id="googleLoginError" style="display:none;margin-top:14px"></div>
      <div class="auth-divider">or</div>
      <form method="POST" action="/auth/pin" class="form-grid">
        <div><span class="form-label">Login with PIN</span><input type="password" name="pin" placeholder="Enter PIN" required maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
        <button class="btn btn-primary w-full" type="submit">🔑 Login with PIN</button>
      </form>
      ${fb ? `<script type="module">
        import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
        import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
        const firebaseConfig = ${JSON.stringify(fb)};
        const btn = document.getElementById('googleLoginBtn');
        const errBox = document.getElementById('googleLoginError');
        const showError = (msg) => { errBox.textContent = msg; errBox.style.display = 'block'; btn.disabled = false; btn.style.opacity = ''; };
        let auth;
        try { auth = getAuth(initializeApp(firebaseConfig)); } catch (e) { showError('Google login is not set up yet. Please contact the admin.'); }
        async function exchange(user) {
          const idToken = await user.getIdToken();
          const res = await fetch('/auth/firebase', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
          const data = await res.json().catch(() => ({}));
          try { await signOut(auth); } catch (e) {}
          if (res.ok && data.ok) { window.location.href = data.redirect || '/'; return; }
          if (data.expired) { window.location.href = '/login?expired=1'; return; }
          showError(data.error || 'Google login failed. Please try again.');
        }
        if (auth) {
          getRedirectResult(auth).then((result) => { if (result && result.user) exchange(result.user); })
            .catch(() => showError('Google login failed. Please try again.'));
          btn.addEventListener('click', async () => {
            errBox.style.display = 'none'; btn.disabled = true; btn.style.opacity = '.65';
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            try {
              const result = await signInWithPopup(auth, provider);
              await exchange(result.user);
            } catch (e) {
              if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) {
                try { await signInWithRedirect(auth, provider); return; } catch (e2) {}
              }
              showError(e && e.code === 'auth/popup-closed-by-user' ? 'Google login was cancelled.' : 'Google login failed. Please try again.');
            }
          });
        }
      </script>` : `<script>document.getElementById('googleLoginBtn').addEventListener('click',()=>{window.location.href='/auth/google';});</script>`}
    </div>
  </div>
</main>
<footer class="site-footer">
  <div class="container">
    <span>© 2026 <span class="fx">ZVXAY PANEL</span> · Bot Hosting</span>
  </div>
</footer>
</body>
</html>`;
}

function statusPill(server) {
  return server.status === 'running'
    ? '<span class="badge badge-running">Running</span>'
    : '<span class="badge badge-offline">Offline</span>';
}

function eggBadge(server) {
  return server.egg === 'python'
    ? '<span class="badge badge-egg">🐍 Python</span>'
    : '<span class="badge badge-egg">🟢 Node.js</span>';
}

function statLink(href, value, label, cls = '', valueStyle = '') {
  return `<a class="stat-card stat-link ${cls}" href="${href}" aria-label="Open ${label}"><div class="stat-value"${valueStyle ? ` style="${valueStyle}"` : ''}>${value}</div><div class="stat-label">${label}</div><div class="stat-action">Tap to open →</div></a>`;
}

// Remaining account time as total hours:minutes:seconds, e.g. a fresh
// 7-day account starts at 167:59:59 and counts down to 00:00:00.
function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function expiryCountdown(user) {
  const expiresMs = user && user.expires_at ? Date.parse(user.expires_at) : NaN;
  if (!Number.isFinite(expiresMs)) return '';
  return `
  <div class="expiry-countdown-wrap">
    <div class="expiry-countdown" role="timer" aria-label="Account time remaining">
      <span class="expiry-countdown-label">⏳ Expires in</span>
      <strong class="expiry-countdown-time" id="expiryCountdown" data-expires-at="${expiresMs}">${formatCountdown(expiresMs - Date.now())}</strong>
    </div>
  </div>
  <script>
  (function () {
    var el = document.getElementById('expiryCountdown');
    if (!el) return;
    var expiresAt = Number(el.getAttribute('data-expires-at'));
    if (!isFinite(expiresAt)) return;
    function pad(n) { return String(n).padStart(2, '0'); }
    function tick() {
      var left = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
      var hours = Math.floor(left / 3600);
      var minutes = Math.floor((left % 3600) / 60);
      var seconds = left % 60;
      el.textContent = pad(hours) + ':' + pad(minutes) + ':' + pad(seconds);
      if (left <= 0) {
        clearInterval(timer);
        // Reload once so the server shows the expired page and hides
        // every feature; the guard stops a reload loop if the phone
        // clock is ahead of the server clock.
        try {
          var key = 'zvxay-expiry-reload-' + expiresAt;
          if (!sessionStorage.getItem(key)) {
            sessionStorage.setItem(key, '1');
            setTimeout(function () { window.location.reload(); }, 1000);
          }
        } catch (e) {}
      }
    }
    var timer = setInterval(tick, 1000);
    tick();
  })();
  </script>`;
}

function dashboardPage({ panelName, user, servers, message, error, announcement }) {
  const runningCount = servers.filter((s) => s.status === 'running').length;
  const stoppedCount = servers.length - runningCount;
  const initial = esc(String(user.username || '?').slice(0, 1).toUpperCase());
  const body = `
  ${message ? `<div class="flash success">✓ <span>${esc(message)}</span></div>` : ''}
  ${error ? `<div class="flash error">✗ <span>${esc(error)}</span></div>` : ''}
  ${expiryCountdown(user)}
  <section class="dash-hero">
    <div class="dash-glow"></div>
    <div class="dash-hero-main">
      <a class="dash-avatar dash-avatar-link" href="/account" aria-label="Open My Account">${initial}</a>
      <div>
        <div class="dash-eyebrow">⚡ ZVXAY PANEL</div>
        <h1><a class="dash-name-link" href="/account">Hello, ${esc(user.username)}</a></h1>
        <p>${user.is_admin ? '👑 Owner / Admin' : '👤 User'}${user.expires_at ? ` · ⏳ ${esc(String(user.expires_at).slice(0, 10))}` : ''}</p>
      </div>
    </div>
  </section>
  <div class="stats-bar dash-stats">
    ${statLink('/bots', servers.length, '🤖 Total Bots', 'stat-cyan')}
    ${statLink('/bots?status=running', runningCount, '🟢 Running', 'stat-green')}
    ${statLink('/bots?status=offline', stoppedCount, '⚪ Stopped', '', 'color:var(--text-muted)')}
  </div>
  <div class="quick-actions" aria-label="Quick shortcuts">
    <a class="quick-action" href="/bots">🤖 Bot Control <span>→</span></a>
    <a class="quick-action" href="/bots/create">➕ Create Bot <span>→</span></a>
    <a class="quick-action" href="/bots/bulk">⚡ Bulk Actions <span>→</span></a>
    <a class="quick-action" href="/account">👤 My Account <span>→</span></a>
    ${user.is_admin ? '<a class="quick-action" href="/admin/users">👥 User Control <span>→</span></a><a class="quick-action" href="/admin">🛠 Admin Panel <span>→</span></a>' : ''}
  </div>
`;
  return layout({ panelName, user, title: 'Dashboard', body, announcement });
}

function botsPage({ panelName, user, servers, message, error, announcement, statusFilter = 'all' }) {
  const initialFilter = ['running', 'offline'].includes(statusFilter) ? statusFilter : 'all';
  const runningCount = servers.filter((s) => s.status === 'running').length;
  const stoppedCount = servers.length - runningCount;

  const cards = servers.length
    ? servers.map((s) => `
    <div class="card bot-card searchable" data-status="${esc(s.status)}" data-search="${esc((s.name+' '+s.identifier+' '+s.egg+' '+(s.owner_name||'')).toLowerCase())}">
      <div class="bot-card-head">
        <div class="stack-sm">
          <div class="bot-name"><a class="card-title-link" href="/server/${esc(s.identifier)}">${esc(s.name)}</a></div>
          <div><button type="button" class="uid-chip copy-id" data-copy="${esc(s.identifier)}" title="Copy ID">${esc(s.identifier)} ⧉</button></div>
        </div>
        <a class="pill-link" href="/server/${esc(s.identifier)}/power" aria-label="Open ${esc(s.name)} Run Stop">${statusPill(s)}</a>
      </div>
      <div class="bot-badges">${eggBadge(s)}</div>
      <div class="bot-card-info">
        <div class="bot-info-item">
          <span class="bot-info-label">Type</span>
          <span class="bot-info-value">${s.egg === 'python' ? 'Python' : 'Node.js'}</span>
        </div>
        <div class="bot-info-item">
          <span class="bot-info-label">Status</span>
          <span class="bot-info-value">${s.status === 'running' ? 'Running' : 'Offline'}</span>
        </div>
        <div class="bot-info-item">
          <span class="bot-info-label">Created</span>
          <span class="bot-info-value">${esc(new Date(s.created_at).toLocaleDateString())}</span>
        </div>
        ${user.is_admin && s.owner_name ? `<div class="bot-info-item">
          <span class="bot-info-label">Owner</span>
          <span class="bot-info-value">${esc(s.owner_name)}</span>
        </div>` : ''}
      </div>
      <div class="bot-card-actions">
        <a class="btn btn-primary" href="/server/${esc(s.identifier)}">Open →</a>
      </div>
    </div>`).join('')
    : `<div class="card"><div class="empty-state">
         <span class="icon">🤖</span>
         <h3>No bots yet</h3>
         <p>Create your first bot from the Create Bot page in the menu.</p><p style="margin-top:14px"><a class="btn btn-primary" href="/bots/create">➕ Create Bot</a></p>
       </div></div>`;

  const body = `
  <div class="page-head">
    <div>
      <h1 class="page-title">🤖 My Bots</h1>
      <p class="page-subtitle">Hello, <strong>${esc(user.username)}</strong> · ${servers.length} bot${servers.length === 1 ? '' : 's'}${user.is_admin ? ' · <span class="text-cyan">Owner</span>' : ''}</p>
    </div>
    <div class="hero-actions"><a class="btn btn-primary btn-sm" href="/bots/create">➕ Create Bot</a><a class="btn btn-ghost btn-sm" href="/bots/bulk">⚡ Bulk</a><a class="btn btn-ghost btn-sm" href="/">🏠 Dashboard</a></div>
  </div>
  <div class="stats-bar">
    ${statLink('/bots', servers.length, '🤖 Total Bots', 'stat-cyan')}
    ${statLink('/bots?status=running', runningCount, '🟢 Running', 'stat-green')}
    ${statLink('/bots?status=offline', stoppedCount, '⚪ Stopped')}
  </div>

  ${message ? `<div class="flash success">✓ <span>${esc(message)}</span></div>` : ''}
  ${error ? `<div class="flash error">✗ <span>${esc(error)}</span></div>` : ''}

  <div class="section-label" id="my-bots">🤖 ${user.is_admin ? 'All Bots' : 'Your Bots'}</div>
  <div class="toolbar card">
    <input type="search" class="search-box" placeholder="🔍 Search bot name / ID / type…" data-search-input="botGrid">
    <div class="chip-row">
      <button class="chip${initialFilter === 'all' ? ' active' : ''}" data-filter="all">All</button>
      <button class="chip${initialFilter === 'running' ? ' active' : ''}" data-filter="running">🟢 Running</button>
      <button class="chip${initialFilter === 'offline' ? ' active' : ''}" data-filter="offline">⚪ Offline</button>
    </div>
  </div>
  <div class="bot-grid" id="botGrid">${cards}</div>
  <p class="muted text-sm" id="noResult" style="display:none;margin-top:12px">No bots match your search.</p>

<script>
document.querySelectorAll('[data-power]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var id = btn.getAttribute('data-id');
    var action = btn.getAttribute('data-power');
    btn.disabled = true;
    btn.textContent = 'Working…';
    fetch('/api/client/server/' + id + '/power', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: action })
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (data.error) { alert(data.error); btn.disabled = false; return; }
      setTimeout(function () { location.reload(); }, 500);
    }).catch(function () { location.reload(); });
  });
});
(function(){var q=document.querySelector('[data-search-input]'),chips=document.querySelectorAll('[data-filter]'),filter='${initialFilter}';
function apply(){var v=(q?q.value:'').toLowerCase(),shown=0;document.querySelectorAll('#botGrid .searchable').forEach(function(c){var ok=c.dataset.search.indexOf(v)>-1&&(filter==='all'||c.dataset.status===filter);c.style.display=ok?'':'none';if(ok)shown++;});var n=document.getElementById('noResult');if(n)n.style.display=shown?'none':'block';}
if(q)q.addEventListener('input',apply);
chips.forEach(function(ch){ch.addEventListener('click',function(){chips.forEach(function(x){x.classList.remove('active')});ch.classList.add('active');filter=ch.dataset.filter;apply();});});apply();
document.querySelectorAll('.copy-id').forEach(function(b){b.addEventListener('click',function(){navigator.clipboard&&navigator.clipboard.writeText(b.dataset.copy);b.textContent=b.dataset.copy+' ✓';});});
})();
</script>`;
  return layout({ panelName, user, title: 'My Bots', body, announcement });
}

function serverPage({ panelName, user, server, message, error, announcement, section = 'overview' }) {
  const env = server.environment || {};
  const envKeys = Object.keys(env).filter((k) => !['PY_PACKAGES','NODE_PACKAGES','UNNODE_PACKAGES'].includes(k));
  const envFields = envKeys.map((k) => `
    <div class="form-field">
      <label>${esc(k)}</label>
      <input type="text" name="env_${esc(k)}" value="${esc(env[k])}">
    </div>`).join('');

  const body = `
  <div class="page-head">
    <div>
      <h1 class="page-title">${esc(server.name)}</h1>
      <p class="page-subtitle"><span class="uid-chip">${esc(server.identifier)}</span> <a class="pill-link" href="/server/${esc(server.identifier)}/startup">${eggBadge(server)}</a> <a class="pill-link" href="/server/${esc(server.identifier)}/power">${statusPill(server)}</a></p>
    </div>
    ${section === 'overview' ? '<a class="btn btn-ghost btn-sm" href="/bots">← My Bots</a>' : ''}
  </div>
  ${message ? `<div class="flash success">✓ <span>${esc(message)}</span></div>` : ''}
  ${error ? `<div class="flash error">✗ <span>${esc(error)}</span></div>` : ''}

  ${section === 'overview' ? `<div class="tile-grid">
    <a class="tile" href="/server/${esc(server.identifier)}/power"><span class="tile-icon">▶</span><span class="tile-main"><strong>Run / Stop</strong><small>Run your bot and see live logs</small></span><span class="tile-arrow">→</span></a>
    <a class="tile" href="/server/${esc(server.identifier)}/files"><span class="tile-icon">⬆</span><span class="tile-main"><strong>Files / Upload</strong><small>Upload and edit files</small></span><span class="tile-arrow">→</span></a>
    <a class="tile" href="/server/${esc(server.identifier)}/startup"><span class="tile-icon">🚀</span><span class="tile-main"><strong>Startup</strong><small>Command and variables</small></span><span class="tile-arrow">→</span></a>
    <a class="tile" href="/server/${esc(server.identifier)}/settings"><span class="tile-icon">⚙</span><span class="tile-main"><strong>Rename Bot</strong><small>Change the bot name</small></span><span class="tile-arrow">→</span></a>
    <a class="tile" href="/server/${esc(server.identifier)}/delete"><span class="tile-icon">🗑</span><span class="tile-main"><strong>Delete Bot</strong><small>Delete this bot permanently</small></span><span class="tile-arrow">→</span></a>
  </div>` : `<p style="margin-bottom:16px"><a class="btn btn-ghost btn-sm" href="/server/${esc(server.identifier)}">← ${esc(server.name)}</a></p>`}

  ${section === 'power' ? `<section id="tab-power" class="tab-page">
    <div class="power-bar">
      ${server.status === 'running'
        ? '<button class="btn btn-danger" id="power-toggle" data-action="stop" onclick="powerToggle()">⬛ Stop</button>'
        : '<button class="btn btn-success" id="power-toggle" data-action="start" onclick="powerToggle()">▶ Start</button>'}
      <button class="btn btn-warn" onclick="power('restart')">↻ Restart</button>
      <span id="power-msg" class="power-msg"></span>
      <span class="console-status">Status: <strong id="console-status">${esc(server.status)}</strong></span>
    </div>
    <div class="card console-card">
      <div class="console-head">
        <span class="mono dim text-xs">📜 Live Logs · stdout / stderr</span>
        <span class="console-dot"></span>
      </div>
      <pre id="console" class="console">Loading live logs…</pre>
    </div>
    <p class="muted text-sm" style="margin-top:8px">${server.egg === 'python' ? '📦 Packages install automatically from requirements.txt when the bot starts.' : '📦 Packages install automatically from package.json when the bot starts.'}</p>
  </section>` : ''}

  ${section === 'files' ? `<section id="tab-files" class="tab-page">
    <div class="files-bar">
      <input type="file" id="upload-input">
      <button class="btn btn-primary" onclick="uploadFile()">⬆ Upload</button>
      <span id="files-msg" class="power-msg"></span>
    </div>
    <div id="file-list" class="file-list">Loading files…</div>
    <div id="editor" class="editor hidden">
      <div class="editor-head">
        <span id="editor-name" class="mono"></span>
        <span>
          <button class="btn btn-small btn-primary" onclick="saveFile()">Save</button>
          <button class="btn btn-small btn-ghost" onclick="closeEditor()">Close</button>
        </span>
      </div>
      <textarea id="editor-text" spellcheck="false"></textarea>
    </div>
  </section>` : ''}

  ${section === 'startup' ? `<section id="tab-startup" class="tab-page">
    <div class="card">
      <h3 class="section-title">Startup command</h3>
      <pre class="startup-raw">${esc(server.startup_raw || '')}</pre>
      <h3 class="section-title">Variables</h3>
      <form method="POST" action="/server/${esc(server.identifier)}/startup">
        ${envFields}
        <button class="btn btn-primary" type="submit">Save variables</button>
      </form>
    </div>
  </section>` : ''}

  ${section === 'settings' ? `<section id="tab-settings" class="tab-page">
    <div class="card">
      <h3 class="section-title">Rename server</h3>
      <form method="POST" action="/server/${esc(server.identifier)}/rename">
        <div class="form-field"><label>Server name</label><input type="text" name="name" value="${esc(server.name)}" required></div>
        <button class="btn btn-primary" type="submit">Rename</button>
      </form>
    </div>
  </section>` : ''}
  ${section === 'delete' ? `<div class="card">
      <h3 class="section-title">🗑 Delete this bot</h3>
      <p class="muted text-sm">The bot and all its files will be deleted permanently.</p>
      <form method="POST" action="/server/${esc(server.identifier)}/delete" onsubmit="return confirm('Delete this bot and all its files?')" style="margin-top:14px">
        <button class="btn btn-danger" type="submit">🗑 Delete Bot</button>
      </form>
    </div>` : ''}

<script>
var SERVER_ID = ${JSON.stringify(server.identifier)};

document.querySelectorAll('.tab-btn').forEach(function (btn) {
  btn.addEventListener('click', function () {
    document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
    document.querySelectorAll('.tab-page').forEach(function (p) { p.classList.add('hidden'); });
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.remove('hidden');
    if (btn.dataset.tab === 'files') loadFiles();
  });
});


function apiUrl(action) { return '/api/client/server/' + SERVER_ID + '/' + action; }

function updatePowerToggle(status, starting) {
  var btn = document.getElementById('power-toggle');
  if (!btn) return;
  var running = starting || status === 'running';
  btn.dataset.action = running ? 'stop' : 'start';
  btn.className = 'btn ' + (running ? 'btn-danger' : 'btn-success');
  btn.textContent = running ? '⬛ Stop' : '▶ Start';
}
function powerToggle() {
  var btn = document.getElementById('power-toggle');
  if (btn) power(btn.dataset.action || 'start');
}
function refreshConsole() {
  if (!document.getElementById('console')) return;
  fetch(apiUrl('console')).then(function (r) { return r.json(); }).then(function (data) {
    var el = document.getElementById('console');
    var nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    el.textContent = (data.lines || []).join('\\n');
    document.getElementById('console-status').textContent = data.starting ? 'starting…' : data.status;
    updatePowerToggle(data.status, data.starting);
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }).catch(function () {});
}
if (document.getElementById('console')) { setInterval(refreshConsole, 2000); refreshConsole(); }
if (document.getElementById('file-list')) loadFiles();


function power(action) {
  var msg = document.getElementById('power-msg');
  msg.textContent = 'Working…';
  fetch(apiUrl('power'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: action })
  }).then(function (r) { return r.json(); }).then(function (data) {
    msg.textContent = data.message || data.error || 'Done';
    refreshConsole();
  }).catch(function () { msg.textContent = 'Request failed'; });
}

function loadFiles() {
  fetch(apiUrl('files')).then(function (r) { return r.json(); }).then(function (data) {
    var el = document.getElementById('file-list');
    if (!data.files || !data.files.length) { el.innerHTML = '<div class="empty">No files yet. Upload your bot file to get started.</div>'; return; }
    el.innerHTML = data.files.map(function (f) {
      var safe = f.name.replace(/'/g, "\\'");
      return '<div class="file-row"><span class="file-name">' + (f.is_dir ? '📁 ' : '📄 ') + f.name + '</span>' +
        '<span class="file-size">' + f.size + ' B</span>' +
        (f.is_dir ? '' : '<span><button class="btn btn-small btn-ghost" onclick="editFile(\\'' + safe + '\\')">Edit</button>' +
        ' <button class="btn btn-small btn-danger" onclick="deleteFile(\\'' + safe + '\\')">Delete</button></span>') + '</div>';
    }).join('');
  }).catch(function () {});
}

function uploadFile() {
  var input = document.getElementById('upload-input');
  var msg = document.getElementById('files-msg');
  if (!input.files.length) { msg.textContent = 'Choose a file first'; return; }
  var file = input.files[0];
  var reader = new FileReader();
  reader.onload = function () {
    var base64 = String(reader.result).split(',')[1];
    msg.textContent = 'Uploading ' + file.name + '…';
    fetch(apiUrl('files/upload'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, content_base64: base64 })
    }).then(function (r) { return r.json(); }).then(function (data) {
      msg.textContent = data.message || data.error || 'Uploaded';
      loadFiles();
    }).catch(function () { msg.textContent = 'Upload failed'; });
  };
  reader.readAsDataURL(file);
}

var editingName = null;
function editFile(name) {
  fetch(apiUrl('files/content') + '?name=' + encodeURIComponent(name)).then(function (r) { return r.json(); }).then(function (data) {
    if (data.error) { alert(data.error); return; }
    editingName = name;
    document.getElementById('editor-name').textContent = name;
    document.getElementById('editor-text').value = data.content;
    document.getElementById('editor').classList.remove('hidden');
  });
}
function saveFile() {
  if (!editingName) return;
  fetch(apiUrl('files/save'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: editingName, content: document.getElementById('editor-text').value })
  }).then(function (r) { return r.json(); }).then(function (data) {
    alert(data.message || data.error || 'Saved');
    loadFiles();
  });
}
function closeEditor() { document.getElementById('editor').classList.add('hidden'); editingName = null; }
function deleteFile(name) {
  if (!confirm('Delete ' + name + '?')) return;
  fetch(apiUrl('files/delete'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name })
  }).then(function (r) { return r.json(); }).then(function () { loadFiles(); });
}
</script>`;

  return layout({ panelName, user, title: server.name, body, announcement });
}

function flashHtml(message, error) {
  return `${message ? `<div class="flash success">✓ <span>${esc(message)}</span></div>` : ''}${error ? `<div class="flash error">✗ <span>${esc(error)}</span></div>` : ''}`;
}

function sectionTiles(user) {
  const tiles = [
    ['/bots', '🤖', 'Bot Control', 'Run / Stop / Logs / Upload'],
    ['/account', '👤', 'My Account', 'Profile and expiry'],
  ];
  if (user.is_admin) {
    tiles.push(
      ['/admin/users', '👥', 'User Control', '20 features · create / ban / extend'],
      ['/admin/pins', '🔑', 'Pin Control', 'Create PIN · expiry · user & bot limit'],
      ['/admin/bots', '🛠', 'All Bots Control', 'Bots of every user in one place'],
      ['/admin/system', '🖥', 'System Info', 'Node · uptime · memory'],
      ['/admin/settings', '⚙', 'Panel Settings', 'Name · validity · announcement'],
    );
  }
  return `<div class="section-label">📂 Sections</div><div class="tile-grid">${tiles.map(([href, icon, title, sub]) => `
    <a class="tile" href="${href}"><span class="tile-icon">${icon}</span><span class="tile-main"><strong>${title}</strong><small>${sub}</small></span><span class="tile-arrow">→</span></a>`).join('')}
  </div>`;
}

function adminStatsHtml(servers, users) {
  const running = servers.filter((x) => x.status === 'running').length;
  const banned = users.filter((u) => u.status === 'banned').length;
  const nodeBots = servers.filter((x) => x.egg !== 'python').length;
  const pyBots = servers.length - nodeBots;
  const soon = users.filter((u) => u.expires_at && (new Date(u.expires_at) - Date.now()) < 3 * 864e5 && (new Date(u.expires_at) - Date.now()) > 0).length;
  return `<div class="stats-bar stats-8">
    ${statLink('/admin/bots', servers.length, '🤖 Total Bots', 'stat-cyan')}
    ${statLink('/admin/bots?status=running', running, '🟢 Running', 'stat-green')}
    ${statLink('/admin/bots?status=offline', servers.length - running, '⚪ Stopped')}
    ${statLink('/admin/users', users.length, '👥 Users', 'stat-cyan')}
    ${statLink('/admin/users?status=banned', banned, '🚫 Banned', 'stat-red')}
    ${statLink('/admin/bots?q=nodejs', nodeBots, '🟢 Node Bots')}
    ${statLink('/admin/bots?q=python', pyBots, '🐍 Python Bots')}
    ${statLink('/admin/users', soon, '⏳ Expiring &lt;3d')}
  </div>`;
}

function adminHero(user, title, sub) {
  return `<div class="hero"><div><h1>${title}</h1><p>${sub}</p></div>
    <div class="hero-actions"><a class="btn btn-ghost" href="/admin">📊 Admin Dashboard</a><a class="btn btn-ghost" href="/">🏠 Dashboard</a></div></div>`;
}

const POWER_SCRIPT = `<script>
document.querySelectorAll('[data-power]').forEach(function(btn){btn.addEventListener('click',function(){btn.disabled=true;btn.textContent='Working…';
fetch('/api/client/server/'+btn.getAttribute('data-id')+'/power',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:btn.getAttribute('data-power')})})
.then(function(r){return r.json()}).then(function(d){if(d.error){alert(d.error);btn.disabled=false;return;}setTimeout(function(){location.reload()},600)}).catch(function(){location.reload()});});});
document.querySelectorAll('.copy-id').forEach(function(b){b.addEventListener('click',function(){navigator.clipboard&&navigator.clipboard.writeText(b.dataset.copy);b.textContent=b.dataset.copy+' ✓';});});
</script>`;

function adminDashboardPage({ panelName, user, servers, users, message, error, announcement }) {
  const body = `
  <div class="hero">
    <div><h1>🛠 Admin Dashboard</h1><p>Welcome back, <strong>${esc(user.username)}</strong> 👑 — everything has its own page in the menu.</p></div>
    
  </div>
  ${flashHtml(message, error)}
  ${adminStatsHtml(servers, users)}
  <div class="quick-actions" aria-label="Admin quick shortcuts">
    <a class="quick-action" href="/admin/users">👥 User Control <span>→</span></a>
    <a class="quick-action" href="/admin/pins">🔑 Pin Control <span>→</span></a>
    <a class="quick-action" href="/admin/bots">🤖 All Bots <span>→</span></a>
    <a class="quick-action" href="/admin/bots/create">➕ Create Bot <span>→</span></a>
    <a class="quick-action" href="/admin/users/create">👤 Create User <span>→</span></a>
    <a class="quick-action" href="/admin/system">🖥 System Info <span>→</span></a>
    <a class="quick-action" href="/admin/settings">⚙ Panel Settings <span>→</span></a>
  </div>`;
  return layout({ panelName, user, title: 'Admin Dashboard', body, announcement });
}

function adminBotsPage({ panelName, user, servers, users, message, error, announcement, ownerFilter, statusFilter = 'all', searchFilter = '' }) {
  const initialFilter = ['running', 'offline'].includes(statusFilter) ? statusFilter : 'all';
  const ownerOptions = users.map((u) => `<option value="${u.id}" ${u.id === user.id ? 'selected' : ''}>${esc(u.username)}${u.is_admin ? ' (admin)' : ''}</option>`).join('');
  const botRows = servers.length ? servers.map((s) => `
    <div class="card bot-card searchable" data-status="${esc(s.status)}" data-search="${esc((s.name + ' ' + s.identifier + ' ' + s.egg + ' ' + (s.owner_name || '')).toLowerCase())}">
      <div class="bot-card-head"><div class="stack-sm"><div class="bot-name"><a class="card-title-link" href="/server/${esc(s.identifier)}">${esc(s.name)}</a></div><div><button type="button" class="uid-chip copy-id" data-copy="${esc(s.identifier)}">${esc(s.identifier)} ⧉</button></div></div><a class="pill-link" href="/server/${esc(s.identifier)}/power">${statusPill(s)}</a></div>
      <div class="bot-badges">${eggBadge(s)}<a class="pill-link" href="/admin/bots?owner=${encodeURIComponent(String(s.owner_name || '').toLowerCase())}"><span class="badge badge-egg">👤 ${esc(s.owner_name || '?')}</span></a><span class="badge badge-egg">📅 ${esc(String(s.created_at || '').slice(0, 10))}</span></div>
      <div class="bot-card-actions">
        <a class="btn btn-primary" href="/server/${esc(s.identifier)}">Open →</a>
      </div>
    </div>`).join('') : '<div class="card"><div class="empty-state"><span class="icon">🤖</span><h3>No bots yet</h3></div></div>';
  const body = `
  ${adminHero(user, '🤖 All Bots Control', 'Bots of all users — open a bot, every feature has its own page.')}
  ${flashHtml(message, error)}
  <div class="section-label" id="bots">🤖 All Bots</div>
  <div class="toolbar card"><input type="search" class="search-box" id="botSearch" placeholder="🔍 Search bot / owner / ID…" value="${esc(searchFilter || ownerFilter || '')}">
    <div class="chip-row"><button class="chip${initialFilter === 'all' ? ' active' : ''}" data-bfilter="all">All</button><button class="chip${initialFilter === 'running' ? ' active' : ''}" data-bfilter="running">🟢 Running</button><button class="chip${initialFilter === 'offline' ? ' active' : ''}" data-bfilter="offline">⚪ Offline</button></div><a class="btn btn-primary btn-sm" href="/admin/bots/create">➕ Create Bot</a><a class="btn btn-ghost btn-sm" href="/admin/bulk">⚡ Bulk</a></div>
  <div class="bot-grid" id="adminBotGrid">${botRows}</div>
  <p class="muted text-sm" id="noResult" style="display:none;margin-top:12px">No bots match your search.</p>
<script>
(function(){var q=document.getElementById('botSearch'),filter='${initialFilter}';
function apply(){var v=(q?q.value:'').toLowerCase(),shown=0;document.querySelectorAll('#adminBotGrid .searchable').forEach(function(c){var ok=c.dataset.search.indexOf(v)>-1&&(filter==='all'||c.dataset.status===filter);c.style.display=ok?'':'none';if(ok)shown++;});var n=document.getElementById('noResult');if(n)n.style.display=shown?'none':'block';}
if(q)q.addEventListener('input',apply);
document.querySelectorAll('[data-bfilter]').forEach(function(ch){ch.addEventListener('click',function(){document.querySelectorAll('[data-bfilter]').forEach(function(x){x.classList.remove('active')});ch.classList.add('active');filter=ch.dataset.bfilter;apply();});});
apply();})();
</script>
${POWER_SCRIPT}`;
  return layout({ panelName, user, title: 'All Bots Control', body, announcement });
}

function adminUsersPage({ panelName, user, users, message, error, announcement, statusFilter = 'all' }) {
  const initialFilter = ['active', 'banned'].includes(statusFilter) ? statusFilter : 'all';
  // Admin/owner is never shown in the All Users list (normal users only).
  const visibleUsers = (users || []).filter((u) => !u.is_admin);
  const userRows = visibleUsers.length ? visibleUsers.map((u) => {
    const exp = u.expires_at ? String(u.expires_at).slice(0, 10) : 'Never';
    const daysLeft = u.expires_at ? Math.ceil((new Date(u.expires_at) - Date.now()) / 864e5) : null;
    return `
    <div class="card user-card searchable-user" data-status="${esc(u.status || 'active')}" data-search="${esc((u.username + ' ' + contactLabel(u) + ' ' + (u.status || '')).toLowerCase())}">
      <div class="user-head">
        <a class="drawer-avatar sm avatar-link" href="/admin/users/${u.id}" aria-label="Open ${esc(u.username)}">${esc(String(u.username).slice(0, 1).toUpperCase())}</a>
        <div class="user-main"><strong><a class="card-title-link" href="/admin/users/${u.id}">${esc(u.username)}</a></strong> ${u.is_admin ? '<span class="badge badge-egg">👑 ADMIN</span>' : ''}${pinBadge(u)}
        <span class="badge ${u.status === 'banned' ? 'badge-offline' : 'badge-running'}">${esc(u.status || 'active')}</span>
        <div class="muted text-sm">${esc(contactLabel(u))} · <a class="inline-link" href="/admin/bots?owner=${encodeURIComponent(u.username.toLowerCase())}">🤖 ${u.bot_count} bot (${u.running_count || 0} running)${u.bot_limit !== null && u.bot_limit !== undefined ? ' · limit ' + u.bot_limit : ''}</a> · 📅 Joined ${esc(String(u.created_at || '').slice(0, 10))} · ⏳ Expires ${exp}${daysLeft !== null ? ' (' + daysLeft + 'd left)' : ''}</div></div>
      </div>
      <div class="user-actions">
        <a class="btn btn-primary btn-sm" href="/admin/users/${u.id}">Open →</a>
      </div>
    </div>`;
  }).join('') : '<div class="card"><div class="empty-state"><span class="icon">👥</span><h3>No users yet</h3></div></div>';
  const body = `
  ${adminHero(user, '👥 User Control', 'Open any user — every feature has its own page.')}
  ${flashHtml(message, error)}
  <div class="section-label" id="users">👥 All Users</div>
  <div class="toolbar card"><input type="search" class="search-box" id="userSearch" placeholder="🔍 Search user / email…">
    <div class="chip-row"><button class="chip${initialFilter === 'all' ? ' active' : ''}" data-ufilter="all">All</button><button class="chip${initialFilter === 'active' ? ' active' : ''}" data-ufilter="active">✅ Active</button><button class="chip${initialFilter === 'banned' ? ' active' : ''}" data-ufilter="banned">🚫 Banned</button></div>
    <a class="btn btn-primary btn-sm" href="/admin/users/create">👤 Create User</a></div>
  <div class="user-list">${userRows}</div>
<script>
(function(){var q=document.getElementById('userSearch'),filter='${initialFilter}';
function apply(){var v=(q?q.value:'').toLowerCase();document.querySelectorAll('.searchable-user').forEach(function(c){var ok=c.dataset.search.indexOf(v)>-1&&(filter==='all'||c.dataset.status===filter);c.style.display=ok?'':'none';});}
if(q)q.addEventListener('input',apply);
document.querySelectorAll('[data-ufilter]').forEach(function(ch){ch.addEventListener('click',function(){document.querySelectorAll('[data-ufilter]').forEach(function(x){x.classList.remove('active')});ch.classList.add('active');filter=ch.dataset.ufilter;apply();});});apply();})();
</script>`;
  return layout({ panelName, user, title: 'User Control', body, announcement });
}

function adminSystemPage({ panelName, user, servers, users, system, message, error, announcement }) {
  const body = `
  ${adminHero(user, '🖥 System Info', 'Panel server status — only in this section.')}
  ${flashHtml(message, error)}
  ${adminStatsHtml(servers, users)}
  <div class="section-label" id="system">🖥 Server</div>
  <div class="card bot-card-info">
    <div class="bot-info-item"><span class="bot-info-label">Node Version</span><span class="bot-info-value">${esc(system?.node || '-')}</span></div>
    <div class="bot-info-item"><span class="bot-info-label">Panel Uptime</span><span class="bot-info-value">${esc(system?.uptime || '-')}</span></div>
    <div class="bot-info-item"><span class="bot-info-label">Memory Used</span><span class="bot-info-value">${esc(system?.memory || '-')}</span></div>
    <div class="bot-info-item"><span class="bot-info-label">Platform</span><span class="bot-info-value">${esc(system?.platform || '-')}</span></div>
  </div>
`;
  return layout({ panelName, user, title: 'System Info', body, announcement });
}

function adminSettingsPage({ panelName, user, settings, message, error, announcement }) {
  const body = `
  ${adminHero(user, '⚙ Panel Settings', 'Panel settings — only in this section.')}
  ${flashHtml(message, error)}
  <div class="section-label" id="settings">⚙ Settings</div>
  <div class="card"><form method="POST" action="/admin/settings" class="form-grid">
    <div><span class="form-label">Panel name</span><input type="text" name="panel_name" value="${esc(settings.panel_name || 'ZVXAY Panel')}" required maxlength="60"></div>
    <div><span class="form-label">User validity (days)</span><input type="number" name="validity_days" value="${esc(settings.validity_days || 7)}" min="1" max="3650" required></div>
    <div><span class="form-label">Max bots per user</span><input type="number" name="max_bots" value="${esc(settings.max_bots || 2)}" min="1" max="100" required></div>
    <div><span class="form-label">📢 Announcement (shown to everyone, empty = off)</span><input type="text" name="announcement" value="${esc(settings.announcement || '')}" maxlength="200" placeholder="e.g. Maintenance tonight"></div>
    <button class="btn btn-primary" type="submit">💾 Save Settings</button>
  </form></div>`;
  return layout({ panelName, user, title: 'Panel Settings', body, announcement });
}


function accountPage({ panelName, user, servers, message, error, announcement }) {
  const running=servers.filter((s)=>s.status==='running').length;
  const body=`
  <div class="hero"><div><h1>👤 My Account</h1><p><strong>${esc(user.username)}</strong> · ${user.is_admin?'👑 Owner / Admin':'👤 User'} · ${esc(contactLabel(user))}</p></div>
  </div>
  ${message?`<div class="flash success">✓ <span>${esc(message)}</span></div>`:''}
  ${error?`<div class="flash error">✗ <span>${esc(error)}</span></div>`:''}
  <div class="stats-bar">
    ${statLink('/bots', servers.length, '🤖 My Bots', 'stat-cyan')}
    ${statLink('/bots?status=running', running, '🟢 Running', 'stat-green')}
    ${statLink('/bots?status=offline', servers.length - running, '⚪ Stopped')}
    ${statLink('/account', esc(user.expires_at?String(user.expires_at).slice(0,10):'Never'), '⏳ Expires', '', 'font-size:16px;padding-top:6px')}
  </div>
  <div class="quick-actions" aria-label="Account quick shortcuts">
    <a class="quick-action" href="/bots">🤖 Bot Control <span>→</span></a>
    <a class="quick-action" href="/bots/create">➕ Create Bot <span>→</span></a>
    <a class="quick-action" href="/">🏠 Dashboard <span>→</span></a>
    ${user.is_admin ? '<a class="quick-action" href="/admin">🛠 Admin Panel <span>→</span></a>' : ''}
  </div>
`;
  return layout({ panelName, user, title:'My Account', body, announcement });
}

function simplePage({ panelName, user, title, heading, sub, inner, message, error, announcement, back }) {
  const body = `
  <div class="hero"><div><h1>${heading}</h1><p>${sub}</p></div>
  ${back ? `<div class="hero-actions"><a class="btn btn-ghost" href="${back[0]}">← ${back[1]}</a></div>` : ''}</div>
  ${flashHtml(message, error)}
  ${inner}`;
  return layout({ panelName, user, title, body, announcement });
}

function createBotPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Create Bot', heading: '➕ Create Bot', sub: 'Create a new bot — Python is the default.', message, error, announcement, back: ['/bots', 'My Bots'],
    inner: `<div class="card"><form method="POST" action="/bots" class="form-grid">
    <div><span class="form-label">Bot name</span><input type="text" name="name" placeholder="my-bot" required maxlength="60"></div>
    <div><span class="form-label">Type</span><select name="egg"><option value="python" selected>🐍 Python</option><option value="nodejs">🟢 Node.js</option></select></div>
    <button class="btn btn-success" type="submit">➕ Create Bot</button>
    <p class="muted text-sm">After creation, the bot's Files page will open — upload your files there.</p>
  </form></div>` });
}

function bulkPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Bulk Actions', heading: '⚡ Bulk Actions', sub: 'Control all your bots at once.', message, error, announcement, back: ['/bots', 'My Bots'],
    inner: `<div class="card"><form method="POST" action="/bots/bulk" class="form-grid">
    <button class="btn btn-success" name="action" value="start">▶ Start All Mine</button>
    <button class="btn btn-danger" name="action" value="stop">⬛ Stop All Mine</button>
    <button class="btn btn-warn" name="action" value="restart">↻ Restart All Mine</button>
  </form></div>` });
}

function adminCreateBotPage({ panelName, user, users, message, error, announcement }) {
  const ownerOptions = users.map((u) => `<option value="${u.id}" ${u.id === user.id ? 'selected' : ''}>${esc(u.username)}${u.is_admin ? ' (admin)' : ''}</option>`).join('');
  return simplePage({ panelName, user, title: 'Create Bot', heading: '➕ Create Bot', sub: 'Create a bot for any user — Python is the default.', message, error, announcement, back: ['/admin/bots', 'All Bots'],
    inner: `<div class="card"><form method="POST" action="/admin/bots" class="form-grid">
    <div><span class="form-label">Bot name</span><input type="text" name="name" placeholder="my-bot" required maxlength="60"></div>
    <div><span class="form-label">Owner</span><select name="owner_id">${ownerOptions}</select></div>
    <div><span class="form-label">Type</span><select name="egg"><option value="python" selected>🐍 Python</option><option value="nodejs">🟢 Node.js</option></select></div>
    <button class="btn btn-success" type="submit">➕ Create Bot</button>
  </form></div>` });
}

function adminBulkPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Bulk Actions', heading: '⚡ Bulk Actions', sub: 'Control all bots at once.', message, error, announcement, back: ['/admin/bots', 'All Bots'],
    inner: `<div class="card"><form method="POST" action="/admin/bulk" class="form-grid">
    <button class="btn btn-success" name="action" value="start">▶ Start All</button>
    <button class="btn btn-danger" name="action" value="stop">⬛ Stop All</button>
    <button class="btn btn-warn" name="action" value="restart">↻ Restart All</button>
  </form></div>` });
}

function adminExportPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Export CSV', heading: '⬇ Export CSV', sub: 'Download the users and bots list.', message, error, announcement, back: ['/admin', 'Admin Dashboard'],
    inner: `<div class="card"><p class="muted text-sm" style="margin-bottom:14px">You will get all users and bots as a CSV file.</p>
    <a class="btn btn-primary" href="/admin/export.csv">⬇ Download CSV</a></div>` });
}

function adminCreateUserPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Create User', heading: '👤 Create User', sub: 'Create a user by Gmail — they sign in with that Gmail.', message, error, announcement, back: ['/admin/users', 'All Users'],
    inner: `<div class="card"><form method="POST" action="/admin/users" class="form-grid">
      <div><span class="form-label">Gmail</span><input type="email" name="email" placeholder="user@gmail.com" required></div>
      <button class="btn btn-primary" type="submit">👤 Create User</button></form></div>` });
}

function adminUserPage({ panelName, user, target, message, error, announcement }) {
  const u = target;
  const exp = u.expires_at ? String(u.expires_at).slice(0, 10) : 'Never';
  const daysLeft = u.expires_at ? Math.ceil((new Date(u.expires_at) - Date.now()) / 864e5) : null;
  const tile = (href, icon, title, sub) => `<a class="tile" href="${href}"><span class="tile-icon">${icon}</span><span class="tile-main"><strong>${title}</strong><small>${sub}</small></span><span class="tile-arrow">→</span></a>`;
  const inner = `
  <div class="card"><div class="user-head">
    <div class="drawer-avatar sm">${esc(String(u.username).slice(0, 1).toUpperCase())}</div>
    <div class="user-main"><strong>${esc(u.username)}</strong> ${u.is_admin ? '<span class="badge badge-egg">👑 ADMIN</span>' : ''}${pinBadge(u)}
    <span class="badge ${u.status === 'banned' ? 'badge-offline' : 'badge-running'}">${esc(u.status || 'active')}</span>
    <div class="muted text-sm">${esc(contactLabel(u))} · <a class="inline-link" href="/admin/bots?owner=${encodeURIComponent(u.username.toLowerCase())}">🤖 ${u.bot_count} bot (${u.running_count || 0} running)${u.bot_limit !== null && u.bot_limit !== undefined ? ' · limit ' + u.bot_limit : ''}</a> · 📅 Joined ${esc(String(u.created_at || '').slice(0, 10))} · ⏳ Expires ${exp}${daysLeft !== null ? ' (' + daysLeft + 'd left)' : ''}</div></div>
  </div></div>
  <div class="tile-grid">
    ${tile(`/admin/bots?owner=${encodeURIComponent(u.username.toLowerCase())}`, '🤖', 'View Bots', 'Bots of this user')}
    ${u.is_admin ? '' : `
    ${tile(`/admin/users/${u.id}/ban`, '🚫', u.status === 'banned' ? 'Unban User' : 'Ban User', 'Block / restore access')}
    ${tile(`/admin/users/${u.id}/extend`, '⏳', 'Extend Validity', 'Din badhao')}
    ${tile(`/admin/users/${u.id}/edit`, '✉', 'Edit Email', 'Change email')}
    ${tile(`/admin/users/${u.id}/force-logout`, '🚪', 'Force Logout', 'End the session')}
    ${tile(`/admin/users/${u.id}/bots-power`, '▶', 'User Bots Power', 'Start / Stop / Restart')}
    ${tile(`/admin/users/${u.id}/bots-delete`, '🗑', 'Delete User Bots', 'Delete all bots')}
    ${tile(`/admin/users/${u.id}/delete`, '❌', 'Delete User', 'Delete account permanently')}`}
  </div>
  ${u.is_admin ? '<div class="card"><p class="muted text-sm">👑 Owner protected — admins cannot be banned or deleted.</p></div>' : ''}`;
  return simplePage({ panelName, user, title: u.username, heading: `👤 ${esc(u.username)}`, sub: 'Every feature has its own page — choose below.', message, error, announcement, back: ['/admin/users', 'All Users'], inner });
}

function adminUserActionPage({ panelName, user, target, action, message, error, announcement }) {
  const u = target;
  const pages = {
    'ban': [`${u.status === 'banned' ? '✅ Unban' : '🚫 Ban'} ${esc(u.username)}`, 'Banning will stop the bots of the user.',
      `<form method="POST" action="/admin/users/${u.id}/ban" class="form-grid"><button class="btn ${u.status === 'banned' ? 'btn-success' : 'btn-danger'}">${u.status === 'banned' ? '✅ Unban User' : '🚫 Ban User'}</button></form>`],
    'extend': [`⏳ Extend Validity — ${esc(u.username)}`, 'How many more days?',
      `<form method="POST" action="/admin/users/${u.id}/extend" class="form-grid"><div><span class="form-label">Days</span><input type="number" name="days" value="10" min="1" max="3650"></div><button class="btn btn-success">⏳ Extend</button></form>`],
    'edit': [`✉ Edit Email — ${esc(u.username)}`, 'Change the email of the user.',
      `<form method="POST" action="/admin/users/${u.id}/edit" class="form-grid"><div><span class="form-label">Email</span><input type="email" name="email" value="${esc(u.email || '')}" required></div><button class="btn btn-primary">✉ Save Email</button></form>`],
    'force-logout': [`🚪 Force Logout — ${esc(u.username)}`, 'The session of the user will end immediately.',
      `<form method="POST" action="/admin/users/${u.id}/force-logout" class="form-grid"><button class="btn btn-warn">🚪 Force Logout</button></form>`],
    'bots-power': [`▶ User Bots Power — ${esc(u.username)}`, 'All of the bots of this user at once.',
      `<form method="POST" action="/admin/users/${u.id}/bots-power" class="form-grid"><button class="btn btn-success" name="action" value="start">▶ Start User Bots</button><button class="btn btn-danger" name="action" value="stop">⬛ Stop User Bots</button><button class="btn btn-warn" name="action" value="restart">↻ Restart User Bots</button></form>`],
    'bots-delete': [`🗑 Delete User Bots — ${esc(u.username)}`, 'All of the bots of this user and files will be deleted.',
      `<form method="POST" action="/admin/users/${u.id}/bots-delete" class="form-grid" onsubmit="return confirm('Delete ALL bots of this user?')"><button class="btn btn-danger">🗑 Delete All Bots</button></form>`],
    'delete': [`❌ Delete User — ${esc(u.username)}`, 'The user and all their bots will be deleted permanently.',
      `<form method="POST" action="/admin/users/${u.id}/delete" class="form-grid" onsubmit="return confirm('Delete this user and all their bots?')"><button class="btn btn-danger">❌ Delete User</button></form>`],
  };
  const [heading, sub, form] = pages[action] || pages.ban;
  return simplePage({ panelName, user, title: heading.replace(/<[^>]+>/g, ''), heading, sub, message, error, announcement,
    back: [`/admin/users/${u.id}`, u.username], inner: `<div class="card">${form}</div>` });
}

/* ------------------------------ Pin Control ------------------------------ */
// Separate admin section: every PIN feature lives here and nowhere else.
function pinStatus(pin) {
  const used = (pin.used_user_ids || []).length;
  if (pin.status === 'disabled') return ['🚫 Disabled', 'badge-offline'];
  if (used >= pin.max_users) return ['👥 Full', 'badge-offline'];
  return ['✅ Active', 'badge-running'];
}

function adminPinsPage({ panelName, user, pins, message, error, announcement }) {
  const rows = (pins || []).length ? pins.map((pin) => {
    const [statusLabel, statusClass] = pinStatus(pin);
    const used = (pin.used_user_ids || []).length;
    return `
    <div class="card user-card">
      <div class="user-head">
        <div class="drawer-avatar sm">🔑</div>
        <div class="user-main"><strong><a class="card-title-link mono" href="/admin/pins/${pin.id}">${esc(pin.pin)}</a></strong>
        <span class="badge ${statusClass}">${statusLabel}</span>
        <div class="muted text-sm">⏳ Account expiry ${pin.expiry_days} day${pin.expiry_days === 1 ? '' : 's'} · 👥 Users ${used}/${pin.max_users} · 🤖 Bot limit ${pin.bot_limit} · 📅 Created ${esc(String(pin.created_at || '').slice(0, 10))}</div></div>
      </div>
      <div class="user-actions">
        <button type="button" class="btn btn-ghost btn-sm copy-pin" data-copy="${esc(pin.pin)}">⧉ Copy PIN</button>
        <a class="btn btn-primary btn-sm" href="/admin/pins/${pin.id}">Open →</a>
      </div>
    </div>`;
  }).join('') : '<div class="card"><div class="empty-state"><span class="icon">🔑</span><h3>No PINs yet</h3><p>Create a PIN and share it — users log in with it from the login page.</p></div></div>';
  const body = `
  ${adminHero(user, '🔑 Pin Control', 'Login PINs — expiry, user limit and bot limit are set per PIN.')}
  ${flashHtml(message, error)}
  <div class="section-label" id="pins">🔑 All PINs</div>
  <div class="toolbar card"><span class="muted text-sm" style="flex:1">A PIN creates one account per user. The account expires after the PIN expiry days.</span>
    <a class="btn btn-primary btn-sm" href="/admin/pins/create">➕ Create PIN</a></div>
  <div class="user-list">${rows}</div>
<script>
document.querySelectorAll('.copy-pin').forEach(function(b){b.addEventListener('click',function(){if(navigator.clipboard)navigator.clipboard.writeText(b.dataset.copy);b.textContent='✓ Copied';setTimeout(function(){b.textContent='⧉ Copy PIN';},1500);});});
</script>`;
  return layout({ panelName, user, title: 'Pin Control', body, announcement });
}

function pinFormFields(pin) {
  const v = pin || { pin: '', expiry_days: 7, max_users: 10, bot_limit: 2 };
  return `
    <div><span class="form-label">PIN (anything you want)</span><input type="text" name="pin" value="${esc(v.pin)}" placeholder="e.g. ZVXAY123" required minlength="4" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <div><span class="form-label">Expiry (days) — account made from this PIN expires after</span><input type="number" name="expiry_days" value="${esc(v.expiry_days)}" min="1" max="3650" required></div>
    <div><span class="form-label">Max users — how many users can use this PIN</span><input type="number" name="max_users" value="${esc(v.max_users)}" min="1" max="10000" required></div>
    <div><span class="form-label">Bot limit — bots each PIN user can create &amp; run</span><input type="number" name="bot_limit" value="${esc(v.bot_limit)}" min="0" max="100" required></div>`;
}

function adminCreatePinPage({ panelName, user, message, error, announcement }) {
  return simplePage({ panelName, user, title: 'Create PIN', heading: '➕ Create PIN', sub: 'Set the PIN, its expiry, how many users can use it, and the bot limit.', message, error, announcement, back: ['/admin/pins', 'Pin Control'],
    inner: `<div class="card"><form method="POST" action="/admin/pins" class="form-grid">
      ${pinFormFields(null)}
      <button class="btn btn-primary" type="submit">🔑 Create PIN</button>
      <p class="muted text-sm">After creating, share the PIN. Users enter it in “Login with PIN” on the login page.</p>
    </form></div>` });
}

function adminPinPage({ panelName, user, pin, pinUsers, message, error, announcement }) {
  const [statusLabel, statusClass] = pinStatus(pin);
  const used = (pin.used_user_ids || []).length;
  const tile = (href, icon, title, sub) => `<a class="tile" href="${href}"><span class="tile-icon">${icon}</span><span class="tile-main"><strong>${title}</strong><small>${sub}</small></span><span class="tile-arrow">→</span></a>`;
  const userRows = (pinUsers || []).length ? pinUsers.map((u) => `
    <div class="card user-card"><div class="user-head">
      <a class="drawer-avatar sm avatar-link" href="/admin/users/${u.id}" aria-label="Open ${esc(u.username)}">${esc(String(u.username).slice(0, 1).toUpperCase())}</a>
      <div class="user-main"><strong><a class="card-title-link" href="/admin/users/${u.id}">${esc(u.username)}</a></strong>${pinBadge(u)}
      <span class="badge ${u.status === 'banned' || u.status === 'expired' ? 'badge-offline' : 'badge-running'}">${esc(u.status || 'active')}</span>
      <div class="muted text-sm">🤖 ${u.bot_count} bot (${u.running_count || 0} running) · ⏳ Expires ${u.expires_at ? esc(String(u.expires_at).slice(0, 10)) : 'Never'}</div></div>
    </div></div>`).join('')
    : '<div class="card"><div class="empty-state"><span class="icon">👥</span><h3>No users yet</h3><p>Nobody has logged in with this PIN yet.</p></div></div>';
  const inner = `
  <div class="card"><div class="user-head">
    <div class="drawer-avatar sm">🔑</div>
    <div class="user-main"><strong class="mono">${esc(pin.pin)}</strong>
    <span class="badge ${statusClass}">${statusLabel}</span>
    <div class="muted text-sm">⏳ Account expiry ${pin.expiry_days} day${pin.expiry_days === 1 ? '' : 's'} · 👥 Users ${used}/${pin.max_users} · 🤖 Bot limit ${pin.bot_limit} · 📅 Created ${esc(String(pin.created_at || '').slice(0, 10))}</div></div>
  </div>
  <div class="user-actions"><button type="button" class="btn btn-ghost btn-sm copy-pin" data-copy="${esc(pin.pin)}">⧉ Copy PIN</button></div></div>
  <div class="tile-grid">
    ${tile(`/admin/pins/${pin.id}/edit`, '✏️', 'Edit PIN', 'PIN · expiry · user & bot limit')}
    ${tile(`/admin/pins/${pin.id}/toggle`, pin.status === 'disabled' ? '✅' : '🚫', pin.status === 'disabled' ? 'Enable PIN' : 'Disable PIN', pin.status === 'disabled' ? 'Allow PIN login again' : 'Stop PIN login')}
    ${tile(`/admin/pins/${pin.id}/delete`, '❌', 'Delete PIN', 'Existing users keep their account')}
  </div>
  <div class="section-label">👥 Users of this PIN (${used}/${pin.max_users})</div>
  <div class="user-list">${userRows}</div>
<script>
document.querySelectorAll('.copy-pin').forEach(function(b){b.addEventListener('click',function(){if(navigator.clipboard)navigator.clipboard.writeText(b.dataset.copy);b.textContent='✓ Copied';setTimeout(function(){b.textContent='⧉ Copy PIN';},1500);});});
</script>`;
  return simplePage({ panelName, user, title: 'PIN', heading: '🔑 PIN', sub: 'Every PIN feature has its own page — choose below.', message, error, announcement, back: ['/admin/pins', 'Pin Control'], inner });
}

function adminPinActionPage({ panelName, user, pin, action, message, error, announcement }) {
  const pages = {
    'edit': [`✏️ Edit PIN`, 'Expiry change applies to new logins. Bot limit change applies to this PIN’s users too.',
      `<form method="POST" action="/admin/pins/${pin.id}/edit" class="form-grid">${pinFormFields(pin)}<button class="btn btn-primary">💾 Save PIN</button></form>`],
    'toggle': [pin.status === 'disabled' ? '✅ Enable PIN' : '🚫 Disable PIN',
      pin.status === 'disabled' ? 'Users will be able to log in with this PIN again.' : 'PIN login will stop. Existing PIN users keep their account until expiry.',
      `<form method="POST" action="/admin/pins/${pin.id}/toggle" class="form-grid"><button class="btn ${pin.status === 'disabled' ? 'btn-success' : 'btn-danger'}">${pin.status === 'disabled' ? '✅ Enable PIN' : '🚫 Disable PIN'}</button></form>`],
    'delete': ['❌ Delete PIN', 'New logins with this PIN will stop. Existing PIN users keep their account, expiry and bot limit.',
      `<form method="POST" action="/admin/pins/${pin.id}/delete" class="form-grid" onsubmit="return confirm('Delete this PIN?')"><button class="btn btn-danger">❌ Delete PIN</button></form>`],
  };
  const [heading, sub, form] = pages[action] || pages.edit;
  return simplePage({ panelName, user, title: heading.replace(/<[^>]+>/g, ''), heading, sub, message, error, announcement,
    back: [`/admin/pins/${pin.id}`, 'PIN'], inner: `<div class="card">${form}</div>` });
}

function messagePage({ panelName, user, title, heading, text }) {
  const body = `<div class="page-head"><div><h1 class="page-title">${esc(heading)}</h1></div></div>
  <div class="card"><p>${esc(text)}</p><p style="margin-top:12px"><a class="btn btn-ghost btn-sm" href="/">← Back to servers</a></p></div>`;
  return layout({ panelName, user, title, body });
}

module.exports = { esc, formatCountdown, layout, loginPage, dashboardPage, botsPage, serverPage, adminDashboardPage, adminBotsPage, adminUsersPage, adminSystemPage, adminSettingsPage, accountPage, messagePage, createBotPage, bulkPage, adminCreateBotPage, adminBulkPage, adminExportPage, adminCreateUserPage, adminUserPage, adminUserActionPage, adminPinsPage, adminCreatePinPage, adminPinPage, adminPinActionPage };
