// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5155: SEATS MISSED THEIR OWN READING OF A WINDOW'S START. Measured on the live seats: sample 0 of an Up or Down window stood with
// 3 of 7 readings, so the page showed no price to beat for the whole window ("this seat has no reading of its own for that moment", and for
// the tape "this seat did not read every moment before the start"). The seat read the venue only at the start of a beat, a beat was set for
// the next mark only once the last had ended, and inside a beat every post waited for its peers before the next reading was signed:
//   1. a beat that ran past a mark left that mark with no reading - the reads now have their own timer (PriceFeed.run);
//   2. a slow peer pushed sample 0 past its signing slack behind the tape's post - every reading of a beat is now signed before the posts.
// The network fixture is price-feed-catchup-2780's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import * as feed from '../src/price-feed.js';

const { PriceFeed, READ_AFTER_MARK_MS, BEAT_AFTER_MARK_MS } = feed;

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;

function network({ now, hang = null }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const rid = roundIdOf(decodeRoundContract(bytes));
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (hang && hang.seats.has(i)) await hang.until;   // a peer that answers late (down or slow): the post waits on it
    const body = JSON.parse(o.body);
    const got = seats[i].reading(body);
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  keys.forEach((k, i) => {
    const round = { identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }] };
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => 8297193, now, fetcher, log: () => {},
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  return { seats, rid, rh: toHex(rid) };
}

test('kanban #5155: a slow peer does not hold sample 0 behind the tape - every reading of the beat is signed before its posts answer', async () => {
  let t = START - 5000 + 300;   // the beat of sample 0 (and of the tape): one period before the start
  let release; const until = new Promise((r) => { release = r; });
  const net = network({ now: () => t, hang: { seats: new Set([6]), until } });
  // every moment before the start was read (the tape needs all 64)
  const s0 = net.seats[0];
  for (let m = START - 64 * 5000; m <= START - 5000; m += 5000) { t = m + 100; await s0.read(); }
  t = START - 5000 + 300;
  const beat = s0.beat();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  // the post of the tape is still waiting on seat 6: sample 0 is signed and kept here already, and posted to the seats that answer
  assert.equal(s0.mine.has(`${net.rh}:tape`), true, 'the tape is signed');
  assert.equal(s0.mine.has(`${net.rh}:0`), true, 'sample 0 is signed while the tape\'s post still waits on a slow peer');
  release();
  const out = await beat;
  assert.deepEqual(out.map(([w, g]) => [w, g.ok]), [['tape', true], [0, true]]);
});

test('kanban #5155: a beat that runs past its marks does not stop the reads - every mark is read, and the start is signed', async () => {
  // fake timers: setTimer keeps (fn, at); the clock is the test's
  let t = START - 4 * 5000 + 50;
  const timers = [];
  const setTimer = (fn, ms) => { const x = { fn, at: t + ms, gone: false }; timers.push(x); return x; };
  const clearTimer = (x) => { if (x) x.gone = true; };
  let reads = 0;
  let release; const until = new Promise((r) => { release = r; });
  const net = network({ now: () => t, hang: { seats: new Set([6]), until } });
  const s0 = net.seats[0];
  const own = s0.readPrice; s0.readPrice = async () => { reads += 1; return own(); };
  const stop = s0.run({ setTimer, clearTimer, clock: () => t });
  const runUntil = async (end) => {
    for (;;) {
      const due = timers.filter((x) => !x.gone && x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.gone = true; t = due.at; due.fn();
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    }
    t = end;
  };
  // the beat at START - 5 s posts to seat 6, which answers only after its 5 s (the post's timeout): that beat runs past the start's mark
  await runUntil(START + 1000);
  release();
  await runUntil(START + 3 * 5000 + 1000);
  const marks = [START - 3 * 5000, START - 2 * 5000, START - 5000, START, START + 5000, START + 2 * 5000, START + 3 * 5000];
  for (const m of marks) assert.notEqual(s0.ownAt(m), null, `the mark ${(m - START) / 1000} s is read while the beat waits`);
  assert.equal(reads, marks.length, 'one read a mark');
  assert.ok(READ_AFTER_MARK_MS < BEAT_AFTER_MARK_MS, 'the reading is made before the beat signs');
  for (const k of [0, 1, 2, 3, 4]) assert.equal(s0.mine.has(`${net.rh}:${k}`), true, `sample ${k} is signed`);
  stop();
  assert.equal(timers.filter((x) => !x.gone).length, 0, 'stop() clears both timers');
});

test('kanban #5155: the reading timer and the beat share one read of a moment - the venue is asked once', async () => {
  let t = START + 100;
  const net = network({ now: () => t });
  const s0 = net.seats[0];
  let asked = 0, answer;
  s0.readPrice = () => { asked += 1; return new Promise((r) => { answer = r; }); };
  const a = s0.read();
  t = START + 300;
  const b = s0.read();
  answer(8297193);
  assert.deepEqual([await a, await b], [8297193, 8297193]);
  assert.equal(asked, 1);
  assert.equal(await s0.read(), 8297193);
  assert.equal(asked, 1, 'a moment already read is not asked again');
});
