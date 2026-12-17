// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (the owner, 2026-12-15: "warum kein BTC-Preis"): the Up/Down page shows the price to beat and the price now from the round's
// own seats (GET /price-samples), and the seats sampled only Next Block rounds - each from its start_time. A market on a period now has its
// samples over its WINDOW: sample k is the price at window start + k x 5 s (k 0 the price to beat, the last at the window's end), no tape,
// no result made from them (its outcome stays the attestors'). A Next Block round keeps its clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { sampleTick, sampleLeaderIndex, priceTapeReadingId, certifiedPriceTapeId, PRICE_TAPE_LENGTH } from '../../arena-protocol/src/price-sample.js';
import { HELD_FIXES_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { PriceFeed } from '../src/price-feed.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { testAttestedGame } from './plugins/sign.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const PERIOD = 900000;
const CLOSE = 1797300000000 - (1797300000000 % PERIOD);   // on the 15 min grid
const WSTART = CLOSE - PERIOD;

// seven seats on one protocol-5 round; `market` gives each feed the round's window (as server.js does for btc-updown-15m)
function network({ price = () => 8650012, now, market = true, version = 5 }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 60); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: version, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(WSTART - 3600000), entryCloseMs: BigInt(CLOSE) });
  const rid = roundIdOf(decodeRoundContract(bytes));
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    const got = q ? seats[i].list(q[1], 0, q[2].split(',').map(Number)) : seats[i].reading(JSON.parse(o.body));
    return { ok: got.ok !== false, status: 200, json: async () => got };
  };
  const window = { startMs: BigInt(WSTART), endMs: BigInt(CLOSE), periodMs: BigInt(PERIOD) };
  keys.forEach((k, i) => seats.push(new PriceFeed({ identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }] }, { priceRound: () => true, readPrice: async () => price(), now, fetcher,
    marketWindow: market ? () => window : () => null, peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) })));
  return { seats, keys, committee: decodeRoundContract(bytes).nodes, rid, rh: toHex(rid) };
}
const beatAll = async (net) => { const out = []; for (const s of net.seats) out.push(await s.beat()); return out; };

test('kanban #5126: an Up/Down round is sampled over its window - k 0 the price at its start, the last at its end, no tape, no result', async () => {
  let t = WSTART - 5000 + 300;
  let p = 8650012;
  const net = network({ price: () => p, now: () => t });
  assert.deepEqual((await beatAll(net)).flat(), [], 'nothing before the window: the round\'s start_time an hour earlier does not count');
  t = WSTART + 300;
  const first = await beatAll(net);
  assert.deepEqual(first[0].map(([what]) => what), [0], 'at the window\'s start: sample 0 only, no tape');
  t = WSTART + 5000 + 300; p = 8651246;
  await beatAll(net);
  const got = net.seats[3].list(net.rh);
  assert.deepEqual(got.samples.map((s) => [s.tick, s.priceCents, s.readings.length]), [[sampleTick(0), 8650012, 7], [sampleTick(1), 8651246, 7]]);
  assert.equal(got.tape, null);
  // the window's end is its last sample (900 s / 5 s = 180); none after it
  t = CLOSE + 300;
  const end = await beatAll(net);
  assert.ok(end[0].some(([what, r]) => what === 180 && r.ok), JSON.stringify(end[0]));
  t = CLOSE + 5000 + 300;
  assert.deepEqual((await beatAll(net))[0].filter(([what]) => what === 181), [], 'no sample past the window');
  assert.equal(net.seats[0].reading({ round: net.rh, kind: 'sample', k: 181, priceCents: 1, key: '00'.repeat(32), signature: '00'.repeat(64) }).ok, false);
  const r = await net.seats[0].result(net.rh);
  assert.equal(r.ok, false); assert.match(r.why, /attested/);
});

test('kanban #5126: a round with no market window keeps its clock - samples from start_time, with its tape', async () => {
  const START = WSTART - 3600000;
  let t = START - 5000 + 300;
  const net = network({ now: () => t, market: false });
  const out = await beatAll(net);
  assert.ok(out[0].some(([what]) => what === 'tape') && out[0].some(([what]) => what === 0), JSON.stringify(out[0]));
});

