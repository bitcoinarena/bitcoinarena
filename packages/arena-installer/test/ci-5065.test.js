// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5065 (review 1214, 12_tests-repo finding 1): no CI ran the test suites - core.yml targeted packages/core, packages/protocol and
// branch master (none exist), release.yml ran the installer tests, one arena-node file and dist-fresh; the money guard, bundle-fresh and
// the licence check ran nowhere, so a release could be cut from a stale arena-client.js. Now: ci.yml on every push to the release
// branches and every pull request runs each package's npm test (arena-node in shards), the money guard, the licence check and the two
// freshness tests; the release's test-checks job (which the build needs) runs the guard, the licence check and bundle-fresh before anything is built; core.yml is retired.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const wf = (f) => readFileSync(join(repo, '.github/workflows', f), 'utf8');
const code = (t) => t.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

test('the dead core.yml (packages/core, packages/protocol, branch master) is retired', () => {
  assert.ok(!existsSync(join(repo, '.github/workflows/core.yml')));
});

test('ci.yml runs on pushes to the release branches and on pull requests', () => {
  const t = code(wf('ci.yml'));
  assert.match(t, /\bpull_request\b/);
  assert.match(t, /push:[\s\S]*branches:[^\n]*worktree-health-199/);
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
  assert.match(t, /npm test/);
});

test('ci.yml and the release\'s test-checks job run the money guard, the licence check and the client bundle freshness test', () => {
  const ci = code(wf('ci.yml'));
  for (const re of [/npm run guard/, /license-headers\.py --check/, /test\/bundle-fresh\.test\.js/, /test\/dist-fresh\.test\.mjs/]) assert.match(ci, re, `ci.yml: ${re}`);
  const rel = code(wf('release.yml'));
  const checks = rel.slice(rel.indexOf('\n  test-checks:'), rel.indexOf('\n  build:'));
  for (const re of [/npm run guard/, /license-headers\.py --check/, /test\/bundle-fresh\.test\.js/]) assert.match(checks, re, `release.yml test-checks job: ${re}`);
  assert.match(rel, /\n  build:\n    needs: \[test, test-checks\]/, 'no asset is built before the checks pass');
});
