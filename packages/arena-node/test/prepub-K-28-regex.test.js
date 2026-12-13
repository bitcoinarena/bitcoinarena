// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "quadratic regexes": `.replace(/\/+$/, '')` and `.replace(/\s+$/, '')` run in time quadratic in a
// run of slashes or spaces that is not at the end (V8 retries the run from each of its characters): 40,000 slashes and an `x` took 2 s,
// and the seat applies them to strings strangers choose (census endpoints, peer lists, request fields). The lookbehind form
// /(?<!\/)\/+$/ starts only at the first character of a run, so it is linear and gives the same result. The node-side sources carry no
// quadratic form any more; the page's (arena-client, arena-web, the UI) keep theirs until old Safari (no lookbehind before 16.4) is
// decided on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { httpBaseOf } from '../src/page-checks.js';

const PKG = fileURLToPath(new URL('../../', import.meta.url));
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(m?js)$/.test(n) ? [p] : []; });

test('K-28 no node-side source keeps a quadratic trailing-run regex', () => {
  const dirs = ['arena-node/src', 'arena-installer/src', 'arena-installer/bin', 'arena-attestor/src', 'arena-attestor/bin', 'arena-donor/src'];
  const left = [];
  for (const d of dirs) for (const f of walk(join(PKG, d))) {
    if (/arena-node\/src\/address-rules\.js$/.test(f)) continue;   // the page imports it
    const t = readFileSync(f, 'utf8');
    if (t.includes(String.raw`/\/+$/`) || t.includes(String.raw`/\s+$/`)) left.push(f.slice(PKG.length));
  }
  assert.deepEqual(left, []);
});

test('K-28 a stranger\'s endpoint of 200,000 slashes and an x is trimmed in linear time, same as before', () => {
  const bad = '/'.repeat(200000) + 'x';
  const t = Date.now();
  assert.equal(httpBaseOf(bad), bad);
  assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
  assert.equal(httpBaseOf('wss://a.example/x//'), 'https://a.example/x');
  for (const s of ['a/b//', '///', 'a', '', 'http://x/']) assert.equal(s.replace(/(?<!\/)\/+$/, ''), s.replace(/\/+$/, ''));
  for (const s of ['a  ', '   ', ' a b \n', '']) assert.equal(s.replace(/(?<!\s)\s+$/, ''), s.replace(/\s+$/, ''));
});
