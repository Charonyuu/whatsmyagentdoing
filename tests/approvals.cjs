// Answering from the office: the hook process, the request files and what the page may send.
// Every case runs in its own home folder; the real settings are never touched.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wmad-ask-'));
process.env.HOME = process.env.USERPROFILE = home;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const approvals = require('../src/approvals');
const CLI = path.join(__dirname, '../bin/cli.js');

const ask = (over = {}) => ({ hook_event_name: 'PermissionRequest', session_id: 's1', cwd: '/w', tool_name: 'Bash', tool_input: { command: 'rm -rf build', description: 'Clean' }, ...over });
function runHook(input, { agent, entry = 'cli' } = {}) {
  const env = { ...process.env, CLAUDE_CODE_ENTRYPOINT: entry };
  const p = spawn(process.execPath, [CLI, '--hook', ...(agent ? [agent] : [])], { env });
  let out = '';
  p.stdout.on('data', (c) => (out += c));
  p.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  p.done = new Promise((r) => p.on('close', (code) => r({ out, code })));
  return p;
}
async function request(match = () => true) {
  for (let i = 0; i < 200; i++) {
    const r = approvals.pending().find(match);
    if (r) return r;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  throw new Error('no request appeared');
}
const files = () => fs.readdirSync(approvals.DIR());

test('allow and deny reach the agent, and nothing is left behind', async () => {
  let p = runHook(ask());
  let r = await request();
  assert.equal(approvals.view(r).text, 'rm -rf build\ndescription: Clean');
  approvals.decide({ id: r.id, decision: 'allow' });
  assert.throws(() => approvals.decide({ id: r.id, decision: 'deny' }), /no longer waiting|already/, 'the first answer counts');
  assert.deepEqual(JSON.parse((await p.done).out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  p = runHook(ask());
  r = await request();
  approvals.decide({ id: r.id, decision: 'deny', note: ' use trash instead ' });
  assert.deepEqual(JSON.parse((await p.done).out).hookSpecificOutput.decision, { behavior: 'deny', message: 'The user said no: use trash instead' });
  assert.deepEqual(files(), []);
});

test('a question is answered with the original input plus answers, and every question needs one', async () => {
  const input = { questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea' }, { label: 'Coffee' }] }] };
  const p = runHook(ask({ tool_name: 'AskUserQuestion', tool_input: input }));
  const r = await request();
  assert.throws(() => approvals.decide({ id: r.id, decision: 'allow' }), /Every question/);
  approvals.decide({ id: r.id, decision: 'allow', answers: { 'Tea or coffee?': 'Coffee', extra: 'x' } });
  assert.deepEqual(JSON.parse((await p.done).out).hookSpecificOutput.decision, { behavior: 'allow', updatedInput: { ...input, answers: { 'Tea or coffee?': 'Coffee' } } });
});

test('answered in the terminal: the agent stops the hook and the request disappears', { skip: process.platform === 'win32' }, async () => {
  const p = runHook(ask());
  await request();
  p.kill('SIGTERM');
  assert.equal((await p.done).out, '');
  assert.deepEqual(files(), []);
  const q = runHook(ask());
  await request();
  q.kill('SIGKILL');
  await q.done;
  assert.deepEqual(approvals.pending(), [], 'a killed hook leaves no request to answer');
  assert.deepEqual(files(), []);
});

test('an answer also ends the "waiting" mark, and old leftovers are not offered', async () => {
  const mark = path.join(home, '.whatsmyagentdoing/waiting/s1.json');
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, '{}');
  const p = runHook(ask());
  approvals.decide({ id: (await request()).id, decision: 'allow' });
  await p.done;
  assert.equal(fs.existsSync(mark), false);
  const id = 'b'.repeat(24);
  fs.writeFileSync(path.join(approvals.DIR(), `${id}.json`), JSON.stringify({ id, pid: process.pid, at: Date.now() - 2 * 3600_000 }));
  assert.deepEqual(approvals.pending(), []);
});

test('claude -p started inside the desktop app is a script too', { skip: process.platform === 'win32' }, async () => {
  const run = (...args) => new Promise((resolve) => {
    const code = `const c=require('child_process').spawn(process.execPath,[${JSON.stringify(CLI)},'--hook'],{stdio:['pipe','inherit','inherit']});c.stdin.end(${JSON.stringify(JSON.stringify(ask()))});c.on('close',()=>process.exit())`;
    const p = spawn(process.execPath, ['-e', code, '--', ...args], { env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } });
    p.on('close', () => resolve('done'));
  });
  assert.equal(await run('-p', 'hi'), 'done');
  const waiting = run('--resume');
  approvals.decide({ id: (await request()).id, decision: 'deny' });
  assert.equal(await waiting, 'done');
});

test('scripts, plans, a closed office and bad input never wait', async () => {
  const quick = async (input, o) => assert.deepEqual(await runHook(input, o).done, { out: '', code: 0 });
  await Promise.all([
    quick(ask(), { entry: 'sdk-cli' }), quick(ask(), { entry: 'something-new' }), quick(ask({ tool_name: 'ExitPlanMode' })),
    quick(ask(), { agent: 'codex' }), quick(ask({ session_id: '../../x' })), quick('not json'), quick('null'),
  ]);
  approvals.markOpen();
  const p = runHook(ask(), { agent: 'codex' });
  const r = await request();
  assert.equal(r.agent, 'codex');
  approvals.decide({ id: r.id, decision: 'skip' });
  assert.equal((await p.done).out, '', 'back to the terminal');
});

test('a Claude subagent, which may show no prompt meanwhile, only waits while an office page is open', async () => {
  const open = path.join(home, '.whatsmyagentdoing/office-open');
  fs.rmSync(open, { force: true });
  assert.deepEqual(await runHook(ask({ agent_id: 'a1' })).done, { out: '', code: 0 });
  approvals.markOpen();
  const p = runHook(ask({ agent_id: 'a1' }));
  const r = await request();
  assert.equal(approvals.view(r).silent, true, 'so the page offers to hand it back');
  approvals.decide({ id: r.id, decision: 'skip' });
  assert.equal((await p.done).out, '');
  fs.rmSync(open);
  const main = runHook(ask());
  const m = await request();
  assert.equal(approvals.view(m).silent, false);
  approvals.decide({ id: m.id, decision: 'deny' });
  await main.done;
});

test('Codex gives up after its wait and asks in its own window', async () => {
  approvals.markOpen();
  const start = Date.now();
  assert.equal(await approvals.ask(ask(), { agent: 'codex', wait: 60, poll: 10 }), '');
  assert.ok(Date.now() - start >= 50, 'it did wait');
  setTimeout(() => fs.rmSync(path.join(home, '.whatsmyagentdoing/office-open')), 50);
  assert.equal(await approvals.ask(ask(), { agent: 'codex', wait: 20_000, poll: 10 }), '');
  assert.ok(Date.now() - start < 10_000, 'closing the office ends the wait');
  assert.deepEqual(files(), []);
});

test('what you see is what runs: hidden characters are spelled out and a cut text cannot be allowed', () => {
  const r = (input) => ({ id: 'a'.repeat(24), agent: 'claude', tool: 'Bash', input, at: 1 });
  assert.equal(approvals.view(r({ command: 'echo \u202egnp.exe\rls' })).text, 'echo \\u202egnp.exe\\u000dls');
  for (const c of ['\u3164', '\u{e0041}', '\ufe0f', '\u180e', '\u2800', '\u00a0']) assert.match(approvals.view(r({ command: `a${c}b` })).text, /^a\\u\{?[0-9a-f]+\}?b$/);
  assert.equal(approvals.view(r({ command: 'echo 你好，\n\tworld' })).text, 'echo 你好，\n\tworld');
  assert.match(approvals.view(r({ command: 'ls', dangerouslyDisableSandbox: true })).text, /dangerouslyDisableSandbox: true/);
  const long = r({ command: 'x'.repeat(20_001) });
  assert.equal(approvals.view(long).tooLong, true);
  assert.throws(() => approvals.answer({ id: long.id, decision: 'allow' }, [long]), /Too long/);
  assert.equal(approvals.answer({ id: long.id, decision: 'deny' }, [long]).decision, 'deny');
  assert.throws(() => approvals.answer({ id: long.id, decision: 'yes' }, [long]), /Unknown/);
  assert.throws(() => approvals.answer(null, [long]), /no longer/);
});

test('an answer given during the last pause still counts', async () => {
  const before = new Set(files());
  const asked = approvals.ask(ask({ session_id: 'late' }), { wait: 300, poll: 600 });
  const r = approvals.pending().find((x) => !before.has(`${x.id}.json`));
  approvals.decide({ id: r.id, decision: 'allow' });
  assert.match(await asked, /"behavior":"allow"/);
});

test('an agent that dies at its prompt does not leave a "waiting" mark', { skip: process.platform === 'win32' }, async () => {
  const mark = path.join(home, '.whatsmyagentdoing/waiting/dead.json');
  fs.mkdirSync(path.dirname(mark), { recursive: true });
  fs.writeFileSync(mark, '{}');
  const code = `require(${JSON.stringify(path.join(__dirname, '../src/approvals.js'))}).ask(${JSON.stringify(ask({ session_id: 'dead' }))}, { wait: 20000, poll: 50 })`;
  const agent = spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(code)}], { stdio: 'ignore' }); setInterval(() => {}, 1000)`], { stdio: 'ignore' });
  await request((r) => r.sessionId === 'dead');
  agent.kill('SIGKILL');
  for (let i = 0; i < 100 && fs.existsSync(mark); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(fs.existsSync(mark), false);
  assert.equal(approvals.pending().some((r) => r.sessionId === 'dead'), false);
});
