// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: the login page's own reveal of a hidden move holds whatever the device's clock says. It did not: with a clock ahead it gave up on the entry while the table
// was still open ("the round is over"), and one missed poll before the close called the round VOID. Seven stand-in seats on the true time (rps-table-6083.js); the page's
// clock is `now`, ahead or behind, and its long sleeps move that clock on without being waited out.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { keptMoveOpen, keptMoveReveal } from '../src/kept-move.js';
import { forgetRounds } from '../src/join.js';
import { rpsTable } from './rps-table-6083.js';
import { fastClock } from './fast-clock.js';

fastClock();

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const open = [];
afterEach(() => { for (const t of open.splice(0)) t.close(); });
const table = async (o) => { forgetRounds(); const t = await rpsTable({ seed: 60 + open.length + Math.floor(Math.random() * 150), ...o }); open.push(t); return t; };
/**
 * A device `skew` ms ahead; a sleep of `from` ms or more is not waited out, the clock just moves on by it - but never past `until` (a time of the seats'), so a right
 * clock stays right about whether the table has closed.
 */
function device(skew, from = 2000, until = Infinity) {
  let jumped = 0;
  const now = () => Date.now() + skew + jumped;
  return { now, mono: now, sleep: (ms) => (ms >= from && now() - skew + ms < until ? (jumped += ms, wait(20)) : wait(ms)) };
}
const AHEAD = 600_000, CLOCKS = [['right', 0], ['ten minutes ahead', AHEAD], ['ten minutes behind', -AHEAD]];

for (const [name, skew] of CLOCKS) {
  test(`#6083 clock ${name}: the login page learns its entry only 32 s after the tap, the table closing at 40 s - the move is still opened`, { timeout: 90_000 }, async () => {
    const t = await table({ closeInMs: 40_000 }), d = device(skew, 2000, t.closeMs - 2000), t0 = d.now();
    const got = await keptMoveOpen({ handoff: t.handoff, nodes: t.seats, entryHex: () => (d.now() - t0 > 32_000 ? t.mine : null), verify: t.verify, fetcher: t.fetch, ...d });
    assert.equal(got.ok, true, got.why);
    await wait(1500);   // it answers once more than half hold the move; the others are still asked behind it
    assert.ok(t.revealed.size >= 5, `${t.revealed.size} seats hold the move`);
  });

  test(`#6083 clock ${name}: no seat answers for 2 s before the close - no VOID, the move is opened`, { timeout: 60_000 }, async () => {
    const t = await table({ closeInMs: 6000 }), d = device(skew, 1e9);
    t.lost = [-4000, -2000];
    const got = await keptMoveReveal({ ...t.revealArgs(), ...d });
    assert.ok(!got.void, got.why);
    await wait(1500);   // it answers once more than half hold the move; the others are still asked behind it
    assert.ok(t.revealed.size >= 5, `${t.revealed.size} seats hold the move`);
  });

  test(`#6083 clock ${name}: no entry of this player at a closed table - the looking ends`, { timeout: 60_000 }, async () => {
    const t = await table({ closeInMs: 500, inSet: false }), d = device(skew), t0 = d.now();
    const another = { ...t.handoff, session: '302e020100300506032b657004220420' + '6b'.repeat(32) };   // a session no entry of that table carries
    const got = await keptMoveOpen({ handoff: another, nodes: t.seats, verify: t.verify, fetcher: t.fetch, ...d });
    assert.equal(got.ok, false);
    assert.match(got.why, /the round is over/);
    assert.ok(d.now() - t0 > 30_000 && d.now() - t0 < 120_000, `after ${d.now() - t0} ms of the page's time`);
  });
}

test('#6083 no seat ever answers, none says its time: the wait for the certificate does not end - nothing says the table has closed', { timeout: 90_000 }, async () => {
  const t = await table({ closeInMs: 500, dead: { 0: 'refused', 1: 'refused', 2: 'refused', 3: 'refused', 4: 'refused', 5: 'refused', 6: 'refused' } }), d = device(0, 1), t0 = d.now();
  let over = false, stop = false;
  keptMoveReveal({ ...t.revealArgs(), fetcher: (u, i) => (stop ? new Promise(() => {}) : t.fetch(u, i)), ...d, sleep: (ms) => (stop ? new Promise(() => {}) : d.sleep(ms)) }).then(() => { over = true; });
  while (d.now() - t0 < 11 * 60_000) await wait(50);
  assert.equal(over, false);
  stop = true;
});
