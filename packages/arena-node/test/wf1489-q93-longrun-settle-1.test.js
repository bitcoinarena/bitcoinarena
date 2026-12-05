// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-longrun-settle-1 (find-only): #1354's session wait counts from a STALE session reading.
//
// reserve-payout.js sessionsPassed() takes `from` - the session the attempt is waited from - from the FIRST reading it is handed once the
// attempt is due (`dueAtSession`), whatever age that reading is. The reading is the halts book's `seen(fid)` (server.js sessionsOf:
// halts.seen): refreshed only by observe() every ARENA_HALT_OBSERVE_MS (10 min, setInterval - not at start), and after a restart loaded
// from the halts file as it stood before the pause. The code's comment says "a restart reads it again, which only waits longer" - it waits
// SHORTER: a reading from before the hand-in becomes `from`, so the federation's sessions BEFORE the hand-in count as sessions after it.
//
// Here the federation ran sessions up to 45, queued the hand-in and stood still. The seats' reading still says 40 (taken before: up to
// 10 min old, or loaded from the file after a restart) when the attempt falls due; the next observe reads the true 45 - a stalled
// federation that ran no session since the hand-in. 45 >= 40 + EXPIRE_AFTER_SESSIONS: attempt 1 is EXPIRED at every seat and attempt 2
// planned. When the federation resumes it takes the queued attempt 1 (the reserve input is spent into the payout), but every seat now
// holds attempt 2 over that same, now spent, input: "it waits for the record of that spend" for good - the payout is never sent (0
// payments), the proposal never reaches PAID. The control - the same stall with a fresh reading - pays once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rp from '../src/reserve-payout.js';
import { world, PROPOSAL } from './reserve-payout-fixture.js';

const { PAYOUT } = rp;
const pass = async (w, heights) => { for (const h of heights) for (const s of w.seats) { try { await s.api.round({ height: h }); } catch { /* the next pass runs */ } } await w.deliver(); };
const heights = (from, to) => Array.from({ length: (to - from) / 2 + 1 }, (_, k) => from + 2 * k);
const states = (w) => w.seats.map((s) => { const r = s.api.stateOf(PROPOSAL) || {}; const pl = typeof r.plan === 'string' ? JSON.parse(r.plan) : r.plan; return `${r.state || '-'}#${pl ? (pl.attempt ?? 0) : '?'}`; }).join(',');

/** The federation at session 45 stalls from the hand-in on; the seats' reading starts at `first` and reads the true 45 from height 532. */
async function scenario(first, tag) {
  const reading = { n: first };
  const w = world({ rows: [80000000n, 80000000n], amountSats: 70000n, more: () => ({ sessionsOf: () => ({ session: reading.n }) }) });
  const { settle } = w.port, queued = [];
  let stalled = true;
  // the guardians queue a hand-in while they run no session; the tool times out, as fedimint-cli does
  w.port.settle = async (a) => { if (a.signature && stalled) { queued.push(a); throw new Error('timed out: the federation runs no session'); } return settle(a); };
  await pass(w, [500]);
  await pass(w, heights(502, 530));     // the attempt falls due (PLAN_EXPIRY_BLOCKS) while the reading says `first`
  console.log(`  ${tag} due, reading ${first}: ${states(w)}; ${queued.length} hand-in(s) queued`);
  reading.n = 45;                       // the next observe: the federation's true session - none run since the hand-in
  await pass(w, heights(532, 580));
  const stalledStates = states(w);
  console.log(`  ${tag} stalled, reading 45: ${stalledStates}`);
  stalled = false;                      // the federation runs again and decides what it queued, in order
  for (const a of queued.splice(0)) { try { await settle(a); } catch { /* refused: nothing moved */ } }
  for (const h of heights(582, 760)) { reading.n += 1; await pass(w, [h]); }   // and runs on, a session a pass
  console.log(`  ${tag} at height 760: ${states(w)}; ${w.fed.submits.length} transaction(s), ${w.fed.payments.length} payment(s)`);
  return { w, stalledStates };
}

test('q93-1 control: a fresh reading (45) through the stall - nothing expires, the federation takes attempt 1, paid once', async () => {
  const { w, stalledStates } = await scenario(45, 'q93-1 control');
  assert.ok(!stalledStates.includes('#1'), stalledStates);
  assert.equal(w.fed.submits.length, 1);
  assert.equal(w.fed.payments.length, 1);
  assert.ok(w.seats.every((s) => s.api.stateOf(PROPOSAL).state === PAYOUT.PAID), states(w));
});

test('q93-1: a stale reading (40, from before the hand-in) is not two sessions run after it - no expiry while stalled, and the payout is paid once', async () => {
  const { w, stalledStates } = await scenario(40, 'q93-1 stale');
  assert.ok(!stalledStates.includes('#1'), `attempt 1 expired and attempt 2 was planned while the federation ran no session after the hand-in: ${stalledStates}`);
  assert.equal(w.fed.submits.length, 1);
  assert.equal(w.fed.payments.length, 1, `the reserve payout was never sent: ${w.fed.payments.length} payment(s), states ${states(w)}`);
  assert.ok(w.seats.every((s) => s.api.stateOf(PROPOSAL).state === PAYOUT.PAID), states(w));
});
