// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5132: a test file that never ends held a whole CI shard until the 45 min job cap, and the log never named it. tools/test-tmp.mjs
// names each file still running after ARENA_TEST_FILE_WARN_S and stops it, with its whole process tree, after ARENA_TEST_FILE_LIMIT_S.
// Three fixtures: one ends, one leaves a listening server open after its test passes (#5164), one awaits forever with a seat that ignores
// SIGTERM.
//
// And a run whose wrapper was killed leaves its folder: the next run removes it, and nothing else.
//
//     (from packages/arena-installer) node --test test/test-tmp-hang-guard-5132.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readlinkSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRAPPER = fileURLToPath(new URL('../../../tools/test-tmp.mjs', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../tools/test-tmp-fixtures/', import.meta.url));
const linux = process.platform === 'linux';

/** Runs the wrapper on the fixtures in a process group of its own; past `deadline` ms the whole group is killed. Two files at a time, as on a
 *  machine with more than two cores, so the two hung files hang together. The caller kills what is left (`r.kill`) after its asserts. */
function run(files, env, deadline, whileRunning, flags = []) {
  const out = mkdtempSync(join(tmpdir(), 'hang-guard-'));
  const childEnv = { ...process.env, ARENA_TEST_APPS: '0', HANG_FIXTURE_OUT: out };
  delete childEnv.NODE_TEST_CONTEXT;   // the outer runner's: with it the inner `node --test` would report to us as its parent
  Object.assign(childEnv, env);
  const t0 = Date.now();
  const p = spawn(process.execPath, [WRAPPER, '--test', '--test-concurrency=2', ...flags, ...files], { cwd: FIXTURES, detached: true, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  p.stdout.on('data', (d) => { text += d; });
  p.stderr.on('data', (d) => { text += d; });
  return new Promise((resolve) => {
    const kill = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(kill, deadline);
    whileRunning?.(p, out);
    p.on('close', (code, signal) => {
      clearTimeout(timer);
      const recorded = Object.fromEntries(readdirSync(out).map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(out, f), 'utf8'))]));
      resolve({ code, signal, secs: (Date.now() - t0) / 1000, text, recorded, group: p.pid, kill });
    });
  });
}

