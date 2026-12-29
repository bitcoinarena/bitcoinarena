// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE COMMITTEE'S PRICE FEED (§11): seven seats, each reading its own price; the sample's leader proposes its
// reading, the others sign only what they saw too, and an attested sample is held by every seat once it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { priceAttestationStands, priceSampleId, sampleTick } from '../../arena-protocol/src/price-sample.js';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ASK_RESULTS_EVERY_MS } from '../src/price-feed.js';
import { FETCH_READINGS_MAX_BYTES } from '../src/price-feed.js';
import { collectGarbage } from '../src/memory-release.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;

function network({ readings, now, dbs = null }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const contract = { ...base, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) };
  const bytes = encodeRoundContract(contract);
  const rid = roundIdOf(decodeRoundContract(bytes));
  const seats = [];
  const fetcher = async (url, o) => {
    const q = /^seat(\d)\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    if (q) { const got = seats[Number(q[1])].list(q[2], 0, q[3].split(',').map(Number)); return { ok: true, status: 200, json: async () => got }; }
    const m = /^seat(\d)\/(price-sign|price-attested)$/.exec(url);
    const s = seats[Number(m[1])];
    const got = m[2] === 'price-sign' ? s.sign(JSON.parse(o.body)) : s.hold(JSON.parse(o.body));
    return { ok: got.ok, status: got.ok ? 200 : got.status, json: async () => got };
  };
  keys.forEach((k, i) => {
    const round = { identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }], ...(dbs ? { db: dbs[i] } : {}) };
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => readings[i](), now, fetcher,
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  // the leaders by the contract as it reads back (its seats in the order the encoding keeps)
  const order = decodeRoundContract(bytes).nodes.map(toHex);
  const seatOf = (i) => seats[keys.findIndex((k) => toHex(k.pubkey) === order[i])];
  const restart = (i) => { seats[i] = new PriceFeed({ ...seats[i].round }, { priceRound: () => true, readPrice: async () => readings[i](), now, fetcher,
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }); return seats[i]; };
  return { seats, rid, keys, contract, seatOf, restart };
}
// AN ASK AS ITS LEADER SENDS IT (kanban #1181): signed by sample k's leader, the round's seat k mod n; `others` the seats that do not lead it
const askOf = (net, k, priceCents) => ({ round: toHex(net.rid), kind: 'sample', k, priceCents,
  leaderSig: toHex(schnorr.sign(priceSampleId({ roundId: net.rid, tick: sampleTick(k), priceCents }), net.seatOf(k % 7).round.identity.secret)) });
const othersOf = (net, k) => net.seats.filter((s) => s !== net.seatOf(k % 7));

test('sample k is led by seat k mod 7: its reading, signed by every seat that read the same within 0.5 %, held by all', async () => {
  let t = START + 1 * 5000 + 300;   // sample 2 reads the price of round time 5 s, one period ahead of its tick
  const prices = [8297193, 8297200, 8296900, 8298000, 8297193, 8297000, 8301000];
  const net = network({ readings: prices.map((p) => () => p), now: () => t });
  for (const s of net.seats) await s.read();
  const lead = net.seatOf(2);
  const got = await lead.leadSample(net.rid, 2);
  const mine = prices[net.seats.indexOf(lead)];
  assert.equal(got.ok, true, got.why); assert.equal(got.priceCents, mine, 'the leader\'s own reading');
  assert.equal(got.signed, 7, 'all seven read within 0.5 %');
  for (const s of net.seats) {
    const held = s.list(toHex(net.rid)).samples;
    assert.equal(held.length, 1); assert.equal(held[0].tick, sampleTick(2)); assert.equal(held[0].priceCents, mine);
    const stands = priceAttestationStands({ id: priceSampleId({ roundId: net.rid, tick: held[0].tick, priceCents: mine }), sigs: held[0].sigs,
      committee: net.keys.map((k) => k.pubkey), threshold: 5, verify: (sg, m, k) => schnorr.verify(sg, m, k) });
    assert.equal(stands.ok, true);
  }
});

