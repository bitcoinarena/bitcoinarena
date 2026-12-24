// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5828: tests that pass alone went red on a loaded runner with ECONNRESET - the event loop was held past a test seat's 5 s
// keep-alive, and the next POST went out on the socket the seat was closing.
// And the compile cache the wrapper gives the same processes, so that each test file does not compile our sources again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, truncateSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRAPPER = fileURLToPath(new URL('../../../tools/test-tmp.mjs', import.meta.url));

// a node process the run starts itself, as a test starts main.js
const SEAT = `
import { createServer } from 'node:http';
const server = createServer((req, res) => res.end('answered'));
const own = createServer();
own.keepAliveTimeout = 1000;
for (const s of [server, own]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
const post = () => fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body: 'x' }).then((r) => r.text(), (e) => e.cause?.code ?? e.message);
await Promise.all([post(), post(), post()]);
const end = Date.now() + 7000;
while (Date.now() < end);
console.log(JSON.stringify({ afterStall: [await post(), await post(), await post()], own: own.keepAliveTimeout }));
process.exit(0);
`;
const RUN = `require('node:child_process').execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(SEAT)}], { stdio: 'inherit' })`;

test('#5828: a POST after the loop was held 7 s still reaches a test server; a server with its own keep-alive keeps it', () => {
  const env = { ...process.env, ARENA_TEST_APPS: '0' };
  delete env.NODE_OPTIONS;   // what this run's own wrapper added is not what is tested
  const out = execFileSync(process.execPath, [WRAPPER, '-e', RUN], { env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual(JSON.parse(out), { afterStall: ['answered', 'answered', 'answered'], own: 1000 });
});

const SHOW = `console.log(JSON.stringify({ set: process.env.NODE_COMPILE_CACHE ?? null, used: require('node:module').getCompileCacheDir() ?? null, tmp: require('node:os').tmpdir() }))`;
/** What a process of a run over `args` gets; the files named are never read (the run is `-e`). */
function cacheOf(env, ...args) {
  const base = { ...process.env, ARENA_TEST_APPS: '0' };
  for (const name of ['NODE_COMPILE_CACHE', 'NODE_V8_COVERAGE', 'ARENA_TEST_COMPILE_CACHE']) delete base[name];
  return JSON.parse(execFileSync(process.execPath, [WRAPPER, '-e', SHOW, ...args], { env: { ...base, ...env }, encoding: 'utf8', timeout: 60_000 }));
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'compile-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('several test files share a compile cache that goes with the run; a single file gets one that stays, emptied past 256 MiB', (t) => {
  const env = { XDG_CACHE_HOME: scratch(t) };
  for (const files of [['a.test.js', 'b.test.mjs'], ['test/*.test.js']]) {
    const r = cacheOf(env, ...files);
    assert.equal(r.set, join(r.tmp, 'compile-cache'), String(files));
    assert.ok(r.used.startsWith(r.set + sep), `node uses it: ${r.used}`);
    assert.equal(existsSync(r.tmp), false);
  }
  const kept = join(env.XDG_CACHE_HOME, 'arena-test-compile-cache'), old = join(kept, 'other-node', 'entry');
  mkdirSync(join(kept, 'other-node'), { recursive: true });
  writeFileSync(old, 'x');
  const r = cacheOf(env, 'test/a.test.js');
  assert.equal(r.set, kept);
  assert.ok(readdirSync(r.used).length > 0, 'the process wrote what it compiled, and it is still there');
  assert.ok(existsSync(old), 'a small cache is left as it is');
  truncateSync(old, 257 * 1024 * 1024);   // sparse: no disk is used
  const after = cacheOf(env, 'test/a.test.js');
  assert.equal(existsSync(old), false, 'a cache over the limit is emptied');
  assert.ok(readdirSync(after.used).length > 0, 'and used again');
});

test('no compile cache under coverage or with ARENA_TEST_COMPILE_CACHE=0; the caller\'s own is kept', (t) => {
  const dir = scratch(t), env = { XDG_CACHE_HOME: dir };
  for (const [why, more, args] of [['ARENA_TEST_COMPILE_CACHE=0', { ARENA_TEST_COMPILE_CACHE: '0' }, []],
    ['NODE_V8_COVERAGE', { NODE_V8_COVERAGE: join(dir, 'coverage') }, []], ['--experimental-test-coverage', {}, ['--experimental-test-coverage']]]) {
    const r = cacheOf({ ...env, ...more }, ...args, 'test/a.test.js');
    assert.deepEqual([r.set, r.used], [null, null], why);
  }
  assert.equal(cacheOf({ ...env, NODE_COMPILE_CACHE: join(dir, 'own') }, 'test/a.test.js').set, join(dir, 'own'));
});
