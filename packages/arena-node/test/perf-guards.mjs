// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SPEED GUARDS RUN ON THEIR OWN (kanban #5149, operator decision B): a file here bounds the wall-clock time of some work (the seat's
// thread held, a batch led, a read answered). On a shard runner that shares its cores with the other files of the shard such a bound
// fails with no bug, so ci.yml's node shards skip these files and its perf job runs only them, one file at a time. This module is the one
// list, and it makes both selections, so a file runs in exactly one of them.
//
//     node test/perf-guards.mjs shard <k> <shards>   the arena-node test files of shard k, the speed guards left out (split by position)
//     node test/perf-guards.mjs perf                 the speed guards
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PERF_GUARDS = [
  'audit-4688.test.js',                       // one POST /first-mark holds the seat's thread under 1 s
  'audit-4730.test.js',                       // one landed batch of a watched round holds the seat's thread under 100 ms
  'audit-4798.test.js',                       // one contribution share read under 1 s, 40 under 8 s, 200 at one height under 1.5 s
  'stake-lock-timeout-kill.test.js',          // the caller is answered within 1 s of the 500 ms timeout; the tool is killed within the grace
  'vf-2114-variant-pending-budget.test.js',   // a batch with a forged pending list is led inside its interval plus 60 ms a voided k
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

/** Shard k of n: the test files that are not speed guards, those whose position modulo n is k. */
export function shardFiles(k, n, files = testFiles(), guards = PERF_GUARDS) {
  if (!(Number.isInteger(k) && Number.isInteger(n) && n > 0 && k >= 0 && k < n)) throw new Error(`no shard ${k} of ${n}`);
  const perf = new Set(perfFiles(files, guards));
  return files.filter((f) => !perf.has(f)).filter((_, i) => i % n === k);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [what, k, n] = process.argv.slice(2);
  try {
    const files = what === 'perf' ? perfFiles() : what === 'shard' ? shardFiles(Number(k), Number(n)) : null;
    if (!files) throw new Error('usage: node test/perf-guards.mjs shard <k> <shards> | perf');
    process.stdout.write(files.map((f) => `test/${f}\n`).join(''));
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exit(1); }
}
