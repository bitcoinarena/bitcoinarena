// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7588: a test run cut at its caller's time limit lost what had finished. tools/run-tests.mjs keeps each file's result as the file
// ends, goes on where it stopped, and takes no result for a tree that has changed. Run here on a made-up repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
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
const GREEN = (name) => counted(name, `test('adds', () => assert.equal(1 + 1, 2));\ntest('later', { skip: true }, () => {});`);
const RED = (name) => counted(name, `test('adds up', () => assert.equal(1 + 1, 3, 'one and one is not three'));`);
/** Ends once OUT/go is there; until then it waits, having noted its process group. */
const WAITS = (name) => counted(name, `test('ends when told', async () => {
  writeFileSync(process.env.OUT + '/waiting', String(process.pid));
  while (!existsSync(process.env.OUT + '/go')) await new Promise((r) => setTimeout(r, 50));
});`);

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
  const run = (args, more = {}) => {
    const r = spawnSync(process.execPath, [RUNNER, ...args], { cwd: root, env, encoding: 'utf8', timeout: 90_000, ...more });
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
  assert.match(got.text, /\n +1 +0 +1 +[\d.]+ +packages\/p\/test\/green\.test\.js\n/);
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
  for (const end = Date.now() + 60_000; !existsSync(waiting) && Date.now() < end;) await new Promise((res) => setTimeout(res, 50));
  const file = Number(readFileSync(waiting, 'utf8'));
  p.kill('SIGTERM');
  await gone;
  const alive = () => { try { return readFileSync(`/proc/${file}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z'; } catch { return false; } };
  for (const end = Date.now() + 10_000; alive() && Date.now() < end;) await new Promise((res) => setTimeout(res, 50));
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
