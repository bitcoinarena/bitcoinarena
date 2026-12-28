#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TEST FILES ONE CI JOB RUNS (kanban #7569): on a pull request those its change can reach (affected-files.mjs), everywhere else, a push to
// the line above all, every file. PR_TESTS in ci.yml is the switch: anything but `affected` and a pull request runs every file as well.
// Each job asks for itself, with the same commits and so the same answer: a job that asked for all would have to wait for a machine first.
// When the choice fails, the job runs every file and says why.
//
//     node tools/pr-tests.mjs node <shard> <shards>    arena-node's files of one shard, one per line; none when the change reaches none
//     node tools/pr-tests.mjs perf                     arena-node's speed guards, the same way
//     node tools/pr-tests.mjs suite <package> [<k>/<n>]  the command that tests another package, run in its folder; with k/n, part k of n of it,
//                                                      cut by measured time as the node shards are (kanban #7772), its files on stderr
//     node tools/pr-tests.mjs browser                  true when the change can reach what the browser job runs: when one of BROWSER is among the files
//     node tools/pr-tests.mjs whole                    true when this run tests every file, so that a push may stand on it (same-tree.mjs)
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { perfFiles, readTimings, shardFiles, testFiles } from '../packages/arena-node/test/perf-guards.mjs';

/** The browser check's own test, through which a change leads to the check, and the test the browser job itself runs in its browser (kanban #7772). */
const BROWSER = ['packages/arena-node/test/browser-check-7799.test.js', 'packages/arena-client/test/tile-words-seen-6259.test.js'];
const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The choice for the checked-out merge of a pull request into its base: affected-files.mjs's { all, tests }. */
async function chooseHere() {
  execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^2'], { stdio: 'ignore' });   // no merge: its first parent is no base
  const { changedBetween, choose, sideOf } = await import('./affected-files.mjs');   // loaded here: it needs arena-node's packages, a full run does not
  return choose(changedBetween('HEAD^1', 'HEAD'), [sideOf('HEAD^1'), sideOf('HEAD')]);
}

/** What this run tests: { tests: null (every file) or a Set of paths, why, failed: the choice could not be made }. */
export async function decide(env, choice = chooseHere) {
  if (env.GITHUB_EVENT_NAME !== 'pull_request') return { tests: null, why: 'no pull request' };
  if (env.PR_TESTS !== 'affected') return { tests: null, why: 'PR_TESTS in ci.yml says so' };
  try {
    const { all, tests } = await choice();
    if (!all && !tests.size) throw new Error('it names no test, not even those of every change');
    return all ? { tests: null, why: all } : { tests: new Set(tests.keys()), why: 'what the change can reach' };
  } catch (e) { return { tests: null, failed: true, why: `the choice failed (${String(e.message).split('\n')[0]})` }; }
}

/** arena-node's files of a shard, or its speed guards (shard null), of those the run tests; relative to the package. */
export function nodeFiles(tests, shard, shards) {
  const mine = (f) => !tests || tests.has(`packages/arena-node/test/${f}`);
  const files = testFiles().filter(mine), guards = perfFiles().filter(mine);
  return (shard === null ? guards : shardFiles(shard, shards, files, guards)).map((f) => `test/${f}`);
}

/** The files of part `k/n` of a package's run, of those the run tests; relative to the package. */
export function partFiles(tests, pkg, part, files = testFiles(`${ROOT}packages/${pkg}/test`), times = readTimings(`${ROOT}packages/${pkg}/test`)) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(part);
  if (!m) throw new Error(`no part ${part}: it is written <k>/<n>`);
  const mine = files.filter((f) => !tests || tests.has(`packages/${pkg}/test/${f}`));
  return shardFiles(m[1] - 1, Number(m[2]), mine, [], times).map((f) => `test/${f}`);
}

/** The command that tests a package: `npm test`, or that script with the run's files (part's, when the run is cut) in the place of its
 * patterns; null when it has none to run. */
export function suiteCommand(tests, pkg, script, part) {
  if (!tests && !part) return 'npm test';
  const words = script.split(' '), ends = words.filter((w) => w.includes('*')).map((w) => w.slice(w.indexOf('*') + 1)), at = `packages/${pkg}/`;
  if (!ends.length) throw new Error(`${pkg}: its test script names no pattern: ${script}`);
  const files = part ?? [...tests].filter((t) => t.startsWith(`${at}test/`) && ends.some((e) => t.endsWith(e))).map((t) => t.slice(at.length)).sort();
  if (!files.length) return null;
  const first = words.findIndex((w) => w.includes('*'));
  return words.flatMap((w, i) => (i === first ? files : w.includes('*') ? [] : [w])).join(' ');
}

export async function main([what, a, b], env, choice) {
  const got = await decide(env, choice), said = got.tests ? `${got.tests.size} test files: ${got.why}` : `every test file: ${got.why}`;
  console.error(said);
  if (what === 'node') return nodeFiles(got.tests, Number(a), Number(b)).join('\n');
  if (what === 'perf') return nodeFiles(got.tests, null).join('\n');
  if (what === 'suite') {
    const { scripts } = JSON.parse(readFileSync(`${ROOT}packages/${a}/package.json`, 'utf8'));
    const part = b ? partFiles(got.tests, a, b) : undefined;
    if (part?.length) console.error(`shard files: ${part.join(' ')}`);   // tools/shard-timings.mjs reads the log by this line
    return suiteCommand(got.tests, a, scripts.test, part) ?? `echo "no test file of ${a}${b ? ` in part ${b}` : ''}: the change reaches none"`;
  }
  if (what === 'browser') return String(!got.tests || BROWSER.some((t) => got.tests.has(t)));
  if (what === 'whole') {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `This run tests ${said}.${got.tests ? ' The merge into the line tests every file.' : ''}\n`);
    return String(!got.tests && !got.failed);   // after a failed choice another job may have made it
  }
  throw new Error('usage: node tools/pr-tests.mjs node <shard> <shards> | perf | suite <package> [<k>/<n>] | browser | whole');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2), process.env).then((out) => console.log(out), (e) => { console.error(e.message); process.exitCode = 1; });
