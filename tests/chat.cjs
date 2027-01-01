const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const page = { window: {} };
for (const f of ['i18n.js', 'chat.js']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), page);
const { I18N, officeChat } = page.window;
const say = (a, b, o = {}, lang = 'en') => JSON.parse(JSON.stringify(officeChat(a, b, I18N[lang], { random: () => 0, ...o })));
const done = { status: 'done', title: 'Fix login', reply: 'Fixed. The crash came from a missing user. Tests pass.', changed: 3, project: 'api', today: { turns: 4 } };
const idle = { status: 'idle', prompt: 'Write the\n guide', reply: 'Old reply.', project: 'docs', today: { turns: 2 } };

test('a finished agent tells what it did and how it went, the other tells its own news', () => {
  assert.deepEqual(say(done, idle), [
    [0, 'Finished a turn on “Fix login”, 3 files changed.'], [1, 'How did it go?'], [0, 'Fixed. The crash came from a missing user.'],
    [1, 'Last thing I worked on was “Write the guide”.'], [0, 'Good to know.']]);
  assert.equal(say(done, { ...idle, project: 'api' }).at(-1)[1], 'I’m in api too.');
});

test('only the side with news opens, and a shared title is said once', () => {
  assert.deepEqual(say({ status: 'idle' }, idle), [[1, 'Last thing I worked on was “Write the guide”.'], [0, 'Good to know.']]);
  assert.deepEqual(say({ status: 'idle' }, { status: 'done' }), []);
  assert.equal(say(done, done).filter(([, t]) => t.includes('Fix login')).length, 1);
});

test('without content there are only counts: no titles, replies or file names', () => {
  const text = JSON.stringify(say(done, idle, { content: false }));
  assert.match(text, /4 turns today/);
  assert.doesNotMatch(text, /login|crash|guide/);
  assert.doesNotMatch(JSON.stringify(say(done, idle, { content: false, clash: { file: 'src/secret.js' } })), /secret/);
});

test('a shared file is called out by name, without its folder', () => {
  for (const file of ['src/server.js', 'C:\\w\\server.js']) assert.equal(say(done, idle, { clash: { file } })[0][1], 'Wait, I changed server.js too!');
  assert.equal(say(done, idle, { clash: { file: null } })[0][1], 'Wait, we both changed the same file!');
});

test('long titles and replies are cut, tables and lists are left out', () => {
  const long = { ...done, title: '很長的標題'.repeat(20), reply: '已更新兩支影片，' + '內容很多'.repeat(40) };
  for (const [, t] of say(long, idle, {}, 'zh-TW')) assert.ok([...t].length < 60, t);
  assert.equal(say({ ...done, reply: '重點整理如下： | 項目 | 內容 | |---|---|' }, idle)[2][1], '重點整理如下');
  assert.equal(say({ ...done, reply: 'Done: - one - two' }, idle)[2][1], 'Done');
  const said = (reply) => say({ ...done, reply }, idle)[2][1];
  assert.equal(said('All tests pass - except the login test, which still fails.'), 'All tests pass - except the login test, which still fails.');
  assert.equal(said('1. Fixed login 2. Added tests'), 'Fixed login');
  assert.equal(said('- Fixed login'), 'Fixed login');
  assert.equal(said('| File | Change |'), 'Good to know.', 'a reply that is only a table is not read out');
  assert.ok(say({ ...done, title: '😀'.repeat(60) }, idle)[0][1].isWellFormed?.() ?? true);
});

test('every language fills in every line', () => {
  assert.equal(I18N.pt.chatTurns(1), 'Hoje já foi 1 turno.');
  for (const [lang, L] of Object.entries(I18N)) {
    for (const s of [done, { ...done, changed: 1 }, { ...done, status: 'interrupted' }, idle]) {
      for (const o of [{}, { content: false }, { clash: { file: 'a.js' } }, { clash: { file: null } }]) {
        for (const [, t] of say(s, { ...idle, project: 'api' }, o, lang)) assert.ok(t && !/undefined|null|\$\{/.test(t), `${lang}: ${t}`);
      }
    }
    assert.ok(L.chatNod.length);
  }
});

test('the server counts the files changed since the last prompt', () => {
  const { snapshot } = require('../src/server');
  const now = Date.now();
  const s = { agent: 'claude', id: 'a', status: 'done', lastEventAt: now, turnStartedAt: now - 1000, cwd: '/w', files: new Map([['/w/old', now - 5000], ['/w/a', now - 500], ['/w/b', now - 10]]) };
  assert.equal(snapshot({ sessions: () => [s] }, {}).sessions[0].changed, 2);
  assert.equal(snapshot({ sessions: () => [{ ...s, files: undefined, turnStartedAt: null }] }, {}).sessions[0].changed, 0);
});
