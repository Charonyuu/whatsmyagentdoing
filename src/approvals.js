'use strict';

// Answering an agent from the office. The optional PermissionRequest hook runs
// `cli.js --hook` when Claude Code or Codex is about to ask you something. It
// leaves the request in ~/.whatsmyagentdoing/requests, waits for an answer file
// next to it, and prints the decision. Printing nothing means "no decision":
// the agent then asks in its own window, as it does without the hook.
//
// Claude Code shows its own prompt while the hook waits, so whichever is
// answered first counts and the hook can wait as long as it takes. Codex, and a
// Claude Code subagent in the background, show nothing until the hook returns,
// so there it waits a minute at most, and only while an office page is open.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HOME } = require('./access');
const hook = require('./hook');

const DIR = () => path.join(HOME(), 'requests');
const OPEN = () => path.join(HOME(), 'office-open');
const OPEN_MS = 15_000;
const CLAUDE_WAIT_MS = 3590_000; // just under the hook's own timeout (hook.js)
const SILENT_WAIT_MS = 60_000;
const TEXT_MAX = 20_000;
const ID = /^[0-9a-f]{24}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
// Where a person sits at a prompt. `claude -p` (sdk-cli) also runs the hook, and
// waiting there would hang someone's script, so anything unknown is left alone.
const INTERACTIVE = new Set(['cli', 'claude-desktop', 'claude-vscode']);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const drop = (file) => { try { fs.unlinkSync(file); } catch {} };
const fileOf = (id, ext = 'json') => path.join(DIR(), `${id}.${ext}`);

function officeOpen(now = Date.now()) {
  try { return now - fs.statSync(OPEN()).mtimeMs < OPEN_MS; } catch { return false; }
}

