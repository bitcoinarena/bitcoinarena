// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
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
// the leader's own signature of a hand-made certificate, as an ask carries it
function leaderOf(net, i, cert) {
  const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings: cert.readings, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
  const id = dayLevelCertificateId({ roundId: net.rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
  return { key: toHex(net.keys[i].pubkey), signature: toHex(schnorr.sign(id, net.keys[i].secret)) };
}
const MEDIAN = toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(2) }));   // 0, 3, -2, 1, 2, 4, 900000 -> sorted -2 0 1 2 3 4 900000 -> 2

test('seven seats read the day apart, one lying: every seat holds ONE level, the median, certified by the committee', async () => {
  const net = network();
  net.clock.now = START - 1000;
  await beatAll(net);
  assert.equal(net.posts.length, 0, 'nobody reads a day that has not ended');
  net.clock.now = START + 1000;
  await beatAll(net);                       // each seat reads, signs and posts its own reading
  assert.equal(net.posts.filter((p) => p === 'day-level-reading').length, 7 * 6);
  for (const s of net.seats) assert.equal(s.levelHeld(net.rid), null, 'no level before the leader certified one');
  await beatAll(net);                       // rank 0 leads: every reading is in
  for (const [i, s] of net.seats.entries()) {
    const held = s.levelHeld(net.rid);
    assert.ok(held, `seat ${i} holds the level`);
    assert.equal(held.levelHash, MEDIAN, `seat ${i} holds the median`);
    assert.deepEqual(held.candles, dayOf(2));
  }
  const cert = net.seats[3].list(net.rh).certificate;
  assert.equal(cert.readings.length, 7);
  assert.ok(cert.sigs.length >= 5);
  // the gate: entries from start + 600 s, and only with the level held
  assert.match(net.seats[2].entryOpen(net.rid, START + ENTRY_OPEN_AFTER_MS - 1).why, /600 s/);
  assert.ok(net.seats[2].entryOpen(net.rid, START + ENTRY_OPEN_AFTER_MS).ok);
  assert.equal(net.seats[2].voided(net.rid, START + VOID_AFTER_MS), false);
});

test('a different level is refused at every seat that holds one - even one certified by five keys of the committee', async () => {
  const net = network();
  net.clock.now = START + 1000;
  await beatAll(net); await beatAll(net);
  // five readings without the two low ones: another median, signed by five keys - it stands on its own, but a seat holds one level
  const other = handCert(net, [1, 3, 4, 5, 6], [1, 3, 4, 5, 6]);
  assert.notEqual(other.levelHash, MEDIAN);
  for (const s of net.seats) assert.match(s.hold({ round: net.rh, certificate: other }).why, /a different level .* is refused/);
  // a certificate that states another level than its readings' median never stands, held or not
  const fresh = network();
  const lying = { ...handCert(fresh, [0, 1, 2, 3, 4], [0, 1, 2, 3, 4]), levelHash: toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(900000) })) };
  assert.match(fresh.seats[5].hold({ round: fresh.rh, certificate: lying }).why, /median of its readings is/);
  assert.equal(fresh.seats[5].levelHeld(fresh.rid), null);
  // four signatures of five: not certified
  assert.match(fresh.seats[5].hold({ round: fresh.rh, certificate: handCert(fresh, [0, 1, 2, 3, 4], [0, 1, 2, 3]) }).why, /4 of the committee signed it, 5 are needed/);
});

