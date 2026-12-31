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
import { DayLevel, SERVE_AFTER_MS, LEAD_SLOT_MS, ENTRY_OPEN_AFTER_MS, VOID_AFTER_MS, LATE_ASK_EVERY_MS, LEAD_SKEW_MS } from '../src/day-level.js';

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

function network({ reads = READS, down = new Set(), dbs = null, failing = new Set(), skew = {}, onUrl = null } = {}) {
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
    // a hanging seat: it gives up after every other seat of the same ask has answered, and the clock has moved on
    if (down.has(i) && onUrl) { await new Promise((r) => setImmediate(r)); onUrl(url, i, clock); }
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
  const make = (i) => new DayLevel(roundOf(i), { dayRound: () => true, now: () => clock.now + (skew[i] || 0), fetcher, log: () => {},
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
  // kanban #6229: it holds the set it signed again, so it answers as it did before the restart
  assert.match(seat2.sign(ask(other)).why, /leaves out the reading of/);
  assert.equal(seat2.sign(ask(all)).signature, first.signature);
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

test('kanban #6107: a committee seat that was away over the whole first hour takes the certificate the others hold - its day is not VOID', async () => {
  const net = network(), away = net.order[3];
  net.down.add(away);
  for (const t of [START + 1000, START + SERVE_AFTER_MS + 1000]) { net.clock.now = t; await beatAll(net); }
  const level = net.seats[net.order[0]].levelHeld(net.rid)?.levelHash;
  assert.ok(level, 'the six others certified the level in time');
  net.down.clear();
  net.clock.now = START + VOID_AFTER_MS + 1800000;
  const posts = net.posts.length;
  await net.restart(away).beat();
  assert.equal(net.seats[away].levelHeld(net.rid)?.levelHash, level);
  assert.equal(net.seats[away].voided(net.rid), false);
  assert.ok(net.seats[away].entryOpen(net.rid).ok);
  assert.equal(net.posts.length, posts, 'it only asks: no reading, no lead after the hour');
});

test('kanban #6107: after the hour nobody makes a level - a round without one stays VOID, and its seats ask the others only now and then', async () => {
  const net = network({ failing: new Set([0, 1, 2]) });
  for (const t of [START + 1000, START + VOID_AFTER_MS - 1000]) { net.clock.now = t; await beatAll(net); }
  net.seats.forEach((_, i) => net.restart(i));
  const posts = net.posts.length, seat = net.seats[net.order[0]];
  let asks = 0; const catchUp = seat.catchUp.bind(seat); seat.catchUp = (...a) => { asks += 1; return catchUp(...a); };
  const from = START + VOID_AFTER_MS + HOLD_MS;
  for (let t = from; t < from + 2 * LATE_ASK_EVERY_MS; t += 10000) { net.clock.now = t; await seat.beat(); }
  assert.equal(asks, 2);
  assert.equal(net.posts.length, posts, 'no reading posted, no certificate led');
  assert.equal(seat.levelHeld(net.rid), null);
  assert.match(seat.entryOpen(net.rid).why, /VOID/);
});

// kanban #6107, the condition: a crooked member K signs two readings, collects certificate A with the first and keeps it, posts the
// second; the others certify again without K (#4837) and hold B. A is a certificate that stands - and only K (and whom it gave it to) has it.
function split({ aHolders = [] } = {}) {
  const net = network(), K = 0, away = 6, others = [1, 2, 3, 4, 5];
  net.clock.now = START + 1000;
  const reads = READS.slice(); reads[K] = 900001;
  const A = handCert(net, [0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4], reads);
  const B = handCert(net, [1, 2, 3, 4, 5, 6], others);
  assert.notEqual(A.levelHash, B.levelHash);
  for (const i of [K, ...others]) assert.ok(net.seats[i].hold({ round: net.rh, certificate: aHolders.includes(i) || i === K ? A : B }).ok);
  net.clock.now = START + VOID_AFTER_MS + 1800000;
  return { net, K, away, others, A, B };
}

test('kanban #6107: the late seat takes the level most seats name, not the one a crooked member hands it first', async () => {
  const { net, away, B } = split();
  await net.seats[away].beat();
  assert.equal(net.seats[away].levelHeld(net.rid)?.levelHash, B.levelHash);
});

test('kanban #6107: past the hour a POSTed certificate is not taken - the body cannot say otherwise; the seats\' word is', async () => {
  const { net, away, A, B } = split();
  for (const body of [{ round: net.rh, certificate: A }, { round: net.rh, certificate: A, counted: true }]) {
    assert.match(net.seats[away].hold(body).why, /past the first hour a level is taken from several seats' word/);
  }
  assert.equal(net.seats[away].levelHeld(net.rid), null);
  await net.seats[away].beat();
  assert.equal(net.seats[away].levelHeld(net.rid)?.levelHash, B.levelHash);
  // a seat that holds a level answers as before
  assert.deepEqual(net.seats[away].hold({ round: net.rh, certificate: B }), { ok: true, kept: false, levelHash: B.levelHash });
  assert.match(net.seats[away].hold({ round: net.rh, certificate: A }).why, /a different level .* is refused/);
});

test('kanban #6107: two seats\' word is not enough - the late seat holds nothing, asks again after 60 s and takes B once the others are up', async () => {
  const { net, away, B } = split({ aHolders: [1] });
  for (const i of [2, 3, 4, 5]) net.down.add(i);
  const seat = net.seats[away], t = net.clock.now;
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null);
  net.down.clear();
  net.clock.now = t + 59000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null, 'not asked again yet');
  net.clock.now = t + 60000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, B.levelHash);
});

test('kanban #6107: nobody answers the late ask - nothing held, asked again after 60 s', async () => {
  const { net, away, others, K, B } = split();
  for (const i of [K, ...others]) net.down.add(i);
  const seat = net.seats[away], t = net.clock.now;
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null);
  net.down.clear();
  net.clock.now = t + 59000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null, 'not asked again yet');
  net.clock.now = t + 60000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, B.levelHash);
});

