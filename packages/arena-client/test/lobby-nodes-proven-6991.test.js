// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6991: a round's id does not cover its `nodes`, so the lobby keeps a contract only once as many of the nodes it names as the round needs have signed that they hold it.
// Until then its row is not joinable and nothing is kept; it is asked again, of another seat, when it names no node or a seat that says it holds the round is not among its nodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchLobby } from '../src/lobby.js';
import { fetchRound, forgetRounds, keptRoundContract, keepRoundContract } from '../src/join.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const keyOf = (s) => schnorr.getPublicKey(s);
const seats = Array.from({ length: 7 }, (_, i) => ({ url: `http://seat-${i + 1}.test`, secret: b32(i + 1) }));
const SEVEN = seats.map((s) => keyOf(s.secret)), OTHERS = Array.from({ length: 7 }, (_, i) => keyOf(b32(40 + i)));

let serial = 0;
/** One open round of 7 nodes (5 needed): its contract as it is, and `as(nodes)`, the same id with other nodes. */
function makeRound(now) {
  const ct = BigInt(now) - 5000n;
  const contract = {
    protocolVersion: 40,   // from 40 on a round's id leaves its nodes out
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
    committeeTimeMs: ct, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: ct + MIN_ENTRY_WINDOW_MS, entryCloseMs: ct + MIN_ENTRY_WINDOW_MS + 120000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000 + (++serial), censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n,
    blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: SEVEN,
  };
  const as = (nodes) => encodeRoundContract({ ...contract, nodes });
  const id = toHex(roundId(decodeRoundContract(as(SEVEN))));
  assert.equal(toHex(roundId(decodeRoundContract(as(OTHERS)))), id, 'the id does not cover the nodes');
  return { id, as };
}
const listingFor = (secret, id, at, mine) => ({ id, phase: 'open', assignedHere: mine, joined: 0, playing: 0, free: true,
  sig: toHex(schnorr.sign(lobbyListingId({ roundId: fromHex(id), nodePubkey: keyOf(secret), nowMs: BigInt(at), phase: 'open', assignedHere: mine, joined: 0, playing: 0 }), secret)) });

/** A lobby of seven seats over one round. `hand(n)`: the nodes of the contract the n-th ask gets; `heard`: how many seats answer. */
function lobby(hand) {
  forgetRounds();
  const t0 = Date.now() + serial * 1e7, round = makeRound(t0), w = { id: round.id, as: round.as, asks: [], heard: 7, claims: true };
  w.read = async (after = 0) => {
    const now = t0 + after;
    const fetcher = async (url) => {
      const u = new URL(url), i = seats.findIndex((s) => s.url === u.origin);
      if (u.pathname === '/rounds') return i < w.heard ? new Response(JSON.stringify({ node: toHex(keyOf(seats[i].secret)), nowMs: String(now), rounds: [listingFor(seats[i].secret, round.id, now, w.claims)] })) : new Response('later', { status: 503 });
      if (u.pathname === '/round') { w.asks.push(i); const nodes = hand(w.asks.length); if (nodes === 'mute') return new Promise(() => {}); return nodes ? new Response(round.as(nodes)) : new Response('later', { status: 503 }); }
      return new Response('no', { status: 404 });
    };
    const got = await fetchLobby({ nodes: seats.map((s) => s.url), fetcher, verify, nowMs: now });
    await new Promise((go) => setTimeout(go, 20));   // an ask that nothing waits for has arrived
    return got.rows[0];
  };
  return w;
}
const nodesKept = (id) => (keptRoundContract(id) || { nodes: [] }).nodes.map((k) => toHex(k)).sort();   // a contract holds its nodes sorted
const sevenKept = () => SEVEN.map((k) => toHex(k)).sort();

test('a contract whose nodes have signed is joinable and kept at once, and not asked again', async () => {
  const w = lobby(() => SEVEN);
  assert.equal((await w.read()).joinable, true); assert.deepEqual(nodesKept(w.id), sevenKept());
  assert.equal((await w.read(10000)).joinable, true); assert.equal(w.asks.length, 1);
});

test('a contract whose nodes are not the seats that hold the round is not kept, and is asked again of another seat', async () => {
  const w = lobby((n) => (n === 1 ? OTHERS : SEVEN));
  assert.equal((await w.read()).joinable, false); assert.equal(keptRoundContract(w.id), null);
  await w.read(1000); assert.equal(w.asks.length, 1, 'not at once');
  await w.read(4000); assert.equal(w.asks.length, 2); assert.notEqual(w.asks[1], w.asks[0]);
  assert.equal((await w.read(5000)).joinable, true); assert.equal(w.asks.length, 2); assert.deepEqual(nodesKept(w.id), sevenKept());
});

test('a contract that names no node is not kept, and is asked again', async () => {
  const w = lobby((n) => (n === 1 ? [] : SEVEN));
  assert.equal((await w.read()).joinable, false); assert.equal(keptRoundContract(w.id), null);
  await w.read(4000); assert.equal((await w.read(5000)).joinable, true); assert.equal(w.asks.length, 2); assert.deepEqual(nodesKept(w.id), sevenKept());
});

