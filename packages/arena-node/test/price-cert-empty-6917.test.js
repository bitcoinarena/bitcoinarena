// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6917: A ROUND NOBODY PLAYS HAD ITS TAPE AND 17 SAMPLES CERTIFIED LIKE A PLAYED ONE (32 of 2,048 rounds of a day had a player). Its tape and
// first two samples still are; a later sample is led only by a seat that knows of a player. Whoever is in finds the prices he still plays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { play } from './price-cert-model.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';

const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const held = (r) => ['tape', ...ALL].filter((k) => r.heldIn(k, 5) !== null);
const tickOf = (k) => k * 5000;   // sample k plays at this time of the round; its price is read 5 s before

test('#6917 an empty round: the tape and samples 0 and 1 are certified, nothing after them', async () => {
  const played = await play({ untilMs: 88000 }), empty = await play({ untilMs: 88000, playerIn: () => false });
  console.log(`[model] price-cert-sign a minute at the busiest seat: played ${played.perMin('price-cert-sign')}, empty ${empty.perMin('price-cert-sign')}; slots certified: ${held(played).length} and ${held(empty).length}`);
  assert.deepEqual(held(played), ['tape', ...ALL], 'a played round has them all');
  assert.deepEqual(held(empty), ['tape', 0, 1]);
  assert.ok(empty.perMin('price-cert-sign') <= 3, `${empty.perMin('price-cert-sign')} asks a minute at one seat`);
  assert.ok(empty.seats.every((s) => s.heard.get(empty.rh).size >= 17), 'the readings go on: a player may still come');
});

test('#6917 a player who comes after the start finds every price from 2 s after his handout on', async () => {
  let worst = 0;
  for (const inAt of [1000, 12000, 19900, 22300, 24500, 41000]) {
    const r = await play({ untilMs: 88000, playerIn: (i, ms) => ms >= inAt });
    for (const k of ALL) {
      if (tickOf(k) < inAt) continue;
      const at = r.heldIn(k, 5) === null ? Infinity : tickOf(k) - 5000 + r.heldIn(k, 5);
      if (tickOf(k) >= inAt + 2000) assert.ok(at <= tickOf(k), `in at ${inAt} ms: sample ${k} stands at ${at}, plays at ${tickOf(k)}`);
      worst = Math.max(worst, at - Math.max(inAt, tickOf(k) - 5000));
    }
  }
  console.log(`[model] a sample a late player still plays stands at five seats at most ${worst} ms after his handout or its price`);
});

test('#6917 one seat alone knows of the player: the others sign for it and lead too, no sample after it is missing', async () => {
  const r = await play({ untilMs: 88000, playerIn: (i) => i === 5 });
  for (const k of ALL) assert.ok(r.heldIn(k, 5) !== null, `sample ${k} is certified`);
  for (const k of ALL.slice(4)) assert.ok(r.heldIn(k, 5) <= 5000, `sample ${k} stands before it plays (${r.heldIn(k, 5)} ms)`);
});

test('#6917 a seat that cannot tell whether there is a player certifies as before', async () => {
  const r = await play({ untilMs: 60000, playerIn: () => { throw new Error('no such table'); } });
  for (const k of ALL.slice(0, 10)) assert.ok(r.heldIn(k, 5) !== null, `sample ${k} is certified`);
});

test('#6917 the seat knows of a player by an entry or a handout of that round, by nothing else', () => {
  const db = openStore(), round = new Round(db, () => 1), a = new Uint8Array(32).fill(1), b = new Uint8Array(32).fill(2);
  assert.equal(round.hasPlayer(a), false);
  round.rememberHandout({ id: Buffer.alloc(32, 9), roundId: Buffer.from(a), bytes: Buffer.alloc(8) });
  assert.equal(round.hasPlayer(a), true);
  assert.equal(round.hasPlayer(b), false);
});