test('kanban #6107: as many seats name A as B - nothing held, said once, asked again only after LATE_ASK_EVERY_MS', async () => {
  const { net, away, B } = split({ aHolders: [1, 2] });
  const seat = net.seats[away], lines = [], t = net.clock.now;
  seat.log = (line) => lines.push(line);
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null, 'three hand A, three hand B');
  net.clock.now = t + LATE_ASK_EVERY_MS; await seat.beat();
  assert.equal(lines.length, 1, 'said once');
  assert.equal(seat.levelHeld(net.rid), null);
  net.seats[0].list = () => ({ ok: true, round: net.rh, readings: [], certificate: null });   // one of A's names none now: B has more
  net.clock.now = t + 2 * LATE_ASK_EVERY_MS - 1000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null, 'not asked again yet');
  net.clock.now = t + 2 * LATE_ASK_EVERY_MS; await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, B.levelHash);
});

test('kanban #7953: no seat signs a level after the first hour - nothing is signed or kept; at start + 59 min it signs as before', async () => {
  const dbs = Array.from({ length: 7 }, () => new DatabaseSync(':memory:'));
  const net = network({ dbs });
  net.clock.now = START + 1000;
  await beatAll(net);                       // readings posted, nobody led yet
  // the ask of the leader of `t` over the six readings that count, with the seventh seat's second reading beside it (`doubles` are kept)
  const ask = (t, twice = true) => {
    const L = net.order[t < START + SERVE_AFTER_MS ? 0 : Math.floor((t - START - SERVE_AFTER_MS) / LEAD_SLOT_MS) % 7];
    const D = [0, 1].find((i) => i !== L);
    const cert = handCert(net, [0, 1, 2, 3, 4, 5, 6].filter((i) => !twice || i !== D), []);
    return { L, body: { round: net.rh, certificate: { levelHash: cert.levelHash, readings: cert.readings }, leader: leaderOf(net, L, cert), ...(twice ? { doubles: [readingOf(net, D, dayOf(-900000))] } : {}) } };
  };
  const signedRows = (i) => dbs[i].prepare("SELECT COUNT(*) AS n FROM day_level WHERE slot = 'signed'").get().n;
  for (const t of [START + 10800000, START + VOID_AFTER_MS + LEAD_SKEW_MS + 1]) {
    net.clock.now = t;
    const { L, body } = ask(t), s = [2, 3].find((i) => i !== L), before = net.seats[s].list(net.rh).readings.length;
    assert.match(net.seats[s].sign(body).why, /the day level's hour is over/);
    assert.equal(signedRows(s), 0, 'nothing signed');
    assert.equal(net.seats[s].list(net.rh).readings.length, before, 'nothing kept');
  }
  net.clock.now = START + 3540000;
  const { L, body } = ask(net.clock.now, false), s = [2, 3].find((i) => i !== L);
  const got = net.seats[s].sign(body);
  assert.ok(got.ok, got.why);
  assert.equal(signedRows(s), 1);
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

// kanban #6107, the cures after the second critic. A POSTed level is taken a minute longer than a signature is given.
const HOLD_MS = 60000;   // day-level.js HOLD_AFTER_MS

test('kanban #6107: a level signed in the last seconds of the hour is held by every seat that answers, not by its leader alone', async () => {
  const probe = network(), L = probe.order[Math.floor((VOID_AFTER_MS - 1000 - SERVE_AFTER_MS) / LEAD_SLOT_MS) % 7], H = [0, 1, 2, 3, 4, 5, 6].find((i) => i !== L);
  const seen = new Set();
  // seat H hangs (GET 10 s, POST 5 s); every clock but the leader's is 2 s ahead
  const net = network({ down: new Set([H]), skew: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].filter((i) => i !== L).map((i) => [i, 2000])),
    onUrl: (url, i, clock) => { const d = url.split('/')[1].split('?')[0]; if (i === H && !seen.has(d)) { seen.add(d); clock.now += d === 'day-level' ? 10000 : d === 'day-level-reading' ? 0 : 5000; } } });
  net.clock.now = START + 1000;
  for (const i of net.order) if (i !== H) { const { ok, source, ...b } = await net.seats[i].ownReading(net.rid); for (const j of net.order) if (j !== H) net.seats[j].reading(b); }
  net.clock.now = START + VOID_AFTER_MS - 1000; seen.clear();
  await net.seats[L].beat();
  assert.ok(net.clock.now > START + VOID_AFTER_MS + LEAD_SKEW_MS - 2000, 'the certificate is handed out past the signing window of the others');
  for (const [i, s] of net.seats.entries()) if (i !== H) assert.ok(s.levelHeld(net.rid), `seat ${i} holds the level`);
});

test('kanban #6107: a POSTed level is taken until a minute past the hour, and the first late ask of all seats is not made before that', async () => {
  const net = network(), cert = handCert(net, [0, 1, 2, 3, 4], [0, 1, 2, 3, 4]);
  net.clock.now = START + VOID_AFTER_MS + HOLD_MS;
  assert.ok(net.seats[5].hold({ round: net.rh, certificate: cert }).ok);
  net.clock.now += 1;
  assert.match(net.seats[6].hold({ round: net.rh, certificate: cert }).why, /past the first hour/);
  const quiet = network({ failing: new Set([0, 1, 2]) }), seat = quiet.seats[0], asks = [];
  const catchUp = seat.catchUp.bind(seat); seat.catchUp = (rid, o) => { asks.push(!!o?.late); return catchUp(rid, o); };
  for (const t of [VOID_AFTER_MS, VOID_AFTER_MS + HOLD_MS - 1000]) { quiet.clock.now = START + t; await seat.beat(); }
  assert.deepEqual(asks, [false, false], 'the ordinary catch-up, as in the hour');
  assert.equal(quiet.posts.length, 0, 'no reading, no lead after the hour');
  quiet.clock.now = START + VOID_AFTER_MS + HOLD_MS; await seat.beat();
  assert.deepEqual(asks, [false, false, true]);
});

// two crooked seats K (0) and K2 (1): certificate A counts K's first reading; B is made without K, over its two readings. Every
// signature is given through sign(), every certificate handed over through hold(). `honest` sign; the first of them gets A, the rest B.
async function twoCertificates({ honest }) {
  const net = network(), K = 0, K2 = 1, away = [6];
  net.clock.now = START + 1000;
  const reads = READS.slice(); reads[K] = -900000;
  const all = [0, 1, 2, 3, 4, 5, 6].filter((i) => !away.includes(i));
  const own = new Map(all.map((i) => [i, readingOf(net, i, dayOf(reads[i]))]));
  for (const h of honest) { const { ok, source, ...b } = await net.seats[h].ownReading(net.rid); own.set(h, b); }
  const plain = (i) => ({ key: own.get(i).key, candles: own.get(i).candles, signature: own.get(i).signature });
  for (const i of all) for (const j of honest) net.seats[j].reading({ round: net.rh, ...plain(i) });
  const certOf = (idx) => {
    const readings = idx.map(plain).sort((a, b) => (a.key < b.key ? -1 : 1));
    const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
    assert.ok(s.ok, s.why); return { levelHash: toHex(s.levelHash), readings };
  };
  const ask = (leader, cert, doubles) => {
    const l = leaderOf(net, leader, cert), sigs = [K, K2].map((i) => leaderOf(net, i, cert));
    for (const h of honest) { const r = net.seats[h].sign({ round: net.rh, certificate: cert, leader: l, ...(doubles ? { doubles } : {}) }); if (r.ok) sigs.push({ key: r.key, signature: r.signature }); }
    return { ...cert, sigs };
  };
  const leadTime = (i, from) => { for (let t = from; ; t += LEAD_SLOT_MS) if (net.order[Math.floor((t - START - SERVE_AFTER_MS) / LEAD_SLOT_MS) % 7] === i) return t; };
  net.clock.now = leadTime(K, START + SERVE_AFTER_MS + 1000);
  const A = ask(K, certOf(all));
  net.clock.now = leadTime(K2, net.clock.now);
  const B = ask(K2, certOf(all.filter((i) => i !== K)), [plain(K), readingOf(net, K, dayOf(900001))]);
  assert.notEqual(A.levelHash, B.levelHash);
  assert.ok(net.seats[honest[0]].hold({ round: net.rh, certificate: A }).ok);
  for (const h of honest.slice(1)) assert.ok(net.seats[h].hold({ round: net.rh, certificate: B }).ok);
  // the crooked seats name A for ever and keep the second reading to themselves
  for (const k of [K, K2]) net.seats[k].list = () => ({ ok: true, round: net.rh, readings: A.readings, certificate: A });
  net.clock.now = START + VOID_AFTER_MS + 1800000;
  return { net, A, B };
}

test('kanban #6107: two crooked seats and two certificates - a late seat takes not the one the most honest seats refuse', async () => {
  const { net, A } = await twoCertificates({ honest: [2, 3, 4, 5] });
  await net.seats[6].beat();
  assert.notEqual(net.seats[6].levelHeld(net.rid)?.levelHash, A.levelHash);
});

test('kanban #6107: two certificates, one honest holder of the second restarting while the late seat asks', async () => {
  const { net, A } = await twoCertificates({ honest: [2, 3, 4, 5] });
  net.down.add(5); await net.seats[6].beat(); net.down.delete(5);
  assert.notEqual(net.seats[6].levelHeld(net.rid)?.levelHash, A.levelHash);
});

test('kanban #6107: two certificates, two late seats, every seat up - neither takes the first', async () => {
  const { net, A } = await twoCertificates({ honest: [2, 3, 4] });   // seat 5 read nothing here, 6 was away
  for (const i of [5, 6]) await net.seats[i].beat();
  for (const i of [5, 6]) assert.notEqual(net.seats[i].levelHeld(net.rid)?.levelHash, A.levelHash, `seat ${i}`);
});

// every seat but the late one (6) and `without` holds the one certificate of all readings
function oneLevel({ without = [] } = {}) {
  const net = network(), cert = handCert(net, [0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4]);
  net.clock.now = START + 1000;
  for (const i of [0, 1, 2, 3, 4, 5]) if (!without.includes(i)) assert.ok(net.seats[i].hold({ round: net.rh, certificate: cert }).ok);
  net.clock.now = START + VOID_AFTER_MS + 1800000;
  return { net, cert, seat: net.seats[6] };
}

test('kanban #6107: three seats name one level and three do not answer - nothing held, asked again after 60 s, held once a fourth answers', async () => {
  const { net, cert, seat } = oneLevel(), t = net.clock.now, lines = [];
  seat.log = (line) => lines.push(line);
  for (const i of [3, 4, 5]) net.down.add(i);
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null);
  assert.match(lines.join('\n'), /3 name .* 0 name another and 3 did not answer/);
  net.down.delete(3);
  net.clock.now = t + 59000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid), null, 'not asked again yet');
  net.clock.now = t + 60000; await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, cert.levelHash);
});

