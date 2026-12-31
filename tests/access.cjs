// Who may act: tokens, pairing, the phone listener and what a phone may not do.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wmad-access-'));
process.env.HOME = process.env.USERPROFILE = home;
delete process.env.CLAUDE_CONFIG_DIR; delete process.env.CODEX_HOME;
process.env.WMAD_NO_UPDATE_CHECK = '1';
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const access = require('../src/access');
const approvals = require('../src/approvals');
const phone = require('../src/phone');
const { createServer } = require('../src/server');

test('codes work once, expire, and a pairing code dies after five wrong guesses', () => {
  const c = new access.Codes(), now = 1000;
  const t = access.newTicket(4545, now);
  assert.equal(c.redeem(t, true, 4545, now), null, 'a ticket is for this computer only');
  assert.equal(c.redeem(t, false, 4546, now), null, 'and for one port, so a program squatting on another learns nothing');
  assert.equal(c.redeem(t.replace(/^\d+/, String(now + 9e9)), false, 4545, now), null, 'its expiry is signed');
  const token = c.redeem(t, false, 4545, now);
  assert.equal(access.allowed(token, false), true);
  assert.equal(access.allowed(token, true), false, 'a desktop token is no phone token');
  assert.equal(c.redeem(t, false, 4545, now), null);
  assert.equal(c.redeem(access.newTicket(4545, now), false, 4545, now + 61_000), null);
  const { code } = c.newPin(now);
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal(c.redeem(wrong, true, 4545, now), null);
  assert.equal(c.redeem(code, true, 4545, now), null, 'used up');
  const paired = c.redeem(c.newPin(now).code, true, 4545, now);
  assert.equal(access.allowed(paired, true), true);
  fs.unlinkSync(path.join(home, '.whatsmyagentdoing/config.json'));
  assert.equal(access.allowed(paired, true), false, 'losing the settings unpairs, never the reverse');
  for (const bad of ['', null, undefined, {}, 0]) { assert.equal(access.allowed(bad, false), false); assert.equal(c.redeem(bad, false, 4545, now), null); }
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, '.whatsmyagentdoing/key')).mode & 0o777, 0o600);
});

test('a home folder that cannot hold the key means nobody may act, not a crash', () => {
  const real = process.env.HOME, file = path.join(real, 'a-file');
  fs.writeFileSync(file, '');
  process.env.HOME = process.env.USERPROFILE = file;
  try { assert.equal(access.allowed('stale', false), false); }
  finally { process.env.HOME = process.env.USERPROFILE = real; }
});

test('only a Tailscale interface counts', () => {
  const v4 = (address, v6 = 'fd7a:115c:a1e0::1') => [{ family: 'IPv6', address: v6 }, { family: 'IPv4', address }];
  assert.equal(phone.tailscaleAddress({ utun3: v4('100.70.0.2', 'fe80::1') }), null, 'another VPN in the same range');
  assert.equal(phone.tailscaleAddress({ en0: v4('192.168.1.5'), utun4: v4('100.101.102.103') }), '100.101.102.103');
  assert.equal(phone.tailscaleAddress({ en0: v4('100.101.102.103'), utun3: v4('10.8.0.2'), utun5: v4('100.200.0.1') }), null);
});

test('a ping goes out once per wait, after 20 seconds, and names only the agent', () => {
  const sent = [], p = new phone.Pinger((...a) => sent.push(a));
  const s = [{ key: 'a', agent: 'claude', status: 'waiting', title: 'secret', project: 'secret' }, { key: 'b', agent: 'codex', status: 'tool' }];
  const at = (sec, list = s) => p.check(list, { topic: 't', url: 'u' }, sec * 1000);
  at(0); at(19); assert.equal(sent.length, 0);
  at(20); at(60); assert.deepEqual(sent, [['t', 'Claude Code is waiting for you', 'u']]);
  at(61, []); at(62); at(82); assert.equal(sent.length, 2, 'a new wait pings again');
  const ask = (id) => [{ ...s[0], requests: [{ id }] }];
  at(100, ask('1')); at(120, ask('1')); at(125, ask('2')); at(145, ask('2')); assert.equal(sent.length, 4, 'so does the next request');
});

