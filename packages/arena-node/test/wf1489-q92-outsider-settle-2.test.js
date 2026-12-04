// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 outsider-settle 2. AN OBJECTION NOBODY HAS CHECKED YET TAKES THE WINNER OUT OF THE ROUND'S SETTLEMENT.
//
// POST /objection is open to anyone ("anyone may object"). The door writes the pending row at the arrival, BEFORE the bundle's signature or
// anything else is checked (server.js withPendingObjection, kanban #1173), and while that check is queued or running finality.js reads the entry
// SUSPENDED (#1225: whatever the row's age). #1225 said "junk can now only delay a payout" - but the settlement does not wait for a SUSPENDED entry:
// the finality watch settles once nothing is PROVISIONALLY_FINAL in its first window (settleWaitsOn), and entriesOnRecord LEAVES A SUSPENDED
// ENTRY OUT (slice C3a): it is not in the payout table, and a left-out qualifier gets "its stake back by its own forfeit - stake back only, no
// share" (lockAfterSettlement). So a stranger (the round's second place, say) who posts junk objections against the leader so they arrive just
// before final_after at every seat makes each settle pass that runs while the checks are queued build the round's one settlement without the
// leader - and `built` keeps that build. The junk is then refused, the leader reads FINAL again, and the pool has been paid to the others.
//
// SAFE: while an objection to an entry has not been checked, the round's settlement does not go ahead without that entry - either the watch
// still waits on it, or the settlement does not leave it out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import * as finality from '../src/finality.js';
import { withPendingObjection, settleWaitsOn } from '../src/server.js';
import { LockSettlement } from '../src/settlement.js';
import { checkObjectionBundle } from '../src/objection-check.js';
import { FINAL } from '../../arena-protocol/src/objection.js';
import { DELIVERED } from '../../arena-protocol/src/payout.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x51), WINNER = b32(0x52);
const RUN = 'd4'.repeat(32);
const FINAL_AFTER = 5_000_000n;
// what the evidence reads for the leader's run past final_after: FINAL, signed by 5 of 7, no objection stored
const evidenceFinal = () => ({ state: FINAL, runId: RUN, finalAfterMs: FINAL_AFTER, published: true, why: 'signed FINAL by 5 of 7 seats' });

test('wf1489 q92-2: a stranger\'s unchecked objection does not make the round settle without the leader', async () => {
  const round = new Round(openStore(':memory:'));
  let now = Number(FINAL_AFTER) - 1500;
  round.now = () => now;
  // the round's one entry that matters: the leader, stake seen, DELIVERED (its signed result is read only once it is not left out)
  const entry = { playerPubkey: b32(0x60), stakeMsat: 100000n, feeMsat: 5000n, donationMsat: 0n, feePreimage: null };
  round.entriesOf = (rid) => (toHex(rid) === toHex(RID) ? [{ entryId: WINNER, entry }] : []);
  round.stakeSeen = (eid) => toHex(eid) === toHex(WINNER);
  const finalityOf = (r, rid, eid) => finality.finalityStep(r, rid, eid, evidenceFinal());
  const settlements = new LockSettlement(round, { finalityOf });

  // THE STRANGER'S POST /objection: junk bytes, arrived 1.5 s before final_after. The door stamps the arrival and writes the pending row,
  // then the check waits its turn in the entry's FIFO (behind the stranger's other copies - up to 3 replay variants, ~1.4 s each live)
  const junk = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
  const arrived = now;
  let duringCheck = null;
  const answer = await withPendingObjection(round, RID, WINNER, arrived, async () => {
    // the seat's finality watch runs its pass just after final_after, while the stranger's check is still queued
    now = Number(FINAL_AFTER) + 200;
    const standing = finalityOf(round, RID, WINNER);
    const waits = settleWaitsOn([{ entryId: toHex(WINNER), ...standing }]);
    const onRecord = settlements.entriesOnRecord(RID, null);
    duringCheck = { state: standing.state, pending: !!standing.pendingObjection, waits: waits.length,
      leftOut: onRecord.ok ? onRecord.leftOut.map((x) => toHex(x.entryId)) : null, inTable: onRecord.ok ? onRecord.entries.length : null, why: onRecord.why };
    // and only now is the bundle itself looked at: it is not even an objection bundle
    return checkObjectionBundle({ bundle: junk, roundId: RID, entryId: WINNER, entry, contract: null, committee: [], signedResultId: null,
      core: null, roundRandomness: b32(0), verify: () => false });
  });
  const after = finalityOf(round, RID, WINNER);
  console.log(`  the leader's run, by the evidence: FINAL (5 of 7); a stranger's junk objection arrived ${arrived} (< final_after ${FINAL_AFTER})`);
  console.log(`  watch pass at ${Number(FINAL_AFTER) + 200} while that check is queued: leader reads ${duringCheck.state}${duringCheck.pending ? ' (objection being checked)' : ''}; `
    + `settleWaitsOn -> ${duringCheck.waits} entr(y/ies) waited on; entriesOnRecord -> ${duringCheck.inTable} in the payout table, left out: [${(duringCheck.leftOut || []).map((x) => x.slice(0, 8)).join(', ')}]${duringCheck.why ? ` (${duringCheck.why})` : ''}`);
  console.log(`  the check then answers: holds=${answer.holds} at '${answer.step}' (${answer.why}); the leader reads ${after.state} again`);
  console.log(`  lockAfterSettlement for a left-out qualifier: "stake back only, no share" - the pool goes to the others`);
  assert.equal(answer.holds, false, 'the stranger\'s bytes are not an objection at all');
  assert.equal(after.state, FINAL);
  const settlesWithoutLeader = duringCheck.waits === 0 && Array.isArray(duringCheck.leftOut) && duringCheck.leftOut.includes(toHex(WINNER));
  assert.ok(!settlesWithoutLeader,
    'while a stranger\'s unchecked objection is queued, the finality watch waits on nothing and the round\'s settlement leaves the leader out of the payout table');
});