test('a leader that proposes a price the others did not see gets no attestation; a seat signs one price per sample, and only now', async () => {
  let t = START + 0 * 5000 + 100;   // sample 1 reads round time 0
  let liar = -1;   // sample 1's leader reads 8.5 % off
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => (i === liar ? 9000000 : 8297000)), now: () => t });
  liar = net.seats.indexOf(net.seatOf(1));
  for (const s of net.seats) await s.read();
  const lying = net.seatOf(1);
  const got = await lying.leadSample(net.rid, 1);
  assert.equal(got.ok, false); assert.match(got.why, /1 of the committee signed it, 5 are needed/);
  assert.equal(net.seats[3].list(toHex(net.rid)).samples.length, 0, 'nothing held anywhere');
  const rh = toHex(net.rid);
  const four = othersOf(net, 1).find((s) => s !== net.seatOf(9 % 7));
  assert.equal(four.sign(askOf(net, 1, 8297100)).ok, true);
  assert.match(four.sign(askOf(net, 1, 8297050)).why, /signed another price/);
  assert.match(four.sign(askOf(net, 9, 8297000)).why, /not now/);
  const forged = { round: rh, kind: 'sample', k: 1, priceCents: 1, sigs: [] };
  assert.equal(net.seats[4].hold(forged).ok, false, 'an unattested sample is not held');
});

test('the tape of the 64 prices before the start: led by seat 0 at the start from its own readings, signed and held by all', async () => {
  let t = START - 64 * 5000;
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => 8290000 + Math.floor((t - START) / 5000) * 10 + i), now: () => t });
  for (; t < START; t += 5000) for (const s of net.seats) await s.read();
  t = START - 4000;   // a period before the start: the tape and sample 0 go out now
  const out = await net.seatOf(0).beat();
  const tape = out.find(([what]) => what === 'tape');
  assert.ok(tape && tape[1].ok, tape && tape[1].why);
  for (const s of net.seats) assert.equal(s.list(toHex(net.rid)).tape.prices.length, 64);
  assert.equal(out.find(([what]) => what === 0)[1].ok, true, 'and sample 0, which seat 0 also leads');
  assert.deepEqual(await net.seatOf(1).beat(), [], 'seat 1 leads neither the tape nor sample 0');
});

test('who won the round (§13 RoundResult): the open is sample 0 and the close the last sample at or before the last tick, BULLS, signed by all seven seats; the client takes it at the threshold', async () => {
  const { roundVerdict } = await import('../../arena-client/src/round-verdict.js');
  const { msForTicks } = await import('../../arena-protocol/src/tick.js');
  let t; let price;
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => price), now: () => t });
  const rh = toHex(net.rid);
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  assert.ok(sampleTick(kClose) <= Number(net.contract.blockTicks) && sampleTick(kClose + 1) > Number(net.contract.blockTicks), 'the closing sample is the last at or before the last tick');
  for (const [k, p] of [[0, 8297000], [3, 8299000], [kClose, 8300500]]) {
    t = START + (k - 1) * 5000 + 300; price = p;
    for (const s of net.seats) await s.read();
    const got = await net.seatOf(k % 7).leadSample(net.rid, k);
    assert.equal(got.ok, true, got.why);
  }
  assert.match((await net.seats[0].result(rh)).why, /its result is made at its end/, 'not before the round has ended');
  t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000;
  const r = await net.seats[0].result(rh);
  assert.deepEqual([r.ok, r.openCents, r.closeCents, r.front, r.samples], [true, 8297000, 8300500, 'BULLS', 2], r.why);
  const verify = (sg, m, k) => schnorr.verify(sg, m, k);
  const asking = (n) => async (url) => {
    const i = Number(/^seat(\d)\/round-result/.exec(url)[1]);
    const got = await net.seats[i].result(rh);
    return { ok: got.ok, status: got.ok ? 200 : 409, json: async () => got, text: async () => got.why || '' };
  };
  const committee = net.keys.map((k) => k.pubkey);
  const all = await roundVerdict({ roundId: net.rid, nodes: [0, 1, 2, 3, 4, 5, 6].map((i) => `seat${i}`), committee, verify, fetcher: asking() });
  assert.deepEqual([all.ok, all.front, all.signers, all.needed, all.says], [true, 'BULLS', 7, 5, 'THE BULLS WIN (+0.04%)'], all.why);
  const four = await roundVerdict({ roundId: net.rid, nodes: [0, 1, 2, 3].map((i) => `seat${i}`), committee, verify, fetcher: asking() });
  assert.equal(four.ok, false); assert.match(four.why, /no result is signed by 5 of the committee \(at most 4 agree\)/);
  // a seat outside the committee counts nothing
  const outsiders = await roundVerdict({ roundId: net.rid, nodes: [0, 1, 2, 3, 4, 5, 6].map((i) => `seat${i}`), committee: [b32(9), b32(8)], verify, fetcher: asking(), threshold: 1 });
  assert.equal(outsiders.ok, false);
});

