// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression test for kanban #5180: tools/test-tmp.mjs must not trigger fetch-apps for an unplaced
// optional app, must enforce a deadline when fetching a missing required app, and must keep
// ARENA_TEST_APPS=0 working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const TEST_TMP_SRC = join(REPO_ROOT, 'tools/test-tmp.mjs');

function makeFixture(t, { lock, placed = [], cloned = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'test-tmp-5180-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tools'), { recursive: true });
  copyFileSync(TEST_TMP_SRC, join(dir, 'tools/test-tmp.mjs'));
  copyFileSync(join(REPO_ROOT, 'tools/test-keep-alive.mjs'), join(dir, 'tools/test-keep-alive.mjs'));
  writeFileSync(
    join(dir, 'tools/fetch-apps.mjs'),
    "console.error('STANDIN_FETCH_CALLED:' + process.argv.slice(2).join(','));\nsetTimeout(() => process.exit(2), 15_000);\n",
  );
  writeFileSync(join(dir, 'apps.lock.json'), JSON.stringify(lock, null, 2));
  for (const app of placed) {
    const target = join(dir, app.copy);
    mkdirSync(target, { recursive: true });
    writeFileSync(
      join(target, '.arena-app.json'),
      JSON.stringify({ repo: app.repo, commit: app.commit, files: 1 }),
    );
  }
  for (const name of cloned) mkdirSync(join(dir, '.apps', name, '.git'), { recursive: true });
  return dir;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (!('ARENA_TEST_APPS' in extra)) delete env.ARENA_TEST_APPS;
  if (!('ARENA_TEST_APPS_TIMEOUT_MS' in extra)) delete env.ARENA_TEST_APPS_TIMEOUT_MS;
  return env;
}

test('#5180: unplaced optional app does not invoke fetch-apps and starts tests within seconds', (t) => {
  const req = { repo: 'example/req', commit: '111111111111', copy: 'packages/req', paths: ['/*'] };
  const opt = { repo: 'example/opt', optional: true, commit: '222222222222', copy: 'packages/opt', paths: ['/*'] };
  const dir = makeFixture(t, {
    lock: { apps: { 'arena-app-req': req, 'arena-app-opt': opt } },
    placed: [req],
  });

  const t0 = Date.now();
  const res = spawnSync(
    process.execPath,
    [join(dir, 'tools/test-tmp.mjs'), '-e', "console.log('TEST_STARTED')"],
    { encoding: 'utf8', timeout: 4000, env: cleanEnv() },
  );
  const elapsedMs = Date.now() - t0;

  assert.equal(res.error, undefined, `test-tmp should not hang on optional app (stderr: ${res.stderr.trim()})`);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status} (stderr: ${res.stderr.trim()})`);
  assert.equal(res.stdout.trim(), 'TEST_STARTED');
  assert.equal(res.stderr.includes('STANDIN_FETCH_CALLED'), false, `fetch-apps should not be called: ${res.stderr}`);
  assert.ok(elapsedMs < 3500, `expected start within a few seconds, took ${elapsedMs}ms`);
});

test('#5180: missing required app times out with actionable error naming the app', (t) => {
  const req = { repo: 'example/req', commit: '111111111111', copy: 'packages/req', paths: ['/*'] };
  const dir = makeFixture(t, {
    lock: { apps: { 'arena-app-req': req } },
    placed: [],
  });

  const res = spawnSync(
    process.execPath,
    [join(dir, 'tools/test-tmp.mjs'), '-e', "console.log('SHOULD_NOT_RUN')"],
    { encoding: 'utf8', timeout: 4000, env: cleanEnv({ ARENA_TEST_APPS_TIMEOUT_MS: '500' }) },
  );

  assert.equal(res.error, undefined, `test-tmp should enforce its own timeout before outer guard (stderr: ${res.stderr.trim()})`);
  assert.notEqual(res.status, 0, 'expected non-zero exit on fetch-apps timeout');
  assert.equal(res.stdout.includes('SHOULD_NOT_RUN'), false, 'child test process must not start after timeout');
  assert.match(res.stderr, /arena-app-req/, `timeout error should name the missing app: ${res.stderr}`);
  assert.match(res.stderr, /tools\/setup-worktree\.sh/, `timeout error should mention tools/setup-worktree.sh: ${res.stderr}`);
  assert.match(res.stderr, /ARENA_TEST_APPS=0/, `timeout error should mention ARENA_TEST_APPS=0: ${res.stderr}`);
});

test('#5180: ARENA_TEST_APPS=0 skips fetch-apps even when a required app is missing', (t) => {
  const req = { repo: 'example/req', commit: '111111111111', copy: 'packages/req', paths: ['/*'] };
  const dir = makeFixture(t, {
    lock: { apps: { 'arena-app-req': req } },
    placed: [],
  });

  const res = spawnSync(
    process.execPath,
    [join(dir, 'tools/test-tmp.mjs'), '-e', "console.log('SKIPPED_OK')"],
    { encoding: 'utf8', timeout: 4000, env: cleanEnv({ ARENA_TEST_APPS: '0' }) },
  );

  assert.equal(res.error, undefined, `expected no hang with ARENA_TEST_APPS=0 (stderr: ${res.stderr.trim()})`);
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), 'SKIPPED_OK');
  assert.equal(res.stderr.includes('STANDIN_FETCH_CALLED'), false);
});

test('#5180: an optional app this machine has cloned is still refreshed when its pin moves', (t) => {
  const req = { repo: 'example/req', commit: '111111111111', copy: 'packages/req', paths: ['/*'] };
  const opt = { repo: 'example/opt', optional: true, commit: '222222222222', copy: 'packages/opt', paths: ['/*'] };
  const dir = makeFixture(t, {
    lock: { apps: { 'arena-app-req': req, 'arena-app-opt': opt } },
    placed: [req, { ...opt, commit: '000000000000' }],
    cloned: ['arena-app-opt'],
  });

  const res = spawnSync(
    process.execPath,
    [join(dir, 'tools/test-tmp.mjs'), '-e', "console.log('SHOULD_NOT_RUN')"],
    { encoding: 'utf8', timeout: 4000, env: cleanEnv({ ARENA_TEST_APPS_TIMEOUT_MS: '500' }) },
  );

  assert.match(res.stderr, /STANDIN_FETCH_CALLED:arena-app-opt/, `fetch-apps should be asked for the stale optional app: ${res.stderr}`);
});
