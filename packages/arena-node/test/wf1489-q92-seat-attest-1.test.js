// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 seat-attest 1 (fixture copied from wf1489-fix-v1-refute-23-s2.test.js, kanban #1935 / #1973). ONE COMMITTEE SEAT OVERWRITES ANOTHER SEAT'S SIGNED RESULT.
// price. No leader proposes one: every seat signs its own reading and posts it to the others (POST /price-reading), every seat
// holds the sample once five readings are in, and its price is their median. The same seven seats on a round below 5 keep the
// proposed-and-countersigned path (test/price-feed.test.js, unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { priceSampleStands5, priceTapeStands5, priceReadingId, sampleTick, checkBatchPrices, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { encodeInputBatch, decodeInputBatch } from '../../arena-protocol/src/batch.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { PriceFeed, closeSampleK, SERVE_AFTER_MS } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const verify = (sg, m, k) => schnorr.verify(sg, m, k);

// the network: seven seats on one protocol-5 round (or `version`), a fetcher that routes each door to the seat it names
function network({ readings, now, dbs = null, version = 5, down = new Set() }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: version, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  const seats = [];
  const posts = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (down.has(i)) throw new Error('that seat is down');
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    let got;
    if (q) got = seats[i].list(q[1], 0, q[2].split(',').map(Number));
    else {
      const door = /^seat\d\/(price-sign|price-attested|price-reading)$/.exec(url)[1];
      posts.push(door);
      const body = JSON.parse(o.body);
      got = door === 'price-sign' ? seats[i].sign(body) : door === 'price-attested' ? seats[i].hold(body) : seats[i].reading(body);
    }
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  const make = (i, round) => new PriceFeed(round, { priceRound: () => true, readPrice: async () => readings[i](), now, fetcher,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) });
  keys.forEach((k, i) => {
    seats.push(make(i, { identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }], ...(dbs ? { db: dbs[i] } : {}) }));
  });
  const restart = (i) => { seats[i] = make(i, { ...seats[i].round }); return seats[i]; };
  return { seats, rid, rh: toHex(rid), keys, contract, committee: keys.map((k) => k.pubkey), posts, restart };
}
const beatAll = async (net, which = [0, 1, 2, 3, 4, 5, 6]) => { const out = []; for (const i of which) out.push(await net.seats[i].beat()); return out; };

// seats 0-5 read (beat) at the open, a middle sample and the close; key 6 (the seventh seat) does NOT post its readings with the others
async function setupWithheld() {
  const box = { t: 0, base: 0 };
  const dbs = [0, 1, 2, 3, 4, 5, 6].map(() => new DatabaseSync(':memory:'));
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => box.base + i * 10), now: () => box.t, dbs });
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  for (const [k, p] of [[0, 8297000], [3, 8299000], [kClose, 8296000]]) { box.t = START + (k - 1) * 5000 + 300; box.base = p; await beatAll(net, [0, 1, 2, 3, 4, 5]); }
  const atk = net.keys[6];
  const signed = (k, cents) => ({ round: net.rh, kind: 'sample', k, priceCents: cents, key: toHex(atk.pubkey),
    signature: toHex(schnorr.sign(priceReadingId({ roundId: net.rid, tick: sampleTick(k), priceCents: cents }), atk.secret)) });
  box.t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000;
  return { net, box, kClose, signed, dbs };
}
function verdict(results, label) {
  const groups = new Map();
  for (const r of results) if (r.ok) groups.set(r.resultId, (groups.get(r.resultId) || 0) + 1);
  console.log(`${label} honest results by id:`, JSON.stringify([...groups].map(([id, n]) => [id.slice(0, 8), n])), 'refused:', results.filter((r) => !r.ok).map((r) => r.why || r.status).join(' | '));
  const best = Math.max(0, ...groups.values());
  assert.ok(best + 1 >= 5, `${label}: the honest seats split ${JSON.stringify([...groups].map(([id, n]) => [id.slice(0, 8), n]))}: no result of the round can gather 5 of 7 signatures`);
}
// asked until it signs (a 503 "still short" answer is asked again 61 s later, as a keeper would)
async function resultOf(net, box, i) {
  let r = await net.seats[i].result(net.rh);
  if (!r.ok) { box.t += 61000; r = await net.seats[i].result(net.rh); }
  return r;
}
import { roundResultFromReadings, roundResultId } from '../../arena-protocol/src/round-result.js';

// THE SAFE BEHAVIOUR: a peer's served result is kept under the key it NAMES (price-feed.js #result5: m.set(x.key, x), the last answer of
// the exchange wins), unchecked. Seat 6 (the attacker, last in every other seat's peer order) withholds its readings until seats 0 and 1
// signed result R without it (the #1935 scenario), posts one closing reading to seats 2-5, and answers their GET /price-samples with a
// junk "result" naming seat 1's key. That replaces seat 1's real signed result at seats 2-5; it fails #peerResult, so R shows ONE signer
// there, #fits refuses it (1 signer, 1 key left out) and seats 2-5 sign another result. The six honest seats must still sign one result
// (as the #1935 test holds without the junk answer) - a peer's word under another seat's key must never drop that seat's real result.
test('q92-1: one seat\'s junk result under another seat\'s key must not drop that seat\'s real signed result (honest seats split)', async () => {
  const { net, box, kClose, signed } = await setupWithheld();
  const victim = toHex(net.keys[1].pubkey);
  const real = net.seats[6].list.bind(net.seats[6]);
  net.seats[6].list = (rh, since, ks) => ({ ...real(rh, since, ks),
    result: { resultId: '00'.repeat(32), key: victim, signature: '11'.repeat(64), counted: { open: [], close: [] } } });
  const results = [];
  for (const i of [0, 1]) results.push(await resultOf(net, box, i));
  for (const i of [2, 3, 4, 5]) assert.deepEqual(net.seats[i].reading(signed(kClose, 9000000)), { ok: true, kept: true });
  for (const i of [2, 3, 4, 5]) results.push(await resultOf(net, box, i));
  const groups = new Map();
  for (const r of results) if (r.ok) groups.set(r.resultId, (groups.get(r.resultId) || 0) + 1);
  console.log('honest results by id:', JSON.stringify([...groups].map(([id, n]) => [id.slice(0, 8), n])));
  assert.equal(results.filter((r) => r.ok).length, 6, JSON.stringify(results.map((r) => r.why)));
  assert.equal(groups.size, 1, `the six honest seats signed ${groups.size} different results ${JSON.stringify([...groups].map(([id, n]) => [id.slice(0, 8), n]))}: no result reaches 5 of 7 unless seat 6 (the attacker) chooses to sign one`);
});

// CONTROL (passes on 9481286c8): the same withheld reading with seat 6 answering honestly - the six honest seats sign one result (#1935).
test('q92-1 control: without the junk result the six honest seats sign one result', async () => {
  const { net, box, kClose, signed } = await setupWithheld();
  const results = [];
  for (const i of [0, 1]) results.push(await resultOf(net, box, i));
  for (const i of [2, 3, 4, 5]) assert.deepEqual(net.seats[i].reading(signed(kClose, 9000000)), { ok: true, kept: true });
  for (const i of [2, 3, 4, 5]) results.push(await resultOf(net, box, i));
  assert.equal(results.filter((r) => r.ok).length, 6);
  assert.equal(new Set(results.map((r) => r.resultId)).size, 1);
});