test('the local page reads freely but needs a token to act; a phone needs one for everything', async (t) => {
  // This machine's own network address stands in for the Tailscale one.
  const other = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (!other) return t.skip('no second address');
  access.setConfig({ phone: true });
  const watcher = new EventEmitter();
  watcher.sessions = () => [{ agent: 'claude', id: 's', status: 'done', cwd: '/w', files: new Map([['/w/a', 50], ['/w/b', 200]]), lastEventAt: 200 }];
  const server = createServer(watcher, {}, { address: () => other });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = server.address().port;
  const call = (host, method, url, { body, headers = {}, as = host } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: url, agent: false, headers: { host: `${as}:${port}`, ...headers } }, (res) => {
      let text = '';
      if (url.startsWith('/events') && res.statusCode === 200) { resolve({ status: 200, req }); return; }
      res.on('data', (c) => (text += c)); res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const page = { 'x-whatsmyagentdoing': 'page' };
  for (let i = 0; i < 40; i++) { try { await call(other, 'GET', '/api/me'); break; } catch { await new Promise((r) => setTimeout(r, 25)); } }

  // This computer
  assert.equal((await call('127.0.0.1', 'GET', '/api/sessions')).status, 200);
  assert.deepEqual((await call('127.0.0.1', 'GET', '/api/away?since=100')).json, { files: { 'claude:s': ['b'] } });
  assert.deepEqual((await call('127.0.0.1', 'GET', '/api/me')).json, { can: false, remote: false, demo: false });
  for (const url of ['/api/decide', '/api/settings']) assert.equal((await call('127.0.0.1', 'POST', url, { headers: page, body: {} })).status, 403, url);
  const ticket = access.newTicket(port);
  assert.notEqual((await call('127.0.0.1', 'POST', '/api/pair', { body: { code: ticket } })).status, 200, 'a cross-site form cannot send the header');
  const { token } = (await call('127.0.0.1', 'POST', '/api/pair', { headers: page, body: { code: ticket } })).json;
  const desk = { ...page, 'x-wmad-token': token };
  assert.equal((await call('127.0.0.1', 'POST', '/api/decide', { headers: desk, body: { id: 'x' } })).status, 409);
  assert.equal((await call('127.0.0.1', 'POST', '/api/decide', { headers: desk, as: 'evil.example', body: {} })).status, 403);
  const set = (body) => call('127.0.0.1', 'POST', '/api/settings', { headers: desk, body });
  assert.equal((await set({ hook: true })).json.hook, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'))).hooks.PermissionRequest.length, 1);
  assert.equal((await set({ hook: false })).json.hook, false);
  assert.match((await set({ ntfy: true })).json.ntfy, /^wmad-[0-9a-f]{24}$/);
  assert.equal((await set({ ntfy: false })).json.ntfy, null);

  const watching = await call('127.0.0.1', 'GET', '/events');
  assert.equal(approvals.officeOpen(), false, 'a page that cannot answer does not make Codex wait');
  watching.req.destroy();

  // The phone
  for (const host of ['127.0.0.1', other]) assert.equal((await call(host, 'GET', '//')).status, 400, 'a malformed address is refused, not fatal');
  assert.equal((await call(other, 'GET', '/')).status, 200);
  assert.equal((await call(other, 'GET', '/', { as: 'evil.example' })).status, 403);
  assert.equal((await call(other, 'GET', '/', { as: '127.0.0.1' })).status, 403);
  for (const url of ['/api/sessions', '/api/transcript?key=x', '/api/away?since=0', '/events', '/api/version', `/events?token=${token}`]) assert.equal((await call(other, 'GET', url)).status, 401, url);
  const pin = (await set({ pin: true })).json.pin;
  assert.match(pin, /^\d{6}$/);
  const paired = (await call(other, 'POST', '/api/pair', { headers: page, body: { code: pin } })).json;
  const ph = { ...page, 'x-wmad-token': paired.token };
  assert.equal((await call(other, 'GET', '/api/sessions', { headers: ph })).status, 200);
  assert.equal((await call(other, 'POST', '/api/decide', { headers: ph, body: { id: 'x' } })).status, 409, 'a phone may answer');
  for (const url of ['/api/settings', '/api/update', '/api/shutdown', '/api/scenes/install?id=x']) assert.equal((await call(other, 'POST', url, { headers: ph, body: {} })).status, 403, url);
  const live = await call(other, 'GET', `/events?token=${paired.token}`);
  assert.equal(approvals.officeOpen(), true);
  const closed = once(live.req, 'close');
  await set({ unpair: true });
  await closed;
  assert.equal((await call(other, 'GET', '/api/sessions', { headers: ph })).status, 401, 'unpaired');
  await set({ phone: false });
  await assert.rejects(call(other, 'GET', '/'));
});

test('--private never shows a request, and it cannot be answered', async (t) => {
  const { snapshot } = require('../src/server');
  const s = { agent: 'claude', id: 's', status: 'waiting', activity: 'Bash: x', lastEventAt: Date.now(), requests: [{ id: 'a'.repeat(24), agent: 'claude', tool: 'Bash', input: { command: 'x' }, at: 1 }] };
  assert.equal(snapshot({ sessions: () => [s] }, { privacy: false }).sessions[0].requests[0].text, 'x');
  assert.equal('requests' in snapshot({ sessions: () => [s] }, { privacy: true }).sessions[0], false);
});
