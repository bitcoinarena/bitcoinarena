// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7569: a pull request's CI run tests only the files its change can reach, every other run and every doubt all of them (tools/pr-tests.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALWAYS, choose, sideFrom, wordsOf } from '../../../tools/affected-files.mjs';
import { decide, main, nodeFiles, partFiles, suiteCommand } from '../../../tools/pr-tests.mjs';
import { PERF_GUARDS, shardFiles } from '../../arena-node/test/perf-guards.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const PR = { GITHUB_EVENT_NAME: 'pull_request', PR_TESTS: 'affected' };
const NODE = ['packages/arena-node/test/zap.test.js', 'packages/arena-node/test/world-slot.test.js', `packages/arena-node/test/${PERF_GUARDS[0]}`];
const some = (...tests) => async () => ({ all: null, tests: new Map(tests.map((t) => [t, 'a change'])) });
const never = () => assert.fail('nothing is to be chosen here');
/** main() without its line on stderr. */
async function said(args, env, choice) {
  const { error } = console;
  console.error = () => {};
  try { return await main(args, env, choice); } finally { console.error = error; }
}

test('only a pull request with the switch on `affected` runs a part; a rule that takes everything and a choice that fails run all', async () => {
  for (const env of [{ ...PR, GITHUB_EVENT_NAME: 'push' }, { ...PR, GITHUB_EVENT_NAME: 'workflow_dispatch' }, { ...PR, PR_TESTS: 'all' }, { GITHUB_EVENT_NAME: 'pull_request' }, {}])
    assert.equal((await decide(env, never)).tests, null, JSON.stringify(env));
  assert.deepEqual([...(await decide(PR, some(...NODE))).tests], NODE);
  assert.deepEqual(await decide(PR, async () => ({ all: 'CI: .github/x', tests: new Map() })), { tests: null, why: 'CI: .github/x' });
  assert.deepEqual(await decide(PR, async () => { throw new Error('bad object\nmore'); }), { tests: null, failed: true, why: 'the choice failed (bad object)' });
  assert.equal((await decide(PR, some())).tests, null, 'a choice without the tests of every change is no choice');
});

