// Which files each agent changed, and when two agents are in the same one.
const assert = require('node:assert/strict');
const test = require('node:test');
const { newSession, applyClaude, applyCodex, applyGemini, applyOMP, applyAntigravity, applyCopilot } = require('../src/parsers');
const { clashes } = require('../src/clash');
const { snapshot } = require('../src/server');

const T = Date.now() - 60_000;
const iso = (n) => new Date(T + n * 1000).toISOString();
// Windows adds a drive and backslashes to these made-up paths.
const posix = (f) => f.replace(/^[A-Z]:/i, '').replaceAll('\\', '/');
const files = (s) => [...(s.files || new Map()).keys()].map(posix);

test('Claude Code edits count once they succeed', () => {
  const s = newSession('claude', 'a');
  const use = (id, name, input) => applyClaude(s, { type: 'assistant', timestamp: iso(1), cwd: '/w', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, is_error) => applyClaude(s, { type: 'user', timestamp: iso(2), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error }] } });
  use('1', 'Edit', { file_path: '/w/a.ts' }); assert.deepEqual(files(s), []);
  result('1'); assert.deepEqual(files(s), ['/w/a.ts']);
  use('2', 'Write', { file_path: '/w/denied.ts' }); result('2', true);
  use('3', 'Read', { file_path: '/w/read.ts' }); result('3');
  use('4', 'NotebookEdit', { notebook_path: 'n.ipynb' }); result('4');
  assert.deepEqual(files(s), ['/w/a.ts', '/w/n.ipynb']);
});

test('the other logs that name the files they change', () => {
  let s = newSession('codex', 'a');
  const change = (type, status, changes) => applyCodex(s, { type: 'event_msg', timestamp: iso(1), payload: { type, item: { type: 'FileChange', status, changes } } });
  change('item_started', 'in_progress', { '/w/no.ts': {} }); change('item_completed', 'failed', { '/w/no.ts': {} }); change('item_completed', 'completed', { '/w/a.ts': {}, '/w/b.ts': {} });
  assert.deepEqual(files(s), ['/w/a.ts', '/w/b.ts']);
  s = Object.assign(newSession('gemini', 'a'), { cwd: '/w' });
  applyGemini(s, { type: 'gemini', timestamp: iso(1), toolCalls: [{ name: 'replace', status: 'success', args: { file_path: 'a.ts' } }, { name: 'write_file', status: 'cancelled', args: { file_path: 'b.ts' } }] });
  assert.deepEqual(files(s), ['/w/a.ts']);
  s = Object.assign(newSession('omp', 'a'), { cwd: '/w' });
  applyOMP(s, { type: 'message', timestamp: iso(1), message: { role: 'assistant', content: [{ type: 'toolCall', id: '1', name: 'edit', arguments: { path: 'a.ts' } }] } });
  assert.deepEqual(files(s), []);
  applyOMP(s, { type: 'message', timestamp: iso(2), message: { role: 'toolResult', toolCallId: '1' } });
  assert.deepEqual(files(s), ['/w/a.ts']);
  s = Object.assign(newSession('copilot', 'a'), { cwd: '/w' });
  applyCopilot(s, { type: 'tool.execution_start', timestamp: iso(1), data: { toolName: 'edit', arguments: { path: '/w/a.ts' } } });
  assert.deepEqual(files(s), ['/w/a.ts']);
  s = Object.assign(newSession('antigravity', 'a'), { cwd: '/w' });
  applyAntigravity(s, { type: 'PLANNER_RESPONSE', created_at: iso(1), tool_calls: [{ name: 'write_to_file', args: { TargetFile: '"/w/a.ts"' } }] });
  assert.deepEqual(files(s), ['/w/a.ts']);
});

const S = (id, over) => ({ agent: 'claude', id, cwd: '/w', status: 'tool', turnStartedAt: 100, lastEventAt: Date.now(), subagent: false, parentId: null, ...over, files: new Map(Object.entries(over.files)) });
const who = (list) => [...clashes(list)].map(([s, c]) => [s.id, c.map((x) => [x.file, x.by.map((b) => b.id)])]);

test('a warning needs two conversations in one file during a running turn', () => {
  const a = S('a', { files: { '/w/x': 150 } });
  assert.deepEqual(who([a, S('b', { files: { '/w/x': 160 } })]), [['a', [['/w/x', ['b']]]], ['b', [['/w/x', ['a']]]]]);
  assert.deepEqual(who([a, S('b', { status: 'done', files: { '/w/x': 160 } })]), [['a', [['/w/x', ['b']]]]], 'the finished one is not warned');
  assert.deepEqual(who([a, S('b', { status: 'done', turnStartedAt: 10, files: { '/w/x': 50 } })]), [], 'changed before this turn began');
  assert.deepEqual(who([a, S('b', { files: { '/other-worktree/x': 160 } })]), []);
  assert.deepEqual(who([a, S('fork', { files: { '/w/x': 150 } })]), [], 'a fork copies its history, times included');
  assert.deepEqual(who([a, S('sub', { subagent: true, parentId: 'a', files: { '/w/x': 160 } })]), [], 'its own subagent');
  assert.deepEqual(who([S('main', { files: {} }), S('sub', { subagent: true, parentId: 'main', files: { '/w/x': 150 } }), S('b', { status: 'done', files: { '/w/x': 160 } })]),
    [['main', [['/w/x', ['b']]]]], 'shown on the parent');
  assert.deepEqual(who([a, S('main', { status: 'done', files: {} }), S('sub', { subagent: true, parentId: 'main', status: 'done', files: { '/w/x': 160 } })]),
    [['a', [['/w/x', ['main']]]]], 'and named by the parent');
  const nested = [S('main', { files: { '/w/x': 150 } }), S('sub', { subagent: true, parentId: 'main', files: {} }), S('deep', { subagent: true, parentId: 'sub', files: { '/w/x': 160 } })];
  assert.deepEqual(who(nested), [], 'a subagent of a subagent is still the same team');
});

test('the page gets a relative path, and --private gets none', () => {
  const list = [S('a', { files: { '/w/src/x': 150 } }), S('b', { files: { '/w/src/x': 160 } })];
  const get = (privacy) => snapshot({ sessions: () => list }, { privacy }).sessions.find((s) => s.id === 'a').clash.map((c) => ({ ...c, file: c.file && posix(c.file) }));
  assert.deepEqual(get(false), [{ file: 'src/x', by: ['claude:b'] }]);
  assert.deepEqual(get(true), [{ file: null, by: ['claude:b'] }]);
});
