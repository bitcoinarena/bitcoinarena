// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// audit-4837 (kanban #4837, from wf20-e0-seat-attest-1 of the attack audit #4535): fixture copied from day-level-seats.test.js
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY LEVEL AT SEVEN SEATS (kanban #3988, §25A.8, ruling 12010 item 2): seven committee seats of one day round, each reading the day
// before it from its own sources (a little apart, one of them lying), build ONE level - the median of the readings, certified by five -
// and every seat holds the same hash; a different level is refused at every seat; a leader that leaves out a reading is refused; a seat
// signs one certificate a round, after a restart too; a leader that is down is passed over; no level by start + 3,600 s is VOID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CANDLE_S, dayLevelHash, dayLevelReadingId, dayLevelReadingsStand, dayLevelCertificateId } from '../../arena-protocol/src/day-level.js';
import { DayLevel, SERVE_AFTER_MS, LEAD_SLOT_MS, ENTRY_OPEN_AFTER_MS, VOID_AFTER_MS } from '../src/day-level.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = Date.UTC(2026, 10, 29);       // the day round of 2026-11-29: its level is 2026-11-28
const DAY = START / 1000 - 86400;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const dayOf = (d = 0) => Array.from({ length: 48 }, (_, i) => {
  const o = 9100000 + i * 1234 + d, c = o + (i % 2 ? -5000 : 7000);
  return [DAY + i * CANDLE_S, o, Math.max(o, c) + 2500, Math.min(o, c) - 3100, c];
});
// what each seat's sources answer: a few cents apart, seat 6 lies by $9,000
const READS = [0, 3, -2, 1, 2, 4, 900000];

function network({ reads = READS, down = new Set(), dbs = null, failing = new Set() } = {}) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(Buffer.from(CONTRACT_HEX, 'hex'));
  const bytes = encodeRoundContract({ ...base, nodes: keys.map((k) => k.pubkey), gameVerifySlots: 7, startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  // the committee's order is the contract's: `order[r]` is the seat at rank r (rank 0 leads first)
  const order = contract.nodes.map((k) => keys.findIndex((x) => toHex(x.pubkey) === toHex(k)));
  const clock = { now: START };
  const seats = [], posts = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (down.has(i)) throw new Error('that seat is down');
    let got;
    const q = /^seat\d\/day-level\?round=([0-9a-f]{64})$/.exec(url);
    if (q) got = seats[i].list(q[1]);
    else {
      const door = /^seat\d\/(day-level-reading|day-level-sign|day-level-attested)$/.exec(url)[1];
      posts.push(door);
      const body = JSON.parse(o.body);
      got = door === 'day-level-reading' ? seats[i].reading(body) : door === 'day-level-sign' ? seats[i].sign(body) : seats[i].hold(body);
    }
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  const roundOf = (i) => ({ identity: keys[i], get pubkey() { return keys[i].pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
    openRounds: () => [{ roundId: rid, contract: bytes }], ...(dbs ? { db: dbs[i] } : {}) });
  const make = (i) => new DayLevel(roundOf(i), { dayRound: () => true, now: () => clock.now, fetcher, log: () => {},
    readDay: async (d) => { assert.equal(d, DAY); if (failing.has(i)) throw new Error('every source failed'); return { source: 'test', candles: dayOf(reads[i]) }; },
    peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) });
  keys.forEach((_, i) => seats.push(make(i)));
  const restart = (i) => { seats[i] = make(i); return seats[i]; };
  return { seats, rid, rh: toHex(rid), keys, clock, posts, restart, down, order };
}
// every seat beats once, in the committee's order (the leader first)
const beatAll = async (net) => { for (const i of net.order) if (!net.down.has(i)) await net.seats[i].beat(); };
const readingOf = (net, i, candles) => ({ key: toHex(net.keys[i].pubkey), candles, signature: toHex(schnorr.sign(dayLevelReadingId({ roundId: net.rid, dayStartS: DAY, candles }), net.keys[i].secret)) });
// seat i's own reading as the seats hold it (a BIP-340 signature is made anew each time), else a fresh one
const heldOf = (net, i, candles) => {
  const key = toHex(net.keys[i].pubkey);
  for (const s of net.seats) { const x = s.list(net.rh).readings?.find((r) => r.key === key && JSON.stringify(r.candles) === JSON.stringify(candles)); if (x) return x; }
  return readingOf(net, i, candles);
};
// a certificate made by hand of `idx`'s readings, signed by the keys `signers`
function handCert(net, idx, signers, reads = READS) {
  const readings = idx.map((i) => heldOf(net, i, dayOf(reads[i]))).sort((a, b) => (a.key < b.key ? -1 : 1));
  const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
  assert.ok(s.ok, s.why);
  const id = dayLevelCertificateId({ roundId: net.rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
  return { levelHash: toHex(s.levelHash), readings, sigs: signers.map((i) => ({ key: toHex(net.keys[i].pubkey), signature: toHex(schnorr.sign(id, net.keys[i].secret)) })) };
}

// ONE EQUIVOCATING COMMITTEE SEAT VOIDS A DAY ROUND (no stranger ask needed: survives a leader-only /day-level-sign, gap left by #4565).
// The design says "a key that posted two different readings counts for none". Seat M signs TWO different readings of the day and posts
// R1 to the first leader L and two other honest seats (A), R2 to the other three honest seats (B); each honest seat sees only one, so M
// counts at every seat. L builds a 7-reading certificate with R1: L and A countersign (#signOnce locks them), B refuse (they hold R2).
// Later catch-up shows everybody both readings, M counts for none, and the next leader builds the 6 honest readings - but L and A are
// locked to the first certificate ("signed another day level"): 3 of 7 sign, never 5. The round is VOID although six honest seats read
// the same day and stayed online for the whole hour.
test('one equivocating committee seat cannot void a day round that six honest, online seats read', async () => {
  const probe = network();
  const L = probe.order[0];
  const M = probe.order[3];
  const net = network({ down: new Set([M]) });               // M answers nobody after its two posts
  const honest = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== M);
  const others = honest.filter((i) => i !== L);
  const A = [L, ...others.slice(0, 2)], B = others.slice(2);
  net.clock.now = START + 1000;
  const r1 = readingOf(net, M, dayOf(READS[M]));
  const r2 = readingOf(net, M, dayOf(READS[M] + 1));          // a second, different reading of the same day, signed by M
  for (const i of A) assert.ok(net.seats[i].reading({ round: net.rh, ...r1 }).kept);
  for (const i of B) assert.ok(net.seats[i].reading({ round: net.rh, ...r2 }).kept);
  for (let t = START + 1000; t < START + VOID_AFTER_MS; t += 30000) { net.clock.now = t; await beatAll(net); }
  const held = honest.map((i) => net.seats[i].levelHeld(net.rid));
  assert.ok(held.every(Boolean), `six honest seats online for an hour hold a day level (held at ${held.filter(Boolean).length} of 6; voided: ${net.seats[L].voided(net.rid, START + VOID_AFTER_MS)})`);
  // kanban #4837: one level at every honest seat, and it does not count the key that read twice
  assert.equal(new Set(held.map((h) => h.levelHash)).size, 1);
  const cert = net.seats[L].list(net.rh).certificate;
  assert.ok(!cert.readings.some((r) => r.key === toHex(net.keys[M].pubkey)), 'the held certificate leaves out the key that read twice');
});

// control: M posts the SAME reading to everyone and then answers nobody - every honest seat holds the level, M's reading counted
test('control: a seat that posts one reading to everyone and goes down does not void the round', async () => {
  const probe = network();
  const L = probe.order[0];
  const M = probe.order[3];
  const net = network({ down: new Set([M]) });
  const honest = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== M);
  net.clock.now = START + 1000;
  const r1 = readingOf(net, M, dayOf(READS[M]));
  for (const i of honest) assert.ok(net.seats[i].reading({ round: net.rh, ...r1 }).kept);
  for (let t = START + 1000; t < START + VOID_AFTER_MS; t += 30000) { net.clock.now = t; await beatAll(net); }
  const held = honest.map((i) => net.seats[i].levelHeld(net.rid));
  assert.ok(held.every(Boolean));
  assert.equal(new Set(held.map((h) => h.levelHash)).size, 1);
  assert.equal(net.seats[L].list(net.rh).certificate.readings.length, 7);
});