test('the ends survive a restart and are asked of the committee (measured on testnet4 2026-10-14: the samples lived in memory only, and seats restarted during a 6 h round each held a different first sample)', async () => {
  const { msForTicks } = await import('../../arena-protocol/src/tick.js');
  let t; let price;
  const dbs = [0, 1, 2, 3, 4, 5, 6].map(() => new DatabaseSync(':memory:'));
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => price), now: () => t, dbs });
  const rh = toHex(net.rid);
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  for (const [k, p] of [[0, 8300000], [2, 8299000], [5, 8301000], [kClose, 8290000]]) {
    t = START + (k - 1) * 5000 + 300; price = p;
    for (const s of net.seats) await s.read();
    assert.equal((await net.seatOf(k % 7).leadSample(net.rid, k)).ok, true);
  }
  t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000;
  // every seat restarts after the round: what it keeps is its database, and only the two ends are written there
  for (let i = 0; i < 7; i++) net.restart(i);
  const rows = dbs[0].prepare('SELECT k FROM price_ends WHERE round = ? ORDER BY k').all(rh).map((x) => Number(x.k));
  assert.deepEqual(rows, [0, kClose], 'sample 0 and the closing sample are written, the samples between are not');
  const a = await net.seats[0].result(rh);
  assert.deepEqual([a.ok, a.openCents, a.closeCents, a.front], [true, 8300000, 8290000, 'BEARS'], a.why);
  // a seat whose database lost them asks the committee, and keeps them only as they stand
  dbs[3].exec('DELETE FROM price_ends'); net.restart(3);
  const b = await net.seats[3].result(rh);
  assert.deepEqual([b.ok, b.openCents, b.closeCents, b.signature === a.signature], [true, 8300000, 8290000, false], b.why);
  assert.equal(dbs[3].prepare('SELECT count(*) AS n FROM price_ends').get().n, 2, 'and writes what it fetched');
  // no seat holds them: no result, never an open of its own (the samples between are no stand-in for sample 0)
  for (const d of dbs) d.exec('DELETE FROM price_ends');
  for (let i = 0; i < 7; i++) net.restart(i);
  t = START + (6 - 1) * 5000 + 300;
  const late = net.seats[0];
  const c = (t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000, await late.result(rh));
  assert.equal(c.ok, false); assert.match(c.why, /no attested opening sample \(k 0\)/);
});

// THE INTERIM RULES (RULED 2026-10-14 ~21:50Z: B, C and D until protocol 5 signs each seat's own reading)
test('C: a reading older than one period (5 s) is no reading - a seat that holds only that signs nothing', async () => {
  let t = START + 0 * 5000 + 100;   // sample 1 reads round time 0
  // every seat's price is a trade 6 s old when it is read (the cached-feed case): not kept
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => ({ cents: 8297000, atMs: t - 6000 })), now: () => t });
  for (const s of net.seats) assert.equal(await s.read(), null, 'a price older than one period is not read');
  assert.match(othersOf(net, 1)[3].sign(askOf(net, 1, 8297000)).why, /no reading of its own/);
  // a fresh trade (1 s old) is a reading, and is signed
  const fresh = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => ({ cents: 8297000, atMs: t - 1000 })), now: () => t });
  for (const s of fresh.seats) await s.read();
  assert.equal(othersOf(fresh, 1)[3].sign(askOf(fresh, 1, 8297000)).ok, true);
});

test('C: a reading more than one period away from the moment a sample reads is not used for it', async () => {
  let t = START + 0 * 5000 + 100;
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => ({ cents: 8297000, atMs: t })), now: () => t });
  for (const s of net.seats) await s.read();
  assert.equal(net.seats[0].ownAt(START), 8297000, 'within one period');
  assert.equal(net.seats[0].ownAt(START + 5100 + 100), null, '5.1 s later: no reading of its own for that moment');
  assert.equal(net.seats[0].ownAt(START - 5100 + 100), null, '5.1 s earlier: none either');
});

