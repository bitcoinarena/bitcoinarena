// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ATTESTED ROUND SETTLES ONCE ITS OUTCOME IS FINAL (§0A.7a slice 2): a sweep over the rounds holding an attestation and
// no ACCEPTED settlement, every 5 s while any is waiting - each asked to settle; the settlement itself holds one that is
// not final yet, or DISPUTED, so a round is only ever settled on a final outcome. Started by the first attestation held.
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { GAME_MARKET_REFUND } from '../../arena-protocol/src/manifest.js';
import { DEADLINE_VOID_GRACE_MS } from './game-market.js';
import { LiveMemo } from './live-memo.js';
import { createSettleBackoff, refusedForGood, REFUSAL } from './settle-backoff.js';
import { stateOf } from './settlement-state.js';

/**
 * `roundOf()` the store, `settlementsOf()` the settlement (null: this seat settles nothing), `chainTip()` the height or null,
 * `deadlineOf(contract)` a market's deadline in ms or null, `handOn(rid, bytes, untilMs)` hands an attestation to the settlement peers.
 * Answers { soon() starts the sweep unless it runs, stop(), pass() one sweep, running() }.
 */
export function createAttestedSweep({ roundOf, settlementsOf, chainTip = null, deadlineOf, handOn, sweepMs, noEntryWaitMs }) {
  let timer = null, sweeping = false;
  const attestedWhy = new Map();
  // a round refused without a settlement state is asked again after a doubling wait, up to 60 s (kanban #576: 1,961 attested
  // rounds asked every 5 s were a third of a core per seat)
  const attestedWait = createSettleBackoff({ now: () => roundOf().now() });
  // AN ACCEPTED SETTLEMENT IS FINAL, so its round is not read again; and a waiting round's state is read only when it is due
  // (kanban #576, measured 2026-10-23: every 5 s the sweep read the settlement state of all ~2,350 attested rounds a seat holds)
  const attestedDone = new Set();
  // NOT THIS NODE'S TURN UNTIL A HEIGHT: the takeover order is the chain's (settlement.js turn: place k may combine at the
  // beacon + 2k), so a round refused for its turn is asked again once the chain reaches the height its refusal names - not
  // every 60 s before it can change (kanban #576). A round this node signed into (SUBMITTING) keeps the backoff: its ask
  // looks in the federation whether the settlement went in.
  const attestedTurnAt = new Map();   // round hex -> the height its turn can come
  // round hex -> its market deadline (ms) or null (kanban #2423); kept while the round is open in the sweep (kanban #4890: a FIFO cap of 8,192
  // under ~10,000+ open rounds read and decoded every round's contract again every 5 s)
  const handOnDeadline = new LiveMemo();

  const pass = async () => {
    // one sweep at a time: a sweep still settling is not started again on top of itself
    if (sweeping) return;
    sweeping = true;
    const round = roundOf(), settlements = settlementsOf();
    try {
      // AND THE MARKETS ON GAMES HOLDING A SOURCE RESULT THAT PAYS AN OUTCOME (feature 6) - not one held VOID: nothing
      // of it is settled, every stake comes back by the return door on the seat's own record
      const ids = round.db.prepare(`SELECT DISTINCT round_id FROM outcome_attestations UNION SELECT DISTINCT round_id FROM game_outcomes WHERE outcome <> ${GAME_MARKET_REFUND}`)
        .all().map((r) => new Uint8Array(r.round_id));
      const open = ids.map((rid) => ({ rid, k: toHex(rid) })).filter(({ k }) => !attestedDone.has(k));
      const openKeys = new Set(open.map(({ k }) => k));
      attestedWait.keep(openKeys);
      handOnDeadline.keep(openKeys);   // kanban #4890
      let anyWaiting = false, tipNow = NaN;
      try { tipNow = typeof chainTip === 'function' ? Number(await chainTip()) : NaN; } catch { tipNow = NaN; }
      for (const { rid, k } of open) {
        // THE HAND-ON DUTY SURVIVES A RESTART (kanban #2423): while a market is inside the grace past its deadline, each attestation it took
        // in time is handed on again to the peers that do not hold it yet (handOutcomeOn: once done, it posts nothing more)
        const D = handOnDeadline.of(k, () => {
          try { const d = deadlineOf(decodeRoundContract(new Uint8Array(round.get(rid).contract))); return d === null ? null : Number(d); } catch { return null; }
        });
        if (D !== null && Number(round.now()) < D + DEADLINE_VOID_GRACE_MS)
          for (const r of (round.outcomeAttestations ? round.outcomeAttestations(rid) : []).filter((x) => Number(x.received_ms) < D))
            handOn(rid, new Uint8Array(r.bytes), D + DEADLINE_VOID_GRACE_MS).catch(() => null);
        const turnAt = attestedTurnAt.get(k);
        if (turnAt !== undefined) { if (!(tipNow >= turnAt)) { anyWaiting = true; continue; } attestedTurnAt.delete(k); }
        if (!attestedWait.due(k)) { anyWaiting = true; continue; }
        const st = stateOf(round, rid);
        if (st === 'ACCEPTED') { attestedDone.add(k); attestedWait.clear(k); continue; }
        anyWaiting = true;
        const got = await settlements.settle(rid).catch((e) => ({ ok: false, why: e.message }));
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
      }
      if (!anyWaiting) stop();
    } finally { sweeping = false; }
  };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const soon = () => {
    if (timer || !settlementsOf()) return;
    timer = setInterval(pass, sweepMs);
    if (timer.unref) timer.unref();
  };
  return { soon, stop, pass, running: () => timer !== null };
}
