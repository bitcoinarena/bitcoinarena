// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3789 (feedback #561, #569; a regression of #3268's symptom): Rock Paper Scissors said "The next round opens in a moment" for 14-17 min while
// the lobby listed ~120 live rounds. The page's head-to-head lead (ARENA_H2H_LEAD_MS, #1485) was the slowest of the last five paid locks, kept for as
// long as the page lived, and only a new lock replaced a sample. pickCloseMs hands a paid row to the game client lead + 2.5 s before its close, and the
// client offers a row only while 1.5-9.5 s are left of the close it is handed (its CLOSING_MS and WINDOW_MS). After one lock of 110 s or more - a tab
// put in the background, guardians slow to answer - every round the seats list (the next 120 s) closed too soon to be offered, so no tap could lock
// again and the lead never came down. Run here in a page-like scope with the page's own source: its lead, its lock-time writer and pickCloseMs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const LEAD = PAGE.slice(PAGE.indexOf('// THE TIME A HEAD-TO-HEAD LOCK AND ITS ENTRY NEED BEFORE THE CLOSE (kanban #1485)'), PAGE.indexOf('const notJoinableWhy = (id) =>'));
const PICK = PAGE.slice(PAGE.indexOf('const H2H_CLIENT_CLOSING_MS = 1500'), PAGE.indexOf('window.ARENA_GAME = {'));
const WRITER = (PAGE.split('\n').find((l) => l.includes('kanban #1485: the lead a head-to-head order needs')) || '').trim();

// the Rock Paper Scissors client's own offer (client/index-v14.html `offered`): CLOSING_MS 1.5 s, WINDOW_MS 8 s
const CLIENT_CLOSING_MS = 1500, CLIENT_WINDOW_MS = 8000;
// what the seats list of a grid table: every open round closing within the next 120 s (server.js cutPerSeries NEXT_SPAN_MS), one every 8 s
const LISTED_SPAN_MS = 120000, PERIOD_MS = 8000;

function page() {
  const clock = { now: 1_800_000_000_000 };
  const listeners = [];
  const document = { hidden: false, addEventListener: (type, f) => listeners.push([type, f]) };
  const window = { ARENA_ORDER_CUTOFF_MS: 3000 };
  const Date = { now: () => clock.now };
  const game = { manifest: { resultType: 3 } };
  new Function('window', 'document', 'Date', LEAD)(window, document, Date);
  const pickCloseMs = new Function('window', 'game', 'Date', `${PICK}; return pickCloseMs;`)(window, game, Date);
  // one paid lock that took `ms`, written as the join writes it (lockT0 taken before ARENACLIENT.lockStake, the line run after it)
  const lock = (ms, { hiddenMidway = false } = {}) => {
    const lockT0 = clock.now;
    if (hiddenMidway) { clock.now += Math.floor(ms / 2); document.hidden = true; for (const [t, f] of listeners) if (t === 'visibilitychange') f();
      clock.now += ms - Math.floor(ms / 2); document.hidden = false; for (const [t, f] of listeners) if (t === 'visibilitychange') f(); }
    else clock.now += ms;
    new Function('window', 'document', 'Date', 'lockT0', WRITER)(window, document, Date, lockT0);
  };
  // the paid rows the client is offered now, from the rounds the seats list (closes every 8 s over the next 120 s)
  const offered = () => {
    const out = [];
    const first = Math.ceil(clock.now / PERIOD_MS) * PERIOD_MS;
    for (let close = first; close <= clock.now + LISTED_SPAN_MS; close += PERIOD_MS) {
      const given = pickCloseMs({ free: false }, close), left = given - clock.now;
      if (left > CLIENT_CLOSING_MS && left <= CLIENT_WINDOW_MS + CLIENT_CLOSING_MS) out.push({ close, realLeft: close - clock.now });
    }
    return out;
  };
  return { window, clock, lock, offered, lead: () => window.ARENA_H2H_LEAD_MS() };
}

test('the page source the test runs is found', () => {
  assert.ok(LEAD.length > 100 && LEAD.includes('window.ARENA_H2H_LEAD_MS = '), 'the lead');
  assert.ok(/const pickCloseMs = \(r, closeMs\) => \{/.test(PICK), 'pickCloseMs');
  assert.ok(WRITER.length > 20 && WRITER.includes('lockT0'), 'the lock-time writer');
});

test('after a quick lock a paid round is offered 12-20 s before its close, as before (#1485, #2861)', () => {
  const p = page();
  assert.equal(p.lead(), 4000, 'no lock yet: the 4 s floor');
  p.lock(2500);
  assert.equal(p.lead(), 4000);
  const o = p.offered();
  assert.ok(o.length >= 1, 'a round is offered');
  for (const r of o) assert.ok(r.realLeft > 12000 && r.realLeft <= 20000, `offered with ${r.realLeft} ms left`);
  p.lock(9000);
  assert.equal(p.lead(), 10500, 'a slower lock still widens the lead');
});

test('one very slow lock does not leave every listed round un-offered', () => {
  const p = page();
  p.lock(130000);   // e.g. guardians slow to answer: 130 s from lockT0 to the lock
  for (let s = 0; s < 3; s++) {
    assert.ok(p.offered().length >= 1, `a listed round is still offered ${s * 8} s after the slow lock (lead ${p.lead()} ms, the seats list ${LISTED_SPAN_MS} ms ahead)`);
    p.clock.now += PERIOD_MS;
  }
});

test('the lead comes back down without a new lock once the slow sample is old', () => {
  const p = page();
  p.lock(60000);
  assert.equal(p.lead(), 61500, 'the slow lock counts while it is recent');
  p.clock.now += 10 * 60000;   // ten minutes in which nothing could be locked
  assert.equal(p.lead(), 4000, 'an old sample no longer holds the lead up');
  const o = p.offered();
  assert.ok(o.length >= 1 && o.every((r) => r.realLeft <= 20000), 'the next round is offered as after a quick lock');
});

test('a lock the page waited out in the background is no measure of the federation', () => {
  const p = page();
  p.lock(240000, { hiddenMidway: true });
  assert.equal(p.lead(), 4000, 'a hidden tab\'s four minutes are not the lock\'s');
  p.lock(3000);
  assert.equal(p.lead(), 4500, 'a visible lock after it counts');
});
