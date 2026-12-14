// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5058 (review 1214, 11_games-sdk finding 9): `npm test` globbed test/*.test.mjs only, so the 36 test/*.test.js files (the
// explorer and faucet Worker tests, the wf1489 refutations) ran nowhere. Every test file in test/ is one the script runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('npm test names every test file of arena-web/test', () => {
  const script = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test;
  const globs = script.split(/\s+/).filter((w) => w.startsWith('test/') && w.includes('*'))
    .map((g) => new RegExp('^' + g.slice('test/'.length).replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*') + '$'));
  const files = readdirSync(new URL('./', import.meta.url)).filter((f) => /\.test\.m?js$/.test(f));
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => !globs.some((g) => g.test(f))), []);
});
