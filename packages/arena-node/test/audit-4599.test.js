// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// audit-4599 (kanban #4599, from wf20-c0-seat-attest-2 of kanban #1489 run #4535): fixture copied from day-level-seats.test.js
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
import { DayLevel, POST_ANSWER_MAX_BYTES, FETCH_MAX_BYTES, SERVE_AFTER_MS, LEAD_SLOT_MS, ENTRY_OPEN_AFTER_MS, VOID_AFTER_MS } from '../src/day-level.js';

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

// ONE COMMITTEE SEAT'S ANSWER TO POST /day-level-reading (and -sign, -attested) IS READ WHOLE: DayLevel #post takes r.json() with no
// byte cap (catchUp caps GET /day-level at FETCH_MAX_BYTES, #post does not). Every honest committee seat posts its reading to the
// malicious seat each day round, and the leader its asks: the malicious seat answers 200 with a never-ending JSON string and the honest
// seat buffers it until the 5 s timeout - hundreds of MB on a fast link, then a JSON.parse of it on the seat's one thread.
test('a committee seat\'s answer to the posts of the day level is read only up to a cap', async () => {
  const net = network();
  const i = net.order[0];
  let pulled = 0;
  const CHUNK = new TextEncoder().encode('x'.repeat(64 * 1024));
  const huge = () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"ok":true,"pad":"')); },
    pull(c) { if (pulled >= 32 * 1024 * 1024) { c.enqueue(new TextEncoder().encode('"}')); c.close(); return; } pulled += CHUNK.length; c.enqueue(CHUNK); },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const seat = new DayLevel(net.seats[i].round, { dayRound: () => true, now: () => START + 1000, log: () => {},
    readDay: async () => ({ source: 'test', candles: dayOf(0) }), peersFor: () => ['https://malicious.seat'], fetcher: async () => huge() });
  await seat.beat();                                         // reads the day, posts its reading to the one peer
  assert.ok(pulled <= POST_ANSWER_MAX_BYTES + 128 * 1024, `the honest seat read ${pulled} bytes of one peer's answer to POST /day-level-reading (cap ${POST_ANSWER_MAX_BYTES})`);
});