const alive = (pid) => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; } catch { return false; } };
const groupLeft = (pgid) => readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => {
  try { const s = readFileSync(`/proc/${d}/stat`, 'utf8'); return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[2]) === pgid && alive(d); } catch { return false; }
});
const listens = (port) => new Promise((resolve) => {
  const s = connect(port, '127.0.0.1');
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

test('a hung file is named and stopped with its process tree; the run goes on, ends non-zero and leaves nothing behind', { skip: !linux }, async (t) => {
  const LIMIT = 6;
  const r = await run(['ends.test.mjs', 'server-left-open.test.mjs', join(FIXTURES, 'awaits-forever.test.mjs')],   // one path absolute
    { ARENA_TEST_FILE_WARN_S: '2', ARENA_TEST_FILE_LIMIT_S: String(LIMIT) }, 60_000);
  t.after(r.kill);   // after the asserts: they check that nothing was left
  assert.ok(r.secs < LIMIT + 10, `the wrapper ended after ${r.secs} s:\n${r.text}`);
  assert.notEqual(r.code, 0, r.text);
  assert.match(r.text, /✔ ends normally/, 'the first file\'s pass is still reported');
  for (const f of ['server-left-open.test.mjs', 'awaits-forever.test.mjs']) {
    assert.match(r.text, new RegExp(`\\[hang-guard\\] still running after \\d+ s: ${f}`));
    assert.match(r.text, new RegExp(`\\[hang-guard\\] HUNG: ${f} ran \\d+ s, stopped`));
  }
  assert.doesNotMatch(r.text, /hang-guard.*ends\.test\.mjs/, 'the file that ended is never reported');
  const { seat, ports } = r.recorded['awaits-forever'];
  assert.match(r.text, new RegExp(`pid ${seat} listening on ${ports[0]}`), 'the stop names the seat and its port');
  assert.doesNotMatch(r.text, /createServer|inline-source-marker/, 'a process is named by its executable only, never its argv (it can hold secrets)');
  const guard = r.text.split('\n').filter((l) => l.startsWith('[hang-guard]')).join('\n');
  assert.ok(!guard.includes(FIXTURES), `a test file given by an absolute path is named below the working directory:\n${guard}`);
  assert.match(r.text.trim().split('\n').at(-1), /^\[hang-guard\] stopped 2 hung test files: (server-left-open|awaits-forever)\.test\.mjs (server-left-open|awaits-forever)\.test\.mjs$/);
  const pids = Object.values(r.recorded).flatMap((x) => [x.pid, x.seat].filter(Boolean));
  assert.deepEqual(pids.filter(alive), [], 'no process of the run is left');
  assert.deepEqual(groupLeft(r.group), [], 'nothing is left in the run\'s process group');
  for (const port of Object.values(r.recorded).flatMap((x) => x.ports ?? [])) assert.equal(await listens(port), false, `port ${port} still listens`);
  assert.ok(Object.values(r.recorded).every((x) => !existsSync(x.tmp)), 'the TMPDIR of the run is removed after a stop');
});

test('ARENA_TEST_FILE_LIMIT_S=0 turns the stop off; the report stays on', { skip: !linux }, async (t) => {
  const r = await run(['awaits-forever.test.mjs'], { ARENA_TEST_FILE_WARN_S: '1', ARENA_TEST_FILE_LIMIT_S: '0' }, 6_000);
  t.after(r.kill);
  assert.equal(r.signal, 'SIGKILL', `the wrapper ended on its own:\n${r.text}`);
  assert.match(r.text, /\[hang-guard\] still running after \d+ s: awaits-forever\.test\.mjs/);
  assert.doesNotMatch(r.text, /HUNG/);
});

test('a Ctrl-C (SIGINT to the run\'s process group) still ends the run and removes its TMPDIR', { skip: !linux }, async (t) => {
  const r = await run(['server-left-open.test.mjs'], {}, 30_000, (p, out) => {
    const poll = setInterval(() => { if (existsSync(join(out, 'server-left-open.json'))) { clearInterval(poll); process.kill(-p.pid, 'SIGINT'); } }, 100);
    p.on('close', () => clearInterval(poll));
  });
  t.after(r.kill);
  assert.ok(r.secs < 15, `the wrapper ended after ${r.secs} s:\n${r.text}`);
  assert.notEqual(r.signal, 'SIGKILL', r.text);
  assert.equal(existsSync(r.recorded['server-left-open'].tmp), false);
  assert.equal(alive(r.recorded['server-left-open'].pid), false);
});

for (const [how, flags, env] of [['--test-isolation=none', ['--test-isolation=none'], {}], ['NODE_OPTIONS=--test_isolation=none', [], { NODE_OPTIONS: '--test_isolation=none' }],
  ['--test-isolation=none, run inside another node --test', ['--test-isolation=none'], { NODE_TEST_CONTEXT: 'child-v8' }]]) {
  test(`without isolation (${how}) the tests' own helpers are never taken for test files`, { skip: !linux }, async (t) => {
    const r = await run(['inline-helper.test.mjs'], { ARENA_TEST_FILE_WARN_S: '1', ARENA_TEST_FILE_LIMIT_S: '2', ...env }, 30_000, undefined, flags);
    t.after(r.kill);
    assert.equal(r.code, 0, r.text);
    assert.doesNotMatch(r.text, /hang-guard/);
  });
}

/** A temporary folder for wrappers to sweep, and the next run over it. */
function sweptFolder(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'sweep-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const env = { ...process.env, ARENA_TEST_APPS: '0', TMPDIR: tmp };
  return { tmp, env, nextRun: () => execFileSync(process.execPath, [WRAPPER, '-e', '0'], { env, timeout: 30_000 }) };
}
/** A record as the wrapper writes it, with owners that are not there unless one is named. */
const record = (...owners) => `${readlinkSync('/proc/self/ns/pid')}\n${(owners.length ? owners : ['999999999 1']).map((o) => `${o}\n`).join('')}`;
function runFolder(tmp, name, text) {
  const folder = join(tmp, name);
  mkdirSync(folder);
  if (text !== undefined) writeFileSync(join(folder, '.arena-runner'), text);
  return folder;
}

test('a run removes the folder of a killed run, and keeps one whose wrapper or node is alive', { skip: !linux }, async (t) => {
  const { env, nextRun } = sweptFolder(t);
  const p = spawn(process.execPath, [WRAPPER, '-e', "console.log(require('node:os').tmpdir()); setInterval(() => {}, 1000)"],
    { env, detached: true, stdio: ['ignore', 'pipe', 'inherit'], timeout: 60_000 });
  const killAll = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch {} };
  t.after(killAll);
  const folder = String((await once(p.stdout, 'data', { signal: AbortSignal.timeout(30_000) }))[0]).trim();
  nextRun();
  assert.ok(existsSync(folder), 'a live run keeps its folder');
  const wrapperGone = once(p, 'exit');
  p.kill('SIGKILL');
  await wrapperGone;
  nextRun();
  assert.ok(existsSync(folder), 'its node still runs');
  const nodeGone = once(p, 'close');   // node holds the pipe
  killAll();
  await nodeGone;
  assert.ok(existsSync(folder), 'a killed run leaves its folder');
  nextRun();
  assert.equal(existsSync(folder), false);
});

test('a run removes only what it can tell for a dead run of this user and pid namespace, and follows no link', { skip: !linux }, (t) => {
  const { tmp, nextRun } = sweptFolder(t);
  const me = `${process.pid} ${readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1).split(' ')[19]}`;
  runFolder(tmp, 'arena-test-no-record');
  runFolder(tmp, 'arena-test-empty-record', '');
  runFolder(tmp, 'arena-test-cut-record', record().slice(0, -1));
  runFolder(tmp, 'arena-test-namespace', record().replace(/pid:\[\d+\]/, 'pid:[1]'));
  runFolder(tmp, 'arena-test-one-alive', record('999999999 1', me));
  runFolder(tmp, 'other-program', record());
  const target = runFolder(tmp, 'target', record());
  symlinkSync(target, join(tmp, 'arena-test-link'));
  symlinkSync(join(target, '.arena-runner'), join(runFolder(tmp, 'arena-test-linked-record'), '.arena-runner'));
  const kept = readdirSync(tmp).sort();
  symlinkSync(target, join(runFolder(tmp, 'arena-test-dead', record()), 'link'));
  runFolder(tmp, 'arena-test-pid-used-again', record(`${process.pid} 1`));
  nextRun();
  assert.deepEqual(readdirSync(tmp).sort(), kept);
  assert.deepEqual(readdirSync(target), ['.arena-runner'], 'what a link pointed to is untouched');
});

test('one run removes at most 8 folders', { skip: !linux }, (t) => {
  const { tmp, nextRun } = sweptFolder(t);
  for (let i = 0; i < 10; i++) runFolder(tmp, `arena-test-${i}`, record());
  nextRun();
  assert.equal(readdirSync(tmp).length, 2);
  nextRun();
  assert.deepEqual(readdirSync(tmp), []);
});
