'use strict';

const fs = require('fs');
const http = require('http');
const { pipeline } = require('stream');
const { guessFromPrompts } = require('./lang');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/office.js': ['office.js', 'text/javascript; charset=utf-8'],
  '/office3d.js': ['office3d.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/chat.js': ['chat.js', 'text/javascript; charset=utf-8'],
  '/popout.js': ['popout.js', 'text/javascript; charset=utf-8'],
};
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json' };
// 3D models, served as-is (3D view only).
const MOUNTS = { '/assets/': path.join(__dirname, '..', 'assets') };
const scenes = require('./scenes');
const updater = require('./update');
const { ompResumeCommand } = require('./omp');
const { dayKey } = require('./parsers');
const access = require('./access');
const approvals = require('./approvals');
const hook = require('./hook');
const phone = require('./phone');
const { clashes } = require('./clash');

function serveFile(res, root, rel) {
  const file = path.normalize(path.join(root, rel));
  const type = TYPES[path.extname(file)];
  if (!type || !file.startsWith(root + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  // no-cache: a reinstalled scene pack or an updated clone must show up on reload
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
  // pipeline destroys res if the read fails (EISDIR, EACCES, file removed): a bare pipe() leaves the 'error' unhandled and kills the process
  pipeline(fs.createReadStream(file), res, () => {});
}
const ACTIVE = new Set(['thinking', 'tool', 'typing']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLoopback = (a) => /^(::ffff:)?127\./.test(a || '') || a === '::1';

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

// A small JSON body, or null.
function readBody(req) {
  return new Promise((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { text += c; if (text.length > 65536) { resolve(null); req.destroy(); } });
    req.on('end', () => { try { const d = JSON.parse(text); resolve(d && typeof d === 'object' ? d : null); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

// Logs only record finished blocks, so a few states need a clock to resolve:
// a reply with no follow-up is a finished turn, and an "active" session that
// has gone silent for a long time was most likely closed mid-turn.
function view(s, now, { privacy }) {
  const quiet = now - (s.lastEventAt || s.mtime || now);
  let status = s.status;
  if (status === 'typing' && !s.explicitLifecycle && quiet > 45_000) status = 'done';
  if (status === 'typing' && s.explicitLifecycle && quiet > 15 * 60_000) status = 'idle';
  if (status === 'thinking' && s.source !== 'magpie' && quiet > 15 * 60_000) status = 'idle';
  if (status === 'tool' && quiet > 45 * 60_000) status = 'idle';
  if ((status === 'waiting' || status === 'error') && quiet > 2 * 3600_000) status = 'idle';
  // Still "active" but silent for a while: likely stuck (a hung tool, a lost prompt).
  const stuckAfter = status === 'tool' ? 10 * 60_000 : status === 'thinking' ? 8 * 60_000 : Infinity;
  const stuck = quiet > stuckAfter ? Math.floor(quiet / 60_000) : 0;

  const out = {
    key: `${s.agent}:${s.id}`,
    agent: s.agent,
    ...(s.source === 'magpie' ? { source: s.source, agentName: s.agentName } : {}),
    id: s.id,
    sessionId: s.sessionId || null,
    parentId: s.parentId,
    subagent: s.subagent,
    cwd: s.cwd,
    project: s.cwd ? `${s.agent === 'copilot' ? 'workspace-' : ''}${path.basename(s.cwd)}` : null,
    title: s.title,
    model: s.model,
    status,
    stuck,
    context: s.context ? { used: s.context, window: s.contextWindow || null } : null,
    today: s.daily && s.daily.day === dayKey(now) ? { turns: s.daily.turns, tokens: s.daily.tokens } : null,
    activity: status === 'tool' || status === 'waiting' ? s.activity : null,
    prompt: s.prompt,
    reply: s.reply,
    error: s.error,
    // Files changed since the last prompt.
    changed: s.turnStartedAt ? [...(s.files?.values() || [])].filter((at) => at >= s.turnStartedAt).length : 0,
    turnStartedAt: s.turnStartedAt,
    lastEventAt: s.lastEventAt || s.mtime,
    startedAt: s.startedAt,
  };
  // --private hides what is being asked, so it can't be answered from the page either.
  if (s.requests && !privacy) out.requests = s.requests.map(approvals.view);
  if (s.agent === 'omp' && s.source !== 'magpie') {
    out.ompProfile = s.ompProfile || null;
    // OMP subagents can't be resumed on their own.
    out.resumeCommand = s.subagent || !s.file ? null : ompResumeCommand(s);
  }
  if (privacy) {
    out.prompt = out.reply = out.title = null;
    if (out.activity) out.activity = out.activity.split(/[:\s]/)[0];
  }
  return out;
}

// The language the user writes their prompts in (recent sessions first);
// the page uses it as the default UI language.
function promptLanguage(raw) {
  const recent = raw
    .filter((s) => !s.subagent && s.prompt && !s.prompt.startsWith('/'))
    .sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0))
    .slice(0, 60)
    .map((s) => s.prompt);
  return guessFromPrompts(recent);
}

// Today's totals across every session seen today, main sessions and subagents alike.
function summary(sessions, now) {
  // Folder names are keys here, so no prototype: a project called __proto__ stays a project.
  const out = { day: dayKey(now), turns: 0, tokens: 0, agents: 0, byAgent: Object.create(null), projects: Object.create(null) };
  for (const s of sessions) {
    if (!s.today) continue;
    out.agents += 1;
    out.turns += s.today.turns;
    out.tokens += s.today.tokens;
    const a = (out.byAgent[s.agent] ||= { sessions: 0, turns: 0, tokens: 0 });
    a.sessions += 1; a.turns += s.today.turns; a.tokens += s.today.tokens;
    if (s.project) out.projects[s.project] = (out.projects[s.project] || 0) + s.today.turns;
  }
  return out;
}

function snapshot(watcher, opts) {
  const now = Date.now();
  const raw = watcher.sessions();
  const sessions = raw.map((s) => view(s, now, opts));
  const shown = new Map(raw.map((s, i) => [s, sessions[i]]));
  for (const [s, list] of clashes(raw, (x) => shown.get(x).status)) {
    shown.get(s).clash = list.slice(0, 20).map(({ file, by }) => ({
      file: opts.privacy ? null : (s.cwd && path.relative(s.cwd, file).startsWith('..') === false ? path.relative(s.cwd, file) : file),
      by: [...new Set(by.map((x) => shown.get(x).key))],
    }));
  }
  sessions.sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0));
  return { now, lang: opts.demo ? null : promptLanguage(raw), sessions, summary: summary(sessions, now) };
}

// Files each main conversation (its subagents included) changed since a moment.
function changedSince(sessions, since) {
  const out = Object.create(null);
  for (const s of sessions) {
    for (const [file, at] of s.files || []) {
      if (at < since) continue;
      const key = `${s.agent}:${s.subagent && s.parentId ? s.parentId : s.id}`;
      (out[key] ||= new Set()).add(s.cwd && !path.relative(s.cwd, file).startsWith('..') ? path.relative(s.cwd, file) : file);
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
}

function createServer(watcher, opts, { onShutdown, onRestart, address = phone.tailscaleAddress } = {}) {
  const clients = new Set();
  const codes = new access.Codes();
  const pinger = new phone.Pinger();
  let phoneServer = null; // { address, server } while phones may connect
  let phoneError = '';
  let last = '';

  const phoneUrl = () => (phoneServer?.server.listening ? `http://${phoneServer.address}:${server.address().port}` : null);
  // Follows the setting and Tailscale coming and going.
  const syncPhone = () => {
    const want = !opts.demo && server.listening && access.config().phone ? address() : null;
    if (phoneServer && phoneServer.address !== want) {
      phoneServer.server.close();
      phoneServer.server.closeAllConnections?.();
      phoneServer = null;
    }
    if (!want || phoneServer) return;
    const s = http.createServer(handle);
    phoneServer = { address: want, server: s };
    // Tried again every few seconds; say it once.
    s.on('error', (e) => { if (e.message !== phoneError) console.error(`Phone access: ${phoneError = e.message}`); if (phoneServer?.server === s) phoneServer = null; });
    s.listen(server.address().port, want);
  };
  const about = () => ({
    hook: hook.installed(hook.SETTINGS(), 'PermissionRequest'),
    codexHook: hook.installed(hook.CODEX_HOOKS(), 'PermissionRequest'),
    phone: !!access.config().phone,
    phoneUrl: phoneUrl(),
    ntfy: access.config().ntfy || null,
  });

  const push = (force) => {
    let body;
    try { body = JSON.stringify(snapshot(watcher, opts)); } catch (e) { console.error('snapshot failed:', e.message); return; }
    // Compare without the timestamp so idle ticks don't spam clients.
    const sig = body.replace(/^\{"now":\d+,/, '{');
    if (!force && sig === last) return;
    last = sig;
    for (const res of clients) res.write(`data: ${body}\n\n`);
  };
  watcher.on('change', () => push(false));
  // Status can flip with no new log lines (see view()), so re-check on a clock.
  setInterval(() => {
    push(false);
    if (opts.demo) return;
    syncPhone();
    if (!opts.privacy && [...clients].some((c) => c.canAct)) { try { approvals.markOpen(); } catch {} }
    const c = access.config();
    if (c.ntfy) pinger.check(snapshot(watcher, opts).sessions, { topic: c.ntfy, url: phoneUrl() });
  }, 5000).unref();
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000).unref();

  function handle(req, res) {
    // Refuse anything not addressed to loopback (blocks DNS-rebinding pages
    // from reading your prompts through this server), or to the Tailscale
    // address when it came in there.
    const remote = !isLoopback(req.socket.localAddress);
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (remote ? host !== phoneServer?.address : !LOOPBACK.has(host)) {
      res.writeHead(403).end();
      return;
    }
    // No other site may put the page in a frame and trick you into a click.
    res.setHeader('content-security-policy', "frame-ancestors 'self'");
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400).end(); return; }
    // EventSource can't send headers, so /events carries the token in its query.
    const can = access.allowed(req.headers['x-wmad-token'] || (url.pathname === '/events' ? url.searchParams.get('token') : ''), remote);
    const act = req.method === 'POST' ? req.headers['x-whatsmyagentdoing'] : null;
    if (remote) {
      // The page and its art are public; everything about your agents needs pairing first.
      const open = STATIC[url.pathname] || /^\/(assets|scenes)\//.test(url.pathname) || ['/api/pair', '/api/me'].includes(url.pathname);
      if (!open && !can) { json(res, 401, { ok: false }); return; }
      // Installing, updating and stopping stay on this computer.
      if (/^\/api\/(scenes\/install|shutdown|update|settings)$/.test(url.pathname)) { res.writeHead(403).end(); return; }
    }
    if (url.pathname === '/api/me') {
      json(res, 200, { can, remote, demo: !!opts.demo, ...(can && !remote && !opts.demo ? about() : {}) });
    } else if (url.pathname === '/api/pair' && act) {
      readBody(req).then((b) => {
        const token = codes.redeem(b?.code, remote, server.address().port);
        json(res, token ? 200 : 403, { ok: !!token, token });
      }).catch((e) => json(res, 500, { ok: false, error: e.message }));
    } else if (url.pathname === '/api/decide' && act) {
      if (!can || opts.privacy) { res.writeHead(403).end(); return; }
      readBody(req).then((b) => {
        try { watcher.decide ? watcher.decide(b) : approvals.decide(b); json(res, 200, { ok: true }); }
        catch (e) { json(res, 409, { ok: false, error: e.message }); }
      });
    } else if (url.pathname === '/api/settings' && act) {
      if (!can || opts.demo) { res.writeHead(403).end(); return; }
      readBody(req).then((b) => {
        const extra = {};
        try {
          if (b?.hook === true) { hook.install(); hook.installCodex(); }
          if (b?.hook === false) { hook.uninstall(); hook.uninstallCodex(); }
          if (typeof b?.phone === 'boolean') access.setConfig({ phone: b.phone });
          if (typeof b?.ntfy === 'boolean') access.setConfig({ ntfy: b.ntfy ? phone.newTopic() : null });
          if (b?.unpair === true) access.newEpoch();
          if (b?.unpair === true || b?.phone === false) for (const c of clients) if (c.remote) c.end();
          if (b?.pin === true) extra.pin = codes.newPin().code;
        } catch (e) { json(res, 500, { ok: false, error: e.message }); return; }
        syncPhone();
        setTimeout(() => json(res, 200, { ok: true, ...about(), ...extra }), 50); // lets the phone listener come up
      });
    } else if (url.pathname === '/api/away') {
      const since = Number(url.searchParams.get('since'));
      json(res, 200, { files: opts.privacy || !Number.isFinite(since) ? {} : changedSince(watcher.sessions(), since) });
    } else if (STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      pipeline(fs.createReadStream(path.join(PUBLIC, file)), res, () => {});
    } else if (Object.keys(MOUNTS).some((m) => url.pathname.startsWith(m))) {
      const m = Object.keys(MOUNTS).find((k) => url.pathname.startsWith(k));
      let rel;
      try { rel = decodeURIComponent(url.pathname.slice(m.length)); }
      catch { res.writeHead(400).end(); return; }
      serveFile(res, MOUNTS[m], rel);
    } else if (url.pathname.startsWith('/scenes/')) {
      let rel;
      try { rel = decodeURIComponent(url.pathname.slice('/scenes/'.length)); }
      catch { res.writeHead(400).end(); return; }
      const [id, ...rest] = rel.split('/');
      const dir = scenes.sceneDir(id);
      if (!dir) res.writeHead(404).end();
      else serveFile(res, dir, rest.join('/'));
    } else if (url.pathname === '/api/scenes') {
      const cat = scenes.catalog();
      const have = scenes.installed().map((x) => {
        const entry = cat.find((c) => c.id === x.id);
        // Existing scene packs can predate translations in the current catalog.
        const name = entry ? { ...entry.name, ...x.name } : x.name;
        return { ...x, name, icon: x.icon || entry?.icon || '🗺️' };
      });
      const ids = new Set(have.map((x) => x.id));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({
        installed: have.map(({ id, name, version, credits, icon }) => ({ id, name, version, credits, icon })),
        available: (remote ? [] : cat).filter((x) => !ids.has(x.id)).map(({ id, name, version, size, credits, icon }) => ({ id, name, version, size, credits, icon: icon || '🗺️' })),
      }));
    } else if (url.pathname === '/api/scenes/install' && req.method === 'POST') {
      // Same guard as shutdown: a custom header web pages can't send cross-site.
      if (req.headers['x-whatsmyagentdoing'] !== 'install') { res.writeHead(403).end(); return; }
      const id = url.searchParams.get('id') || '';
      scenes.install(id).then(
        (x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, id: x.id })); },
        (e) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(e.message || e) })); },
      );
    } else if (url.pathname === '/api/transcript') {
      // --private hides prompts and replies everywhere, so it hides the conversation too.
      const key = url.searchParams.get('key') || '';
      const messages = opts.privacy || key.length > 600 ? null : watcher.transcript?.(key);
      res.writeHead(messages ? 200 : opts.privacy ? 403 : 404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(messages ? { messages } : { messages: [], private: !!opts.privacy }));
    } else if (url.pathname === '/api/sessions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(snapshot(watcher, opts)));
    } else if (url.pathname === '/api/shutdown' && req.method === 'POST') {
      // Only our CLI sends this header; a web page can't add a custom header
      // to a cross-site request without a CORS preflight, which we never allow.
      if (req.headers['x-whatsmyagentdoing'] !== 'stop' || !onShutdown) {
        res.writeHead(403).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      for (const c of clients) c.end();
      setTimeout(onShutdown, 50);
    } else if (url.pathname === '/api/version') {
      updater.checkLatest().finally(() => {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        const info = updater.info();
        res.end(JSON.stringify({ ...info, canUpdate: info.canUpdate && !remote })); // a phone can't install it
      });
    } else if (url.pathname === '/api/update' && req.method === 'POST') {
      // Same guard as shutdown: web pages can't send this header cross-site.
      if (req.headers['x-whatsmyagentdoing'] !== 'update') { res.writeHead(403).end(); return; }
      updater.update().then(
        (version) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, version }));
          for (const c of clients) c.end();
          if (onRestart) setTimeout(onRestart, 100);
        },
        (e) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(e.message || e) })); },
      );
    } else if (url.pathname === '/api/ping') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ app: 'whatsmyagentdoing' }));
    } else if (url.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(snapshot(watcher, opts))}\n\n`);
      res.canAct = can;
      res.remote = remote;
      if (can && !opts.demo && !opts.privacy) { try { approvals.markOpen(); } catch {} }
      clients.add(res);
      req.on('close', () => clients.delete(res));
    } else {
      res.writeHead(404).end();
    }
  }
  const server = http.createServer(handle);
  server.on('listening', syncPhone);
  server.on('close', () => { phoneServer?.server.close(); phoneServer?.server.closeAllConnections?.(); phoneServer = null; });
  return server;
}

module.exports = { createServer, snapshot };
