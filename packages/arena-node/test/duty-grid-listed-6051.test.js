// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6051 (live 2026-12-21): the Next Block v14 grid was posted at protocol 42, whose census held 7 of the 14 nodes, 6 of them naming v14. The seats
// drew it; every page refused every stake ("not listed by the census"). A grid goes out only when the census its rounds commit to lists the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gridListed } from '../src/duty-guard.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const V14 = 'bf'.repeat(32), V12 = 'cc'.repeat(32);
const census = (n, naming14) => Array.from({ length: n }, (_, i) => ({ pubkey: i.toString(16).padStart(64, '0'), bondSats: 50000n,
  hostedGames: (i < naming14 ? [V12, V14] : [V12]).map(fromHex) }));
const grid = (id, stakeMsat = 100000n) => [{ gameId: fromHex(id), stakeMsat }];

test('7 nodes of the grid\'s own census, 6 naming the version: not posted, with the count', () => {
  const r = gridListed({ entries: census(7, 6), templates: grid(V14) });
  assert.equal(r.ok, false); assert.equal(r.nodes, 6); assert.match(r.why, /does not list game bfbfbfbf.*hosted by 6 nodes/);
});
test('7 of 7 name it: posted; the older version on the same census: posted', () => {
  assert.equal(gridListed({ entries: census(7, 7), templates: grid(V14) }).ok, true);
  assert.equal(gridListed({ entries: census(7, 6), templates: grid(V12) }).ok, true);
});
test('the paid line decides, a free line is not held back', () => {
  assert.equal(gridListed({ entries: census(7, 6), templates: grid(V14, 0n) }).ok, true);
  assert.equal(gridListed({ entries: census(7, 6), templates: [...grid(V14, 0n), ...grid(V14)] }).ok, false);
});
test('openGrid asks it with the census of its last build, before anything is sent', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8');
  const at = src.indexOf('guard.gridListed({ entries: census.entries, templates: built.templates })');
  assert.ok(at > 0); const sent = src.indexOf('await publishGridTx({ outs: built.outs', at);
  assert.ok(sent > at); assert.equal(src.slice(at, sent).includes('built = buildGrid('), false);
  assert.match(src.slice(at, sent), /return \{ ok: false, why: `NOT POSTED/);
});
test('a day keeps its rounds (owner 2026-12-16): unlisted goes back to the day duty, and out only when it says there is no older version (kanban #6066)', () => {
  const src = readFileSync(new URL('../src/duty-poster.js', import.meta.url), 'utf8'), day = readFileSync(new URL('../src/duty-day.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!l\.ok && !kind\.upgrade && !kind\.postUnlisted\) return \{ ok: false, unlisted: /);
  assert.match(src, /if \(!l\.ok && !kind\.upgrade\) say\(\{ dutyDay: 'POSTED THOUGH NOT LISTED'/);
  assert.match(day, /const kind = \{ \.\.\.creator, \.\.\.\(upgrade \? \{ upgrade: true \} : \{\}\), \.\.\.\(unlisted\.length && !older \? \{ postUnlisted: true \} : \{\}\), fields:/);
});
