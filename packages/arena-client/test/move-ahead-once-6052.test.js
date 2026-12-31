// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE MOVE MADE AHEAD (ARENA_PREPARE_FUNDS, no press) IS MADE ONCE, AND ONLY FOR A ROUND THE PAGE OFFERS (kanban #6052, play test 2026-12-21
// 20:04-20:23Z: 105 sat left the wallet four times for a federation whose wallet did not open; the listed round's version took no stake).
// The page's own ARENA_PREPARE_FUNDS over its own ARENA_EXCHANGE_INTO (ecash-1149-rig.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { exchangeRig, payingSeat, A, B } from './ecash-1149-rig.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const S1 = 'http://s1';
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (k) => (k === 'arena.player.seed' ? 'ab'.repeat(32) : null) } });

function lobby({ listed = true, known = () => ({ ok: true }) } = {}) {
  const asked = [], said = [];
  const r = exchangeRig({ siteSeats: [S1], seats: { [S1]: payingSeat({ [B]: '500000' }) } });
  const contract = { federationId: Uint8Array.from(Buffer.from(B, 'hex')), gameId: new Uint8Array(32), stakeMsat: 100000n };
  Object.assign(r.window, { ARENA_FED_LOADS: new Map([[B, { status: 'OPEN', allows: { deposit: true, join: true } }]]), sessionStorage: globalThis.sessionStorage, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: null }), ARENA_ROW_NODES: () => [S1],
    ARENA_COMMITTEE_SEATS: async () => [S1],   // kanban #3873, #3968: notes go only to the round's drawn committee
    ARENA_LOBBY_ROWS: [{ id: 'r1', joinable: true, free: false, entryCloseMs: 2000, contract }] });
  const html = readFileSync(PAGE, 'utf8'), a = html.indexOf('    window.ARENA_PREPARE_FUNDS = async');
  const C = { roundKnown: async (a) => { asked.push(a); return known(); }, federationIsKnown: () => true, toHex: (u) => Buffer.from(u).toString('hex'), tabSeed: () => null, rememberedInvite: () => 'inv', versionTakesStake: () => listed, seatedCensusFor: () => null, roundTakesStake: () => listed };
  pageFunction(PAGE, ['window', 'ARENACLIENT', 'crypto', 'console', 'location'], [html.slice(a, html.indexOf('\n    };\n', a) + 7)], '')(r.window, C, { getRandomValues: (u) => u }, { log: (l) => said.push(l), warn: (l) => said.push(l) }, { origin: 'https://page.example' });
  const pass = async () => { r.window.ARENA_PREPARE_FUNDS.lastMs = 0; await r.window.ARENA_PREPARE_FUNDS(); };   // the minute between two passes is over
  return { ...r, pass, asked, said, contract, sends: () => r.log.filter((x) => x[0] === 'send').map((x) => x[2]) };
}

test('a round whose version takes no stake moves nothing ahead', async () => {
  const no = lobby({ listed: false }); await no.pass();
  assert.deepEqual(no.sends(), []);
  const yes = lobby(); await yes.pass();
  assert.deepEqual(yes.sends(), ['105000']);
});

test('the target wallet does not open: nothing leaves, however many passes', async () => {
  const r = lobby(); r.window.ARENA_WALLETS.delete(B);
  for (let i = 0; i < 4; i++) await r.pass();
  assert.deepEqual(r.sends(), []);
});

test('e-cash a seat paid that is not in the wallet yet: no second move until it is, then it goes in', async () => {
  const r = lobby(); const w = r.window.ARENA_WALLETS.get(B), receive = w.receiveEcash;
  w.receiveEcash = async () => { throw new Error('the federation did not answer'); };
  for (let i = 0; i < 4; i++) await r.pass();
  assert.deepEqual(r.sends(), ['105000']);
  w.receiveEcash = receive;
  await r.pass();
  assert.equal(r.bal.get(B), 105000n); assert.equal(r.kept().length, 0);
  assert.deepEqual(r.sends(), ['105000']);
});

test('the amount still arriving in the target federation covers the stake: not moved again', async () => {
  const r = lobby();
  r.window.ARENA_WALLET_BALANCE.parts.push({ federation: B, sats: 105, arriving: 105 });
  await r.pass();
  assert.deepEqual(r.sends(), []);
});

test('a record that is over (kept as evidence) or another player\'s holds no move back', async () => {
  const r = lobby();
  r.store.set('arena.ecash.exchange.1.0', JSON.stringify({ v: 3, state: 'refused', from: A, to: B, msat: '105000', fromKey: 'ab'.repeat(8) }));
  r.store.set('arena.ecash.exchange.2.0', JSON.stringify({ v: 3, state: 'handed', from: A, to: B, msat: '105000', seat: S1, ecash: 'x', fromKey: 'cd'.repeat(8) }));
  await r.pass();
  assert.deepEqual(r.sends(), ['105000']);
});

// kanban #8013: nothing is opened or exchanged for a round no built-in node confirms
test('#8013 a round no built-in node confirms moves nothing ahead and is asked again a minute later', async () => {
  let answer = { ok: false, why: 'No node this page knows confirms this round.' };
  const v = lobby({ known: () => answer }); await v.pass();
  assert.deepEqual([v.sends(), v.log.length], [[], 0], 'no wallet opened, nothing sent');
  assert.deepEqual([v.asked.length, v.asked[0].roundId, v.asked[0].round, v.asked[0].own], [1, 'r1', v.contract, 'https://page.example']);
  assert.equal(v.said.filter((l) => l.includes(answer.why)).length, 1);
  assert.ok(!v.window.ARENA_PREPARE_FUNDS.busy);
  answer = { ok: true }; await v.window.ARENA_PREPARE_FUNDS();
  assert.deepEqual([v.sends(), v.asked.length], [[], 1], 'not asked again at the very next lobby answer');
  await v.pass();
  assert.deepEqual(v.sends(), ['105000']);
});