test('a seat does not countersign a set that leaves out a reading it holds, nor a second certificate - after a restart either', async () => {
  const dbs = Array.from({ length: 7 }, () => new DatabaseSync(':memory:'));
  const net = network({ dbs });
  net.clock.now = START + 1000;
  await beatAll(net);                       // readings posted, nobody led yet
  const without6 = handCert(net, [0, 1, 2, 3, 4, 5], []);
  // the ask of the leader of now (kanban #4565: signed by it; an ask without its leader's signature is refused)
  const leaderOf = (c) => {
    const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings: c.readings, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
    const id = dayLevelCertificateId({ roundId: net.rid, dayStartS: DAY, levelHash: s.levelHash, readingIds: s.readingIds });
    const k = net.keys[net.order[0]];
    return { key: toHex(k.pubkey), signature: toHex(schnorr.sign(id, k.secret)) };
  };
  const ask = (c) => ({ round: net.rh, certificate: { levelHash: c.levelHash, readings: c.readings }, leader: leaderOf(c) });
  assert.match(net.seats[2].sign({ ...ask(handCert(net, [0, 1, 2, 3, 4, 5, 6], [])), leader: undefined }).why, /leader's signature/);
  assert.match(net.seats[2].sign(ask(without6)).why, /leaves out the reading of/);
  const all = handCert(net, [0, 1, 2, 3, 4, 5, 6], []);
  const first = net.seats[2].sign(ask(all));
  assert.ok(first.ok, first.why);
  assert.deepEqual(net.seats[2].sign(ask(all)), first, 'the same certificate is answered again');
  // seat 2 restarts: what it signed is on its disk; a set without its reading - or any other - gets no second signature
  const seat2 = net.restart(2);
  const five = handCert(net, [0, 1, 3, 4, 5], []);
  assert.match(seat2.sign(ask(five)).why, /leaves out the reading of|signed another day level/);
  const other = handCert(net, [0, 1, 2, 3, 4, 5], []);
  assert.match(seat2.sign(ask(other)).why, /signed another day level/);
  assert.equal((await seat2.ownReading(net.rid)).signature, (await net.seats[2].ownReading(net.rid)).signature);
});

test('a key that posts two different readings counts for none - the leader shows both, and the seats that held one countersign', async () => {
  const net = network();
  net.clock.now = START + 1000;
  await beatAll(net);
  // a seat that is not the leader posts a second, different reading to the leader alone
  const L = net.order[0], D = L === 6 ? 5 : 6;
  const twice = readingOf(net, D, dayOf(-900000));
  assert.ok(net.seats[L].reading({ round: net.rh, ...twice }).kept);
  await beatAll(net);
  for (const s of net.seats) assert.equal(s.levelHeld(net.rid), null, 'six readings count: the leader waits for the seventh until SERVE_AFTER_MS');
  net.clock.now = START + SERVE_AFTER_MS + 1000;
  await beatAll(net);
  for (const s of net.seats) assert.ok(s.levelHeld(net.rid), 'every seat holds the level: the leader showed both readings');
  const cert = net.seats[L].list(net.rh).certificate;
  assert.equal(cert.readings.length, 6, 'the key that read twice is left out');
  assert.ok(!cert.readings.some((x) => x.key === toHex(net.keys[D].pubkey)));
  const rest = READS.filter((_, i) => i !== D).sort((a, b) => a - b);
  assert.equal(net.seats[L].levelHeld(net.rid).levelHash, toHex(dayLevelHash({ dayStartS: DAY, candles: dayOf(rest[2]) })));   // lower middle of six
});

test('a leader that is down is passed over: the next seat certifies, and the seat that was down catches up', async () => {
  // the rank-0 seat is down; it is given the read of seat 0 (0), so the six others hold 3, -2, 1, 2, 4, 900000 -> the lower middle, 2
  const probe = network();
  const L = probe.order[0], reads = READS.slice();
  [reads[0], reads[L]] = [reads[L], reads[0]];
  const net = network({ down: new Set([L]), reads });
  const up = net.order.slice(1);
  net.clock.now = START + 1000;
  await beatAll(net); await beatAll(net);
  for (const i of up) assert.equal(net.seats[i].levelHeld(net.rid), null, 'rank 0 leads first, and it is down');
  net.clock.now = START + SERVE_AFTER_MS + LEAD_SLOT_MS + 1000;   // rank 1's slot
  await beatAll(net);
  assert.deepEqual(up.map((i) => net.seats[i].levelHeld(net.rid)?.levelHash), Array(6).fill(MEDIAN));
  net.down.clear();
  await net.seats[L].beat();
  assert.equal(net.seats[L].levelHeld(net.rid)?.levelHash, MEDIAN, 'the seat that was down is back and holds the same level');
});

test('no attested level by start + 3,600 s: the round is VOID and takes no entry', async () => {
  const net = network({ failing: new Set([0, 1, 2]) });   // three seats' sources fail: four readings, five are needed
  for (const t of [START + 1000, START + SERVE_AFTER_MS + 1000, START + 1800000, START + VOID_AFTER_MS - 1000]) { net.clock.now = t; await beatAll(net); }
  for (const s of net.seats) assert.equal(s.levelHeld(net.rid), null);
  assert.match(net.seats[4].entryOpen(net.rid, START + ENTRY_OPEN_AFTER_MS).why, /does not hold the day's attested level/);
  assert.equal(net.seats[4].voided(net.rid, START + VOID_AFTER_MS), true);
  assert.match(net.seats[4].entryOpen(net.rid, START + VOID_AFTER_MS).why, /VOID/);
});

test('a round that is not a day round has no day level; a reading of another day is refused', async () => {
  const net = network();
  const other = new DayLevel(net.seats[0].round, { dayRound: () => false });
  assert.match(other.list(net.rh).why, /not a day round/);
  const wrong = { key: toHex(net.keys[1].pubkey), candles: dayOf(0).map(([t, ...p]) => [t + 86400, ...p]), signature: '00'.repeat(64) };
  assert.match(net.seats[0].reading({ round: net.rh, ...wrong }).why, /not of the day/);
  const forged = { ...readingOf(net, 1, dayOf(0)), candles: dayOf(5) };
  assert.match(net.seats[0].reading({ round: net.rh, ...forged }).why, /does not verify/);
});

test('kanban #6379: the reading of a seat that left the committee goes into no set - the seven of now build the level', async () => {
  const net = network();
  const key = (i) => net.keys[i].pubkey;
  // keys 0..6 are the first seating; key 0 leaves and key 7 takes its place under the same round id
  const secret = b32(48);
  net.keys.push({ secret, pubkey: schnorr.getPublicKey(secret) });
  const base = decodeRoundContract(Buffer.from(CONTRACT_HEX, 'hex'));
  const enc = (idx) => encodeRoundContract({ ...base, nodes: idx.map(key), gameVerifySlots: 7, startTimeMs: BigInt(START) });
  let bytes = enc([0, 1, 2, 3, 4, 5, 6]);
  const rid = roundIdOf(decodeRoundContract(bytes)), rh = toHex(rid), after = [1, 2, 3, 4, 5, 6, 7];
  const seats = [];
  const fetcher = async (url, o) => {
    const [, n, door] = /^seat(\d)\/([a-z-]+)/.exec(url), i = Number(n);
    const got = door === 'day-level' ? seats[i].list(rh) : door === 'day-level-reading' ? seats[i].reading(JSON.parse(o.body))
      : door === 'day-level-sign' ? seats[i].sign(JSON.parse(o.body)) : seats[i].hold(JSON.parse(o.body));
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  const clock = { now: START - 1800000 };
  for (let i = 0; i < 8; i++) seats.push(new DayLevel({ identity: net.keys[i], pubkey: key(i), get: (id) => (toHex(id) === rh ? { contract: bytes } : null), openRounds: () => [{ roundId: rid, contract: bytes }] },
    { dayRound: () => true, now: () => clock.now, fetcher, log: () => {}, readDay: async () => ({ source: 'test', candles: dayOf(i % 3) }),
      peersFor: () => decodeRoundContract(bytes).nodes.map((k) => net.keys.findIndex((x) => toHex(x.pubkey) === toHex(k))).filter((j) => j !== i).map((j) => `seat${j}`) }));
  const early = { round: rh, key: toHex(key(0)), candles: dayOf(3),
    signature: toHex(schnorr.sign(dayLevelReadingId({ roundId: rid, dayStartS: DAY, candles: dayOf(3) }), net.keys[0].secret)) };
  for (const i of after) assert.deepEqual(seats[i].reading(early), { ok: true, kept: true });
  bytes = enc(after);
  for (const t of [START + 1000, START + 61000, START + SERVE_AFTER_MS + 1000]) { clock.now = t; for (const i of after) await seats[i].beat(); }
  assert.equal(after.filter((i) => seats[i].levelHeld(rid)).length, 7);
  for (const i of after) assert.ok(!seats[i].list(rh).certificate.readings.some((x) => x.key === early.key), 'the level counts no reading of the seat that left');
});

test('kanban #6229: a reading that comes in after six seats signed does not void the round - they give that certificate again', async () => {
  const net = network(), M = net.order[0], honest = net.order.slice(1);
  net.down.add(M);
  net.clock.now = START + 1000;
  await beatAll(net);                                   // the six readings are at every honest seat
  const cert = handCert(net, honest, []), leader = leaderOf(net, M, cert);
  for (const i of honest) assert.equal(net.seats[i].sign(JSON.parse(JSON.stringify({ round: net.rh, certificate: cert, leader }))).ok, true);
  // the leader hands nothing out, then posts its own one reading to everybody
  for (const i of honest) assert.deepEqual(net.seats[i].reading({ round: net.rh, ...readingOf(net, M, dayOf(READS[M])) }), { ok: true, kept: true });
  for (let t = START + SERVE_AFTER_MS + 1000; t < START + VOID_AFTER_MS; t += 60000) { net.clock.now = t; await beatAll(net); }
  for (const i of honest) assert.equal(net.seats[i].list(net.rh).certificate?.readings.length, 6, 'every honest seat holds the certificate of the six');
});

test('kanban #6229: a leader that asks two seats over its own unposted reading does not void the round - they serve it', async () => {
  const net = network(), M = net.order[0], honest = net.order.slice(1);
  net.down.add(M);
  net.clock.now = START + 1000;
  await beatAll(net);
  const cert = handCert(net, net.order, []), leader = leaderOf(net, M, cert);
  for (const i of honest.slice(-2)) assert.equal(net.seats[i].sign(JSON.parse(JSON.stringify({ round: net.rh, certificate: cert, leader }))).ok, true);
  for (let t = START + SERVE_AFTER_MS + 1000; t < START + VOID_AFTER_MS; t += 60000) { net.clock.now = t; await beatAll(net); }
  for (const i of honest) assert.equal(net.seats[i].list(net.rh).certificate?.readings.length, 7, 'every honest seat holds the certificate of the seven');
});
