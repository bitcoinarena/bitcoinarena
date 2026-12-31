// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6051 (live 2026-12-21): the census of the Next Block v14 grid held 7 nodes, 6 of them naming v14: unlisted. The lobby offered v14 for a
// stake over the listed v12, moved the e-cash and then refused every entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { versionTakesStake, hostedPick } from '../src/handoff.js';
import { gameListing } from '../../arena-protocol/src/game-listing.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const V12 = 'cc'.repeat(32), V14 = 'bf'.repeat(32);
const census = (naming14) => Array.from({ length: 7 }, (_, i) => ({ pubkey: String(i).repeat(64), bondSats: 50000n, hostedGames: i < naming14 ? [V12, V14] : [V12] }));
const takes = (entries, id) => versionTakesStake(id, gameListing(entries, id));

test('6 of 7 nodes name v14: v14 is not offered for a stake, v12 is (#6051)', () => {
  assert.equal(takes(census(6), V14), false);
  assert.equal(takes(census(6), V12), true);
});
test('7 nodes name v14: it is offered (#6051)', () => assert.equal(takes(census(7), V14), true));
test('no census checked yet: not hidden, the entry check decides (#6051)', () => assert.equal(versionTakesStake(V14, { listed: false, noCensus: true }), true));
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), FED = 'aa'.repeat(32);
const row = (g, id) => ({ id, joinable: true, free: false, contract: { gameId: fromHex(g), federationId: fromHex(FED), stakeMsat: 100000n }, stakeSats: 100, entryCloseMs: Date.now() + 90000 });
/** The page's library while `n` of the seven nodes name v14. */
const library = (n) => ({ toHex, seatedCensusFor: () => null, roundTakesStake: (c) => takes(census(n), toHex(c.gameId)) });
test('the lobby offers for a stake only rounds of a version that takes one (#6051, #6050)', () => {
  const src = /const openRows = \(\) => ([\s\S]*?);\s*\/\/ kanban #6051/.exec(PAGE);
  assert.ok(src, 'openRows with the #6051 rule');
  const rows = new Function('window', 'ARENACLIENT', 'ids', 'id', 'rowHosted', 'tileFrames', 'framesOf', 'freeOffered', 'left', 'market', `return ${src[1]}`);
  const open = (n) => rows({ ARENA_LOBBY_ROWS: [row(V14, 'r14'), row(V12, 'r12')] }, library(n), new Set([V12, V14]), V14, () => true, false, () => true, false, new Set(), false).map((r) => r.id);
  assert.deepEqual(open(6), ['r12']);
  assert.deepEqual(open(7), ['r14', 'r12']);
  assert.equal(typeof hostedPick, 'function');
});
test('#6050 with only an unlisted version\'s rounds open, no money is moved ahead', async () => {
  const from = PAGE.indexOf('    window.ARENA_PREPARE_FUNDS = async () => {'), to = PAGE.indexOf('    window.ARENA_PAINT_CONFIRMED', from); assert.ok(from > 0 && to > from);
  const run = async (n) => {
    const moved = [];
    const w = { ARENA_FED_LOADS: new Map([[FED, { status: 'OPEN', allows: { deposit: true, join: true } }]]), sessionStorage: { getItem: () => 'x' }, ARENA_LOBBY_ROWS: [row(V14, 'r14')], ARENA_WALLET_BALANCE: { parts: [{ federation: 'bb'.repeat(32), sats: 3000 }] }, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
      ARENA_INVITE_OF: () => 'inv', ARENA_ROW_NODES: () => [], ARENA_COMMITTEE_SEATS: async () => [], ARENA_EXCHANGE_INTO: async (o) => { moved.push(o.to); return { ok: true, msat: 1n, from: 'b', ms: 1 }; } };
    new Function('window', 'ARENACLIENT', 'console', 'location', PAGE.slice(from, to))(w, { ...library(n), tabSeed: () => new Uint8Array(32), federationIsKnown: () => true, roundKnown: async () => ({ ok: true }) }, { log() {}, warn() {} }, { origin: 'https://page.example' });
    await w.ARENA_PREPARE_FUNDS(); return moved;
  };
  assert.deepEqual(await run(6), [], 'nothing moves for a round the page refuses');
  assert.deepEqual(await run(7), [FED], 'control: it moves for one it offers');
});
