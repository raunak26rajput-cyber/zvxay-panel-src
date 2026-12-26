'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const LOG_MAX_BYTES = 1024 * 1024; // ~1 MB cap for server.log
const TAIL_LINES = 400;
// Bundled pip (official pip zipapp). bot-hosting.net runs this panel as a
// plain Node.js deployment, NOT from our Dockerfile, and its host python3
// ships without pip/ensurepip/sudo/apt — so pip must travel with the panel.
// The panel itself runs vendor/pip.pyz to install requirements.txt on
// bot start. There is no user command console and no pip shim.
const PIP_PYZ = path.join(__dirname, '..', 'vendor', 'pip.pyz');
const SANDBOX_PY = path.join(__dirname, 'sandbox.py');
// Only these host env vars may reach user bots/console. Everything else
// (ADMIN_PASSWORD, APP_API_KEY, bot tokens, provider secrets) is panel-
// private: previously `{...process.env}` let any user run `env` in the
// console and read the admin password + API key. Never widen this list
// with secret-bearing names.
const SAFE_HOST_ENV = ['LANG','LC_ALL','LC_CTYPE','TZ','TERM','SSL_CERT_FILE','SSL_CERT_DIR','REQUESTS_CA_BUNDLE','NODE_EXTRA_CA_CERTS'];
const DANGEROUS_ENV_KEYS = new Set(['PATH','PYTHONPATH','HOME','TMPDIR','TEMP','TMP','PWD','OLDPWD','SHELL','USER','LOGNAME','LD_PRELOAD','LD_LIBRARY_PATH','LD_AUDIT','NODE_OPTIONS','BASH_ENV','ENV','IFS','CDPATH','GLOBIGNORE','SHELLOPTS','BASHOPTS','PS4','PIP_PREFIX','npm_config_prefix','NPM_CONFIG_PREFIX']);

/**
 * Hosting engine: runs user bots as plain child processes (no docker).
 * One runtime entry per server identifier, held in memory; the panel is
 * a single-instance app, so in-memory PID tracking is authoritative.
 * Processes are spawned detached so the whole process group can be
 * killed on stop (bots may spawn children of their own).
 */
class Engine {
  constructor(store) {
    this.store = store;
    this.running = new Map(); // identifier -> runtime
  }

  serverDir(server) {
    return this.store.serverDir(server.identifier);
  }

