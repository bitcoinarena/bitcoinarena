// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92-page-entry-1: the #2668 fix of postHandout takes "the needed-th latest" close of the seats that took the handout. But postHandout
// answers once `needed` seats took it plus graceMs (300 ms), so on a committee where only `needed` seats answer inside that grace (live: busy
// seats answer the handout seconds late) the needed-th latest IS the earliest - and one lying seat among the fast ones sets it alone, as before
// the fix: h2hLockRefusal refuses the paid head-to-head lock, and seatClockAheadMs puts a day on window.ARENA_SEAT_AHEAD_MS for every later tap.
// Safe: one seat of seven never sets the seats' close the lock guard reads, however many honest seats answered within the grace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postHandout, h2hLockRefusal, seatClockAheadMs, h2hLockRecheck } from '../src/join.js';

const seats = [0, 1, 2, 3, 4, 5, 6].map((i) => `http://seat${i}`);
// seats 0-3 honest and quick, seat 6 the liar and quick, seats 4 and 5 honest but 1 s slower (a busy seat): all six honest seats say 40 s left
const fetcherWith = (liar) => async (url) => {
  const lying = url.startsWith('http://seat6');
  const slow = url.startsWith('http://seat4') || url.startsWith('http://seat5');
  if (slow) await new Promise((r) => setTimeout(r, 1000));
  const left = lying ? liar : 40000;
  return { ok: true, status: 201, headers: { get: (h) => (h === 'x-entry-close-in-ms' ? String(left) : null) }, text: async () => '' };
};
const stake = { body: new Uint8Array(8), handout: { needed: 5 } };

test('one seat stating a far-past close among the first five does not refuse the head-to-head lock six honest seats still take', async () => {
  const entryCloseMs = Date.now() + 40000;
  const put = await postHandout(stake, seats, { fetcher: fetcherWith(-86400000) });
  assert.equal(put.ok, true);
  const why = h2hLockRefusal({ put, entryCloseMs, leadMs: 5000, now: Date.now() });
  const ahead = seatClockAheadMs(put, entryCloseMs);
  await put.rest;
  assert.equal(why, null, `one seat out of 7 refused the lock (accepted ${put.accepted}, seats' clock ${ahead} ms ahead): ${why}`);
  assert.ok(ahead < 5000, `one seat set the seats' clock ${ahead} ms ahead of the page for every later head-to-head tap`);
});

test('the pre-lock recheck (#3694) is not refused by the same one seat', async () => {
  const entryCloseMs = Date.now() + 40000;
  const why = await h2hLockRecheck({ stake, nodes: seats, needed: 5, entryCloseMs, leadMs: 5000, fetcher: fetcherWith(-86400000) });
  assert.equal(why, null, `one seat out of 7 refused the lock at the recheck: ${why}`);
});
