// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ATTESTED ROUND SETTLES ONCE ITS OUTCOME IS FINAL (§0A.7a slice 2): a sweep over the rounds holding an attestation and
// neither an ACCEPTED settlement nor a VOID answer, every 5 s while any is waiting - each asked to settle; the settlement itself holds one
// that is not final yet, or DISPUTED, so a round is only ever settled on a final outcome. Started by the first attestation held.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { AttestedRounds } from './attested-rounds.js';
import { DEADLINE_VOID_GRACE_MS } from './game-market.js';
import { LiveMemo } from './live-memo.js';
import { createSettleBackoff, emptyRoundDone, refusedForGood, REFUSAL } from './settle-backoff.js';
import { stateOf } from './settlement-state.js';

/**
 * `roundOf()` the store, `settlementsOf()` the settlement (null: this seat settles nothing), `chainTip()` the height or null,
 * `deadlineOf(contract)` a market's deadline in ms or null, `handOn(rid, bytes, untilMs)` hands an attestation to the settlement peers.
 * `timerPass(place, run, { threw, of })` keeps a throw from ending the timer or the pass (timer-pass.js).
 * Answers { soon() starts the sweep unless it runs, stop(), again(k) takes a round back into it, pass() one sweep, running() }.
 */
export function createAttestedSweep({ roundOf, settlementsOf, chainTip = null, deadlineOf, handOn, timerPass, sweepMs, noEntryWaitMs }) {
  let timer = null, sweeping = false, anyWaiting = false, tipNow = NaN, looked = 0;
  const attestedWhy = new Map();
  // a round refused without a settlement state is asked again after a doubling wait, up to 60 s (kanban #576: 1,961 attested
  // rounds asked every 5 s were a third of a core per seat)
  const attestedWait = createSettleBackoff({ now: () => roundOf().now() });
  // AN ACCEPTED SETTLEMENT IS FINAL, so its round is not read again; and a waiting round's state is read only when it is due
  // (kanban #576, measured 2026-10-23: every 5 s the sweep read the settlement state of all ~2,350 attested rounds a seat holds)
  let rounds = null;
  // A VOID ANSWER IS FINAL TOO (kanban #5959): the market state VOID and a contested lock set are both kept in the store and never
  // change. Its round is not asked again, and leaves the sweep once its hand-on duty below has ended.
  const attestedVoid = new Set();
  // NOT THIS NODE'S TURN UNTIL A HEIGHT: the takeover order is the chain's (settlement.js turn: place k may combine at the
  // beacon + 2k), so a round refused for its turn is asked again once the chain reaches the height its refusal names - not
  // every 60 s before it can change (kanban #576). A round this node signed into (SUBMITTING) keeps the backoff: its ask
  // looks in the federation whether the settlement went in.
  const attestedTurnAt = new Map();   // round hex -> the height its turn can come
  // round hex -> its market deadline (ms) or null (kanban #2423); kept while the round is open in the sweep (kanban #4890: a FIFO cap of 8,192
  // under ~10,000+ open rounds read and decoded every round's contract again every 5 s)
  const handOnDeadline = new LiveMemo();

  const settleOne = timerPass('attested sweep', ({ rid, k }) => {
    const round = roundOf();
    // THE HAND-ON DUTY SURVIVES A RESTART (kanban #2423): while a market is inside the grace past its deadline, each attestation it took
    // in time is handed on again to the peers that do not hold it yet (handOutcomeOn: once done, it posts nothing more)
    const D = handOnDeadline.of(k, () => {
      try { const d = deadlineOf(decodeRoundContract(new Uint8Array(round.get(rid).contract))); return d === null ? null : Number(d); } catch { return null; }
    });
    const handOnDue = D !== null && Number(round.now()) < D + DEADLINE_VOID_GRACE_MS;
    if (handOnDue)
      for (const r of (round.outcomeAttestations ? round.outcomeAttestations(rid) : []).filter((x) => Number(x.received_ms) < D))
        handOn(rid, new Uint8Array(r.bytes), D + DEADLINE_VOID_GRACE_MS).catch(() => null);
    if (attestedVoid.has(k)) { if (handOnDue) anyWaiting = true; else { rounds.done(k); attestedVoid.delete(k); } return; }
    const turnAt = attestedTurnAt.get(k);
    if (turnAt !== undefined) { if (!(tipNow >= turnAt)) { anyWaiting = true; return; } attestedTurnAt.delete(k); }
    if (!attestedWait.due(k)) { anyWaiting = true; return; }
    // a round nobody was in, closed for three weeks, leaves the sweep (kanban #6654)
    looked++;
    if (emptyRoundDone(round.emptyClosedMs(rid), Number(round.now()))) { rounds.done(k); attestedWait.clear(k); return; }
    const st = stateOf(round, rid);
    if (st === 'ACCEPTED') { rounds.done(k); attestedWait.clear(k); return; }
    anyWaiting = true;
    return settlementsOf().settle(rid).catch((e) => ({ ok: false, why: e.message })).then((got) => {
      // a VOID read before an outcome was taken late and answered after it (kanban #7117) is no longer the round's: it is asked again
      if (got && got.state === 'VOID' && !['ATTESTED', 'FINAL'].includes((round.marketState(rid) || {}).state)) attestedVoid.add(k);
      if (got && got.state && got.state !== 'HELD') console.log(`[outcome] ${k.slice(0, 16)} settlement: ${got.state} - ${got.why || ''}`);
      // WHY A FINAL ROUND IS NOT SETTLED, said once per reason (a paid market round final for minutes, its
      // settlement silent - the sweep logged only answers with a state, and a plan's refusal carries none)
      if (got && !got.ok && !got.state && got.why) {
        // a round refused for good (a closed, attested round with no counted entry, or nothing to claim, or a seat that signs nothing for it): its long wait
        // BY THE REFUSAL'S CODE (kanban #1186), never its text
        attestedWait.refused(k, refusedForGood(got) ? { maxMs: noEntryWaitMs } : undefined);
        if (got.code === REFUSAL.NOT_MY_TURN && Number.isInteger(got.takeoverAt) && st !== 'SUBMITTING') attestedTurnAt.set(k, got.takeoverAt);
        const was = attestedWhy.get(k);
        if (was !== got.why) { attestedWhy.set(k, got.why); console.log(`[outcome] ${k.slice(0, 16)} not settled yet: ${got.why}`); }
      } else attestedWait.clear(k);
    });
  }, { threw: () => { anyWaiting = true; }, of: ({ k }) => k });

  const pass = timerPass('attested sweep', async () => {
    // one sweep at a time: a sweep still settling is not started again on top of itself
    if (sweeping) return;
    sweeping = true;
    try {
      // THE CHAIN IS READ BEFORE THE ROUNDS (kanban #5959): while a sweep runs, soon() starts no other, so a pass that ends the sweep must not
      // have waited after its list of rounds - a round arriving in that wait would be missed. The one wait below, settle(), comes only once
      // anyWaiting is set.
      anyWaiting = false; tipNow = NaN; looked = 0;
      try { tipNow = typeof chainTip === 'function' ? Number(await chainTip()) : NaN; } catch { tipNow = NaN; }
      rounds ??= new AttestedRounds(roundOf().db);
      const { open, keys, left } = rounds.next();
      if (left) { attestedWait.keep(keys); handOnDeadline.keep(keys); }   // kanban #4890
      let letGo = 0;
      for (const item of open) {
        const asked = settleOne(item);
        if (asked) await asked;
        // after a restart thousands of empty rounds are looked at in one pass, so the loop is let go now and then - with anyWaiting set first, as for settle()
        if (looked - letGo >= 200) { letGo = looked; anyWaiting = true; await new Promise((ok) => setImmediate(ok)); }
      }
      if (!anyWaiting) stop();
    } finally { sweeping = false; }
  });
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const soon = () => {
    if (timer || !settlementsOf()) return;
    rounds?.reread();
    timer = setInterval(pass, sweepMs);
    if (timer.unref) timer.unref();
  };
  /** A round that was VOID and holds an outcome after all (kanban #7117): asked again as one never asked. */
  const again = (k) => { rounds?.again(k); attestedVoid.delete(k); attestedTurnAt.delete(k); attestedWait.clear(k); soon(); };
  return { soon, stop, again, pass, running: () => timer !== null };
}
