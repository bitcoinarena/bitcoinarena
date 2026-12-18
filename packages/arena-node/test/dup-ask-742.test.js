// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DUPLICATE POSTING IS DECIDED BEFORE ITS DAY BEGINS (kanban #742, measured 2026-10-29 ~23:10Z: second-host seat 1 still held three 10-30 emergency
// postings of 158103 an hour before the day - under load its chain view was still being read, taken for "no posting", asked again only after
// 10 min). dup-ask.js: the day starting soonest first, a view still being read again in 15 s, a day within 6 h every minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextToAsk, askAgainAt, DUP_SOON_ASK_MS, DUP_PENDING_ASK_MS } from '../src/dup-ask.js';

const H = 3600000, ASK = 600000;
const now = Date.UTC(2026, 9, 29, 23, 0);
const day30 = Date.UTC(2026, 9, 30), day31 = Date.UTC(2026, 9, 31);

test('a series never asked is due at once, and the day starting soonest goes first', () => {
  const rows = [{ k: 'b', startMs: day31 }, { k: 'a', startMs: day30 }, { k: 'c', startMs: day30 + 2 * H }];
  assert.equal(nextToAsk(rows, { asked: new Map(), now, askMs: ASK }).k, 'a');
  assert.equal(nextToAsk([], { asked: new Map(), now, askMs: ASK }), null);
});

test('a chain view still being read is asked again in 15 s, not after 10 min', () => {
  const asked = new Map([['a', { at: now - 5000, pending: true }]]);
  assert.equal(nextToAsk([{ k: 'a', startMs: day31 }], { asked, now, askMs: ASK }), null, 'not yet after 5 s');
  assert.equal(nextToAsk([{ k: 'a', startMs: day31 }], { asked, now: now - 5000 + DUP_PENDING_ASK_MS, askMs: ASK }).k, 'a', 'due after 15 s');
});

test('not found: a day within 6 h is asked again every minute, a later one after the long wait', () => {
  const asked = new Map([['soon', { at: now, pending: false }], ['late', { at: now, pending: false }]]);
  const rows = [{ k: 'soon', startMs: day30 }, { k: 'late', startMs: day31 }];
  assert.equal(nextToAsk(rows, { asked, now: now + DUP_SOON_ASK_MS - 1, askMs: ASK }), null);
  assert.equal(nextToAsk(rows, { asked, now: now + DUP_SOON_ASK_MS, askMs: ASK }).k, 'soon', '10-30 (1 h away) again after a minute');
  assert.equal(askAgainAt({ at: now, pending: false, startMs: day31, now, askMs: ASK }), now + ASK, '10-31 (25 h away) after 10 min');
});

// KANBAN #3380 (2026-11-23): the earliest emergency posting of Next Block's 11-23 named config 00..00, which no seat runs - held as the day's
// lead, it would have dropped the valid emergency grid posted after it
test('#3380 a posting this seat refuses does not take the lead: the valid later emergency grid is kept', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const rows = [{ txid: 'aa', role: 'emergency', height: 162830, refused: true }, { txid: 'bb', role: 'emergency', height: 162900 },
    { txid: 'cc', role: 'primary', height: 162671, refused: true }, { txid: 'dd', role: 'backup', height: 162688, refused: true }];
  const k = dayPostingsKept(rows);
  assert.equal(k.lead.txid, 'bb');
  assert.deepEqual([...k.keep], ['bb']);
  // nothing refused: the earliest emergency leads, as before - and the primary is kept beside it (kanban #4419)
  const before = dayPostingsKept(rows.map((r) => ({ ...r, refused: false })));
  assert.equal(before.lead.txid, 'aa');
  assert.deepEqual([...before.keep].sort(), ['aa', 'cc', 'dd']);
});

