// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6655: A CERTIFICATE THAT CANNOT STAND WAS ASKED FOR EVERY SECOND BY EVERY SEAT, UNTIL THE ROUND CLOSED. Measured on a test network: up to
// 933 POST /price-cert-sign in a minute at one seat, from rounds of protocol 42 whose tape or first samples the committee had signed in two sets.
// Seven real price feeds on one made-up clock: each beats every 5 s and certifies every second as server.js drives it, requests take time, and
// a slow seat answers after the asker gave up. Every request is counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../../arena-protocol/src/hash.js';
import { play } from './price-cert-model.js';

const show = (name, r, ks) => console.log(`[model] ${name}: at the busiest seat ${r.perMin('price-cert-sign')} price-cert-sign, ${r.perMin('price-cert')} price-cert, ${r.perMin('price-samples')} price-samples in a minute; `
  + `held by 5 seats after ${ks.map((k) => `${k}: ${r.heldIn(k, 5)}`).join(', ')} ms`);
const KS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

test('#6655 every seat healthy: each tape and sample is certified as soon as the readings are in', async () => {
  const r = await play();
  show('healthy', r, ['tape', ...KS]);
  for (const k of ['tape', ...KS]) assert.ok(r.heldIn(k, 7) !== null && r.heldIn(k, 7) <= 3000, `${k} held by all seats after ${r.heldIn(k, 7)} ms`);
});

test('#6655 one slow seat: the certificate does not wait for it, and it is not led by one rank after the other', async () => {
  const r = await play({ delay: (i) => (i === 2 ? 3000 : 20) });
  show('one slow', r, ['tape', ...KS]);
  for (const k of ['tape', ...KS]) assert.ok(r.heldIn(k, 5) !== null && r.heldIn(k, 5) <= 5000, `${k} held by five seats after ${r.heldIn(k, 5)} ms`);
  assert.ok(r.perMin('price-cert-sign') <= 45, `${r.perMin('price-cert-sign')} asks a minute at one seat for 13 slots`);
});

test('#6655 two seats down: every tape and sample is still certified by the other five', async () => {
  const r = await play({ delay: (i) => (i === 2 || i === 5 ? Infinity : 20) });
  show('two down', r, ['tape', ...KS]);
  for (const k of ['tape', ...KS]) assert.ok(r.heldIn(k, 5) !== null && r.heldIn(k, 5) <= 5500, `${k} held by the five after ${r.heldIn(k, 5)} ms`);
});

test('#6655 every seat slow together: the ranks do not certify the same sample again and again', async () => {
  const r = await play({ delay: (i) => 1500 + i * 150 });
  show('all slow', r, ['tape', ...KS]);
  for (const k of ['tape', ...KS]) assert.ok(r.heldIn(k, 5) !== null && r.heldIn(k, 5) <= 13300, `${k} held by five seats after ${r.heldIn(k, 5)} ms`);
  assert.ok(r.perMin('price-cert-sign') <= 120, `${r.perMin('price-cert-sign')} asks a minute at one seat for 13 slots`);
});

test('#6655 a tape the committee signed in two sets can never stand: the asking ends, and the samples go on', async () => {
  // seat 6's tape reading reaches seats 3 and 4 only: four seats sign the set without it, three the set with it
  const r = await play({ lost: ({ door, from, to, body }) => door === 'price-reading' && body.kind === 'tape' && from === 6 && to !== 3 && to !== 4, untilMs: 120000 });
  show('split tape', r, ['tape', ...KS]);
  assert.equal(r.heldIn('tape', 1), null, 'the scene: no tape stands');
  for (const k of KS) assert.ok(r.heldIn(k, 7) !== null, `sample ${k} is certified`);
  assert.ok(r.perMin('price-cert-sign') <= 45, `${r.perMin('price-cert-sign')} asks a minute at one seat`);
});

test('#6655 a seat that signed another set of the tape and missed the hand-out still gets the certificate, by asking for it', async () => {
  // seat 0 leads the tape without seat 6's reading, which comes 6 s late; the others certify the full set, and no hand-out of it reaches seat 0
  const r = await play({ lost: ({ door, from, to, body }) => {
    if (to !== 0 || !body || body.kind !== 'tape') return false;
    return door === 'price-reading' && from === 6 ? 6000 : door === 'price-cert';
  } });
  show('missed hand-out', r, ['tape']);
  assert.ok(r.heldIn('tape', 6) !== null && r.heldIn('tape', 7) !== null, `the tape at six seats after ${r.heldIn('tape', 6)} ms, at all after ${r.heldIn('tape', 7)}`);
});

test('#6655 the committee changes after the first readings: the reading of the seat that left goes into no new set, and the tape and every sample stand', async () => {
  // the tape and sample 0 are read 4.7 s before the start by the first seven; from 4.5 s before it on, each seat learns that seat 7 serves for seat 0
  const r = await play({ reseatMs: -4500 });
  show('committee changed', r, ['tape', ...KS]);
  assert.deepEqual(r.said.filter((x) => /invalid certified/.test(x)), [], 'no seat builds a set with a reading from outside the committee');
  for (const k of ['tape', ...KS]) assert.ok(r.heldIn(k, 5) !== null, `${k} is certified (${r.said.filter((x) => x.startsWith(`cert-${k}:`)).slice(0, 2).join('; ')})`);
  const left = toHex(r.all[0].pubkey);
  for (const s of r.seats.slice(1)) for (const x of s.list(r.rh).samples) assert.ok(!x.readings.some((y) => y.key === left), 'no certificate counts the seat that left');
});

// three seats of seven give and take no signatures until `untilMs`, everything else runs
const noSignatures = (untilMs) => ({ door, from, to, ms }) => door === 'price-cert-sign' && ms < untilMs && (from >= 4 || to >= 4);

test('#6655 three seats sign nothing for 210 s and are back: the samples of that time are still certified', async () => {
  const r = await play({ lost: noSignatures(210000), untilMs: 290000 });
  show('no signatures for 210 s', r, ['tape', 1, 8, 16]);
  for (const k of ['tape', 1, 8, 16]) assert.ok(r.heldIn(k, 7) !== null, `${k} is certified once five seats sign again`);
  assert.ok(r.perMin('price-cert-sign') <= 650, `${r.perMin('price-cert-sign')} asks a minute at one seat for 13 slots`);
});

test('#6655 the seats\' clock set back does not lengthen a running pause', async () => {
  const r = await play({ lost: noSignatures(100000), clockOff: (ms) => (ms < 99000 ? 0 : -50000), untilMs: 230000 });
  show('clock set back', r, [1]);
  assert.ok(r.heldIn(1, 5) !== null && r.heldIn(1, 5) <= 162000, `sample 1 held by five seats after ${r.heldIn(1, 5)} ms`);
});

test('#6655 every seat too slow for minutes in a long round: the asking levels off, and all is certified once they are back', async () => {
  const slowMs = 5 * 60000, r = await play({ delay: (i, ms) => (ms < slowMs ? 3000 : 20), ticks: 54000, untilMs: slowMs + 120000 });
  const by = r.minutes('price-cert-sign'), open = Array.from({ length: 59 }, (_, k) => k).filter((k) => r.heldIn(k, 5) === null);
  console.log(`[model] every seat answers in 3 s for 5 min: price-cert-sign a minute at the busiest seat ${by.join(' ')}; samples of that time never certified: ${open.length} of 59`);
  assert.ok(by[4] <= by[2] * 1.1, `minute 5 has ${by[4]} asks, minute 3 had ${by[2]}`);
  assert.deepEqual(open, []);
});
