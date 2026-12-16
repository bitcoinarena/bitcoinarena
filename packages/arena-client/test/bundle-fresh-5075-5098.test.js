// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5075 & #5098: bundle-fresh.test.js fails (never silently skips) when esbuild is missing, no longer calls
// node_modules a tracked link, and checks verify.html and wallet.html; bundle-verify.js and bundle-wallet.js share bundlePage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PKG = new URL('../', import.meta.url).pathname;

test('#5075: bundle-fresh.test.js fails instead of silently skipping when esbuild is absent, and drops the tracked-link comment', () => {
  const src = readFileSync(join(PKG, 'test/bundle-fresh.test.js'), 'utf8');
  assert.doesNotMatch(src, /tracked link/i, 'stale tracked-link comment removed');
  const env = { ...process.env, ARENA_ESBUILD_BIN: join(PKG, 'node_modules/esbuild/bin/no-such-esbuild') };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', join(PKG, 'test/bundle-fresh.test.js')], { env, encoding: 'utf8' });
  assert.notEqual(r.status, 0, 'missing esbuild must fail bundle-fresh.test.js');
  const out = `${r.stdout}\n${r.stderr}`;
  for (const name of ['arena-curve.js', 'arena-nostr.js', 'verify.html', 'wallet.html']) {
    assert.match(out, new RegExp(`${name.replace('.', '\\.')}: .*is not installed here`), `${name} fails loudly when esbuild is missing`);
  }
});

test('#5098: bundle-verify.js and bundle-wallet.js share bundlePage and produce self-contained HTML into ARENA_BUNDLE_OUT', () => {
  for (const tool of ['tools/bundle-verify.js', 'tools/bundle-wallet.js']) {
    const src = readFileSync(join(PKG, tool), 'utf8');
    assert.match(src, /from '\.\/bundle-page\.js'/, `${tool} imports shared bundle-page.js`);
    assert.match(src, /\bbundlePage\(/, `${tool} delegates to bundlePage`);
    assert.doesNotMatch(src, /\bspawnSync\b/, `${tool} does not duplicate esbuild spawning`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'bundle-page-5098-'));
  try {
    for (const [tool, out, mark] of [
      ['tools/bundle-verify.js', 'verify.html', '/*@VERIFY_PAGE_SCRIPT@*/'],
      ['tools/bundle-wallet.js', 'wallet.html', '/*@WALLET_PAGE_SCRIPT@*/'],
    ]) {
      const r = spawnSync(process.execPath, [join(PKG, tool)], { env: { ...process.env, ARENA_BUNDLE_OUT: dir }, encoding: 'utf8' });
      assert.equal(r.status, 0, `${tool} failed: ${r.stderr}`);
      const html = readFileSync(join(dir, out), 'utf8');
      assert.ok(html.includes('<script>') && !html.includes(mark), `${out} has inline script replacing marker`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