test('D: a proposed price outside 0.05 % of the seat\'s own reading is refused; inside, it is signed', async () => {
  let t = START + 0 * 5000 + 100;
  const own = 8297000;
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => own), now: () => t });
  for (const s of net.seats) await s.read();
  const out = Math.round(own * 1.00051), edge = Math.floor(own * 1.0005), below = Math.ceil(own * 0.9995);
  const o = othersOf(net, 1);
  assert.match(o[0].sign(askOf(net, 1, out)).why, /not within 0.05 %/);
  assert.match(o[1].sign(askOf(net, 1, Math.round(own * 1.005))).why, /not within 0.05 %/, 'what 0.5 % let through is refused');
  assert.equal(o[2].sign(askOf(net, 1, edge)).ok, true);
  assert.equal(o[3].sign(askOf(net, 1, below)).ok, true);
});

test('#2932 a seat does not sign tape moments it did not read blind: an unread moment stays within the readings around it (feedback #247)', async () => {
  const { priceTapeId } = await import('../../arena-protocol/src/price-sample.js');
  let t = START - 64 * 5000;
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map(() => () => 8290000), now: () => t });
  for (; t < START - 32 * 5000; t += 5000) for (const s of net.seats) await s.read();   // the first half read, the second half not
  t = START - 4000;
  const ask = (prices) => ({ round: toHex(net.rid), kind: 'tape', prices,
    leaderSig: toHex(schnorr.sign(priceTapeId({ roundId: net.rid, tick: 0, prices }), net.seatOf(0).round.identity.secret)) });
  const other = net.seatOf(1);
  const chosen = [...Array(33).fill(8290000), ...Array(31).fill(1)];
  assert.match(other.sign(ask(chosen)).why || 'signed', /did not read/, 'the leader chose the unread half');
  const honest = Array(64).fill(8290000);
  assert.equal(other.sign(ask(honest)).ok, true);
});

// kanban #7105: ONLY A PEER RESULT THAT CHECKS IS KEPT, ONE PER COMMITTEE KEY.
{
const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000, EVIL = 6;

// seven seats on one open protocol-5 price round; every answer goes through a real Response, so the seat's own byte cap applies
function network({ evilResult }) {
  const clock = { t: 0, p: 8297000 };
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes), rid = roundIdOf(contract), rh = toHex(rid);
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    let got;
    if (q && i === EVIL) got = { round: rh, samples: [], tape: null, result: evilResult() };
    else if (q) got = seats[i].list(q[1], 0, q[2].split(',').map(Number));
    else got = seats[i].reading(JSON.parse(o.body));
    return new Response(JSON.stringify(got), { status: got.ok === false ? got.status : 200 });
  };
  keys.forEach((k, i) => {
    const round = { identity: k, pubkey: k.pubkey, db: new DatabaseSync(':memory:'), get: (id) => (toHex(id) === rh ? { contract: bytes, state: 0, closed_ms: null } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }] };
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => clock.p, now: () => clock.t, fetcher, log: () => {},
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  return { clock, seats, contract, rh };
}

// `silent`: the seats that post no closing reading
async function playToTheEnd(net, silent) {
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  for (const k of [0, kClose]) {
    net.clock.t = START + (k - 1) * 5000 + 300;
    for (const s of net.seats) await s.read();
    for (const [i, s] of net.seats.entries()) if (!(k === kClose && silent.includes(i))) await s.beat();
  }
  net.clock.t = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms) + 1000;
}

let n = 0;
const pad = Array.from({ length: Math.floor((FETCH_READINGS_MAX_BYTES - 4096) / 3) }, () => []);
const junk = () => ({ key: `made-up ${n++}`, resultId: 'x', signature: 'x', counted: pad });

test('control: with an honest answer of no result, no peer result is kept beyond the committee', async () => {
  const net = network({ evilResult: () => undefined });
  await playToTheEnd(net, [EVIL]);
  for (let i = 0; i < 12; i++) { await net.seats[0].result(net.rh); net.clock.t += ASK_RESULTS_EVERY_MS; }
  assert.ok((net.seats[0].peerResults.get(net.rh) || new Map()).size <= 7);
  net.clock.t += 60000;
  assert.equal((await net.seats[0].result(net.rh)).ok, true);
});

