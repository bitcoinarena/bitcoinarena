// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5412 (decision (a1), 2026-12-18): the page with the pocket on by default (#5152) was tried against the live protocol-41 seats before
// the 42 roll. Every paid entry was refused: Up or Down "the pocket ticket is signed by 0 of the round's seats, 5 are needed", Rock Paper
// Scissors "4 of the 5 seats needed to open this stake took the handout". Seats below 42 sign no pocket ticket, and a tab in pocket mode holds
// no seed and no money of its own, so it cannot pay an older round. The fix: the login page hands over the pocket only to a node that offers
// rounds of 42 or later (pocketForNode), else it hands over the seed as before. The lobby's pocket does not ask the frame for an older round
// (pocketPaysRound) and says why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as verifyPocket from '../src/verify-pocket.js';
const { pocketForNode, handoverWallet, POCKET_ROUNDS_READ, POCKET_ROUNDS_MOST = 64 } = verifyPocket;   // POCKET_ROUNDS_MOST: kanban #6065
import { pocketLobby, pocketPaysRound } from '../src/pocket-lobby.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { POCKET_VERSION } from '../../arena-protocol/src/constants.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const SEATS = ['11', '22', '33', '44', '55'].map((b) => new Uint8Array(32).fill(parseInt(b, 16)));
const contractAt = (protocolVersion, n = 0) => ({ ...contractFor(SEATS, 600000n + BigInt(n), ['http://x']), protocolVersion, stakeMsat: 100_000n });
const rowOf = (c) => ({ id: toHex(roundId(c)), bytes: encodeRoundContract(c) });

/** A node as the login page reads it: GET /rounds lists ids, GET /round?id= answers the contract bytes. */
function node(rows, { list = null } = {}) {
  const asked = [];
  const byId = new Map(rows.map((r) => [r.id, r.bytes]));
  return {
    asked,
    readJson: async (u) => { asked.push(u); return list || { rounds: rows.map((r) => ({ id: r.id })) }; },
    readBytes: async (u) => { asked.push(u); const id = new URL(u).searchParams.get('id'); return byId.get(id) || null; },
  };
}

test('#5412 a node of protocol-41 rounds only: no pocket, the seed is handed over as before', async () => {
  const n = node([rowOf(contractAt(41, 1)), rowOf(contractAt(41, 2))]);
  const pf = await pocketForNode({ base: 'https://seat.example', ...n });
  assert.equal(pf.on, false);
  assert.match(pf.why, /protocol 41/);
  assert.ok(n.asked[0].startsWith('https://seat.example/rounds?next=1&ahead='), 'the node\'s own list is read');
  // what the hand-over then carries is the wallet as before the pocket
  assert.deepEqual(handoverWallet({ on: pf.on, seedHex: 'ab'.repeat(32) }), { seed: 'ab'.repeat(32) });
});

test('#5412 a node whose rounds all run 42: the pocket', async () => {
  const r42 = rowOf(contractAt(POCKET_VERSION, 3));
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([r42, rowOf(contractAt(POCKET_VERSION, 4))]) });
  assert.equal(pf.on, true);
  assert.equal(pf.round, r42.id);
  assert.equal(pf.protocol, POCKET_VERSION);
  assert.deepEqual(handoverWallet({ on: pf.on, seedHex: 'ab'.repeat(32) }), { pocket: 1 }, 'no seed goes to the node');
});

test('#5412 a round counts only by contract bytes that hash to its listed id; nothing listed or nothing readable: no pocket', async () => {
  const real41 = rowOf(contractAt(41, 1)), fake42 = rowOf(contractAt(POCKET_VERSION, 9));
  // a node that lists a 41 round's id but answers a 42 contract for it
  const lying = await pocketForNode({ base: 'https://seat.example', ...node([{ id: real41.id, bytes: fake42.bytes }]) });
  assert.equal(lying.on, false);
  assert.equal(lying.why, 'no round of the node read');
  assert.equal((await pocketForNode({ base: 'https://seat.example', ...node([]) })).on, false);
  const broken = { readJson: async () => { throw new Error('offline'); }, readBytes: async () => null };
  assert.deepEqual(await pocketForNode({ base: 'https://seat.example', ...broken }), { on: false, why: 'the node lists no round' });
  const notHex = await pocketForNode({ base: 'https://seat.example', ...node([], { list: { rounds: [{ id: 'nope' }] } }) });
  assert.equal(notHex.on, false);
});