test('kanban #6107: two seats down for good and four name one level - held', async () => {
  const { net, cert, seat } = oneLevel();
  for (const i of [4, 5]) net.down.add(i);
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, cert.levelHash);
});

test('kanban #6107: two levels stand and none counts a key that read twice - three against two and one silent: nothing held', async () => {
  const { net, away } = split({ aHolders: [1, 2] });
  net.down.add(4);
  await net.seats[away].beat();
  assert.equal(net.seats[away].levelHeld(net.rid), null);
});

test('kanban #6107: five honest seats hold a level that counts a key which shows a second reading afterwards - the late seat takes it', async () => {
  const { net, cert, seat } = oneLevel();
  for (const [i, s] of net.seats.entries()) if (i !== 6) assert.ok(s.reading({ round: net.rh, ...readingOf(net, 0, dayOf(900001)) }).kept);
  for (const i of [1, 2, 3, 4, 5]) assert.equal(net.seats[i].levelHeld(net.rid)?.levelHash, cert.levelHash);
  await seat.beat();
  assert.equal(seat.levelHeld(net.rid)?.levelHash, cert.levelHash);
});

async function splitThenRestart(restarted, { signers = 3, gone = 0 } = {}) {
  const dbs = READS.map(() => new DatabaseSync(':memory:'));
  const net = network({ dbs });
  const M = net.order[0], honest = net.order.slice(1), first = honest.slice(0, signers), rest = honest.slice(signers);
  net.clock.now = START + 1000;
  net.down.add(M);
  await beatAll(net);                                   // the six read, sign and post their readings
  const A = readingOf(net, M, dayOf(READS[M])), B = readingOf(net, M, dayOf(777));
  // the first leader asks the first `signers` seats over the six readings and its own A, and hands out nothing
  const cert = handCert(net, net.order, []);
  cert.readings = cert.readings.map((x) => (x.key === A.key ? A : x));
  for (const i of first) { const r = net.seats[i].sign({ round: net.rh, certificate: { levelHash: cert.levelHash, readings: cert.readings }, leader: leaderOf(net, M, cert) }); assert.equal(r.ok, true, r.why); }
  for (const i of rest) assert.equal(net.seats[i].reading({ round: net.rh, ...B }).kept, true);   // and posts B to the others
  for (const i of rest.slice(rest.length - gone)) net.down.add(i);
  for (const i of restarted === 'first' ? first : restarted === 'all' ? honest : []) net.restart(i);
  for (net.clock.now = START + SERVE_AFTER_MS + 1000; net.clock.now < START + VOID_AFTER_MS; net.clock.now += 30000) await beatAll(net);
  return honest.filter((i) => !net.down.has(i) && net.seats[i].levelHeld(net.rid)).length;
}
for (const who of ['none', 'first', 'all'])
  test(`kanban #6229: a key read twice, three seats signed over one reading, restarted: ${who} - the six honest seats still certify`, async () => {
    assert.equal(await splitThenRestart(who), 6);
  });

