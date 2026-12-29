// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7588: a test run cut at its caller's time limit lost what had finished. tools/run-tests.mjs keeps each file's result as the file
// ends, goes on where it stopped, and takes no result for a tree that has changed. Run here on a made-up repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNNER = fileURLToPath(new URL('../../../tools/run-tests.mjs', import.meta.url));
const linux = process.platform === 'linux';

const PACKAGE = (flags = '', before = '') => JSON.stringify({ type: 'module', scripts: { test: `${before}node ../../tools/test-tmp.mjs ${flags}--test --test-timeout=60000 test/*.test.js` } });
/** A test file that notes each time it runs, outside the repository (inside it would be a change of the tree). */
const counted = (name, body) => `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
appendFileSync(process.env.OUT + '/ran', '${name} ');
${body}`;
const GREEN = (name) => counted(name, `test('adds', () => assert.equal(1 + 1, 2));`);
const RED = (name) => counted(name, `test('adds up', () => assert.equal(1 + 1, 3, 'one and one is not three'));`);
/** Ends once OUT/go is there; until then it waits, having noted its process group. */
const WAITS = (name) => counted(name, `test('ends when told', async () => {
  writeFileSync(process.env.OUT + '/waiting', String(process.pid));
  while (!existsSync(process.env.OUT + '/go')) await new Promise((r) => setTimeout(r, 50));
});`);

/** Until `there()` is true, for at most 60 s. */
async function until(there) { for (const end = Date.now() + 60_000; !there() && Date.now() < end;) await new Promise((res) => setTimeout(res, 50)); }

function repository(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'run-tests-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo'), out = join(dir, 'out'), state = join(dir, 'state');
  mkdirSync(out);
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  for (const [path, text] of Object.entries(files)) write(path, text);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], { stdio: 'pipe' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'made up');
  const env = { ...process.env, OUT: out, ARENA_TEST_APPS: '0', XDG_CACHE_HOME: join(dir, 'cache') };
  const run = (args, { flags = [], ...more } = {}) => {
    const r = spawnSync(process.execPath, [...flags, RUNNER, ...args], { cwd: root, env, encoding: 'utf8', timeout: 90_000, ...more });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  /** The files that ran since this was last asked. */
  const ran = () => { const path = join(out, 'ran'); if (!existsSync(path)) return []; const names = readFileSync(path, 'utf8').trim().split(' '); rmSync(path); return names.sort(); };
  return { root, out, state, env, write, git, run, ran };
}

test('each result is kept; the next call runs nothing twice until the tree changes', (t) => {
  const r = repository(t, { 'packages/p/package.json': PACKAGE(), 'packages/p/src.js': 'export const a = 1;\n',
    'packages/p/test/green.test.js': GREEN('green'), 'packages/p/test/red.test.js': RED('red') });
  const call = (...more) => r.run(['packages/*/test/*.test.js', '--state', 'state', ...more]);   // the state inside the repository is no change of it
  let got = call();
  assert.equal(got.code, 1, got.text);
  assert.deepEqual(r.ran(), ['green', 'red']);
  assert.match(got.text, /\n +1 +0 +0 +[\d.]+ +packages\/p\/test\/green\.test\.js\n/);
  assert.match(got.text, /\n +0 +1 +0 +[\d.]+ +packages\/p\/test\/red\.test\.js\n +first: adds up: one and one is not three/);
  assert.match(got.text, /1 green, 1 red, 0 left/);

  got = call();
  assert.equal(got.code, 1, got.text);
  assert.deepEqual(r.ran(), [], 'finished files are not run again');
  assert.match(got.text, /2 finished before on this tree/);
  assert.match(got.text, /1 green, 1 red, 0 left/, 'and their results are still told');

  for (const [change, make] of [['a changed source', () => r.write('packages/p/src.js', 'export const a = 2;\n')], ['the same source changed again', () => r.write('packages/p/src.js', 'export const a = 3;\n')],
    ['a new file', () => r.write('packages/p/new.js', '')], ['a commit', () => { r.git('add', 'packages'); r.git('commit', '-qm', 'next'); }],
    // no file differs from its commit before or after: only the commit tells the two trees apart
    ['a commit between two clean trees', () => { r.write('packages/p/src.js', 'export const a = 4;\n'); r.git('add', 'packages'); r.git('commit', '-qm', 'more'); }]]) {
    make();
    call();
    assert.deepEqual(r.ran(), ['green', 'red'], change);
  }
  call('--again');
  assert.deepEqual(r.ran(), ['green', 'red'], '--again');
  got = r.run(['-', '--state', 'state', '--jobs', '2'], { input: 'packages/p/test/green.test.js\npackages/p/test/red.test.js\n' });
  assert.match(got.text, /2 test files, 2 finished before[^]*1 green, 1 red, 0 left/, got.text);
  assert.deepEqual(r.ran(), [], 'a list on stdin names the same files');
});

