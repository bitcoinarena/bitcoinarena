// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5065 (review 1214, 12_tests-repo finding 1): no CI ran the test suites - core.yml targeted packages/core, packages/protocol and
// branch master (none exist), release.yml ran the installer tests, one arena-node file and dist-fresh; the money guard, bundle-fresh and
// the licence check ran nowhere, so a release could be cut from a stale arena-client.js. Now: ci.yml on every push to the release
// branches and every pull request runs each package's npm test (arena-node in shards), the money guard, the licence check and the two
// freshness tests; the release's test-checks job (which the build needs) runs the guard, the licence check and bundle-fresh before anything is built; core.yml is retired.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { PERF_GUARDS } from '../../arena-node/test/perf-guards.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const wf = (f) => readFileSync(join(repo, '.github/workflows', f), 'utf8');
const code = (t) => t.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

test('ci.yml runs on pushes to the release branches and on pull requests', () => {
  const t = code(wf('ci.yml'));
  assert.match(t, /\bpull_request\b/);
  assert.match(t, /push:[\s\S]*branches:[^\n]*worktree-health-199/);
  assert.match(t, /push:[\s\S]*branches:[^\n]*'2\.0'/);   // quoted: a bare 2.0 is the number 2 to YAML (kanban #7725)
});

// operator 12-25: every merge into the 2.0 line cancelled the run before it, so of 237 push runs 53 ended
test('ci.yml cancels a run in progress for a push to a pull request only: a push to a branch and a pull request marked ready wait for it to end', () => {
  const m = /\nconcurrency:\n {2}group: ci-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ (.+?) \}\} *\n/.exec(code(wf('ci.yml')));
  assert.ok(m, 'cancel-in-progress is an expression on the event, per ref');
  const cancels = new Function('github', `return ${m[1].replace(/([!=])=/g, '$1==')}`);
  const events = [['push'], ['pull_request', 'synchronize'], ['pull_request', 'ready_for_review'], ['workflow_dispatch']];
  assert.deepEqual(events.map(([event_name, action]) => cancels({ event_name, event: { action } })), [false, true, false, false]);
});

test('ci.yml runs npm test in every package that has one, arena-node in shards that cover every test file', () => {
  const t = code(wf('ci.yml'));
  // the apps are not this repository's (kanban #575: placed at their pins by fetch-apps, tested in their own repositories)
  const lock = JSON.parse(readFileSync(join(repo, 'apps.lock.json'), 'utf8'));
  const apps = new Set(Object.values(lock.apps).map((a) => a.copy.split('/').pop()));
  const withTests = readdirSync(join(repo, 'packages')).filter((p) => !apps.has(p) && p !== 'hello-world').filter((p) => {
    try { return !!JSON.parse(readFileSync(join(repo, 'packages', p, 'package.json'), 'utf8')).scripts?.test; } catch { return false; }
  });
  assert.ok(withTests.includes('arena-node') && withTests.includes('arena-protocol'));
  for (const p of withTests.filter((p) => p !== 'arena-node')) assert.match(t, new RegExp(`\\b${p}\\b`), `${p} is in the suite matrix`);
  assert.match(t, /shard:\s*\[([0-9, ]+)\]/);
  const shards = /shard:\s*\[([0-9, ]+)\]/.exec(t)[1].split(',').map((s) => Number(s.trim()));
  const total = Number(/SHARDS:\s*(\d+)/.exec(t)[1]);
  assert.deepEqual(shards, Array.from({ length: total }, (_, i) => i), 'every shard of arena-node runs');
  // tools/pr-tests.mjs answers `npm test` for a run of every file
  assert.match(t, /command=\$\(node \.\.\/\.\.\/tools\/pr-tests\.mjs suite "\$PKG" \$PART\)\n(.*\n)? *sh -c "\$command"\n/);
});

test('ci.yml and the release\'s test-checks job run the money guard, the licence check and the client bundle freshness test', () => {
  const ci = code(wf('ci.yml'));
  for (const re of [/npm run guard/, /license-headers\.py --check/, /test\/bundle-fresh\.test\.js/, /test\/dist-fresh\.test\.mjs/]) assert.match(ci, re, `ci.yml: ${re}`);
  const rel = code(wf('release.yml'));
  const checks = rel.slice(rel.indexOf('\n  test-checks:'), rel.indexOf('\n  build:'));
  for (const re of [/npm run guard/, /license-headers\.py --check/, /test\/bundle-fresh\.test\.js/]) assert.match(checks, re, `release.yml test-checks job: ${re}`);
  assert.match(rel, /\n  build:\n    needs: \[test, test-checks\]/, 'no asset is built before the checks pass');
});

// kanban #5149 (operator decision B): the speed guards of arena-node/test/perf-guards.mjs run in the perf job only. The file lists each job
// prints are taken from ci.yml's own lines, run as CI runs them: a listed file that does not exist, a file in two jobs or in none is red.
test('ci.yml runs every arena-node test file exactly once: the shards skip the speed guards, the perf job runs only them, one at a time', () => {
  const t = code(wf('ci.yml'));
  const job = (name) => { const from = t.indexOf(`\n  ${name}:\n`); assert.ok(from >= 0, `ci.yml has a ${name} job`); const rest = t.slice(from + 1);
    const end = rest.slice(1).search(/\n  [a-z][\w-]*:\n/); return end < 0 ? rest : rest.slice(0, end + 1); };
  const select = (name) => { const m = /^\s*(files=\$\(.*\))\s*$/m.exec(job(name)); assert.ok(m, `the ${name} job picks its files with one files=$(...) line`); return m[1]; };
  const dir = join(repo, 'packages/arena-node');
  const run = (line, env = {}) => execFileSync('bash', ['-ec', `${line}\nprintf '%s\\n' $files`], { cwd: dir, encoding: 'utf8', env: { ...process.env, PR_TESTS: 'all', ...env } })
    .split('\n').filter(Boolean);
  const total = Number(/SHARDS:\s*(\d+)/.exec(t)[1]);
  const shards = Array.from({ length: total }, (_, k) => run(select('node'), { SHARD: String(k), SHARDS: String(total) }));
  const perf = run(select('perf'));
  assert.deepEqual(perf, PERF_GUARDS.map((f) => `test/${f}`), 'the perf job runs the listed speed guards');
  assert.ok(perf.length > 0, 'the perf job names its files (node --test with none would run every file)');
  const all = readdirSync(join(dir, 'test')).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`).sort();
  const ran = [...shards.flat(), ...perf];
  const twice = ran.filter((f, i) => ran.indexOf(f) !== i);
  assert.deepEqual(twice, [], 'no test file runs in two jobs');
  assert.deepEqual([...ran].sort(), all, 'every test file runs in a shard or in the perf job');
  for (const [k, s] of shards.entries()) assert.deepEqual(s.filter((f) => perf.includes(f)), [], `shard ${k} runs no speed guard`);
  const p = job('perf');
  assert.doesNotMatch(p, /matrix:/, 'the perf job is one job, not a matrix');
  assert.match(p, /--test-concurrency=1\b/, 'the perf job runs its files one at a time');
  assert.match(p, /timeout-minutes:\s*\d+/, 'the perf job has a time cap');
});
