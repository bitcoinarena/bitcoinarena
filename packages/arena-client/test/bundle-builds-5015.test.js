// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5015 (review 1214, 08_client finding 1): tools/bundle.js concatenates every module into one scope, and served-file.js (in the graph
// through census.js since 12-14) declared is32 and utf8 again - contracts.js and nwc.js have them - so the bundler exited 1 and no release
// bundle could be built from the branch. The client source bundles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the client source bundles (no top-level name declared twice) and the bundle carries the census slash-mark rule', () => {
  const out = mkdtempSync(join(tmpdir(), 'bundle-5015-'));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/bundle.js', import.meta.url))], { env: { ...process.env, ARENA_BUNDLE_OUT: out }, encoding: 'utf8' });
  assert.equal(r.status, 0, `bundle.js exited ${r.status}: ${(r.stderr || r.stdout).slice(0, 600)}`);
  assert.match(readFileSync(join(out, 'arena-client.js'), 'utf8'), /readSlashMark/);
});
