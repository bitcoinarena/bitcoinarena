// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029 (live 2026-12-22 07:36Z): Next Block v12 and v15 side by side. v15's rounds stand on a census where 13 nodes name it, v12's on an older one where nobody does.
// A page that had verified the older one offered v15 to nobody, and never looked at the newer one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roundTakesStake, olderTakesStake, censusToVerify, versionTakesStake } from '../src/handoff.js';
import { seatedCensusFor } from '../src/committee.js';
import { setListingCensus, listingOf } from '../../arena-protocol/src/game-registry.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const V12 = 'cc'.repeat(32), V15 = 'f5'.repeat(32), root = (n) => new Uint8Array(32).fill(n);
const census = (n15) => Array.from({ length: 14 }, (_, i) => ({ pubkey: new Uint8Array(32).fill(i + 1), bondSats: 50000n, hostedGames: i < n15 ? [fromHex(V12), fromHex(V15)] : [fromHex(V12)] }));
const row = (g, r, close, id) => ({ id, free: false, contract: { gameId: fromHex(g), censusRoot: root(r) }, entryCloseMs: close });

test('the round\'s own census decides, the page\'s newest one only without it', () => {
  setListingCensus(() => ({ entries: census(0) }));
  assert.equal(listingOf(V12).listed, true, 'the stand-in census lists v12'); assert.equal(versionTakesStake(V15), false);
  const v15 = { gameId: fromHex(V15) };
  assert.equal(roundTakesStake(v15), false); assert.equal(roundTakesStake(v15, census(13)), true);
  assert.equal(roundTakesStake(v15, census(6)), false, 'six nodes name it: not listed, as #6051');
  assert.equal(roundTakesStake({ gameId: fromHex(V12) }, census(13)), true);
  setListingCensus(() => null); assert.equal(roundTakesStake(v15), true, 'no census yet: the entry\'s own check decides');
});
test('a census no checked seating stands on is never asked for a listing (#4252)', () => assert.equal(seatedCensusFor({ censusRoot: root(9) }), null));
test('the newer version\'s census is verified once a minute until it is there, the soonest round first', () => {
  const asked = new Map(), now = 1e12, rows = [row(V12, 1, now + 5000, 'old'), row(V15, 2, now + 90000, 'late'), row(V15, 2, now + 30000, 'soon'), { ...row(V15, 3, now + 9000, 'free'), free: true }, row(V15, 4, now - 1, 'closed')];
  const o = (more = {}) => ({ entriesOf: () => null, asked, nowMs: now, takes: () => false, ...more });
  assert.equal(censusToVerify(rows, V15, o()).id, 'soon');
  assert.equal(censusToVerify(rows, V15, o({ nowMs: now + 1000 })), null, 'not asked again every second');
  assert.equal(censusToVerify(rows, V15, o({ nowMs: now + 60000 })).id, 'late');
  assert.equal(censusToVerify(rows, V15, { ...o(), asked: new Map(), takes: () => true }), null, 'listed already: nothing to do');
  assert.equal(censusToVerify(rows, V15, { ...o(), asked: new Map(), entriesOf: () => census(13) }), null);
});
test('#6050 an older version than the tile\'s takes a stake only when a checked census lists it; no census checked is no yes', () => {
  const v12 = { gameId: fromHex(V12) }, none = Array.from({ length: 14 }, (_, i) => ({ pubkey: new Uint8Array(32).fill(i + 1), bondSats: 50000n, hostedGames: [fromHex(V15)] }));
  setListingCensus(() => null); assert.equal(olderTakesStake(v12), false, '13 s after the page opened: a v12 round took 100 sat'); assert.equal(roundTakesStake(v12), true, 'the tile\'s own version as before');
  assert.equal(olderTakesStake(v12, none), false, 'its census names it nowhere'); assert.equal(olderTakesStake(v12, census(13)), true, 'listed: played as before');
  setListingCensus(() => ({ entries: census(0) })); assert.equal(olderTakesStake(v12), true);
});
