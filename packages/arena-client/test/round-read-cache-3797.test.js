// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3797: on a 14-seat fleet the RPS page asked every seat GET /round?id= ~3,100 times in 3 min (~2/3 answered 404).
// 1. fetchLobby passed answeredFirst (all 14 seats in list order) instead of asking the seats that listed the round first,
//    so every round held by a seat near the end of the list caused 13 x 404s before reaching it.
// 2. fetchRound had no in-flight deduplication and no per-(seat, round) 404 backoff.
// 3. findOwedRounds did not prefer the seats that listed the round in /settled, did not share the contract cache or 404 backoff
//    with fetchRound, and did not deduplicate concurrent contract reads across overlapping scans.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';

import { fetchLobby } from '../src/lobby.js';
import { fetchRound, forgetRounds, playerFor } from '../src/join.js';
import * as PL from '../src/page-lock.js';
import { pageCurve } from '../src/page-curve.js';
import { signedSeats } from './settled-signed.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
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

const CONTRACT_HEX = readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const paidBase = decodeRoundContract(fromHex(CONTRACT_HEX));

function makeFreeRound(seq, secrets, baseTimeMs) {
  const ct = BigInt(baseTimeMs) - 1000n + BigInt(seq) * 1000n;
  const contract = {
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6,
    gameVerifySlots: 2, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
    committeeTimeMs: ct, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: ct + MIN_ENTRY_WINDOW_MS, entryCloseMs: ct + MIN_ENTRY_WINDOW_MS + 120000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
    slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n,
    blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
    timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
    nodes: secrets.map(keyOf),
  };
  const bytes = encodeRoundContract(contract);
  const id = toHex(roundId(decodeRoundContract(bytes)));
  return { id, bytes, contract };
}

function makePaidRound(seq) {
  const c = { ...paidBase, startTimeMs: paidBase.startTimeMs + BigInt(seq) * 1000n, entryCloseMs: paidBase.entryCloseMs + BigInt(seq) * 1000n };
  const bytes = encodeRoundContract(c);
  const id = toHex(roundId(decodeRoundContract(bytes)));
  return { id, bytes, contract: c };
}

function listingFor(secret, id, at) {
  const signed = { roundId: fromHex(id), nodePubkey: keyOf(secret), nowMs: BigInt(at), phase: 'open', assignedHere: true, joined: 0, playing: 0 };
  return { id, phase: 'open', assignedHere: true, joined: 0, playing: 0, free: true, sig: toHex(schnorr.sign(lobbyListingId(signed), secret)) };
}

test('#3797: 14-seat fleet lobby asks the seat that listed each round first (1 read per round, 0 x 404)', async () => {
  forgetRounds();
  const now = 1_800_000_000_000;
  const seats = Array.from({ length: 14 }, (_, i) => ({
    url: `http://seat-${String(i + 1).padStart(2, '0')}.test`,
    secret: schnorr.utils.randomSecretKey(),
  }));
  // seat-01 holds 15 rounds; seat-14 (last in the list) holds 24 other rounds that seats 01..13 do not hold
  const firstRounds = Array.from({ length: 15 }, (_, i) => makeFreeRound(i + 1, [seats[0].secret, seats[1].secret], now));
  const lastRounds = Array.from({ length: 24 }, (_, i) => makeFreeRound(100 + i, [seats[13].secret, seats[12].secret], now));
  const heldBySeat = new Map(seats.map((s) => [s.url, new Map()]));
  const listedBySeat = new Map(seats.map((s) => [s.url, []]));
  for (const r of firstRounds) {
    heldBySeat.get(seats[0].url).set(r.id, r.bytes);
    listedBySeat.get(seats[0].url).push(listingFor(seats[0].secret, r.id, now));
  }
  for (const r of lastRounds) {
    heldBySeat.get(seats[13].url).set(r.id, r.bytes);
    listedBySeat.get(seats[13].url).push(listingFor(seats[13].secret, r.id, now));
  }

  let totalRoundAsks = 0;
  let total404s = 0;
  const fetcher = async (url) => {
    const u = new URL(url);
    const origin = `${u.protocol}//${u.host}`;
    const seat = seats.find((s) => s.url === origin);
    if (u.pathname === '/rounds') {
      return new Response(JSON.stringify({ node: toHex(keyOf(seat.secret)), nowMs: String(now), rounds: listedBySeat.get(origin) }), { status: 200 });
    }
    if (u.pathname === '/round') {
      totalRoundAsks += 1;
      const bytes = heldBySeat.get(origin).get(u.searchParams.get('id'));
      if (bytes) return new Response(bytes, { status: 200 });
      total404s += 1;
      return new Response('no such round', { status: 404 });
    }
    return new Response('nope', { status: 404 });
  };

  const nodeUrls = seats.map((s) => s.url);
  // 20 lobby polls (like the RPS page polling every second)
  for (let tick = 0; tick < 20; tick++) {
    await fetchLobby({ nodes: nodeUrls, fetcher, verify, nowMs: now + tick * 1000 });
  }
  console.log(`  FACTS #3797 lobby 14 seats x 39 rounds over 20 polls: ${totalRoundAsks} /round?id= asks, ${total404s} x 404`);
  assert.equal(total404s, 0, `expected 0 x 404 when seats that listed each round are asked first, got ${total404s}`);
  assert.equal(totalRoundAsks, firstRounds.length + lastRounds.length, `expected 1 read per round (${firstRounds.length + lastRounds.length}), got ${totalRoundAsks}`);
});

