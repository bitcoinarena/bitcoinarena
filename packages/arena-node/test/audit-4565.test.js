// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// audit-4565 (kanban #4565, found by attack audit #4535 as wf20-c0-seat-attest-1): fixture copied from day-level-seats.test.js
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

// ONE MALICIOUS COMMITTEE SEAT MUST NOT VOID A DAY ROUND (kanban #4565). POST /day-level-sign took an ask from anybody (no leader
// check), and a seat locks itself (#signOnce) to the first certificate whose readings cover every reading it holds. Seat M held its own
// reading back, asked three honest seats to countersign the six honest readings (public on GET /day-level) - they locked to that set -
// and then posted its own reading to the other three honest seats only: no certificate reached 5 of 7, the round went VOID. Now a seat
// countersigns only an ask of the round's leader of now, signed by that leader.
test('one committee seat cannot void a day round that six honest, online seats read: a level is held by start + 3,600 s', async () => {
  const probe = network();
  const L = probe.order[0];
  const M = probe.order[3];                                  // the malicious seat: not the first leader
  const net = network({ down: new Set([M]) });               // M stays silent: it posts nothing on its own beat, answers nobody
  const honest = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== M);
  const others = honest.filter((i) => i !== L);
  const A = others.slice(0, 3), B = [L, ...others.slice(3)];
  net.clock.now = START + 1000;
  await beatAll(net);                                        // the six honest readings go to every honest seat
  // (1) M asks the seats of A to countersign the six honest readings, read off GET /day-level - unsigned, and signed by M itself
  const six = net.seats[L].list(net.rh).readings;
  assert.equal(six.length, 6);
  const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings: six, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
  assert.ok(s.ok, s.why);
  const id = dayLevelCertificateId({ roundId: net.rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
  const certificate = { levelHash: toHex(s.levelHash), readings: six };
  const asM = { key: toHex(net.keys[M].pubkey), signature: toHex(schnorr.sign(id, net.keys[M].secret)) };
  const asLeaderForged = { key: toHex(net.keys[L].pubkey), signature: asM.signature };
  const refused = [];
  for (const i of A) for (const ask of [{}, { leader: asM }, { leader: asLeaderForged }]) {
    const a = net.seats[i].sign({ round: net.rh, certificate, ...ask });
    refused.push(a.ok === false);
  }
  // (2) M posts its own, honest-looking reading to the seats of B only
  const mine = readingOf(net, M, dayOf(READS[M]));
  for (const i of B) assert.ok(net.seats[i].reading({ round: net.rh, ...mine }).kept);
  // the honest seats run their duty for the whole hour
  for (let t = START + 2000; t < START + VOID_AFTER_MS; t += 30000) { net.clock.now = t; await beatAll(net); }
  const held = honest.map((i) => net.seats[i].levelHeld(net.rid));
  assert.ok(held.every(Boolean), `six honest seats online for an hour hold a day level (held at ${held.filter(Boolean).length} of 6; voided: ${net.seats[L].voided(net.rid, START + VOID_AFTER_MS)})`);
  assert.ok(refused.every(Boolean), 'an ask that does not come from the leader of now, signed by it, is refused');
  // the level held is the median of all seven readings: M's reading counts, it only could not lock anybody
  assert.equal(held[0].levelHash, held.at(-1).levelHash);
  assert.equal(net.seats[L].list(net.rh).certificate.readings.length, 7);
});
