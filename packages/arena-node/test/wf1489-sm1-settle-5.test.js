// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 wf1489-sm1-settle-5: A COORDINATOR LEFT SUBMITTING NEVER LEARNS THE PAYOUT ANOTHER SEAT CARRIED TO PAID.
// (fixture: reserve-payout-fixture.js, the paths of wf1489-sm1-settle-3 and wf1489-sm10-settle-1)
// The coordinator signs attempt 0 (PLANNED -> SUBMITTING, its signature on disk) and its hand-in is lost; it is then down for a while. The next
// guardian on turn drives the same PLANNED plan (same nonce, same txid), it lands, the gateway pays: SENT, PAID - broadcast once, while the
// coordinator was down. Back up, the coordinator's submit() hands its kept signature in again (refused: the inputs are spent; output 0 is the
// gateway's, spent) or past the cutoff "waits for the record" - and returns before any sign(), so #2330's record-on-refusal never reaches it,
// and nothing else pulls a record. It holds SUBMITTING for good: a record that lies (the federation paid), no change row kept, the proposal
// counted as in flight. Safe: as #2330's invariant for PLANNED/SENT, a seat holding it SUBMITTING reaches PAID on its own next turns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAYOUT } from '../src/reserve-payout.js';
import { world, PROPOSAL } from './reserve-payout-fixture.js';

test('wf1489 sm1-settle-5: a coordinator SUBMITTING whose payout another seat carried to PAID reaches PAID', async () => {
  const w = world();
  const { settle } = w.port;
  let fail = true;
  w.port.settle = async (a) => { if (a.signature && fail) { fail = false; throw new Error('the tool timed out before the federation took it'); } return settle(a); };
  try { await w.seats[0].api.round({ height: 500 }); } catch { /* the hand-in failed */ }
  assert.equal(w.seats[0].api.stateOf(PROPOSAL).state, PAYOUT.SUBMITTING);
  await w.deliver();   // the PLANNED record goes round
  // seat 0 is down now: it answers no commit, runs no pass, and every record said meanwhile is lost to it
  w.seats[0].down = true;
  for (let h = 502; h <= 504; h += 2) {
    for (const s of w.seats.slice(1)) { try { await s.api.round({ height: h }); } catch { /* next pass */ } }
    w.seats[0].inbox.length = 0;   // lost to the seat that is down
    await w.deliver();
  }
  const r1 = w.seats[1].api.stateOf(PROPOSAL);
  assert.equal(r1.state, PAYOUT.PAID, `seat 1 carried the payout: ${r1.why}`);
  assert.equal(w.fed.payments.length, 1, 'the gateway paid once');
  // seat 0 back: a day of passes, every seat on, records delivered as they are said
  w.seats[0].down = false;
  for (let h = 506; h <= 700; h += 2) {
    for (const s of w.seats) { try { await s.api.round({ height: h }); } catch { /* next pass */ } }
    await w.deliver();
  }
  const r0 = w.seats[0].api.stateOf(PROPOSAL);
  const change = `${r1.txid}:1`;
  const keptChange = w.state.kept.some((k) => k.seat === 0 && k.row.outpoint === change);
  console.log(`  FACTS: seat 1 ${r1.state} (tx ${String(r1.txid).slice(0, 12)}); seat 0 ${r0.state} - ${r0.why}; change kept at seat 0: ${keptChange}; payments ${w.fed.payments.length}`);
  assert.equal(r0.state, PAYOUT.PAID, `seat 0 holds the paid payout ${r0.state} for good (why: ${r0.why})`);
  assert.ok(keptChange, 'seat 0 keeps the payout\'s change under the reserve key');
});
