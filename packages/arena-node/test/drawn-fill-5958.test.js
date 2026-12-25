// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5958 (2026-12-19, Up or Down 7970a6c2, 23:00-23:15Z): the 7 drawn attestors were 7 seats of one host. Three of them had their
// thread held 39-50 s ("waiting for the machine") inside one of the two 60 s averages; no read timer fires while the thread is held, so
// each kept a gap over READ_GAP_MS there and signed nothing: 4 words of 5, no attestation, VOID. The same seats' price feed reads the
// venue on its own thread (kanban #5170) and had a reading at every 5 s mark through the hold. Such a reading fills a hole in the drawn
// readings; with no reading of the hole anywhere (a seat that was down) the window is still not signed (#2461).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { DrawnAttestor, windowRead, READ_MS, READ_GAP_MS } from '../src/drawn-attestor.js';

const S = 1_797_721_200_000;            // 23:00:00Z, the window's start
const E = S + 900_000;                  // 23:15:00Z, its end
const window = { startMs: BigInt(S), endMs: BigInt(E) };
const roundId = new Uint8Array(32).fill(0x79);
const self = 'ab'.repeat(32);
const price = (t) => 4_714_300 - Math.floor((t - S) / 1000);   // a falling price: Down

/** This seat's own drawn readings every READ_MS from 2 min before the start to the end, but none in [from, to). */
const ownReadings = (from, to) => {
  const out = [];
  for (let t = S - 120_000; t <= E; t += READ_MS) if (t < from || t >= to) out.push({ atMs: BigInt(t), price: BigInt(price(t)) });
  return out;
};
/** The feed's readings at every 5 s mark over [from, to] (its reader thread), as price-feed.js keeps them. */
const feedReadings = (from, to) => {
  const out = [];
  for (let t = from; t <= to; t += 5000) out.push({ cents: price(t), atMs: t + 300, src: 'trade' });
  return out;
};
const attestor = (clock, recent, extra = {}) => new DrawnAttestor({ verify: () => true, readPrice: async () => null, selfKey: self,
  sign: () => new Uint8Array(64).fill(1), attestorsFor: () => [self], peersFor: () => [], due: () => [], hold: async () => true,
  now: () => clock.t, readRecent: recent, ...extra });

// the hold on one of the three seats: from 22:58:55 to 22:59:45, inside the start's average [22:59:00, 23:00:00)
const HOLD = [S - 65_000, S - 15_000];

test('#5958 a hole the held thread left in the start\'s average is filled from the feed\'s own readings: the window is signed', () => {
  const clock = { t: E + 6000 };
  const a = attestor(clock, () => feedReadings(S - 300_000, E));
  a.samples = ownReadings(...HOLD);
  assert.equal(windowRead(a.samples, window), false, 'the hole is over READ_GAP_MS: as live, the window counts as not read');
  const w = a.wordFor(roundId, window);
  assert.ok(w, 'a word signed');
  assert.equal(w.body.outcome, 1, 'Down, as the four seats that read the whole window signed');
  assert.equal(w.label, 'Down');
  const gaps = a.samples.map((s, i) => (i ? Number(s.atMs - a.samples[i - 1].atMs) : 0));
  console.log(`  readings ${a.samples.length}, longest gap now ${Math.max(...gaps) / 1000} s`);
  assert.ok(Math.max(...gaps) <= READ_GAP_MS);
});

test('#5958 with no reading of the hole anywhere (the seat was down) the window is still not signed (#2461)', () => {
  const clock = { t: E + 6000 };
  const feed = feedReadings(S - 300_000, E).filter((r) => r.atMs < HOLD[0] || r.atMs >= HOLD[1]);
  const a = attestor(clock, () => feed);
  a.samples = ownReadings(...HOLD);
  assert.equal(a.wordFor(roundId, window), null);
});

test('#5958 a window not read is asked again: the feed\'s readings taken off its channel after the first pass still sign it', () => {
  const clock = { t: E + 6000 };
  let feed = [];
  const a = attestor(clock, () => feed);
  a.samples = ownReadings(...HOLD);
  assert.equal(a.wordFor(roundId, window), null, 'first pass: the reader thread\'s readings of the hold not taken yet');
  feed = feedReadings(S - 300_000, E);
  clock.t += 10_000;
  const w = a.wordFor(roundId, window);
  assert.ok(w, 'the next pass signs it');
  assert.equal(a.wordFor(roundId, window), w, 'and the word is kept');
});

test('#5958 the feed adds nothing while the drawn readings have no hole, and a filled reading is kept in the store', async () => {
  const clock = { t: E + 6000 };
  const db = new DatabaseSync(':memory:');
  const whole = attestor(clock, () => feedReadings(S - 300_000, E), { db });
  whole.samples = ownReadings(0, 0);
  const n = whole.samples.length;
  await whole.readSample();
  assert.equal(whole.samples.length, n, 'no feed reading added beside readings READ_MS apart');
  const holed = attestor(clock, () => feedReadings(S - 300_000, E), { db });
  holed.samples = ownReadings(...HOLD);
  await holed.readSample();
  const rows = db.prepare('SELECT at_ms FROM drawn_samples WHERE at_ms >= ? AND at_ms < ?').all(HOLD[0], HOLD[1]).length;
  console.log(`  filled into the hole and stored: ${rows}`);
  assert.ok(rows >= 4, 'the filled readings are in the store (a restart keeps them)');
});