// with one signer only, no second signer's answer brings the reading back: the signer's own disk is the one place left that has it
for (const restarted of ['none', 'first'])
  test(`kanban #6229: a key read twice, one seat signed over one reading, another is down, restarted: ${restarted} - the five still certify`, async () => {
    assert.equal(await splitThenRestart(restarted, { signers: 1, gone: 1 }), 5);
  });

test('kanban #6229: a kept signature of an older seat, without its readings, is read as before - the seat holds its own reading only', async () => {
  const dbs = READS.map(() => new DatabaseSync(':memory:'));
  const net = network({ dbs });
  const M = net.order[0], honest = net.order.slice(1), i = honest[0];
  net.down.add(M);
  net.clock.now = START + 1000;
  await beatAll(net);
  const cert = handCert(net, honest, []), ask = JSON.parse(JSON.stringify({ round: net.rh, certificate: cert, leader: leaderOf(net, M, cert) }));
  const got = net.seats[i].sign(ask);
  assert.equal(got.ok, true, got.why);
  assert.equal(dbs[i].prepare("UPDATE day_level SET value = json_remove(value, '$.readings') WHERE slot = 'signed'").run().changes, 1);
  net.restart(i);
  assert.deepEqual(net.seats[i].list(net.rh).readings.map((x) => x.key), [toHex(net.keys[i].pubkey)]);
  assert.equal(net.seats[i].sign(ask).signature, got.signature);
  // and the lock is the disk's: restarted again, another certificate gets no signature
  net.restart(i);
  const other = handCert(net, honest.slice(0, 5), []);
  assert.match(net.seats[i].sign(JSON.parse(JSON.stringify({ round: net.rh, certificate: other, leader: leaderOf(net, M, other) }))).why, /signed another day level/);
});