test('#3797: fetchLobby still falls back to another seat if the listing seat answers 404', async () => {
  forgetRounds();
  const now = 1_800_000_000_000;
  const s1 = { url: 'http://fb-seat-1.test', secret: schnorr.utils.randomSecretKey() };
  const s2 = { url: 'http://fb-seat-2.test', secret: schnorr.utils.randomSecretKey() };
  const round = makeFreeRound(500, [s1.secret, s2.secret], now);
  const asked = [];
  const fetcher = async (url) => {
    const u = new URL(url);
    const origin = `${u.protocol}//${u.host}`;
    if (u.pathname === '/rounds') {
      const rounds = origin === s2.url ? [listingFor(s2.secret, round.id, now)] : [];
      const secret = origin === s2.url ? s2.secret : s1.secret;
      return new Response(JSON.stringify({ node: toHex(keyOf(secret)), nowMs: String(now), rounds }), { status: 200 });
    }
    if (u.pathname === '/round') {
      asked.push(origin);
      // s2 listed it but temporarily 404s; s1 actually holds the bytes
      if (origin === s1.url) return new Response(round.bytes, { status: 200 });
      return new Response('no such round', { status: 404 });
    }
    return new Response('nope', { status: 404 });
  };
  const got = await fetchLobby({ nodes: [s1.url, s2.url], fetcher, verify, nowMs: now });
  assert.equal(got.rows.length, 1);
  assert.equal(got.rows[0].id, round.id);
  assert.deepEqual(asked, [s2.url, s1.url], 'listing seat asked first, then fallback seat');
});

test('#3797: concurrent fetchRound calls for the same round share one in-flight read', async () => {
  forgetRounds();
  const now = 1_800_000_000_000;
  const s1 = schnorr.utils.randomSecretKey();
  const s2 = schnorr.utils.randomSecretKey();
  const round = makeFreeRound(600, [s1, s2], now);
  const seats = ['http://conc-1.test', 'http://conc-2.test', 'http://conc-3.test'];
  let asks = 0;
  const fetcher = async (url) => {
    asks += 1;
    await new Promise((r) => setTimeout(r, 25));
    if (String(url).startsWith('http://conc-2.test')) return new Response(round.bytes, { status: 200 });
    return new Response('no such round', { status: 404 });
  };
  const results = await Promise.all(Array.from({ length: 10 }, () => fetchRound(round.id, seats, { fetcher })));
  for (const res of results) assert.equal(toHex(roundId(res.contract)), round.id);
  console.log(`  FACTS #3797 10 concurrent fetchRound calls: ${asks} /round?id= asks`);
  assert.equal(asks, 2, `expected 2 asks total (conc-1 404, conc-2 200) shared by all 10 callers, got ${asks}`);
});

test('#3797: repeated fetchRound polls for a 404 round back off per (seat, round) and recover once held', async (t) => {
  forgetRounds();
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  const s1 = schnorr.utils.randomSecretKey();
  const s2 = schnorr.utils.randomSecretKey();
  const round = makeFreeRound(700, [s1, s2], now);
  const seats = Array.from({ length: 14 }, (_, i) => `http://bo-seat-${String(i + 1).padStart(2, '0')}.test`);

  let asks = 0;
  let seat14Ready = false;
  const fetcher = async (url) => {
    asks += 1;
    if (seat14Ready && String(url).startsWith(seats[13])) return new Response(round.bytes, { status: 200 });
    return new Response('no such round', { status: 404 });
  };

  // Poll every 750 ms for 180 s (240 ticks) while all 14 seats answer 404
  for (let tick = 0; tick < 240; tick++) {
    await assert.rejects(fetchRound(round.id, seats, { fetcher }), /no node holds the round/);
    now += 750;
  }
  const asksDuring404 = asks;
  console.log(`  FACTS #3797 240 polls (180 s at 0.75 s) across 14 seats all 404: ${asksDuring404} asks (unbounded would be 3360)`);
  assert.ok(asksDuring404 <= 14 * 8, `expected <= 112 asks with exponential backoff over 180 s, got ${asksDuring404}`);

  // Once backoff expires and seat-14 now holds the round, fetchRound recovers and caches it for good
  seat14Ready = true;
  now += 61_000;
  const got = await fetchRound(round.id, seats, { fetcher });
  assert.equal(toHex(roundId(got.contract)), round.id);
  const asksAfterFound = asks;
  for (let i = 0; i < 20; i++) {
    now += 10_000;
    const cached = await fetchRound(round.id, seats, { fetcher });
    assert.equal(cached.kept, true);
  }
  assert.equal(asks, asksAfterFound, 'once contract is held, no seat is asked again');
});