// The server calls this while a page that can answer is connected.
function markOpen() {
  fs.mkdirSync(HOME(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(OPEN(), '');
}

// A script (`claude -p`, the SDK) started by an agent in the desktop app or an
// editor inherits that app's entry point, so look at what started it: a Claude
// inside another Claude has nobody watching. Windows has no cheap way to ask,
// so there only a terminal counts.
function scripted(pid = process.ppid) {
  const ps = (what) => execFileSync('ps', ['-ww', '-o', what, '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim();
  let claudes = 0;
  try {
    for (let i = 0; i < 20 && pid > 1; i++) {
      if (i < 3 && /\s(-p|--print)(\s|$)/.test(ps('args='))) return true;
      if (path.basename(ps('comm=')) === 'claude' && ++claudes > 1) return true;
      pid = Number(ps('ppid='));
    }
  } catch { return true; }
  return false;
}

// Nothing is asked in the terminal until the hook returns. The hook isn't told
// whether a subagent runs in the background, so every subagent counts.
const silent = (agent, d) => agent === 'codex' || !!d.agent_id;

function waitFor(agent, d, env, now) {
  // Approving a plan also picks what happens next, so that stays in the terminal.
  if (d.tool_name === 'ExitPlanMode') return 0;
  const ms = !silent(agent, d) ? CLAUDE_WAIT_MS : officeOpen(now) ? SILENT_WAIT_MS : 0;
  if (agent === 'codex' || !ms) return ms;
  const from = env.CLAUDE_CODE_ENTRYPOINT;
  if (!INTERACTIVE.has(from)) return 0;
  if (from !== 'cli' && (process.platform === 'win32' || scripted())) return 0;
  return ms;
}

function output(request, answer) {
  let decision;
  if (answer.decision === 'deny') decision = { behavior: 'deny', message: answer.note ? `The user said no: ${answer.note}` : 'The user said no.' };
  else if (answer.decision === 'allow') {
    decision = { behavior: 'allow' };
    if (answer.answers) decision.updatedInput = { ...request.input, answers: answer.answers };
  } else return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
}

// Runs inside the hook: resolves to what it should print.
async function ask(d, { agent = 'claude', env = process.env, wait, poll = 250 } = {}) {
  if (!d || typeof d.session_id !== 'string' || !SESSION_ID.test(d.session_id) || typeof d.tool_name !== 'string') return '';
  const ms = wait ?? waitFor(agent, d, env, Date.now());
  if (!ms) return '';
  const id = crypto.randomBytes(12).toString('hex');
  const request = { id, agent, sessionId: d.session_id, tool: d.tool_name, input: d.tool_input && typeof d.tool_input === 'object' ? d.tool_input : {},
    cwd: typeof d.cwd === 'string' ? d.cwd : null, at: Date.now(), pid: process.pid, silent: silent(agent, d) };
  const cleanup = () => { drop(fileOf(id)); drop(fileOf(id, 'answer')); };
  // Answered in the terminal: the agent stops this process.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, () => { cleanup(); hook.clear(d.session_id); process.exit(0); });
  try {
    fs.mkdirSync(DIR(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${fileOf(id)}.tmp`, JSON.stringify(request), { mode: 0o600 });
    fs.renameSync(`${fileOf(id)}.tmp`, fileOf(id));
    const parent = process.ppid;
    const read = () => { try { return JSON.parse(fs.readFileSync(fileOf(id, 'answer'), 'utf8')); } catch { return null; } };
    let answer = read();
    // Read after every pause, so an answer given in the last one still counts.
    for (const until = Date.now() + ms; !answer && Date.now() < until && process.ppid === parent && (!request.silent || officeOpen()); answer = read()) {
      await new Promise((r) => setTimeout(r, poll));
    }
    if (!answer) {
      if (process.ppid !== parent) hook.clear(d.session_id); // the agent is gone, so nobody is asking any more
      return '';
    }
    if (answer.decision !== 'skip') hook.clear(d.session_id);
    return output(request, answer);
  } finally { cleanup(); }
}

// Requests still waiting, oldest first. Leftovers of killed hooks are removed.
function pending() {
  let names;
  try { names = fs.readdirSync(DIR()); } catch { return []; }
  const out = [];
  for (const name of names) {
    const [id, ext] = name.split('.');
    if (!ID.test(id)) continue;
    if (ext === 'answer') { if (!names.includes(`${id}.json`)) drop(path.join(DIR(), name)); continue; }
    if (!name.endsWith('.json')) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(DIR(), name), 'utf8'));
      // A pid can be reused after a restart, so age counts too.
      if (r.id !== id || !alive(r.pid) || Date.now() - r.at > CLAUDE_WAIT_MS + 60_000) { drop(path.join(DIR(), name)); drop(fileOf(id, 'answer')); continue; }
      if (!names.includes(`${id}.answer`)) out.push(r);
    } catch {}
  }
  return out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

// Characters that would show something other than what runs are spelled out.
const HIDDEN = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Variation_Selector}\u00a0\u034f\u115f\u1160\u17b4\u17b5\u2000-\u200a\u202f\u205f\u2800\u3164\uffa0]/gu;
const visible = (text) => String(text).replace(HIDDEN, (c) => {
  const hex = c.codePointAt(0).toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`;
});

// What the page shows: everything in the request, never a shortened version
// with an Allow button under it.
function view(r) {
  const questions = r.agent === 'claude' && r.tool === 'AskUserQuestion' && Array.isArray(r.input.questions) ? r.input.questions : null;
  if (questions) {
    return { id: r.id, at: r.at, tool: r.tool, questions: questions.map((q) => ({
      question: String(q.question || ''), header: String(q.header || ''), multi: q.multiSelect === true,
      options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o.label || ''), description: String(o.description || '') })),
    })) };
  }
  const text = visible(Object.entries(r.input)
    .map(([k, v]) => (k === 'command' && typeof v === 'string' ? v : `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`)).join('\n'));
  return { id: r.id, at: r.at, tool: r.tool, silent: r.silent === true || r.agent === 'codex',
    codex: r.agent === 'codex', tooLong: text.length > TEXT_MAX, text: text.slice(0, TEXT_MAX) };
}

// body: { id, decision: allow | deny | skip, note?, answers? }. Throws with a reason when it can't be used.
function answer(body, requests = pending()) {
  const r = requests.find((x) => x.id === body?.id);
  if (!r) throw new Error('That request is no longer waiting.');
  if (!['allow', 'deny', 'skip'].includes(body.decision)) throw new Error('Unknown answer.');
  const out = { decision: body.decision };
  if (body.decision === 'deny' && typeof body.note === 'string' && body.note.trim()) out.note = body.note.trim().slice(0, 2000);
  if (body.decision === 'allow') {
    const v = view(r);
    if (v.tooLong) throw new Error('Too long to show in full; answer it in the terminal.');
    if (v.questions) {
      out.answers = {};
      for (const q of v.questions) {
        const a = body.answers && Object.hasOwn(body.answers, q.question) ? body.answers[q.question] : null;
        if (typeof a !== 'string' || !a.trim()) throw new Error('Every question needs an answer.');
        out.answers[q.question] = a.trim().slice(0, 2000);
      }
    }
  }
  return out;
}

function decide(body) {
  const out = answer(body);
  // Written whole under another name first; link() fails if someone answered already.
  const tmp = `${fileOf(body.id, 'answer')}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  try { fs.linkSync(tmp, fileOf(body.id, 'answer')); }
  catch (e) { throw e.code === 'EEXIST' ? new Error('That request was already answered.') : e; }
  finally { drop(tmp); }
}

module.exports = { ask, pending, view, answer, decide, markOpen, officeOpen, output, DIR };