// KANBAN #4419 (2026-12-04 ~23:00Z): seat 5's RPS emergency grid (d762a733, first start 01:54Z) made every seat drop the healthy primary 74419c9d
// (08c42e06 at 164716) as 'dup' before 12-05 began: no RPS round 00:00-01:54Z. A primary is never dropped for an emergency; later emergencies still are.
test('#4419 the day\'s primary is kept beside an emergency grid; a second emergency and a second primary are still dropped', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const rows = [{ txid: '08c42e06', role: 'primary', height: 164716 }, { txid: 'd762a733', role: 'emergency', height: 164837 },
    { txid: 'e2', role: 'emergency', height: 164840 }, { txid: 'p2', role: 'primary', height: 164720 }];
  const k = dayPostingsKept(rows);
  console.log('  MEASURED #4419 dup:', JSON.stringify({ lead: k.lead.txid, keep: [...k.keep].sort() }));
  assert.ok(k.keep.has('08c42e06'), 'the healthy primary was dropped beside the emergency grid');
  assert.deepEqual([...k.keep].sort(), ['08c42e06', 'd762a733']);
});

// KANBAN #5222 (2026-12-17): Up/Down v31's emergency grid 6cc796d0 confirmed at 166720, after its beacon block 166718 - no round of it can be
// drawn - was held as the day's lead, and every seat dropped the drawable emergency grid ffa76b01 (abdfee9d at 166732, beacon 166741) beside it.
// The v30 primary ddece5d0 stayed (kanban #4419). A late posting does not lead and is dropped; the next emergency leads.
test('#5222 a posting published at or after its beacon does not take the lead: the drawable later emergency grid is kept', async () => {
  const { dayPostingsKept, dayDropWaits } = await import('../src/dup-ask.js');
  const rows = [{ txid: 'bd25c7b6', role: 'emergency', height: 166720, late: true }, { txid: 'abdfee9d', role: 'emergency', height: 166732, late: false },
    { txid: '065a4425', role: 'primary', height: 166690, late: false }];
  assert.equal(dayDropWaits(rows), false);
  const k = dayPostingsKept(rows);
  console.log('  MEASURED #5222 dup:', JSON.stringify({ lead: k.lead.txid, keep: [...k.keep].sort() }));
  assert.equal(k.lead.txid, 'abdfee9d', 'the late emergency took the lead');
  assert.deepEqual([...k.keep].sort(), ['065a4425', 'abdfee9d'], 'the late posting is not kept (dropped), the drawable one and the primary are');
  // before the fix (lateness not known): the earliest emergency led and the drawable one was dropped
  const before = dayPostingsKept(rows.map(({ late, ...r }) => r));
  assert.equal(before.lead.txid, 'bd25c7b6');
  assert.ok(!before.keep.has('abdfee9d'));
});

test('#5222 while a lead candidate\'s beacon is not named yet, nothing of its day is dropped', async () => {
  const { dayDropWaits } = await import('../src/dup-ask.js');
  assert.equal(dayDropWaits([{ txid: 'a', role: 'emergency', height: 1, late: undefined }, { txid: 'b', role: 'emergency', height: 2, late: false }]), true);
  assert.equal(dayDropWaits([{ txid: 'a', role: 'emergency', height: 1, late: true }, { txid: 'c', role: 'backup', height: 2 }]), false, 'a backup never leads');
  assert.equal(dayDropWaits([{ txid: 'a', role: 'primary', height: 1, refused: true }, { txid: 'b', role: 'primary', height: 2, late: false }]), false, 'a refused row is no posting of the day');
});

test('#5222 a late posting with a seated round is still kept', async () => {
  const { dayPostingsKept } = await import('../src/dup-ask.js');
  const k = dayPostingsKept([{ txid: 'a', role: 'emergency', height: 10, late: true }, { txid: 'b', role: 'emergency', height: 12, late: false }], new Set(['a']));
  assert.equal(k.lead.txid, 'b');
  assert.deepEqual([...k.keep].sort(), ['a', 'b']);
});