test('one seat that withholds its closing reading and names a new key in each answer: at most a committee of peer results is kept', async () => {
  const net = network({ evilResult: junk }), victim = net.seats[0];
  await playToTheEnd(net, [EVIL]);
  let refused = 0;
  for (let i = 0; i < 12; i++) { const got = await victim.result(net.rh); if (!got.ok) refused++; net.clock.t += ASK_RESULTS_EVERY_MS; }
  const size = victim.peerResults.get(net.rh).size;
  assert.ok(size <= 7, `${size} peer results kept for one round of 7 seats after 12 asks (${refused} refused: not yet)`);
});

test('a round whose closing sample never stands (two honest seats were offline): the kept peer results do not grow with every ask', async () => {
  const net = network({ evilResult: junk }), victim = net.seats[0];
  await playToTheEnd(net, [4, 5, EVIL]);
  await victim.result(net.rh); net.clock.t += ASK_RESULTS_EVERY_MS;
  await collectGarbage(); const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 40; i++) { await victim.result(net.rh); net.clock.t += ASK_RESULTS_EVERY_MS; }
  await collectGarbage(); const grown = process.memoryUsage().heapUsed - before;
  const size = victim.peerResults.get(net.rh).size;
  assert.ok(size <= 7, `${size} peer results kept after 41 asks, heap grown by ${(grown / 1048576).toFixed(1)} MB in ${(40 * ASK_RESULTS_EVERY_MS) / 1000} s of round time; W is ${Number(net.contract.objectionWindowMs) / 1000} s`);
});

// WHAT MUST STAY (kanban #7105): two silent seats of seven and the price still comes; a good answer is not replaced by a bad one; what is kept
// is the checked form; the readings a kept result counts are taken again on a later pass
test('two seats of seven post no closing reading (one of them answering junk): the other five still get their price, and keep one checked result a key', async () => {
  const net = network({ evilResult: junk });
  await playToTheEnd(net, [5, EVIL]);
  const results = [];
  for (let i = 0; i < 4 && results.filter((r) => r && r.ok).length < 5; i++) {
    for (let k = 0; k < 5; k++) results[k] = await net.seats[k].result(net.rh);
    for (const s of net.seats) s.endsAsked.clear();
    net.clock.t += 60000;
  }
  assert.equal(results.filter((r) => r.ok).length, 5, JSON.stringify(results.map((r) => r.ok || r.why)));
  assert.equal(new Set(results.map((r) => r.resultId)).size, 1);
});

test('a junk answer under an honest seat\'s key does not replace its checked result, and only the checked fields are kept', async () => {
  let said = () => undefined;
  const net = network({ evilResult: () => said() }), [victim, signer] = net.seats;
  await playToTheEnd(net, [EVIL]);
  await signer.result(net.rh);        // the first ask starts the wait for the seventh reading
  net.clock.t += 60000;
  const theirs = await signer.result(net.rh);
  assert.equal(theirs.ok, true, theirs.why);
  const signed = signer.list(net.rh, 0, [0, closeSampleK(Number(net.contract.blockTicks))]).result;
  assert.ok(signed && signed.key, 'fixture: the signer serves the result it signed');
  said = () => ({ ...signed, extra: 'e'.repeat(200000) });   // the honest result, padded
  victim.endsAsked.clear();
  await victim.result(net.rh);
  const held = () => [...victim.peerResults.get(net.rh)];
  assert.deepEqual(held().map(([k]) => k), [signed.key]);
  assert.deepEqual(Object.keys(held()[0][1]).sort(), ['close', 'got', 'id', 'open', 'signer']);
  assert.ok(JSON.stringify(held()[0][1], (k, v) => (typeof v === 'bigint' ? String(v) : v)).length < 10000);
  said = () => ({ key: signed.key, resultId: 'f'.repeat(64), signature: '0'.repeat(128), counted: { open: [], close: [] } });
  victim.endsAsked.clear(); victim.firstResultAsk.clear();
  await victim.result(net.rh);
  assert.equal(held().find(([k]) => k === signed.key)[1].id, theirs.resultId);
});
}
