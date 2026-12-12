// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4695 - wf20 c1 collusion-attest 1 (fixture copied from wf1489-q92-seat-attest-2.test.js, kanban #1935 / #1973). TWO COLLUDING COMMITTEE SEATS
// DROP ONE HONEST READING FROM A PROTOCOL-5 ROUND RESULT AND EVERY HONEST SEAT JOINS IT.
// #fits lets a peer result leave out keys that read once here "as long as MORE seats of the committee signed it than it leaves keys out"
// (the #1935 / #1973 late-key allowance) - and the vote takes the result most seats signed. Two seats are within what a 5-of-7 committee
// tolerates (faulty = 2), and two seats that sign one result leaving out ONE honest reading are 2 > 1: the first honest seat sees that
// result signed by two against its own by one, joins it, and every later honest seat follows. The colluders pick which honest reading
// is dropped after they saw all of them; with the lower median (index floor((n-1)/2)) dropping one honest reading moves the close below
// anything their own two readings could reach: the round's front turns FLAT -> BEARS (a Tick Tock round's front, a market on it).
// SAFE: no honest seat signs a result that leaves out an honest seat's once-read reading on the word of only `faulty` seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { priceReadingId, sampleTick } from '../../arena-protocol/src/price-sample.js';
import { roundResultFromReadings, roundResultId, frontName } from '../../arena-protocol/src/round-result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const verify = (sg, m, k) => schnorr.verify(sg, m, k);

function network({ readings, now }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    let got;
    if (q) got = await seats[i].list(q[1], 0, q[2].split(',').map(Number));
    else {
      const door = /^seat\d\/(price-sign|price-attested|price-reading)$/.exec(url)[1];
      const body = JSON.parse(o.body);
      got = door === 'price-sign' ? seats[i].sign(body) : door === 'price-attested' ? seats[i].hold(body) : seats[i].reading(body);
    }
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  const make = (i, round) => new PriceFeed(round, { priceRound: () => true, readPrice: async () => readings[i](), now, fetcher,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) });
  keys.forEach((k, i) => {
    seats.push(make(i, { identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }] }));
  });
  return { seats, rid, rh: toHex(rid), keys, contract, committee: keys.map((k) => k.pubkey) };
}

test('wf20-c1-1: two colluding committee seats must not make the honest seats sign a result that drops an honest reading', async () => {
  const OPEN = 8297000;
  // honest close readings: seat 0..3 read OPEN (flat), seat 4 one cent lower
  const closeOff = [0, 0, 0, 0, -1];
  const box = { t: 0, base: OPEN, close: false };
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => box.base + (box.close && i < 5 ? closeOff[i] : 0)), now: () => box.t });
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  // only the five honest seats beat (seats 5 and 6, the colluders, post theirs by hand once they saw the honest ones)
  for (const k of [0, 3, kClose]) {
    box.t = START + (k - 1) * 5000 + 300; box.close = k === kClose;
    for (const i of [0, 1, 2, 3, 4]) await net.seats[i].beat();
  }
  const signedReading = (who, k, cents) => ({ round: net.rh, kind: 'sample', k, priceCents: cents, key: toHex(net.keys[who].pubkey),
    signature: toHex(schnorr.sign(priceReadingId({ roundId: net.rid, tick: sampleTick(k), priceCents: cents }), net.keys[who].secret)) });
  // the colluders' own readings: the open at OPEN, the close as low as an honest seat read it (OPEN - 1) - posted to every honest seat
  for (const who of [5, 6]) for (const [k, cents] of [[0, OPEN], [kClose, OPEN - 1]]) for (const i of [0, 1, 2, 3, 4]) assert.equal(net.seats[i].reading(signedReading(who, k, cents)).ok, true);
  box.t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000;

  // WHAT THE ROUND IS ON EVERY READING HELD: the full seven at each end
  const all = (k) => net.seats[0].list(net.rh, 0, [k]).samples[0].readings;
  const full = roundResultFromReadings({ roundId: net.rid, open: { tick: sampleTick(0), readings: all(0) }, close: { tick: sampleTick(kClose), readings: all(kClose) },
    endTick: Number(net.contract.blockTicks), committee: net.committee, threshold: 5, verify });
  assert.equal(full.ok, true, full.why);
  // THE COLLUDERS' RESULT: the same readings, less honest seat 0's close reading (OPEN) - signed by seats 5 and 6
  const dropKey = toHex(net.keys[0].pubkey);
  const counted = { open: all(0), close: all(kClose).filter((y) => y.key !== dropKey) };
  const bent = roundResultFromReadings({ roundId: net.rid, open: { tick: sampleTick(0), readings: counted.open }, close: { tick: sampleTick(kClose), readings: counted.close },
    endTick: Number(net.contract.blockTicks), committee: net.committee, threshold: 5, verify });
  assert.equal(bent.ok, true, bent.why);
  const bentId = toHex(roundResultId(bent.result));
  console.log('full readings:', frontName(full.result.front), full.result.openCents, '->', full.result.closeCents, '| colluders\' result:', frontName(bent.result.front), bent.result.openCents, '->', bent.result.closeCents);
  // the colluders serve their signed result beside the ends, as #keptResultServed does
  for (const who of [5, 6]) {
    const real = net.seats[who].list.bind(net.seats[who]);
    net.seats[who].list = (rh, since, ks) => ({ ...real(rh, since, ks), result: { resultId: bentId, counted, key: toHex(net.keys[who].pubkey),
      signature: toHex(schnorr.sign(fromHex(bentId), net.keys[who].secret)) } });
  }
  const results = [];
  for (const i of [0, 1, 2, 3, 4]) results.push(await net.seats[i].result(net.rh));
  const fronts = results.map((r) => (r.ok ? `${r.front} ${r.openCents}->${r.closeCents}` : `refused ${r.why}`));
  console.log('honest seats signed:', JSON.stringify(fronts));
  for (const r of results) assert.ok(r.ok, r.why);
  assert.ok(results.every((r) => r.resultId !== bentId),
    `the honest seats signed the colluders' result ${frontName(bent.result.front)} (honest seat 0's close reading left out on the word of 2 seats), not the ${frontName(full.result.front)} every reading held makes: ${JSON.stringify(fronts)}`);
});
