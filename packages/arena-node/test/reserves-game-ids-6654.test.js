// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6654: GET /reserves READ AND DECODED THE ROUND OF EVERY LISTED PAYMENT AGAIN, up to 5,000 a call: a seat's loop was held 0.3 s at the median,
// 1.7 s at worst, about three times a minute. A round's game never changes: it is read once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptGameIds, reserveFigures } from '../src/reserve-book.js';

const rows = Array.from({ length: 5000 }, (_, i) => ({ federationId: 'f', roundId: `r${i % 2500}`, entryId: 'e', outpoint: `t:${i}`, amountMsat: '1000', verifiedMs: 1000 + i }));

test('#6654 building the list again reads no round again, and names the same games', () => {
  let read = 0;
  const gameOf = keptGameIds((r) => { read++; return `game${Number(r.slice(1)) % 3}`; });
  const first = reserveFigures(rows, { federationId: 'f', last: 5000, gameOf });
  assert.equal(read, 2500, 'one read a round');
  assert.deepEqual(reserveFigures(rows, { federationId: 'f', last: 5000, gameOf }), first);
  assert.equal(read, 2500, 'none the second time');
  assert.equal(first.paidIn[0].game, `game${2499 % 3}`);
});

test('#6654 a round not held yet is asked again, and what is kept is bounded', () => {
  const held = new Map(); let read = 0;
  const gameOf = keptGameIds((r) => { read++; return held.get(r) ?? null; }, { most: 2 });
  assert.equal(gameOf('a'), null);
  held.set('a', 'g');
  assert.equal(gameOf('a'), 'g', 'the round came after the first ask');
  held.set('b', 'g'); held.set('c', 'g');
  gameOf('b'); gameOf('c');            // a, kept longest, goes
  read = 0; gameOf('b'); gameOf('c'); assert.equal(read, 0);
  gameOf('a'); assert.equal(read, 1);
});
