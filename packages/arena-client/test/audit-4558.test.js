// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4558 (wf20 c0-page-entry-1) (bypass of #4250 / #2668): the page posts its handout to every seat the URL names (daily.json: 14), while the round's
// committee is 7. postHandout's lie bound f = seats - needed counts all 14 listed seats (f = 9), so the committee's at most 7 closes are never
// more than f and the EARLIEST close is taken: one committee seat answering 201 with x-entry-close-in-ms: -86400000 alone refuses every paid
// head-to-head lock and sets the seats' clock a day ahead for the tab. Safe: one lying seat of the committee never sets the close.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postHandout, h2hLockRefusal, seatClockAheadMs } from '../src/join.js';

test('one committee seat\'s close header does not set the close when the page lists 14 seats for a 7-seat committee', async () => {
  const committee = Array.from({ length: 7 }, (_, i) => `https://seat${i}.example`);
  const others = Array.from({ length: 7 }, (_, i) => `https://other${i}.example`);
  const nodes = [...committee, ...others];
  const keys = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1));
  const fetcher = async (u) => {
    const url = String(u);
    if (!url.endsWith('/handout')) return new Response('no', { status: 404 });
    if (others.some((o) => url.startsWith(o))) return new Response('this node is not one of the signer nodes that handout was dealt to', { status: 400 });
    const liar = url.startsWith(committee[0]);
    return new Response(new Uint8Array(32), { status: 201, headers: { 'x-entry-close-in-ms': liar ? '-86400000' : '60000' } });
  };
  const entryCloseMs = Date.now() + 60000;
  const put = await postHandout({ body: new Uint8Array(1) }, nodes, { fetcher, needed: 5, keys, verify: () => false, graceMs: 50, waitMs: 2000 });
  assert.equal(put.ok, true, put.why);
  const left = put.seatCloseAtMs - Date.now();
  assert.ok(left > 50000, `six honest committee seats say 60 s are left; the close the page keeps is ${left} ms (one seat's -86400000)`);
  assert.equal(h2hLockRefusal({ put, entryCloseMs, leadMs: 4000 }), null, 'a paid h2h lock with 60 s left is not refused by one seat');
  assert.ok(seatClockAheadMs(put, entryCloseMs) < 10000, 'one seat cannot set the seats\' clock a day ahead');
});