// kanban #6107: a key's two readings stay known after a restart. Honest seats' sources a few cents apart, none lying.
const NEAR = [0, 3, -2, 1, 2, 4, 5];
const DBS = () => READS.map(() => new DatabaseSync(':memory:'));
const heldLevels = (net, idx) => idx.map((i) => net.seats[i].levelHeld(net.rid)?.levelHash?.slice(0, 8) || 'none');
// seat M asks `idx` through sign() for `cert`, which then carries M's and every given signature
function signedBy(net, M, cert, idx) {
  const leader = leaderOf(net, M, cert);
  const got = idx.map((i) => net.seats[i].sign({ round: net.rh, certificate: { levelHash: cert.levelHash, readings: cert.readings }, leader }));
  cert.sigs = [{ ...leader }, ...got.filter((x) => x.ok !== false && x.signature).map((x) => ({ key: x.key, signature: x.signature }))];
  return cert;
}
// the level of the readings seat `from` holds, with `extra` in place of those of the same key
function setOf(net, from, extra) {
  const readings = [...net.seats[from].list(net.rh).readings.filter((x) => !extra.some((e) => e.key === x.key)), ...extra].sort((a, b) => (a.key < b.key ? -1 : 1));
  const s = dayLevelReadingsStand({ roundId: net.rid, dayStartS: DAY, readings, committee: net.keys.map((k) => k.pubkey), threshold: 5, verify });
  assert.ok(s.ok, s.why);
  return { levelHash: toHex(s.levelHash), readings, sigs: [] };
}