  /**
   * Environment for anything user-controlled (bot process, pip/npm prep): safe host vars + the bot's own startup
   * variables + panel-computed python env. Panel process.env is NEVER
   * inherited wholesale.
   */
  _safeEnv(server, dir, extra = {}) {
    const env = {};
    for (const k of SAFE_HOST_ENV) if (process.env[k]) env[k] = process.env[k];
    // CA bundle paths outside the sandbox allowlist (e.g. a provider
    // /run/... bundle) would make pip/npm TLS fail with Permission
    // denied inside Landlock. Fall back to the system bundle, which
    // the sandbox allows read-only.
    for (const k of ['SSL_CERT_FILE','REQUESTS_CA_BUNDLE','NODE_EXTRA_CA_CERTS']) {
      if (env[k] && !/^\/(etc\/ssl|usr)\//.test(env[k])) {
        if (fs.existsSync('/etc/ssl/certs/ca-certificates.crt')) env[k] = '/etc/ssl/certs/ca-certificates.crt';
        else delete env[k];
      }
    }
    if (env.SSL_CERT_DIR && !/^\/(etc\/ssl|usr)\//.test(env.SSL_CERT_DIR)) delete env.SSL_CERT_DIR;
    const tmp = path.join(dir, '.tmp');
    try {
      // A bot-planted symlink here must not redirect panel/bot temp
      // writes outside the bot folder.
      if (fs.lstatSync(tmp).isSymbolicLink()) fs.unlinkSync(tmp);
    } catch { /* not there yet */ }
    try { fs.mkdirSync(tmp, { recursive: true }); } catch { /* best effort */ }
    Object.assign(env, {
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: dir, TMPDIR: tmp, TEMP: tmp, TMP: tmp,
      USER: 'bot', LOGNAME: 'bot', SHELL: '/bin/bash',
      LANG: env.LANG || 'C.UTF-8',
      npm_config_cache: path.join(dir, '.npm'),
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
    });
    for (const [k, v] of Object.entries((server && server.environment) || {})) {
      if (!DANGEROUS_ENV_KEYS.has(k) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = String(v);
    }
    return { ...env, ...extra };
  }

  /**
   * Wrap a command in the Landlock sandbox (lib/sandbox.py): the child
   * can only touch its own bot folder + read/execute system runtime.
   * Panel db, other users' bots and other processes' /proc are denied
   * by the kernel. Returns [command, args] for spawn().
   */
  _sandboxed(dir, command, args) {
    const allow = ['--allow-file', PIP_PYZ];
    // Node binary may live outside /usr (provider image): allow the
    // binary file itself + npm's tree next to it, nothing else.
    try {
      const nodeBin = fs.realpathSync(process.execPath);
      if (!nodeBin.startsWith('/usr/')) {
        allow.push('--allow-file', nodeBin);
        // npm needs its whole lib tree readable, not just the cli file.
        const npmTree = path.join(path.dirname(path.dirname(nodeBin)), 'lib', 'node_modules', 'npm');
        if (fs.existsSync(npmTree)) allow.push('--allow-file', npmTree);
      }
    } catch { /* system node covered by /usr rule */ }
    return ['python3', [SANDBOX_PY, '--bot-dir', dir, ...allow, '--', command, ...args]];
  }

  _spawnSandboxed(server, dir, command, args, opts = {}) {
    const [cmd, argv] = this._sandboxed(dir, command, args);
    // Sandbox fails closed by default. Only an operator-set panel env
    // flag may relax it, and only that flag is forwarded (the bot env
    // itself is scrubbed by _safeEnv, which would otherwise drop it).
    const env = { ...(opts.env || {}) };
    if (process.env.PANEL_ALLOW_UNSANDBOXED === '1') env.PANEL_ALLOW_UNSANDBOXED = '1';
    else delete env.PANEL_ALLOW_UNSANDBOXED;
    return spawn(cmd, argv, { cwd: dir, detached: !!opts.detached, env });
  }

  /** Resolve a user-configured file name strictly inside the bot dir. */
  _insideBot(dir, name) {
    const rel = String(name || '').trim();
    if (!rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
    const resolved = path.resolve(dir, rel);
    if (resolved !== dir && !resolved.startsWith(dir + path.sep)) return null;
    try {
      const real = fs.realpathSync(resolved);
      const realDir = fs.realpathSync(dir);
      if (real !== realDir && !real.startsWith(realDir + path.sep)) return null;
      return real;
    } catch { return resolved; }
  }

  isRunning(identifier) {
    const rt = this.running.get(identifier);
    return !!(rt && rt.child && !rt.child.killed && rt.child.exitCode === null);
  }

  /* ---------------------------- logging ---------------------------- */
  _openRuntime(server) {
    const dir = this.serverDir(server);
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, 'server.log');
    // A bot could replace server.log with a symlink to ../../db.json;
    // the panel must never follow it (would leak db into console/logs).
    try { if (fs.lstatSync(logPath).isSymbolicLink()) fs.unlinkSync(logPath); } catch { /* fresh log */ }
    let size = 0;
    try { size = fs.statSync(logPath).size; } catch { /* fresh log */ }
    const rt = {
      child: null,
      starting: false,
      tail: [],
      size,
      stream: fs.createWriteStream(logPath, { flags: 'a' }),
    };
    this.running.set(server.identifier, rt);
    return rt;
  }

  _runtime(server) {
    return this.running.get(server.identifier) || this._openRuntime(server);
  }

  _append(server, rt, chunk) {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    // Simple rotation: once the log passes the cap, start it over.
    if (rt.size + text.length > LOG_MAX_BYTES) {
      try {
        const logPath = path.join(this.serverDir(server), 'server.log');
        try { if (fs.lstatSync(logPath).isSymbolicLink()) fs.unlinkSync(logPath); } catch { /* gone */ }
        rt.stream.end();
        fs.truncateSync(logPath, 0);
        rt.stream = fs.createWriteStream(logPath, { flags: 'a' });
        rt.size = 0;
        const marker = '\n[panel] ---- server.log rotated ----\n';
        rt.stream.write(marker);
        rt.size += marker.length;
      } catch { /* logging must never crash the engine */ }
    }
    rt.stream.write(text);
    rt.size += text.length;
    const parts = (rt.partial || '') + text;
    const lines = parts.split('\n');
    rt.partial = lines.pop();
    for (const line of lines) {
      rt.tail.push(line);
      if (rt.tail.length > TAIL_LINES) rt.tail.shift();
    }
  }

  logLine(server, line) {
    const rt = this._runtime(server);
    this._append(server, rt, `${line}\n`);
  }

  /** Console view: in-memory tail if we have one, else the log file tail. */
  getConsole(identifier) {
    const server = this.store.findServerByIdentifier(identifier);
    if (!server) return null;
    const rt = this.running.get(identifier);
    if (rt) {
      const lines = [...rt.tail];
      if (rt.partial) lines.push(rt.partial);
      return { status: server.status, starting: !!rt.starting, lines };
    }
    let lines = [];
    try {
      const logPath = path.join(this.serverDir(server), 'server.log');
      if (fs.lstatSync(logPath).isSymbolicLink()) throw new Error('symlink log refused');
      const raw = fs.readFileSync(logPath, 'utf8');
      lines = raw.split('\n').slice(-TAIL_LINES);
    } catch { /* no log yet */ }
    return { status: server.status, starting: false, lines };
  }

  /* --------------------------- prep steps --------------------------- */
  _runPrep(server, rt, command, args, cwd, extraEnv) {
    return new Promise((resolve) => {
      this._append(server, rt, `\n[panel] $ ${command} ${args.join(' ')}\n`);
      let child;
      try {
        child = this._spawnSandboxed(server, cwd, command, args, {
          env: this._safeEnv(server, cwd, extraEnv),
        });
      } catch (e) {
        this._append(server, rt, `[panel] failed to run ${command}: ${e.message}\n`);
        return resolve(false);
      }
      child.stdout.on('data', (d) => this._append(server, rt, d));
      child.stderr.on('data', (d) => this._append(server, rt, d));
      child.on('error', (e) => {
        this._append(server, rt, `[panel] ${command} error: ${e.message}\n`);
        resolve(false);
      });
      child.on('close', (code) => {
        this._append(server, rt, `[panel] ${command} exited with code ${code}\n`);
        resolve(code === 0);
      });
    });
  }

  _attach(server, rt, child) {
    rt.child = child;
    child.stdout.on('data', (d) => this._append(server, rt, d));
    child.stderr.on('data', (d) => this._append(server, rt, d));
    child.on('error', (e) => this._append(server, rt, `[panel] process error: ${e.message}\n`));
    child.on('close', (code, signal) => {
      this._append(server, rt, `\n[panel] process exited (code=${code}, signal=${signal || 'none'})\n`);
      rt.child = null;
      const fresh = this.store.findServerByIdentifier(server.identifier);
      if (fresh && fresh.status === 'running') {
        fresh.status = 'offline';
        this.store.save();
      }
    });
  }

  _markRunning(server) {
    server.status = 'running';
    this.store.save();
  }

  /* ----------------------------- python ----------------------------- */
  async _startPython(server, rt) {
    const dir = this.serverDir(server);
    const env = server.environment || {};
    const baseEnv = { PYTHONUNBUFFERED: '1' };

    const pipEnv = { ...baseEnv, ...this._pythonEnv(dir) };
    const reqName = (env.REQUIREMENTS_FILE || 'requirements.txt').trim();
    const reqPath = reqName ? this._insideBot(dir, reqName) : null;
    if (reqName && !reqPath) this.logLine(server, '[panel] WARNING: REQUIREMENTS_FILE must be inside the bot folder — ignored.');
    if (reqPath && fs.existsSync(reqPath)) {
      const okReq = await this._runPrep(server, rt, 'python3', [PIP_PYZ, 'install', '-U', '--prefix', '.local', '-r', path.relative(dir, reqPath)], dir, pipEnv);
      if (!okReq) {
        this.logLine(server, `[panel] ERROR: dependency install failed (${reqName}). Check the pip output above — package name, network, or disk space — then start again. Bot not started.`);
        return false;
      }
    }
    // .local paths + bundled pip so packages import and `pip` works
    // inside the bot process too.
    const runEnv = { ...baseEnv, ...this._pythonEnv(dir) };

    // Main file: configured PY_FILE, else auto-detect.
    let mainFile = (env.PY_FILE || 'app.py').trim();
    if (!this._insideBot(dir, mainFile)) {
      this.logLine(server, '[panel] ERROR: PY_FILE must be inside the bot folder.');
      return false;
    }
    if (!fs.existsSync(path.join(dir, mainFile))) {
      const candidates = ['app.py', 'main.py', 'bot.py', 'index.py', 'run.py'];
      const found = candidates.find((f) => fs.existsSync(path.join(dir, f)));
      if (found) {
        this.logLine(server, `[panel] ${mainFile} not found, using ${found}`);
        mainFile = found;
      } else {
        this.logLine(server, `[panel] ERROR: no Python entry file found (looked for ${mainFile}, ${candidates.join(', ')}). Upload your bot file first.`);
        return false;
      }
    }

    const child = this._spawnSandboxed(server, dir, 'python3', ['-u', mainFile], {
      detached: true,
      env: this._safeEnv(server, dir, { ...baseEnv, ...runEnv }),
    });
    this._attach(server, rt, child);
    this.logLine(server, `[panel] started: python3 ${mainFile} (pid ${child.pid})`);
    return true;
  }

  /* ------------------------------ node ------------------------------ */
  async _startNode(server, rt) {
    const dir = this.serverDir(server);
    const env = server.environment || {};

    if (fs.existsSync(path.join(dir, 'package.json'))) {
      await this._runPrep(server, rt, 'npm', ['install', '--no-audit', '--no-fund'], dir, {});
    }
    const cmd = String(env.CMD_RUN || 'npm start').trim() || 'npm start';
    const child = this._spawnSandboxed(server, dir, 'bash', ['--noprofile','--norc','-c', cmd], {
      detached: true,
      env: this._safeEnv(server, dir),
    });
    this._attach(server, rt, child);
    this.logLine(server, `[panel] started: ${cmd} (pid ${child.pid})`);
    return true;
  }


  /* ------------------------- python environment ------------------------- */
  _localEnv(dir) {
    const env = {};
    // pip --prefix .local layout differs by distro:
    //   .local/lib/python3.x/site-packages   (upstream)
    //   .local/local/lib/python3.x/dist-packages (Debian/Ubuntu)
    const siteDirs = [];
    const binDirs = [];
    for (const base of [path.join(dir, '.local'), path.join(dir, '.local', 'local')]) {
      try {
        const libDir = path.join(base, 'lib');
        for (const pyDir of fs.readdirSync(libDir).filter((d) => d.startsWith('python'))) {
          for (const sub of ['site-packages', 'dist-packages']) {
            const sp = path.join(libDir, pyDir, sub);
            if (fs.existsSync(sp)) siteDirs.push(sp);
          }
        }
      } catch { /* no .local yet */ }
      const bin = path.join(base, 'bin');
      if (fs.existsSync(bin)) binDirs.push(bin);
    }
    // Predicted dirs too: PYTHONPATH entries for not-yet-created folders
    // are harmless, and let `pip install flask && python3 -c import flask`
    // work in one console command (folder appears during install).
    // Cover EVERY layout pip can pick for --prefix .local, including
    // Debian's deb_system scheme (.local/lib/python3/dist-packages,
    // no minor version) — missing that one made installed packages
    // invisible to the bot (ModuleNotFoundError after pip install).
    for (const base of [path.join(dir, '.local'), path.join(dir, '.local', 'local')]) {
      for (const pyDir of ['python3', ...Array.from({ length: 8 }, (_, i) => `python3.${i + 8}`)]) {
        for (const sub of ['site-packages', 'dist-packages']) {
          siteDirs.push(path.join(base, 'lib', pyDir, sub));
        }
      }
    }
    binDirs.push(path.join(dir, '.local', 'bin'), path.join(dir, '.local', 'local', 'bin'));
    env.PYTHONPATH = [...new Set(siteDirs)].join(':');
    env.PATH = `${[...new Set(binDirs)].join(':')}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;
    return env;
  }

  /**
   * Python env for one bot: isolated .local prefix only. Packages are
   * installed by the panel from requirements.txt on start; there is
   * no user console command runner and no pip shim/PYTHONPATH entry.
   */
  _pythonEnv(dir) {
    const local = this._localEnv(dir);
    return {
      PYTHONPATH: local.PYTHONPATH,
      PATH: local.PATH,
      PIP_PREFIX: path.join(dir, '.local'),
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
      PIP_ROOT_USER_ACTION: 'ignore',
    };
  }

  /* --------------------------- public API --------------------------- */
  async startServer(identifier) {
    const server = this.store.findServerByIdentifier(identifier);
    if (!server) return { ok: false, error: 'Server not found' };
    if (this.isRunning(identifier)) return { ok: true, message: 'Already running' };
    const rt = this._runtime(server);
    if (rt.starting) return { ok: true, message: 'Already starting' };
    rt.starting = true;
    this.logLine(server, `\n[panel] ---- starting server "${server.name}" (${server.egg}) ----`);
    try {
      const ok = server.egg === 'python' ? await this._startPython(server, rt) : await this._startNode(server, rt);
      if (ok) this._markRunning(server);
      return { ok, message: ok ? 'Server started' : 'Failed to start (see console)' };
    } catch (e) {
      this.logLine(server, `[panel] start failed: ${e.message}`);
      return { ok: false, error: e.message };
    } finally {
      rt.starting = false;
    }
  }

  async stopServer(identifier, reason = 'stopped by user') {
    const server = this.store.findServerByIdentifier(identifier);
    if (!server) return { ok: false, error: 'Server not found' };
    const rt = this.running.get(identifier);
    if (server.status !== 'offline') {
      server.status = 'offline';
      this.store.save();
    }
    if (!rt || !rt.child) return { ok: true, message: 'Server is not running' };
    const child = rt.child;
    this.logLine(server, `[panel] stopping server (${reason})`);
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
        resolve();
      }, 3000);
      child.once('close', () => { clearTimeout(timer); resolve(); });
      if (child.exitCode !== null) { clearTimeout(timer); resolve(); }
    });
    rt.child = null;
    return { ok: true, message: 'Server stopped' };
  }

  async restartServer(identifier) {
    await this.stopServer(identifier, 'restart');
    return this.startServer(identifier);
  }

  /** Delete a server completely: stop it and remove its files. */
  async deleteServer(identifier) {
    const server = this.store.findServerByIdentifier(identifier);
    if (!server) return;
    await this.stopServer(identifier, 'server deleted');
    const rt = this.running.get(identifier);
    if (rt) {
      try { rt.stream.end(); } catch { /* ignore */ }
      this.running.delete(identifier);
    }
    fs.rmSync(this.serverDir(server), { recursive: true, force: true });
    this.store.deleteServerRecord(identifier);
  }
}

module.exports = { Engine };