test('--for stops in time and says how many are left; --each keeps a file that runs too long as red', { skip: !linux }, (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'test/a.test.js': GREEN('a'), 'test/b.test.js': WAITS('b'), 'test/c.test.js': GREEN('c') });
  const all = ['test/*.test.js', '--state', r.state];
  let got = r.run([...all, '--for', '12']);
  assert.equal(got.code, 3, got.text);
  assert.match(got.text, /1 green, 0 red, 2 left/);
  assert.deepEqual(r.ran(), ['a', 'b']);
  writeFileSync(join(r.out, 'go'), '');
  got = r.run(all);
  assert.equal(got.code, 0, got.text);
  assert.deepEqual(r.ran(), ['b', 'c'], 'only what was left');

  rmSync(join(r.out, 'go'));
  got = r.run([...all, '--again', '--each', '8']);
  assert.equal(got.code, 1, got.text);
  assert.deepEqual(r.ran(), ['a', 'b', 'c'], 'the run goes on after the file it stopped');
  assert.match(got.text, /b\.test\.js\n +first: stopped after 8 s/);
});

test('a stopped run keeps what had finished and leaves no test running', { skip: !linux }, async (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'test/a.test.js': GREEN('a'), 'test/b.test.js': WAITS('b') });
  const p = spawn(process.execPath, [RUNNER, 'test/a.test.js', 'test/b.test.js', '--state', r.state], { cwd: r.root, env: r.env, stdio: 'ignore', timeout: 90_000 });
  const gone = new Promise((res) => p.on('exit', res));
  const waiting = join(r.out, 'waiting');
  await until(() => existsSync(waiting));
  const file = Number(readFileSync(waiting, 'utf8'));
  p.kill('SIGTERM');
  await gone;
  const alive = () => { try { return readFileSync(`/proc/${file}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z'; } catch { return false; } };
  await until(() => !alive());
  assert.equal(alive(), false, 'the test file went with the run');
  r.ran();
  writeFileSync(join(r.out, 'go'), '');
  const got = r.run(['test/a.test.js', 'test/b.test.js', '--state', r.state]);
  assert.equal(got.code, 0, got.text);
  assert.deepEqual(r.ran(), ['b']);
});

test('flags and the steps before them come from the test line of the file\'s package', (t) => {
  const r = repository(t, { 'packages/p/package.json': PACKAGE('--experimental-test-module-mocks ', 'node build.mjs && '), '.gitignore': 'built.js\n',
    'packages/p/build.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('built.js', 'export const built = 7;\\n');\n",
    'packages/p/test/dep.js': 'export const who = () => \'real\';\n',
    'packages/p/test/mocked.test.js': `import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
test('built and mocked', async () => {
  mock.module(new URL('./dep.js', import.meta.url).href, { namedExports: { who: () => 'mocked' } });
  assert.equal((await import('./dep.js')).who(), 'mocked');
  assert.equal((await import('../built.js')).built, 7);
});`, 'other/test/broken.test.js': "import './no-such-file.js';\n" });
  const got = r.run(['packages/p/test/mocked.test.js', 'other/test/broken.test.js', '--state', r.state]);
  assert.equal(got.code, 1, got.text);
  assert.match(got.text, /\n +1 +0 +0 +[\d.]+ +packages\/p\/test\/mocked\.test\.js\n/);
  assert.match(got.text, /broken\.test\.js\n +first: .*(no-such-file|ERR_MODULE_NOT_FOUND)/, 'a file that does not load says why');
  assert.equal(r.run(['no/such/*.test.js']).code, 2);
});

test('a change during the run: the file it ran across is not kept, and no result of the tree before is shown', async (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'src.js': 'export const a = 1;\n', 'test/a.test.js': GREEN('a'), 'test/b.test.js': WAITS('b') });
  const args = ['test/a.test.js', 'test/b.test.js', '--state', r.state];
  const p = spawn(process.execPath, [RUNNER, ...args], { cwd: r.root, env: r.env, timeout: 90_000 });
  let text = '';
  for (const stream of [p.stdout, p.stderr]) stream.on('data', (d) => { text += d; });
  const ended = new Promise((res) => p.on('close', res));
  await until(() => existsSync(join(r.out, 'waiting')));
  r.write('src.js', 'export const a = 2;\n');   // a has passed, b runs
  writeFileSync(join(r.out, 'go'), '');
  assert.equal(await ended, 3, text);
  assert.match(text, /b\.test\.js: the tree changed while it ran, its result is not kept/);
  assert.match(text, /0 green, 0 red, 2 left/, 'a passed on the tree before: no green of this one');
  r.ran();
  r.write('src.js', 'export const a = 1;\n');
  const got = r.run(args);
  assert.equal(got.code, 0, got.text);
  assert.deepEqual(r.ran(), ['b'], 'a was earned on this tree, b ran across the change');
});

test('a result of another node, or of a run with other variables, is not taken', (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'test/a.test.js': GREEN('a') });
  const args = ['test/a.test.js', '--state', r.state];
  for (const [what, more] of [['an ARENA_ variable', { env: { ...r.env, ARENA_FEATURE: '1' } }], ['NODE_OPTIONS', { env: { ...r.env, NODE_OPTIONS: `${r.env.NODE_OPTIONS ?? ''} --no-warnings` } }],
    ['another node', { flags: ["--import=data:text/javascript,Object.defineProperty(process,'version',{value:'v0.0.0'})"] }]]) {
    r.run(args);
    r.ran();
    r.run(args);
    assert.deepEqual(r.ran(), [], `as before: ${what}`);
    const got = r.run(args, more);
    assert.equal(got.code, 0, got.text);
    assert.deepEqual(r.ran(), ['a'], what);
  }
});

test('a changed app pin, ignored link or linked file is a change; what is not checked is said', { skip: process.platform === 'win32' }, (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), '.gitignore': 'apps/\nnode_modules\n', 'apps.lock.json': JSON.stringify({ apps: { one: { copy: 'apps/one' } } }),
    'apps/one/.arena-app.json': '{"commit":"1"}', 'test/a.test.js': GREEN('a') });
  const elsewhere = (name) => join(r.out, name), link = join(r.root, 'node_modules');
  mkdirSync(elsewhere('one'));
  mkdirSync(elsewhere('two'));
  writeFileSync(elsewhere('data'), 'one');
  symlinkSync(elsewhere('one'), link);
  symlinkSync(elsewhere('data'), join(r.root, 'data'));
  const call = () => r.run(['test/a.test.js', '--state', r.state]);
  call();
  r.ran();
  for (const [what, change] of [['an app at another pin', () => r.write('apps/one/.arena-app.json', '{"commit":"2"}')],
    ['an ignored link pointed elsewhere', () => { rmSync(link); symlinkSync(elsewhere('two'), link); }], ['the file behind a link', () => writeFileSync(elsewhere('data'), 'two')]]) {
    change();
    call();
    assert.deepEqual(r.ran(), ['a'], what);
  }
  assert.match(call().text, /1 finished before on this tree \(.*not checked: ignored files, linked folders, .*\)/);
  assert.deepEqual(r.ran(), []);
});

test('a state folder that holds the worktree is refused; one that holds sources hides none of their changes', (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'kept/src.js': 'export const a = 1;\n', 'test/a.test.js': GREEN('a') });
  for (const state of ['.', '..']) {
    const got = r.run(['test/a.test.js', '--state', state]);
    assert.equal(got.code, 2, got.text);
    assert.match(got.text, /holds the worktree/);
  }
  assert.deepEqual(r.ran(), []);
  const call = () => r.run(['test/a.test.js', '--state', 'kept']);
  call();
  r.ran();
  r.write('kept/src.js', 'export const a = 2;\n');
  call();
  assert.deepEqual(r.ran(), ['a']);
});

// kanban #7553: a skipped test leaves its file unproven, so the run says which one and why, and does not end as green
test('a skipped or todo test is named with its reason, and such a run is not complete', (t) => {
  const r = repository(t, { 'package.json': PACKAGE(), 'test/b.test.js': GREEN('b'), 'test/a.test.js': counted('a', `import { describe } from 'node:test';
test('adds', () => assert.equal(1 + 1, 2));
test('needs a browser', { skip: 'PLAYWRIGHT_CORE is not set' }, () => {});
test('gives no reason', (t) => t.skip());
test('is still open', { todo: 'written later' }, () => assert.fail('not yet'));
describe('a whole group', { skip: 'no seat copy' }, () => { test('inside', () => {}); });`) });
  const call = () => r.run(['test/*.test.js', '--state', r.state]);
  for (const [what, ran] of [['the run itself', ['a', 'b']], ['the kept results', []]]) {
    const got = call();
    assert.equal(got.code, 4, `${what}: ${got.text}`);
    assert.deepEqual(r.ran(), ran, what);
    for (const line of ['skipped: needs a browser: PLAYWRIGHT_CORE is not set', 'skipped: gives no reason: no reason given', 'todo: is still open: written later', 'skipped: a whole group: no seat copy']) {
      assert.ok(got.text.includes(`\n  test/a.test.js: ${line}\n`), `${what}: ${line}\n${got.text}`);
    }
    assert.match(got.text, /\n1 green, 0 red, 0 left, 1 file not complete\n/, what);
    assert.doesNotMatch(got.text, /RED/, `${what}: a skip is not red`);
  }
  // a group alone counts no skipped test, and still was not run
  r.write('test/a.test.js', counted('a', `import { describe } from 'node:test';\ndescribe('a whole group', { skip: 'no seat copy' }, () => { test('inside', () => {}); });`));
  assert.equal(call().code, 4, 'a skipped group');
  r.write('test/c.test.js', RED('c'));
  const got = call();
  assert.equal(got.code, 1, `a red file wins: ${got.text}`);
  assert.match(got.text, /1 green, 1 red, 0 left, 1 file not complete/);
});