test('#3797: findOwedRounds prefers seats that listed the round, shares cache with fetchRound, deduplicates concurrent scans, and backs off 404s', async (t) => {
  PL.forgetOwedRounds();
  forgetRounds();
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  const seed = new Uint8Array(32).fill(42);
  const rA = makePaidRound(801);
  const rB = makePaidRound(802);
  const rMissing = makePaidRound(803);
  const keyFor = (id) => toHex(refundKeyOf(playerFor({ id: fromHex(id) }, { seed, curve: pageCurve }).pubkey));
  const seats = Array.from({ length: 14 }, (_, i) => `https://owed-${String(i + 1).padStart(2, '0')}.test`);

  // Pre-cache rA via fetchRound -> findOwedRounds should not ask any seat for rA
  await fetchRound(rA.id, [seats[0]], {
    fetcher: async () => new Response(rA.bytes, { status: 200 }),
  });

  let roundAsks = 0;
  let round404s = 0;
  const baseFetcher = async (url) => {
    const u = String(url);
    if (u.includes('/settled?')) {
      // Only seat-14 lists rA, rB, and rMissing
      if (u.startsWith(seats[13])) {
        return {
          ok: true,
          json: async () => ({
            rounds: [
              { id: rA.id, payouts: [keyFor(rA.id)], refunds: [] },
              { id: rB.id, payouts: [keyFor(rB.id)], refunds: [] },
              { id: rMissing.id, payouts: [keyFor(rMissing.id)], refunds: [] },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ rounds: [] }) };
    }
    if (u.includes('/round?id=')) {
      roundAsks += 1;
      await new Promise((r) => setTimeout(r, 10));
      const id = u.split('id=')[1];
      if (u.startsWith(seats[13]) && (id === rA.id || id === rB.id)) {
        const bytes = id === rA.id ? rA.bytes : rB.bytes;
        return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      }
      round404s += 1;
      return { ok: false, status: 404 };
    }
    return { ok: false, status: 404 };
  };

  // Run two concurrent findOwedRounds scans (like named + testnet.named)
  const signed = signedSeats(baseFetcher, seats);
  const [f1, f2] = await Promise.all([
    PL.findOwedRounds({ seed, curve: pageCurve, nodes: seats, ...signed, sinceMs: 0 }),
    PL.findOwedRounds({ seed, curve: pageCurve, nodes: seats, ...signed, sinceMs: 0 }),
  ]);
  assert.deepEqual(f1.map((x) => x.roundIdHex).sort(), [rA.id, rB.id].sort());
  assert.deepEqual(f2.map((x) => x.roundIdHex).sort(), [rA.id, rB.id].sort());
  // rA: 0 asks (cached by fetchRound), rB: 1 ask (seat-14 listed it, shared by both concurrent scans),
  // rMissing: at most 14 asks (1 per seat, shared by both concurrent scans)
  console.log(`  FACTS #3797 concurrent findOwedRounds (14 seats, 3 rounds): ${roundAsks} /round?id= asks, ${round404s} x 404`);
  assert.equal(roundAsks, 15, `expected 0 for cached rA + 1 for rB + 14 for rMissing = 15, got ${roundAsks}`);

  // Immediate re-scan within 404 backoff window: 0 additional /round?id= asks!
  now += 500;
  const asksBeforeRescan = roundAsks;
  const f3 = await PL.findOwedRounds({ seed, curve: pageCurve, nodes: seats, ...signed, sinceMs: 0 });
  assert.deepEqual(f3.map((x) => x.roundIdHex).sort(), [rA.id, rB.id].sort());
  assert.equal(roundAsks, asksBeforeRescan, `expected 0 asks during 404 backoff window, got ${roundAsks - asksBeforeRescan}`);
});
