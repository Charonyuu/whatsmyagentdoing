'use strict';

// Optional hooks for Claude Code and Codex. PermissionRequest runs `cli.js
// --hook` when the agent is about to ask you something, so you can answer from
// the office (see approvals.js). Notification covers the rest: Claude Code
// doesn't log permission prompts, so a tool waiting on approval looks like it's
// still running. For permission and question prompts the hook writes a small
// marker file that the watcher shows as "Waiting for you" until the session
// logs anything newer. The marker holds the session ID, a time and Claude
// Code's own short message.

const fs = require('fs');
const os = require('os');
const path = require('path');

const WAIT_DIR = () => path.join(os.homedir(), '.whatsmyagentdoing', 'waiting');
const SETTINGS = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
const CLI = path.join(__dirname, '..', 'bin', 'cli.js');
const CODEX_HOOKS = (env = process.env) => path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json');
// Our entry, wherever the skill is installed: `<node> "<…>/bin/cli.js" --hook`.
const OURS = /[\\/]bin[\\/]cli\.js"? --hook( codex)?$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NEEDS_YOU = new Set(['permission_prompt', 'elicitation_dialog', 'agent_needs_input']);

// Claude Code runs a hook command through sh (or Git Bash / PowerShell on
// Windows). PowerShell can't run a quoted path as a command, so Windows uses
// the exec form, which starts node.exe directly without a shell.
function entry(platform = process.platform) {
  if (platform === 'win32') return { type: 'command', command: process.execPath, args: [CLI, '--hook'] };
  return { type: 'command', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} --hook` };
}

// Seconds a PermissionRequest hook may wait for an answer; approvals.js stops just before.
const ASK_TIMEOUT = 3600;

// Reads one Notification payload. Returns true when a marker was written.
function record(input, now = Date.now()) {
  let d;
  try { d = JSON.parse(input); } catch { return false; }
  if (!d || typeof d.session_id !== 'string' || !SESSION_ID.test(d.session_id)) return false;
  const type = typeof d.notification_type === 'string' ? d.notification_type : '';
  const message = typeof d.message === 'string' ? d.message.slice(0, 160) : '';
  // Older Claude Code versions send no type; their permission message says so.
  if (!(NEEDS_YOU.has(type) || (!type && /permission/i.test(message)))) return false;
  fs.mkdirSync(WAIT_DIR(), { recursive: true });
  const file = path.join(WAIT_DIR(), `${d.session_id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ at: now, message }));
  fs.renameSync(tmp, file);
  return true;
}

// The prompt was answered, so the session isn't waiting any more.
function clear(id) {
  try { fs.unlinkSync(path.join(WAIT_DIR(), `${id}.json`)); } catch {}
}

// session ID -> { at, message } for markers newer than sinceMs; older ones are removed.
function markers(sinceMs) {
  const out = new Map();
  let entries;
  try { entries = fs.readdirSync(WAIT_DIR(), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    const id = e.name.slice(0, -5), file = path.join(WAIT_DIR(), e.name);
    if (!SESSION_ID.test(id)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Number.isFinite(m.at) || m.at < sinceMs) { fs.unlinkSync(file); continue; }
      out.set(id, { at: m.at, message: typeof m.message === 'string' ? m.message.slice(0, 160) : '' });
    } catch {}
  }
  return out;
}

function readSettings(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  const d = JSON.parse(text);
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(`${file} is not a JSON object`);
  return d;
}

const isOurs = (h) => typeof h?.command === 'string'
  && (OURS.test(h.command.trim()) || (Array.isArray(h.args) && OURS.test(`${h.args.join(' ')}`)));
const ours = (group) => Array.isArray(group?.hooks) && group.hooks.some(isOurs);
// The list without our hook; anything else sharing a group with it stays.
const without = (list) => list.map((g) => (ours(g) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g))
  .filter((g, i) => !ours(list[i]) || g.hooks.length);

function writeSettings(file, d) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Settings can hold API keys and can be a link into a dotfiles folder: keep both the mode and the link.
  let mode;
  try { file = fs.realpathSync(file); mode = fs.statSync(file).mode & 0o777; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, mode ?? 0o644);
  fs.renameSync(tmp, file);
}

function add(file, events) {
  const d = readSettings(file);
  if (d.hooks !== undefined && (typeof d.hooks !== 'object' || Array.isArray(d.hooks))) throw new Error(`"hooks" in ${file} is not an object`);
  d.hooks = d.hooks || {};
  for (const [event, hook] of Object.entries(events)) {
    const list = Array.isArray(d.hooks[event]) ? without(d.hooks[event]) : [];
    list.push({ matcher: '', hooks: [hook] });
    d.hooks[event] = list;
  }
  writeSettings(file, d);
}

function remove(file) {
  const d = readSettings(file);
  let found = false;
  for (const [event, list] of Object.entries(d.hooks || {})) {
    if (!Array.isArray(list) || !list.some(ours)) continue;
    found = true;
    const kept = without(list);
    if (kept.length) d.hooks[event] = kept;
    else delete d.hooks[event];
  }
  if (!found) return false;
  if (!Object.keys(d.hooks).length) delete d.hooks;
  writeSettings(file, d);
  return true;
}

// Adds (or refreshes) the hooks in Claude Code's user settings, keeping every other setting and hook.
function install(file = SETTINGS(), platform = process.platform) {
  add(file, { Notification: entry(platform), PermissionRequest: { ...entry(platform), timeout: ASK_TIMEOUT } });
  return file;
}

// The same for Codex, when it's used here. Codex runs a new hook only after
// you trust it once with /hooks. Its Windows command form isn't documented
// well enough to write one there.
function installCodex(file = CODEX_HOOKS(), platform = process.platform) {
  if (platform === 'win32' || !fs.existsSync(path.dirname(file))) return null;
  const { type, command } = entry(platform);
  add(file, { PermissionRequest: { type, command: `${command} codex`, timeout: ASK_TIMEOUT, statusMessage: 'Waiting up to a minute for an answer in the office' } });
  return file;
}

const uninstall = (file = SETTINGS()) => remove(file);
const uninstallCodex = (file = CODEX_HOOKS()) => remove(file);

function installed(file = SETTINGS(), event = 'Notification') {
  try { return (readSettings(file).hooks?.[event] || []).some(ours); } catch { return false; }
}

module.exports = { record, clear, markers, install, uninstall, installCodex, uninstallCodex, installed, SETTINGS, CODEX_HOOKS, WAIT_DIR };