test('a round no seat says it holds yet is asked once; when seats say so it is asked in that read', async () => {
  const w = lobby((n) => (n === 1 ? [] : SEVEN)); w.claims = false;
  for (let after = 0; after <= 150000; after += 15000) await w.read(after);   // its entry closes at 175 s
  assert.equal(w.asks.length, 1); assert.equal(keptRoundContract(w.id), null);
  w.claims = true; await w.read(160000); const row = await w.read(161000); assert.equal(w.asks.length, 2); assert.equal(row.joinable, true);
});

test('with too few seats heard nothing is kept and nothing asked twice; when they are heard the same contract is', async () => {
  const w = lobby(() => SEVEN); w.heard = 4;
  assert.equal((await w.read()).joinable, false); assert.equal(keptRoundContract(w.id), null);
  await w.read(5000); assert.equal(w.asks.length, 1);
  w.heard = 7; assert.equal((await w.read(9000)).joinable, true); assert.equal(w.asks.length, 1); assert.deepEqual(nodesKept(w.id), sevenKept());
});

test('a contract another caller kept is proven by the lobby\'s own count, without asking again where its nodes have signed', async () => {
  const w = lobby(() => SEVEN);
  keepRoundContract(w.id, decodeRoundContract(w.as(SEVEN)), 'another caller');
  assert.equal((await w.read()).joinable, true); assert.equal(w.asks.length, 0);
});

test('a contract another caller kept whose nodes have not signed is asked and replaced after the same wait as any', async () => {
  const w = lobby(() => SEVEN);
  keepRoundContract(w.id, decodeRoundContract(w.as(OTHERS)), 'another caller');
  assert.equal((await w.read()).joinable, false); assert.equal(w.asks.length, 0);
  await w.read(4000); assert.equal((await w.read(5000)).joinable, true); assert.equal(w.asks.length, 1); assert.deepEqual(nodesKept(w.id), sevenKept());
});

test('an unproven contract is asked again once after 3 s, then every 60 s', async () => {
  const w = lobby(() => OTHERS), asks = [];
  for (const after of [0, 2000, 4000, 10000, 30000, 63000, 66000, 100000, 127000]) { await w.read(after); asks.push(w.asks.length); }
  assert.deepEqual(asks, [1, 1, 2, 2, 2, 2, 3, 3, 4]);
});

test('what the tap read for a round is counted at the next read, without waiting for the lobby\'s own ask', async () => {
  const w = lobby(() => OTHERS);
  assert.equal((await w.read()).joinable, false);
  keepRoundContract(w.id, decodeRoundContract(w.as(SEVEN)), 'the tap');
  assert.equal((await w.read(1000)).joinable, true); assert.equal(w.asks.length, 1); assert.deepEqual(nodesKept(w.id), sevenKept());
});

test('a re-ask asks one seat, the next one each time, and never walks them all', async () => {
  const w = lobby((n) => (n === 1 ? OTHERS : null));   // after the first answer no seat hands a contract any more
  await w.read(); await w.read(4000); assert.equal(w.asks.length, 2, 'one ask, though it failed');
  await w.read(70000); assert.equal(w.asks.length, 3); await w.read(140000); assert.equal(w.asks.length, 4);
  assert.equal(new Set(w.asks).size, 4, 'another seat each time');
});

test('a wrong first contract and a mute second seat: the next is asked 3 s later, and the round is joinable', async () => {
  const w = lobby((n) => (n === 1 ? OTHERS : n === 2 ? 'mute' : SEVEN));
  await w.read(); await w.read(4000); assert.equal(w.asks.length, 2); await w.read(5000); assert.equal(w.asks.length, 2, 'not before its 3 s');
  await w.read(7500); assert.equal(w.asks.length, 3); assert.equal((await w.read(8000)).joinable, true); assert.equal(new Set(w.asks).size, 3);
});

test('once a round\'s entry has closed nothing of it is asked again', async () => {
  const w = lobby(() => OTHERS);
  await w.read(); await w.read(4000); assert.equal(w.asks.length, 2);
  for (const after of [180000, 240000, 300000]) await w.read(after);   // its entry closes at 175 s
  assert.equal(w.asks.length, 2);
});

test('a seat asked after the draw that has not drawn itself: the next is asked 3 s later, not a minute', async () => {
  const w = lobby((n) => (n <= 2 ? [] : SEVEN)); await w.read(0); let at = null;
  for (let t = 1000; t < 80000 && at === null; t += 1000) { const r = await w.read(t); if (r && r.joinable) at = t; }
  assert.ok(at !== null && at <= 8000, `joinable after ${at} ms`); assert.equal(w.asks.length, 3);
});

test('a read begun before the lobby proved the round does not put its own answer in the place of the proven one', async () => {
  forgetRounds(); const round = makeRound(Date.now()); let go; const held = new Promise((r) => { go = r; });
  const read = fetchRound(round.id, [seats[0].url], { fetcher: async () => { await held; return new Response(round.as(OTHERS)); } });
  keepRoundContract(round.id, decodeRoundContract(round.as(SEVEN)), 'the lobby'); go();
  const got = await read;
  assert.deepEqual(got.contract.nodes.map((k) => toHex(k)).sort(), sevenKept(), 'the caller gets the proven one'); assert.deepEqual(nodesKept(round.id), sevenKept(), 'and it stays kept');
});
