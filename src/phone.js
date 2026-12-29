'use strict';

// The phone side, off unless you turn it on: where the office can be reached
// from your phone, and a ping when an agent has been waiting for you a while.

const crypto = require('crypto');
const os = require('os');

const NTFY = process.env.WMAD_NTFY_SERVER || 'https://ntfy.sh';
const WAIT_MS = 20_000;
const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', copilot: 'Copilot CLI', antigravity: 'Antigravity', opencode: 'OpenCode',
  kimi: 'Kimi Code', dsh: 'DSH', grok: 'Grok Build', cline: 'Cline', hermes: 'Hermes', openclaw: 'OpenClaw', omp: 'OMP', pi: 'Pi' };

// This computer's Tailscale address. Only Tailscale: its traffic is encrypted
// between your own devices, while plain HTTP on a Wi-Fi could be read by others.
function tailscaleAddress(interfaces = os.networkInterfaces()) {
  for (const [name, list] of Object.entries(interfaces)) {
    // The 100.64/10 range is shared with some internet providers, so the name must fit too.
    if (!/^(utun|tailscale)/i.test(name)) continue;
    // Other VPNs use utun and this range too; only Tailscale also has this IPv6 prefix.
    if (/^utun/i.test(name) && !(list || []).some((a) => a.address.startsWith('fd7a:115c:a1e0:'))) continue;
    for (const a of list || []) {
      const [p, q] = a.address.split('.').map(Number);
      if ((a.family === 'IPv4' || a.family === 4) && p === 100 && q >= 64 && q <= 127) return a.address;
    }
  }
  return null;
}

const newTopic = () => `wmad-${crypto.randomBytes(12).toString('hex')}`;

// Sends one ping per wait (or per request), once it has lasted WAIT_MS: answered at the desk
// means no buzz. The text never says what the agent is working on.
class Pinger {
  constructor(send = post) { this.send = send; this.since = new Map(); }

  check(sessions, { topic, url }, now = Date.now()) {
    const waiting = new Set();
    for (const s of sessions) {
      if (s.status !== 'waiting' || (s.subagent && !s.requests)) continue;
      const k = `${s.key} ${s.requests?.[0]?.id || ''}`;
      waiting.add(k);
      if (!this.since.has(k)) this.since.set(k, { at: now, sent: false });
      const w = this.since.get(k);
      if (w.sent || now - w.at < WAIT_MS) continue;
      w.sent = true;
      if (topic) this.send(topic, `${NAMES[s.agent] || 'An agent'} is waiting for you`, url);
    }
    for (const k of this.since.keys()) if (!waiting.has(k)) this.since.delete(k);
  }
}

function post(topic, message, url) {
  fetch(`${NTFY}/${topic}`, { method: 'POST', body: message, headers: url ? { Click: url } : {}, signal: AbortSignal.timeout(10_000) })
    .then((r) => { if (!r.ok) console.error(`Phone alert failed: HTTP ${r.status}`); }, (e) => console.error(`Phone alert failed: ${e.message}`));
}

module.exports = { tailscaleAddress, newTopic, Pinger, WAIT_MS, NTFY };
