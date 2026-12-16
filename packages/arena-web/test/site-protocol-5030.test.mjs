// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5030 (review 1214, 09_pages-website finding 4): the homepage's bond check ran a hand copy of 14 protocol modules from 2026-11-02 and
// a stale arena-curve.js. Each module of src/website/www/js/protocol/ is the byte copy of arena-protocol/src's (tools/site-protocol.mjs
// writes them), every module they import is there, and www/js/arena-curve.js is the client's built one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('the website\'s protocol modules and arena-curve.js are the copies of the protocol\'s and the client\'s (site-protocol.mjs --check)', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../../tools/site-protocol.mjs', import.meta.url)), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