// two crooked seats K1 and K2 and a late seat L: X is signed over K1's first reading, then K1 shows a second one and the honest seats
// hold A without it; past the first hour K2, counted by A, shows a second reading too, and both crooked seats hand L the certificate X
for (const both of [false, true]) for (const restarted of [false, true]) test(`kanban #6107: K1 and K2 read twice, K2 shows ${both ? 'both' : 'its second'}, the holders ${restarted ? 'restarted' : 'not restarted'} - the late seat takes the level the four honest hold`, async () => {
  const net = network({ dbs: DBS(), reads: NEAR });
  const [K1, h1, h2, h3, h4, K2, L] = net.order, honest = [h1, h2, h3, h4], up = [...honest, K2];
  const v1 = readingOf(net, K1, dayOf(900000)), v2 = readingOf(net, K1, dayOf(777));
  net.clock.now = START + 1000; net.down.add(K1); net.down.add(L); net.down.add(K2);
  await beatAll(net);
  net.clock.now = START + 20000;
  const X = signedBy(net, K1, setOf(net, h1, [v1]), up);
  assert.equal(X.sigs.length, 6);
  net.down.delete(K2); net.clock.now += 5000; await net.seats[K2].beat();   // K2 reads and posts only now
  for (const i of up) for (const x of [v1, v2]) net.seats[i].reading({ round: net.rh, ...x });
  net.clock.now = START + SERVE_AFTER_MS + LEAD_SLOT_MS + 1000;
  await beatAll(net);
  const a = heldLevels(net, honest);
  assert.equal(new Set(a).size, 1); assert.notEqual(a[0], 'none'); assert.notEqual(a[0], X.levelHash.slice(0, 8), 'two levels');
  net.clock.now = START + VOID_AFTER_MS + 120000; net.down.clear();
  if (restarted) for (const i of honest) net.restart(i);
  const w2 = readingOf(net, K2, dayOf(4242)), w1 = heldOf(net, K2, dayOf(NEAR[K2]));
  net.seats[K1].list = () => ({ ok: true, round: net.rh, readings: [], certificate: X });
  net.seats[K2].list = () => ({ ok: true, round: net.rh, readings: both ? [w1, w2] : [w2], certificate: X });
  for (let n = 0; n < 6; n++) { await net.seats[L].beat(); net.clock.now += LATE_ASK_EVERY_MS + 1000; }
  assert.equal(heldLevels(net, [L])[0], a[0]);
});

