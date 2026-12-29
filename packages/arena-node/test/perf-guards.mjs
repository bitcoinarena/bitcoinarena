// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SPEED GUARDS RUN ON THEIR OWN (kanban #5149, operator decision B): a file here bounds the wall-clock time of some work (the seat's
// thread held, a batch led, a read answered). On a shard runner that shares its cores with the other files of the shard such a bound
// fails with no bug, so ci.yml's node shards skip these files and its perf job runs only them, one file at a time. This module is the one
// list, and it makes both selections, so a file runs in exactly one of them.
// The shards are cut by each file's time in CI (timings.json, kanban #5405), so no shard waits on one that drew the slow files.
//
//     node test/perf-guards.mjs shard <k> <shards>   the arena-node test files of shard k, the speed guards left out
//     node test/perf-guards.mjs perf                 the speed guards
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PERF_GUARDS = [
  'audit-4612.test.js',                       // the seat's check of a game is limited by the clock: no shared cores until kanban #7794
  'audit-4688.test.js',                       // one POST /first-mark holds the seat's thread under 1 s
  'audit-4730.test.js',                       // one landed batch of a watched round holds the seat's thread under 100 ms
  'audit-4798.test.js',                       // one contribution share read under 1 s, 40 under 8 s, 200 at one height under 1.5 s
  'judge-no-host-1326.test.js',               // the seat's check of a game is limited by the clock: no shared cores until kanban #7794
  'stake-lock-timeout-kill.test.js',          // the caller is answered within 1 s of the 500 ms timeout; the tool is killed within the grace
  'vf-2114-variant-pending-budget.test.js',   // a batch with a forged pending list is led inside its interval plus 60 ms a voided k
  'wf1489-r20-hosting-3-3883.test.js',        // the seat's check of a game is limited by the clock: no shared cores until kanban #7794
  'wf1489-r4-hosting-7-2711.test.js',         // the seat's check of a game is limited by the clock: no shared cores until kanban #7794
  'wf1489-r40-hosting-3-3872.test.js',        // the seat's check of a game is limited by the clock: no shared cores until kanban #7794
];

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url));

/** Every arena-node test file, in the order of `LC_ALL=C sort` (the names are ASCII). */
export function testFiles(dir = TEST_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
}

/** The speed guards checked against the test files: each one exists, none twice. */
export function perfFiles(files = testFiles(), guards = PERF_GUARDS) {
  const have = new Set(files);
  const missing = guards.filter((f) => !have.has(f));
  if (missing.length) throw new Error(`perf-guards.mjs lists ${missing.join(', ')}, not a test file of packages/arena-node/test`);
  const twice = guards.filter((f, i) => guards.indexOf(f) !== i);
  if (twice.length) throw new Error(`perf-guards.mjs lists ${twice.join(', ')} twice`);
  return [...guards];
}

/** Each test file's milliseconds in CI, as tools/shard-timings.mjs measured them into the timings.json of the test folder dir. */
export const readTimings = (dir) => new Map(Object.entries(JSON.parse(readFileSync(`${dir}/timings.json`, 'utf8')).files));
export const TIMINGS = readTimings(TEST_DIR);

/** What a test file costs on GitHub beside its tests: its process, and the loading of what it imports (kanban #7671: 43 minutes over 2,874 files). */
export const START_MS = 900;

/**
 * Shard k of n: of the test files that are not speed guards, longest first (a file timings.json lacks counts the median), each goes to the
 * shard with the least time so far, START_MS a file included, the lower shard on a tie. The shard lists its files by name: node --test sorts them, whatever order it is
 * given, and tools/shard-timings.mjs reads a shard's log by this list.
 */
export function shardFiles(k, n, files = testFiles(), guards = PERF_GUARDS, times = TIMINGS) {
  if (!(Number.isInteger(k) && Number.isInteger(n) && n > 0 && k >= 0 && k < n)) throw new Error(`no shard ${k} of ${n}`);
  const perf = new Set(perfFiles(files, guards));
  const cut = files.filter((f) => !perf.has(f));
  const known = cut.filter((f) => times.has(f)).map((f) => times.get(f)).sort((a, b) => a - b);
  const median = known.length ? known[known.length >> 1] : 1;
  const ms = (f) => times.get(f) ?? median;
  const load = new Array(n).fill(0), mine = [];
  for (const f of cut.sort((a, b) => ms(b) - ms(a) || (a < b ? -1 : 1))) {
    const s = load.indexOf(Math.min(...load));
    load[s] += ms(f) + START_MS;
    if (s === k) mine.push(f);
  }
  return mine.sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [what, k, n] = process.argv.slice(2);
  try {
    const files = what === 'perf' ? perfFiles() : what === 'shard' ? shardFiles(Number(k), Number(n)) : null;
    if (!files) throw new Error('usage: node test/perf-guards.mjs shard <k> <shards> | perf');
    process.stdout.write(files.map((f) => `test/${f}\n`).join(''));
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exit(1); }
}
