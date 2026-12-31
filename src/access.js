'use strict';

// Who may act from the page. Watching on this computer needs nothing, as
// before; answering an agent, changing settings and anything from a phone
// needs a token. A browser gets its token by redeeming a short-lived code:
// `/myoffice` puts one in the URL fragment it opens, a phone types one in.
// The secret lives in ~/.whatsmyagentdoing/key and is never sent anywhere, so
// reaching the port isn't enough: web pages and other users can't answer. A
// program running as you that can read your files could.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = () => path.join(os.homedir(), '.whatsmyagentdoing');
const TICKET_MS = 60_000;
const CODE_MS = 5 * 60_000;
const CODE_TRIES = 5;

function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function key() {
  const file = path.join(HOME(), 'key');
  const read = () => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } };
  if (!/^[0-9a-f]{64}$/.test(read())) writePrivate(file, crypto.randomBytes(32).toString('hex'));
  return read();
}

function config() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(HOME(), 'config.json'), 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch { return {}; }
}

function setConfig(patch) {
  const next = { ...config(), ...patch };
  writePrivate(path.join(HOME(), 'config.json'), JSON.stringify(next, null, 2) + '\n');
  return next;
}

function same(a, b) {
  const h = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

const sign = (text) => crypto.createHmac('sha256', key()).update(text).digest('hex');

// This computer's token lasts as long as the office runs (an update hands RUN
// on), so whatever listens on the port afterwards learns nothing useful from an
// open tab. Phones stay paired until the epoch changes; without one, none are.
const RUN = process.env.WMAD_RUN || crypto.randomBytes(16).toString('hex');
const newEpoch = () => setConfig({ phoneEpoch: crypto.randomBytes(8).toString('hex') });
const token = (remote) => sign(remote ? `phone:${config().phoneEpoch}` : `desktop:${RUN}`);
function allowed(value, remote) {
  if (typeof value !== 'string' || !value || (remote && !config().phoneEpoch)) return false;
  try { return same(value, token(remote)); } catch { return false; } // no key can be made: nobody may act
}

// A ticket opens this computer's browser. Any of our processes can make one
// without asking the server, and it only fits the office on that port.
const ticketMac = (port, until, nonce) => sign(`ticket:${port}:${until}:${nonce}`);
function newTicket(port, now = Date.now()) {
  const until = now + TICKET_MS, nonce = crypto.randomBytes(12).toString('hex');
  return `${until}.${nonce}.${ticketMac(port, until, nonce)}`;
}

// Redeems codes, each once. The six-digit one pairs a phone and dies after five wrong guesses.
class Codes {
  constructor() { this.used = new Map(); this.pin = null; }

  newPin(now = Date.now()) {
    this.pin = { code: String(crypto.randomInt(1e6)).padStart(6, '0'), until: now + CODE_MS, tries: CODE_TRIES };
    return this.pin;
  }

  // Returns a token, or null. Tickets work on this computer, the six digits on a phone.
  redeem(code, remote, port, now = Date.now()) {
    if (typeof code !== 'string' || !code) return null;
    if (!remote) {
      const [until, nonce, mac] = code.split('.');
      for (const [n, t] of this.used) if (t < now) this.used.delete(n);
      if (!mac || !same(mac, ticketMac(port, until, nonce)) || !(Number(until) >= now) || this.used.has(nonce)) return null;
      this.used.set(nonce, Number(until));
      return token(false);
    }
    if (!this.pin || this.pin.until < now) { this.pin = null; return null; }
    if (!same(code, this.pin.code)) {
      if (--this.pin.tries <= 0) this.pin = null;
      return null;
    }
    this.pin = null;
    if (!config().phoneEpoch) newEpoch();
    return token(true);
  }
}

module.exports = { HOME, RUN, config, setConfig, allowed, newEpoch, newTicket, Codes };