test('kanban #6107: a restarted seat that signed six readings gives no second signature over all seven', async () => {
  const net = network({ dbs: DBS(), reads: NEAR });
  const M = net.order[0], i = net.order[1], late = net.order[6];
  net.clock.now = START + 1000; net.down.add(late); await beatAll(net);
  const six = handCert(net, net.order.slice(0, 6), [], NEAR), seven = handCert(net, net.order, [], NEAR);
  const ask = (cert) => net.seats[i].sign({ round: net.rh, certificate: { levelHash: cert.levelHash, readings: cert.readings }, leader: leaderOf(net, M, cert) });
  assert.equal(ask(six).ok, true);
  net.restart(i);
  assert.match(ask(seven).why || 'SIGNED', /signed another day level/);
});

test('kanban #6107: a key read twice is one row on the disk - a third reading and the same again write nothing; a bad row is skipped', async () => {
  const dbs = DBS(), net = network({ dbs, reads: NEAR });
  const [K, i] = net.order, key = toHex(net.keys[K].pubkey);
  net.clock.now = START + 1000;
  const [v1, v2, v3] = [900000, 777, 4242].map((d) => readingOf(net, K, dayOf(d)));
  const post = (v) => net.seats[i].reading({ round: net.rh, ...v });
  const rows = () => dbs[i].prepare("SELECT rowid, slot, value FROM day_level WHERE slot LIKE 'twice:%' ORDER BY slot").all().map((r) => ({ ...r }));
  const heard = () => net.seats[i].list(net.rh).readings.filter((x) => x.key === key).map((x) => x.signature);
  assert.equal(post(v1).kept, true);
  assert.deepEqual(rows(), [], 'one reading writes no row');
  assert.equal(post(v2).kept, true);
  const one = rows();
  assert.deepEqual(one.map((r) => r.slot), [`twice:${key}`]);
  for (const v of [v3, v2, v1]) assert.equal(post(v).kept, false);
  assert.deepEqual(rows(), one);
  for (const [k, value] of [['bad', '{'], ['empty', 'null'], ['short', JSON.stringify({ key, readings: [] })]])
    dbs[i].prepare('INSERT INTO day_level (round, slot, value) VALUES (?, ?, ?)').run(net.rh, `twice:${k}`, value);
  net.restart(i);
  assert.deepEqual(heard(), [v1.signature, v2.signature], 'both readings after a restart');
  for (const v of [v3, v1]) assert.equal(post(v).kept, false);
  assert.equal(rows().length, 4);
});

test('kanban #6107: a second reading the disk does not take is held in memory, said once', async () => {
  const dbs = DBS(), net = network({ dbs, reads: NEAR });
  const [K, i] = net.order, said = [];
  net.seats[i].log = (line) => said.push(line);
  net.clock.now = START + 1000;
  dbs[i].exec("CREATE TRIGGER full BEFORE INSERT ON day_level WHEN NEW.slot LIKE 'twice:%' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  for (const d of [900000, 777, 4242]) net.seats[i].reading({ round: net.rh, ...readingOf(net, K, dayOf(d)) });
  assert.equal(net.seats[i].list(net.rh).readings.length, 2);
  assert.equal(said.length, 1);
  assert.match(said[0], /disk full/);
});