// A SEAT WITH THE PATCH (server.js as it runs): a btc-updown-15m round, a one-seat committee, the seat's own feed - GET /price-samples answers the
// window's attested samples
test('kanban #5126: a seat answers GET /price-samples for a btc-updown-15m round with its attested samples', { timeout: 60000 }, async () => {
  const { registration: REG } = testAttestedGame({ name: 'btc-updown-15m', outcomes: ['Up', 'Down'], roundPeriodMs: BigInt(PERIOD) });
  const clock = { ms: WSTART + 300 };
  const d = await serve(openStore(':memory:'), { plugins: [REG], port: 0, roundClock: () => clock.ms, funded: () => true,
    priceFeed: { readPrice: async () => 8650012 } });
  try {
    const me = d.round.identity.pubkey;
    const C = {
      networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 1, settlementSlots: 1, gameId: REG.gameId, simCoreHash: new Uint8Array(32),
      startTimeMs: BigInt(WSTART - 600000), entryCloseMs: BigInt(CLOSE), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
      slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0),
      censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1_000_000n, bondMinSats: 100000n,
      blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
      minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [me], protocolVersion: 40, marketKind: 'pool',
    };
    const rid = roundIdOf(C);
    d.round.db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(C), 1);
    if (typeof d.round.bumpOpen === 'function') d.round.bumpOpen();
    const ask = async () => (await fetch(`http://127.0.0.1:${d.port}/price-samples?round=${toHex(rid)}`)).json();
    let j = null;
    for (let i = 0; i < 16; i++) {   // the seat's own 5 s beat (wall clock)
      await new Promise((r) => setTimeout(r, 1000));
      j = await ask();
      if (j.samples && j.samples.length) break;
    }
    console.log('  #5126 GET /price-samples:', JSON.stringify({ samples: j.samples.map((s) => ({ k: s.k, tick: s.tick, priceCents: s.priceCents, readings: s.readings.length })), tape: j.tape, feed: j.feed }));
    assert.equal(j.samples.length >= 1, true, JSON.stringify(j));
    assert.deepEqual([j.samples[0].k, j.samples[0].tick, j.samples[0].priceCents], [0, 0, 8650012]);
    assert.equal(j.samples[0].readings[0].key, toHex(me));
    assert.equal(j.feed, false, 'the market\'s batches still need no prices');
  } finally { await d.close(); }
});

// A MARKET TAKES NO CERTIFIED TAPE EITHER (kanban #3864, review of the 2.0 refresh merge): its clock has no tape, and an ordinary tape
// reading is refused, but the certified-tape doors did not ask the clock - a market at 42 countersigned a valid committee tape for its
// round, held it and served it. Both doors now refuse it; a game round at 42 (no window) is the control that still takes it
test('kanban #3864: a market at 42 neither countersigns nor holds a certified tape, and serves none; a game round at 42 does', () => {
  for (const market of [true, false]) {
    const net = network({ now: () => WSTART - 5000 + 300, market, version: HELD_FIXES_VERSION });
    const readings = net.keys.map((k, i) => {
      const prices = Array.from({ length: PRICE_TAPE_LENGTH }, (_, j) => 8650000 + j * 10 + i * 100);
      return { key: toHex(k.pubkey), prices, signature: toHex(schnorr.sign(priceTapeReadingId({ roundId: net.rid, tick: 0, prices }), k.secret)) };
    }).sort((a, b) => (a.key < b.key ? -1 : 1));
    const id = certifiedPriceTapeId({ roundId: net.rid, tick: 0, tapes: readings });
    const leaderKey = toHex(net.committee[sampleLeaderIndex(0, net.committee.length, 0)]);
    const leader = net.keys.find((k) => toHex(k.pubkey) === leaderKey);
    const ask = { round: net.rh, kind: 'tape', attempt: 0, readings, leaderSig: toHex(schnorr.sign(id, leader.secret)) };
    const signed = net.seats[3].countersign(ask);
    const sigs = net.keys.map((k) => ({ key: toHex(k.pubkey), signature: toHex(schnorr.sign(id, k.secret)) }));
    const held = net.seats[3].holdCertified({ round: net.rh, kind: 'tape', readings, sigs });
    const served = net.seats[3].list(net.rh).tape;
    if (market) {
      assert.equal(signed.ok, false, `a market countersigned a certified tape: ${JSON.stringify(signed)}`);
      assert.match(signed.why, /takes no tape/);
      assert.equal(held.ok, false, `a market held a certified tape: ${JSON.stringify(held)}`);
      assert.match(held.why, /takes no tape/);
      assert.equal(served, null, 'a market serves a certified tape');
    } else {
      assert.equal(signed.ok, true, `a game round at 42 refused to countersign its certified tape: ${JSON.stringify(signed)}`);
      assert.equal(held.ok, true, `a game round at 42 refused to hold its certified tape: ${JSON.stringify(held)}`);
      assert.deepEqual(served && served.readings.map((r) => r.key), readings.map((r) => r.key));
    }
  }
});
