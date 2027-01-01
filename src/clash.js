'use strict';

// Two agents in one file. An agent in the middle of a turn that has changed a
// file is warned when a different conversation changed the same file since that
// turn began: one of them is now working from an old copy. Subagents count as
// their parent, and separate worktrees have separate paths, so neither warns.

const BUSY = new Set(['thinking', 'tool', 'typing', 'waiting']);
// Map: session -> [{ file, by: [sessions] }]. status(s) is the settled status (server.js view()).
function clashes(sessions, status = (s) => s.status) {
  const byId = new Map(sessions.map((s) => [`${s.agent}:${s.id}`, s]));
  // The conversation a subagent belongs to, however deep it is nested.
  const team = (s) => {
    let id = s.id;
    for (let x = s, n = 0; x?.parentId && n < 20; n++) { id = x.parentId; x = byId.get(`${s.agent}:${id}`); }
    return `${s.agent}:${id}`;
  };
  // Subagents are often hidden, so their parent stands for them.
  const lead = (s) => (s.subagent && byId.get(team(s))) || s;
  const byFile = new Map();
  for (const s of sessions) {
    for (const [file, at] of s.files || []) {
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push({ s, at });
    }
  }
  const out = new Map();
  for (const [file, edits] of byFile) {
    if (edits.length < 2) continue;
    for (const { s, at } of edits) {
      if (!s.turnStartedAt || at < s.turnStartedAt || !BUSY.has(status(s))) continue;
      // The same instant means a forked conversation that copied its history.
      const by = edits.filter((e) => team(e.s) !== team(s) && e.at >= s.turnStartedAt && e.at !== at).map((e) => lead(e.s));
      if (!by.length) continue;
      const shown = lead(s);
      if (!out.has(shown)) out.set(shown, []);
      if (!out.get(shown).some((c) => c.file === file)) out.get(shown).push({ file, by });
    }
  }
  return out;
}

module.exports = { clashes };