test('as a job runs it, in its package\'s folder on the merge of a pull request: the changed test and the tests of every change', () => {
  const at = mkdtempSync(join(tmpdir(), 'pr-tests-')), git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...a], { cwd: at, stdio: 'ignore' });
  const commit = (files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(at, p)), { recursive: true }); writeFileSync(join(at, p), text); } git('add', '-A'); git('commit', '-qm', 'x'); };
  const ask = (pkg, ...args) => execFileSync(process.execPath, [`${repo}tools/pr-tests.mjs`, ...args], { cwd: join(at, 'packages', pkg), encoding: 'utf8', env: { ...process.env, ...PR, GITHUB_STEP_SUMMARY: '' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const mine = 'packages/arena-installer/test/mine.test.js', of = (pkg) => ALWAYS.filter((t) => t.startsWith(`packages/${pkg}/`)).map((t) => t.slice(`packages/${pkg}/`.length));
  try {
    git('init', '-q', '-b', 'line');
    commit({ ...Object.fromEntries(ALWAYS.map((p) => [p, ''])), [mine]: '1;', 'packages/arena-installer/test/other.test.js': '' });
    git('switch', '-qc', 'pr'); commit({ [mine]: '2;', 'packages/arena-installer/test/zoé.test.js': '' });   // git quotes such a name in its lists
    git('switch', '-q', 'line'); commit({ 'packages/arena-installer/test/other.test.js': '3;' });
    git('merge', '-q', '--no-ff', '-m', 'merge', 'pr');
    assert.equal(ask('arena-installer', 'suite', 'arena-installer').replace(/^.* --test-timeout=\d+ /, ''), [...of('arena-installer'), 'test/mine.test.js', 'test/zoé.test.js'].sort().join(' '));
    assert.deepEqual(ask('arena-node', 'node', '0', '1').split('\n'), of('arena-node').sort());
    assert.equal(ask('arena-node', 'whole'), 'false');
  } finally { rmSync(at, { recursive: true }); }
});

test('a push may stand on a run of every file only: not on a part, nor on a run whose choice failed here and may have been made in another job', async () => {
  const whole = (env, choice) => said(['whole'], env, choice);
  assert.equal(await whole({ ...PR, PR_TESTS: 'all' }, never), 'true');
  assert.equal(await whole(PR, async () => ({ all: 'a lock file', tests: new Map() })), 'true');
  assert.equal(await whole(PR, some(...NODE)), 'false');
  assert.equal(await whole(PR, async () => { throw new Error('x'); }), 'false');
});

test('the shards and the speed guards share the chosen files of arena-node, each in one job; with none chosen they are empty', () => {
  const chosen = new Set([...NODE, 'packages/arena-client/test/lobby.test.js']);
  const shards = Array.from({ length: 8 }, (_, k) => nodeFiles(chosen, k, 8));
  assert.deepEqual(shards.flat().sort(), ['test/world-slot.test.js', 'test/zap.test.js']);
  assert.deepEqual(nodeFiles(chosen, null), [`test/${PERF_GUARDS[0]}`]);
  assert.deepEqual([nodeFiles(new Set(), 0, 8), nodeFiles(new Set(), null)], [[], []]);
  assert.deepEqual([nodeFiles(null, 3, 8), nodeFiles(null, null)], [shardFiles(3, 8), PERF_GUARDS].map((l) => l.map((f) => `test/${f}`)), 'every file, as before');
});

test('a package runs its own test script with the chosen files in the place of its patterns, its builds first; every file is npm test', async () => {
  const web = 'node tools/build.mjs && node ../../tools/test-tmp.mjs --test --test-timeout=120000 test/*.test.mjs test/*.test.js';
  const chosen = new Set(['packages/arena-web/test/b.test.js', 'packages/arena-web/test/a.test.mjs', 'packages/arena-client/test/c.test.js']);
  assert.equal(suiteCommand(chosen, 'arena-web', web), 'node tools/build.mjs && node ../../tools/test-tmp.mjs --test --test-timeout=120000 test/a.test.mjs test/b.test.js');
  assert.equal(suiteCommand(null, 'arena-web', web), 'npm test');
  assert.equal(suiteCommand(chosen, 'arena-installer', 'node --test test/*.test.js'), null);
  assert.throws(() => suiteCommand(chosen, 'arena-web', 'node --test'), /names no pattern/, 'a script that would run every file is not run as a part');
  const matrix = /package: \[([^\]]+)\]/.exec(readFileSync(`${repo}.github/workflows/ci.yml`, 'utf8'))[1].split(', ');
  for (const pkg of matrix) {
    assert.match(await said(['suite', pkg], PR, some(`packages/${pkg}/test/x.test.js`)), / test\/x\.test\.js$/, pkg);
    assert.match(await said(['suite', pkg], PR, some('packages/none/test/x.test.js')), /^echo "no test file of /, pkg);
  }
});

test('the parts ci.yml names for arena-client are together its whole test list, no file twice, its builds first; a part with no file starts no test', async () => {
  const parts = [...readFileSync(`${repo}.github/workflows/ci.yml`, 'utf8').matchAll(/\{ package: arena-client, part: (\S+) \}/g)].map((m) => m[1]);
  const all = readdirSync(`${repo}packages/arena-client/test`).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`).sort();
  const commands = async (env, choice) => { const got = []; for (const part of parts) got.push(await said(['suite', 'arena-client', part], env, choice)); return got; };
  const filesOf = (command) => command.split(' ').filter((w) => w.startsWith('test/'));
  const whole = await commands({}, never);
  for (const c of whole) assert.match(c, /^node tools\/bundle\.js && node tools\/bundle-curve\.js && node \.\.\/\.\.\/tools\/test-tmp\.mjs --test --test-timeout=120000 test\//);
  assert.deepEqual(whole.flatMap(filesOf).sort(), all);
  const one = await commands(PR, some(`packages/arena-client/${all[0]}`));
  assert.deepEqual(one.flatMap(filesOf), [all[0]]);
  const none = await commands(PR, some('packages/none/test/x.test.js'));
  for (const c of [...one, ...none].filter((c) => !filesOf(c).length))
    assert.match(execFileSync('sh', ['-c', c], { encoding: 'utf8' }), /^no test file of arena-client in part \d\/\d: the change reaches none\n$/);
  assert.equal(none.flatMap(filesOf).length, 0);
  // a new file has no time yet
  const files = ['a.test.js', 'b.test.js', 'new.test.js'], times = new Map([['a.test.js', 5], ['b.test.js', 5]]);
  assert.deepEqual(parts.flatMap((p) => partFiles(null, 'arena-client', p, files, times)).sort(), files.map((f) => `test/${f}`));
});

test('ci.yml: the switch is one line, and a job left without files starts no test: node --test with no file named runs them all', () => {
  const ci = readFileSync(`${repo}.github/workflows/ci.yml`, 'utf8');
  assert.equal(ci.match(/^ {2}PR_TESTS: (affected|all)$/gm)?.length, 1);
  assert.equal(ci.match(/PR_TESTS:/g).length, 1);
  for (const what of ['node "$SHARD" "$SHARDS"', 'perf']) {
    const from = ci.indexOf(`files=$(node ../../tools/pr-tests.mjs ${what})`);
    assert.ok(from > 0, what);
    const block = ci.slice(from, ci.indexOf('$files\n', ci.indexOf('test-tmp.mjs', from)) + 7);
    const run = block.replace(/^ +/gm, '').replace(/^files=.*$/m, 'files=').replace(/^node .*$/m, 'echo STARTED');
    assert.doesNotMatch(execFileSync('bash', ['-ec', run], { encoding: 'utf8' }), /STARTED/, what);
    assert.match(execFileSync('bash', ['-ec', run.replace('files=', 'files=test/a.test.js')], { encoding: 'utf8' }), /STARTED/, what);
  }
});

// kanban #7799: the way from the page to the check is read from the files here, so a check that no longer names its page is red, and not a job that never runs
test('the browser job runs for a change of the page, the client, the check or the test it runs, and not for another', async () => {
  const under = (dir) => readdirSync(repo + dir).filter((f) => /\.m?js$/.test(f)).map((f) => `${dir}/${f}`), at = 'packages/arena-node/tools/browser-check', own = 'packages/arena-node/test/browser-check-7799.test.js', seen = 'packages/arena-client/test/tile-words-seen-6259.test.js';
  const read = [own, seen, ...under(at), 'tools/build-arena-page.mjs', 'src/arena-ui/index.html', ...under('packages/arena-client/src')], other = 'packages/arena-installer/src/service.js';
  const side = sideFrom([...read, ...ALWAYS, other, 'packages/arena-installer/test/service.test.js'], new Map([...read.map((p) => [p, wordsOf(p, readFileSync(repo + p, 'utf8'))]), ['packages/arena-installer/test/service.test.js', wordsOf('packages/arena-installer/test/service.test.js', "import '../src/service.js';")]]));
  const browser = (path) => said(['browser'], PR, async () => { const got = choose([path], [side]); assert.equal(got.all, null, `${path}: ${got.all}`); return got; });
  for (const path of ['src/arena-ui/index.html', 'packages/arena-client/src/page-lock.js', `${at}/check.mjs`, seen]) assert.equal(await browser(path), 'true', path);
  assert.equal(await browser(other), 'false');
});