test('#5412 at most POCKET_ROUNDS_READ rounds are read', async () => {
  const rows = Array.from({ length: POCKET_ROUNDS_READ + 4 }, (_, i) => rowOf(contractAt(41, i)));
  const n = node(rows);
  await pocketForNode({ base: 'https://seat.example', ...n });
  assert.equal(n.asked.filter((u) => u.includes('/round?id=')).length, POCKET_ROUNDS_READ);
});

test('#6065 one 41 round behind the first eight 42 rounds keeps the seed: every listed round decides', async () => {
  // the lists of 2026-12-23: Next Block and Rock Paper Scissors at 42 come first, Up or Down (41) and Orange Pill Run stand behind them
  const front = Array.from({ length: POCKET_ROUNDS_READ }, (_, i) => rowOf(contractAt(POCKET_VERSION, i)));
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([...front, rowOf(contractAt(41, 90))]) });
  assert.equal(pf.on, false);
  assert.match(pf.why, /protocol 42, 41/);
  // and three full reads of 42 rounds alone are the pocket
  const all42 = await pocketForNode({ base: 'https://seat.example', ...node(Array.from({ length: 3 * POCKET_ROUNDS_READ }, (_, i) => rowOf(contractAt(POCKET_VERSION, i)))) });
  assert.equal(all42.on, true);
});

test('#6065 a node that lists more rounds than are read keeps the seed', async () => {
  const n = node(Array.from({ length: POCKET_ROUNDS_MOST + 1 }, (_, i) => rowOf(contractAt(POCKET_VERSION, i))));
  assert.equal((await pocketForNode({ base: 'https://seat.example', ...n })).on, false);
});

test('#5412 the lobby\'s pocket does not ask the frame for a round below 42, and says why', async () => {
  const c41 = contractAt(41, 1), c42 = contractAt(POCKET_VERSION, 2);
  assert.equal(decodeRoundContract(encodeRoundContract(c41)).protocolVersion, 41);
  const p41 = pocketPaysRound(toHex(encodeRoundContract(c41)));
  assert.equal(p41.ok, false);
  assert.match(p41.why, /protocol 41/);
  assert.match(p41.why, /Nothing was paid/);
  assert.deepEqual(pocketPaysRound(toHex(encodeRoundContract(c42))), { ok: true, why: null });
  assert.equal(pocketPaysRound('zz').ok, false);

  const calls = [];
  const client = {
    hello: async () => { calls.push('hello'); return { ok: false, why: 'test frame' }; },
    fund: async () => { calls.push('fund'); return { ok: false, why: 'test frame' }; },
  };
  const curve = { pointX: (k) => k.slice(0, 32) };
  const lobby = pocketLobby({ client, sessionSeedHex: '01'.repeat(32), curve, verify: () => true });
  const r41 = await lobby.fund({ contractHex: toHex(encodeRoundContract(c41)), needMsat: 100_000n, receive: async () => ({}) });
  assert.equal(r41.ok, false);
  assert.match(r41.why, /protocol 41/);
  assert.deepEqual(calls, [], 'the frame is not asked for an older round');
  const r42 = await lobby.fund({ contractHex: toHex(encodeRoundContract(c42)), needMsat: 100_000n, receive: async () => ({}) });
  assert.equal(r42.ok, false);
  assert.match(r42.why, /the wallet is not ready: test frame/);
  assert.deepEqual(calls, ['hello'], 'a 42 round goes to the frame as before');
});

test('#5412 the login page gates the hand-over on the node\'s rounds (both the redirect and the framed path)', () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const go = src.slice(src.indexOf('const goNodeSite = async'), src.indexOf('const signed = async'));
  assert.ok(go.indexOf('pocketForNode(') > 0 && go.indexOf('pocketForNode(') < go.indexOf('handoverWallet({ on: pocketOn'), 'decided before the hand-over is made');
  assert.ok(go.includes('...(pocket && pocketOn ? pocket.handover() : {})'), 'no frame fields without the pocket');
  assert.match(src, /wallet: \(pocket\.on && \(await pocketForNode\(/, 'the framed boot too');
});

test('#6026 a node that lists today\'s 41 rounds beside the next day\'s 42 grid keeps the seed: no pocket', async () => {
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([rowOf(contractAt(41, 1)), rowOf(contractAt(POCKET_VERSION, 3))]) });
  assert.equal(pf.on, false, 'a pocket tab could pay none of the 41 rounds');
  assert.match(pf.why, /protocol 41, 42/);
  // one round that does not read also keeps the seed
  const r42 = rowOf(contractAt(POCKET_VERSION, 5));
  const half = await pocketForNode({ base: 'https://seat.example', ...node([r42], { list: { rounds: [{ id: r42.id }, { id: 'ab'.repeat(32) }] } }) });
  assert.equal(half.on, false);
});
