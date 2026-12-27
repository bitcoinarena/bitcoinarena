// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7011: THE SEATS' PRICES CAME TOO LATE. Measured 12-23 on the live seats: a beat ended only once every post was answered and every
// certificate it led had been asked, and the next beat was set only then - so one seat answering slowly made the next mark's reading a mark
// late. Now every mark's beat is set whether the last one ended or not, at most BEATS_OPEN_MAX run at once, and nothing is signed twice.
// Fake timers: setTimer keeps (fn, at) and the clock is the test's. The network fixture is price-feed-window-start-5155's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import * as feed from '../src/price-feed.js';

const { PriceFeed } = feed;
const BEATS_OPEN_MAX = feed.BEATS_OPEN_MAX ?? 3;   // the test runs against the feed before #7011 too, and is red there

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const M = START + 5 * 5000;   // a 5 s mark inside the round

function clock(t0) {
  let t = t0;
  const timers = [];
  const setTimer = (fn, ms) => { const x = { fn, at: t + Math.max(0, ms), gone: false }; timers.push(x); return x; };
  const clearTimer = (x) => { if (x) x.gone = true; };
  const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  const runUntil = async (end) => {
    for (;;) {
      await flush();
      const due = timers.filter((x) => !x.gone && x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.gone = true; t = Math.max(t, due.at); due.fn();
    }
    t = Math.max(t, end);
    await flush();
  };
  return { now: () => t, setTimer, clearTimer, runUntil, flush, stall: (ms) => { t += ms; } };   // stall: the seat stands still, no timer fires meanwhile
}

/** Seven seats on one round. `late(to)`: how long seat `to` takes to answer (0: at once, Infinity: never). Every ask is kept in `asks`. */
function network({ time, late = () => 0, version = 5 }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: version, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const rid = roundIdOf(decodeRoundContract(bytes));
  const seats = [], asks = [];
  const fetcherOf = (from) => async (url, o = {}) => {
    const to = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /price-samples\?round=([0-9a-f]{64})&(ks|since)=([0-9,]+)$/.exec(url);
    const door = q ? 'price-samples' : /^seat\d\/(price-reading|price-cert-sign|price-cert)$/.exec(url)[1];
    const body = q ? null : JSON.parse(o.body);
    const ask = { from, to, door, body, at: time.now(), signal: o.signal, answered: false };
    asks.push(ask);
    const wait = late(to, from);
    if (wait === Infinity) await new Promise(() => {});
    if (wait) await new Promise((r) => time.setTimer(r, wait));
    const got = door === 'price-samples' ? seats[to].list(q[1], 0, q[2] === 'ks' ? q[3].split(',').map(Number) : null)
      : door === 'price-reading' ? seats[to].reading(body) : door === 'price-cert-sign' ? seats[to].countersign(body) : seats[to].holdCertified(body);
    ask.answered = true;
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  keys.forEach((k, i) => {
    const round = { identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }] };
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => 8297193, now: time.now, steady: time.now, fetcher: fetcherOf(i), log: () => {},
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  return { seats, asks, rid, rh: toHex(rid), keys };
}
const readingAsks = (net, from, k, to = null) => net.asks.filter((a) => a.door === 'price-reading' && a.from === from && a.body.k === k && (to === null || a.to === to));
const runSeats = (net, time, which, reports = []) => which.map((i) => net.seats[i].run({ setTimer: time.setTimer, clearTimer: time.clearTimer, clock: time.now, report: (out) => reports.push(...out.map(([what, got]) => ({ seat: i, what, got }))) }));

test('#7011 a seat that answers after 6 s does not delay the next reading', async () => {
  const time = clock(M - 4000);
  const net = network({ time, late: (to) => (to === 6 ? 6000 : 0) });
  const stop = runSeats(net, time, [0]);
  // the beat of the mark M posts sample 6 (read at M); the beat of M + 5 s posts sample 7 (read at M + 5 s)
  await time.runUntil(M + 5000 + 1000);
  stop.forEach((s) => s());
  const [first] = readingAsks(net, 0, 7, 1);
  assert.ok(first, 'the reading of the next mark was not posted by 1 s after its mark: the beat waited for the slow seat');
  assert.ok(first.at <= M + 5000 + 400, `posted ${first.at - M - 5000} ms after its mark`);
});

test('#7011 on a slow line nothing is lost, and no reading is signed or posted twice', async () => {
  const time = clock(M - 4000);
  const net = network({ time, late: () => 6000 });
  const reports = [];
  const stop = runSeats(net, time, [0], reports);
  await time.runUntil(M + 6 * 5000 + 400);
  stop.forEach((s) => s());
  await time.runUntil(M + 6 * 5000 + 20000);   // the answers still on the line come in
  for (let k = 6; k <= 12; k++) {
    for (let to = 1; to <= 6; to++) assert.equal(readingAsks(net, 0, k, to).length, 1, `sample ${k} to seat ${to}`);
    assert.equal(new Set(readingAsks(net, 0, k).map((a) => a.body.signature)).size, 1, `sample ${k} signed once`);
    assert.equal(net.seats[1].list(net.rh, 0, [k]).samples[0].readings.filter((r) => r.key === toHex(net.keys[0].pubkey)).length, 1, `seat 1 holds sample ${k}`);
  }
  assert.deepEqual(reports.filter((r) => !r.got.ok && !/no reading of its own|read every moment/.test(r.got.why)), []);
});

test(`#7011 at most ${BEATS_OPEN_MAX} beats run at once: the oldest is given up and its posts are let go`, async () => {
  const time = clock(M - 4000);
  const net = network({ time, late: (to) => (to === 6 ? Infinity : 0) });
  const stop = runSeats(net, time, [0]);
  await time.runUntil(M + 3 * 5000 + 400);   // the beats of M, M + 5, M + 10, M + 15: four
  const signalOf = (k) => readingAsks(net, 0, k, 6)[0].signal;
  for (const k of [6, 7, 8, 9]) assert.ok(readingAsks(net, 0, k, 6)[0], `the beat that posts sample ${k} ran`);
  assert.equal(signalOf(6).aborted, true, 'the oldest beat is given up once a fourth starts');
  assert.deepEqual([7, 8, 9].map((k) => signalOf(k).aborted), [false, false, false]);
  stop.forEach((s) => s());
});

test('#7011 certificates with beats running over each other: every sample one set at every seat, no seat refused for signing another', async () => {
  const time = clock(M - 4000);
  const net = network({ time, version: 42, late: (to) => (to === 6 ? 6000 : 0) });
  const reports = [];
  const stops = runSeats(net, time, [0, 1, 2, 3, 4, 5, 6], reports);
  // a seat's sweep every second, as server.js runs it; not waited for: it ends only once the slow seat has answered its hand-out
  const sweeps = [];
  for (let t = time.now() + 1000; t <= M + 8 * 5000; t += 1000) { await time.runUntil(t); for (const s of net.seats) sweeps.push(s.certify()); }
  stops.forEach((s) => s());
  await time.runUntil(M + 8 * 5000 + 20000);
  await Promise.all(sweeps);
  for (let k = 6; k <= 11; k++) {
    const held = net.seats.map((s) => { const c = s.list(net.rh, 0, [k]).samples[0]; return c && c.certSigs ? c.readings.map((r) => r.key).join() : null; });
    assert.ok(held.every(Boolean), `sample ${k} is certified at every seat: ${held.map((h) => (h ? 1 : 0)).join('')}`);
    assert.equal(new Set(held).size, 1, `sample ${k} has one set`);
  }
  assert.deepEqual(reports.filter((r) => /signed another certified/.test(String(r.got.why))), []);
});

test('#7011 stop() gives up a beat that still waits for its price: nothing is posted after it', async () => {
  const time = clock(M - 4000);
  const net = network({ time });
  let answer; const price = new Promise((r) => { answer = r; });
  net.seats[0].readPrice = () => price;
  const stop = runSeats(net, time, [0]);
  await time.runUntil(M + 400);   // the read and the beat of the mark M both wait for the venue
  stop.forEach((s) => s());
  answer(8297193);
  await time.flush();
  assert.equal(net.asks.filter((a) => a.from === 0).length, 0, 'a stopped feed posted a reading');
});

test('#7011 a seat that stands still for a minute runs one late beat, and signs no reading twice', async () => {
  const time = clock(M - 4000);
  const net = network({ time });
  const stop = runSeats(net, time, [0]);
  await time.runUntil(M + 400);
  time.stall(60000);
  const at = time.now();
  await time.runUntil(at + 200);   // the beat that was due fires now, once
  const late = net.asks.filter((a) => a.from === 0 && a.door === 'price-reading' && a.to === 1 && a.at >= at);
  assert.equal(new Set(late.map((a) => a.at)).size, 1, 'one late beat, no row of them');
  await time.runUntil(at + 11000);
  stop.forEach((s) => s());
  const byK = new Map();
  for (const a of net.asks) if (a.from === 0 && a.door === 'price-reading' && a.body.kind === 'sample') byK.set(a.body.k, (byK.get(a.body.k) || new Set()).add(a.body.signature));
  assert.deepEqual([...byK].filter(([, s]) => s.size > 1), [], 'a sample signed twice');
  for (const k of byK.keys()) assert.equal(readingAsks(net, 0, k, 1).length, 1, `sample ${k} posted once`);
});

test('#7011 a seat that stops with three beats open signs nothing more: no reading, no certificate', async () => {
  const time = clock(M - 4000);
  // seat 6 answers seat 0 after 12 s, so seat 0's beats are still open when it stops; every other seat runs on
  const net = network({ time, version: 42, late: (to, from) => (from === 0 && to === 6 ? 12000 : 0) });
  const stops = runSeats(net, time, [0, 1, 2, 3, 4, 5, 6]);
  await time.runUntil(M + 2 * 5000 + 400);   // the beats of M, M + 5 and M + 10 wait on seat 6
  const stopped = time.now();
  stops[0]();
  await time.runUntil(M + 30000);            // their answers come in
  stops.forEach((s) => s());
  await time.runUntil(M + 45000);
  assert.ok(net.asks.some((a) => a.from === 0 && a.door === 'price-reading' && a.at < stopped), 'the seat was posting before it stopped');
  assert.deepEqual(net.asks.filter((a) => a.from === 0 && a.at > stopped).map((a) => `${a.door} ${a.body?.k ?? ''}`), []);
});
