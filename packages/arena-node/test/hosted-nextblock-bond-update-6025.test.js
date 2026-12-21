// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6025 (devnet proof of Next Block v14, 2026-12-21 00:20Z and 01:09Z): the seats' bonds named their plain ws:// ports and their newest
// advertisement updates the wss fronts; the play page's CSP names the fronts. The hosted shell made its bond providers from the round's census
// (#4708) but dropped each entry's `update`, so the door the library proved was the bond's first endpoint: "the session proved a seat of the
// committee at http://...: inside the round" -> "Not played: the seats refused the session: Failed to fetch". The library reads the update
// (#5538) only when the bond answer carries it. The census entry becomes the bond answer WITH its update.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function shell() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  return W.NB_HOSTED;
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('#6025 a census entry with an advertisement update is a bond answer carrying that update', () => {
  const N = shell();
  assert.equal(typeof N.bondBodyOf, 'function', 'the shell names how a census entry becomes a bond answer');
  const e = { transaction: 'aa', branch: ['b1', 'b2'], position: 5, update: { transaction: 'cc', branch: ['u1'], position: 2 } };
  assert.deepEqual(plain(N.bondBodyOf(e)), { hex: 'aa', merkle: ['b1', 'b2'], pos: 5, update: { hex: 'cc', merkle: ['u1'], pos: 2 } });
});

test('#6025 a census entry without an update is the bond alone', () => {
  const N = shell();
  assert.deepEqual(plain(N.bondBodyOf({ transaction: 'aa', branch: [], position: 0 })), { hex: 'aa', merkle: [], pos: 0 });
  assert.deepEqual(plain(N.bondBodyOf({ transaction: 'aa', branch: [], position: 1, update: { transaction: 'cc' } })), { hex: 'aa', merkle: [], pos: 1 },
    'an update without its merkle branch is not carried');
});

test('#6025 the shell hands the census bodies to bondProvider through bondBodyOf', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8');
  assert.match(src, /C\.bondProvider\(x\.at \+ '\/bond', \{ body: bondBodyOf\(x\.entry\) \}\)/);
});
