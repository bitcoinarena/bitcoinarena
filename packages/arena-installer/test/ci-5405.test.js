// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5405: ci.yml's arena-node shards were cut by file position, so one drew 19 min of tests and another 11.8. They are cut by each
// file's measured time now (perf-guards.mjs from timings.json), and tools/shard-timings.mjs rebuilds that table from the shards' logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PERF_GUARDS, TIMINGS, shardFiles, testFiles } from '../../arena-node/test/perf-guards.mjs';
import { timesOf, placeTests, testsOf } from '../../../tools/shard-timings.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const ci = readFileSync(join(repo, '.github/workflows/ci.yml'), 'utf8');
const SHARDS = Number(/SHARDS:\s*(\d+)/.exec(ci)[1]);

test('the cut takes the longest file first, each to the shard with the least time, and a file the table lacks counts the median', () => {
  const files = ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'e.test.js', 'new.test.js', 'slow.test.js'];
  const times = new Map([['a.test.js', 100], ['b.test.js', 60], ['c.test.js', 50], ['d.test.js', 40], ['e.test.js', 10], ['slow.test.js', 500]]);
  // without slow (a speed guard): 100 60 50 40 10, median 50, so new runs after c: a→0, b→1, c→1, new→0, d→1, e→0 (a tie, the lower shard)
  assert.deepEqual(shardFiles(0, 2, files, ['slow.test.js'], times), ['a.test.js', 'e.test.js', 'new.test.js']);
  assert.deepEqual(shardFiles(1, 2, files, ['slow.test.js'], times), ['b.test.js', 'c.test.js', 'd.test.js']);
  // starting a file costs START_MS: four files of 10 ms do not all go beside one of 1000 ms (kanban #7671)
  const short = new Map([['a', 1000], ['b', 10], ['c', 10], ['d', 10], ['e', 10]].map(([f, ms]) => [`${f}.test.js`, ms]));
  assert.deepEqual(shardFiles(0, 2, [...short.keys()], [], short), ['a.test.js', 'e.test.js']);
});

test('the real cut: every file in exactly one shard, no speed guard, by name as node --test runs them, the same twice, no shard over the mean plus the longest file', () => {
  const n = SHARDS;
  const shards = Array.from({ length: n }, (_, k) => shardFiles(k, n));
  assert.deepEqual(shards, Array.from({ length: n }, (_, k) => shardFiles(k, n)), 'the cut is deterministic');
  const ran = shards.flat();
  assert.deepEqual([...ran].sort(), testFiles().filter((f) => !PERF_GUARDS.includes(f)), 'each test file that is no speed guard runs once');
  const known = ran.filter((f) => TIMINGS.has(f)).map((f) => TIMINGS.get(f)).sort((a, b) => a - b);
  const median = known[known.length >> 1], w = (f) => TIMINGS.get(f) ?? median;
  for (const s of shards) assert.deepEqual(s, [...s].sort(), 'the list is in the order the log has the files in');
  const sums = shards.map((s) => s.reduce((t, f) => t + w(f), 0)), mean = sums.reduce((a, b) => a + b) / n;
  assert.ok(Math.max(...sums) <= mean + Math.max(...ran.map(w)), `shard sums ${sums.map((x) => Math.round(x / 1000)).join(' ')} s`);
});

test('ci.yml prints each shard\'s files in the form tools/shard-timings.mjs reads back', () => {
  const lines = ci.split('\n').map((l) => l.trim());
  const pick = lines.find((l) => /^files=\$\(node \.\.\/\.\.\/tools\/pr-tests\.mjs node /.test(l)), print = lines.find((l) => /^echo "shard files:"/.test(l));
  assert.ok(pick && print, 'the node job picks its files and prints them');
  const out = execFileSync('bash', ['-ec', `${pick}\n${print}`], { cwd: join(repo, 'packages/arena-node'), encoding: 'utf8', env: { ...process.env, SHARD: '3', SHARDS: String(SHARDS), PR_TESTS: 'all' } });
  assert.deepEqual(testsOf(`2026-12-18T07:52:04.1699639Z ${out}`).listed, shardFiles(3, SHARDS));
});

test('a file\'s time is the median over the runs that had it as the newest run has it; a file that run lacks has none', () => {
  const run = (o) => ({ blobs: new Map(Object.entries(o).map(([f, [blob]]) => [f, blob])), ms: new Map(Object.entries(o).filter(([, [, ms]]) => ms != null).map(([f, [, ms]]) => [f, ms])) });
  const runs = [run({ 'cut': ['b2', 60], 'same': ['b1', 30], 'unplaced': ['b1', null] }), run({ 'cut': ['b1', 500], 'same': ['b1', 10], 'unplaced': ['b1', 7], 'gone': ['b1', 9] }), run({ 'cut': ['b1', 520], 'same': ['b1', 20] })];
  assert.deepEqual([...timesOf(runs)], [['cut', 60], ['same', 20], ['unplaced', 7]]);
});

test('the log reader: top-level tests with their times (todo and failing ones too), the summary\'s files, nested tests and other lines left out', () => {
  const log = [
    '2026-12-18T07:52:38.7281778Z ✔ one (29782.73ms)',
    '2026-12-18T07:52:38.7281778Z   ✔ a nested one (12.5ms)',
    '2026-12-18T07:52:38.7281778Z [lag] the loop was held 1293 ms by something nobody timed',
    '2026-12-18T07:52:38.7281778Z \x1b[31m✖ two (7005.64ms)\x1b[39m',
    '2026-12-18T07:52:38.7281778Z ⚠ three (3420.5ms) # kanban #1489 not yet',
    '2026-12-18T07:52:38.7281778Z ✖ failing tests:',
    '2026-12-18T07:52:38.7281778Z test at test/b.test.js:73:1',
    '2026-12-18T07:52:38.7281778Z ✖ two (7005.64ms)',
  ].join('\n');
  const { tests, failedIn, listed } = testsOf(log);
  assert.deepEqual(tests, [{ name: 'one', ms: 29782.73 }, { name: 'two', ms: 7005.64 }, { name: 'three', ms: 3420.5 }]);
  assert.deepEqual([...failedIn], [['two', 'test/b.test.js']]);
  assert.equal(listed, null);
});

test('the placing: each listed file takes one run of tests in order; a test named at run time joins its neighbours; a name in two files goes by order', () => {
  const tests = ['a1', 'shared', 'built at run time', 'c1', 'only-dynamic', 'd1'].map((name) => ({ name, ms: 1 }));
  const runners = new Map([['a1', new Set(['a.test.js'])], ['shared', new Set(['a.test.js', 'd.test.js'])], ['c1', new Set(['c.test.js'])], ['d1', new Set(['d.test.js'])]]);
  const placed = placeTests(tests, runners, ['a.test.js', 'c.test.js', 'x.test.js', 'd.test.js']);
  assert.deepEqual(placed.slice(0, 2), ['a.test.js', 'a.test.js']);
  assert.ok(['a.test.js', 'c.test.js'].includes(placed[2]));
  assert.deepEqual(placed.slice(3), ['c.test.js', 'x.test.js', 'd.test.js'], 'a file whose names no source holds still takes its test');
});
