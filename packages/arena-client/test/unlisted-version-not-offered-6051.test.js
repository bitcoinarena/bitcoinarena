// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6051 (live 2026-12-21): the census of the Next Block v14 grid held 7 nodes, 6 of them naming v14: unlisted. The lobby offered v14 for a
// stake over the listed v12, moved the e-cash and then refused every entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versionTakesStake, hostedPick } from '../src/handoff.js';
import { gameListing } from '../../arena-protocol/src/game-listing.js';

const V12 = 'cc'.repeat(32), V14 = 'bf'.repeat(32);
const census = (naming14) => Array.from({ length: 7 }, (_, i) => ({ pubkey: String(i).repeat(64), bondSats: 50000n, hostedGames: i < naming14 ? [V12, V14] : [V12] }));
const takes = (entries, id) => versionTakesStake(id, gameListing(entries, id));

test('6 of 7 nodes name v14: v14 is not offered for a stake, v12 is (#6051)', () => {
  assert.equal(takes(census(6), V14), false);
  assert.equal(takes(census(6), V12), true);
});
test('7 nodes name v14: it is offered (#6051)', () => assert.equal(takes(census(7), V14), true));
test('no census checked yet: not hidden, the entry check decides (#6051)', () => assert.equal(versionTakesStake(V14, { listed: false, noCensus: true }), true));
test('the lobby offers for a stake only rounds of a version that takes one (#6051)', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const src = /const openRows = \(\) => ([\s\S]*?);\s*\/\/ kanban #6051/.exec(html);
  assert.ok(src, 'openRows with the #6051 rule');
  const row = (g, id) => ({ id, joinable: true, free: false, contract: { gameId: g, stakeMsat: 100000n }, stakeSats: 100, entryCloseMs: Date.now() + 90000 });
  const window = { ARENA_LOBBY_ROWS: [row(V14, 'r14'), row(V12, 'r12')] };
  const rows = new Function('window', 'ARENACLIENT', 'ids', 'id', 'rowHosted', 'tileFrames', 'framesOf', 'freeOffered', 'left', 'market', `return ${src[1]}`);
  const with6 = rows(window, { toHex: (x) => x, seatedCensusFor: () => null, roundTakesStake: (c) => takes(census(6), c.gameId) }, new Set([V12, V14]), V14, () => true, false, () => true, false, new Set(), false);
  assert.deepEqual(with6.map((r) => r.id), ['r12']);
  const with7 = rows(window, { toHex: (x) => x, seatedCensusFor: () => null, roundTakesStake: (c) => takes(census(7), c.gameId) }, new Set([V12, V14]), V14, () => true, false, () => true, false, new Set(), false);
  assert.deepEqual(with7.map((r) => r.id), ['r14', 'r12']);
  assert.equal(typeof hostedPick, 'function');
});
