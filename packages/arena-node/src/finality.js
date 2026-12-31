// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A RESULT THIS NODE HOLDS MAY MOVE MONEY (M3.3-32; §13A, WINDOW-10-SPEC, RULED 2026-10-01).
//
// A run the committee's threshold signed is PROVISIONALLY_FINAL. The objection window is exactly 600 s of wall time from
// the round's end as its contract fixes it (protocol window.js), the same instant on every node; a seat signs FINAL
// once its own clock reads close + 5 s, it holds the run PROVISIONALLY_FINAL, its transcript is posted and it holds no
// valid objection received in time; and the run is FINAL only when the round's threshold of seats (5 of 7, 2 of 2) have
// signed FINAL with times inside the 5 s tolerance of this seat's clock (protocol final-sig.js). No block decides any
// of it: blocks are where randomness comes from, not when a window ends.
//
// A VALID OBJECTION is what `objectionHolds` says it is: the committee's receipts, and a replay that contradicts the
// signed result (the replay a daemon holds is its OWN). It counts by when it reached THIS seat, on this seat's clock:
// before this seat's close + 5 s it suspends the run here - this seat never signs FINAL on it, and since FINAL needs the
// threshold, three seats that saw it in time block it. After that it suspends nothing: it is kept, flagged
// `lateObjection`, as evidence against the signers. Filing costs nothing, which is why a filing alone suspends nothing.
//
// A SUSPENDED RUN is decided by the committee's re-run, chained from the same close (RULED 2026-10-01): the re-run
// window is [end + 600 s, end + 1200 s); a re-run counts if it was signed after the objection was held here, arrived
// before this seat's end + 1205 s, and its signed time is within the tolerance. No threshold by then is §13C. With one,
// the re-run's own window is [end + 1200 s, end + 1800 s), FINAL is signed on the re-run after end + 1805 s, and a valid
// objection to the re-run received before that makes the entry VOID at once.
/** The transcript is posted by window_open + this (§13A.1 RULED 2026-11-07, kanban #1331): from the auditors' protocol on. */
export const TRANSCRIPT_POST_MS = 120000n;
/** By when the postings must be held for FINAL: window_open + 120 s from the auditors' protocol (22), final_after before it. */
export const transcriptPostBy = (contract, win) => (runsTwoZeroRule(contract.protocolVersion, AUDITOR_VERSION) ? BigInt(win.openMs) + TRANSCRIPT_POST_MS : BigInt(win.finalAfterMs));
import { objectionHolds, FINAL, SUSPENDED, PROVISIONALLY_FINAL } from '../../arena-protocol/src/objection.js';
import { rerunIsAgreed, runOf, decodeRerunResult, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { noQuorumOutcome, VOID } from '../../arena-protocol/src/payout.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { medianTimePast } from '../../arena-protocol/src/beacon.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { splitSignedResult, decodePlayerResult, resultId } from '../../arena-protocol/src/result.js';
import {
  splitSignedReceipt, decodeCheckpointReceipt, SIGNED_RECEIPT_BYTES,
} from '../../arena-protocol/src/receipt.js';
import { windowsOf, withinTolerance, FINAL_TOLERANCE_MS } from '../../arena-protocol/src/window.js';
import { settlesOnRerun, noQuorumGoesToRerun, NO_QUORUM_FINAL_GRACE_MS, AUDITOR_VERSION, runsTwoZeroRule } from '../../arena-protocol/src/constants.js';
import { finalSigned, signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { verifiedFinal, runId } from './verdict.js';
import { transcriptIsPublished } from '../../arena-protocol/src/posting.js';
import { verifyKept } from './verify-kept.js';
import { dissentsOn } from './test-dissent.js';

const hex = (b) => [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
const utc = (ms) => new Date(Number(ms)).toISOString();
/** The run a no-quorum entry's re-runs name as contradicted: none, thirty-two zero bytes (RULED 2026-11-02, kanban #1038). */
export const NO_RUN = new Uint8Array(32);

/** Does a second valid objection stand against the agreed re-run here, and did it reach this seat in time? */
function secondObjectionOf({ round, roundIdBytes, entryIdBytes, rerun, committee, receipts, win }) {
  const at = typeof round.rerunObjectedAt === 'function' ? round.rerunObjectedAt(roundIdBytes, entryIdBytes) : null;
  if (at === null || at === undefined) return { held: false, inTime: false };
  const mineRec = round.reruns(roundIdBytes, entryIdBytes).find((r) => hex(r.signerNodePubkey) === hex(round.pubkey));
  let ownRun = null;
  try { ownRun = mineRec ? runOf(decodeRerunResult(splitSignedRerun(mineRec.bytes).body).result) : null; } catch { ownRun = null; }
  const second = objectionHolds({
    objection: { roundId: roundIdBytes, signedResultId: rerun.runId, atMs: 0n },
    receipts: receipts(), committee, roundId: roundIdBytes, signedResultId: rerun.runId,
    replayDiffers: (ownRun !== null && hex(ownRun) !== hex(rerun.runId))
      || (typeof round.rerunObjectionBundle === 'function' && round.rerunObjectionBundle(roundIdBytes, entryIdBytes) !== null),
  });
  return { held: second.holds, inTime: second.holds && BigInt(at) < win.ownFinalAfterMs, at, why: second.why };
}

/**
 * A NO-QUORUM ENTRY IN THE RE-RUN WINDOW (§13A, §13C, RULED 2026-11-02, kanban #1038, #1047): no in-time quorum at final_after, or an in-time quorum short of its postings,
 * with a run of the entry held (`holdsRun`). FORFEIT on proven equivocation stays first and is written at once. Otherwise SUSPENDED: the same seats sign RerunResults naming no contradicted
 * run, from final_after on, counted by `rerunIsAgreed` as ever. No threshold before end + 1205 s is §13C: VOID, or FORFEIT, the proof read again. With one, the existing own
 * window, to end + 1805 s, and its one objection. Publication stays a condition of finality, by the same deadline: the re-run's transcript posted by end + 1205 s, or VOID.
 * `holdsRound`: the round's settlement waits on this entry (`entriesOnRecord`), bounded by the own window and NO_QUORUM_FINAL_GRACE_MS. No outcome here is written
 * at the window's end: the seat's watch asks the peers for their evidence first and writes it, as for an objected entry.
 * A SEAT THAT WAS OUT AT THE WINDOW'S END holds no re-run in time, and its clock alone would read VOID while five others go FINAL (measured: a seat back after + 1805 s). Past the
 * end it counts a threshold of re-runs by their signed times, as `heard`. It takes the FINAL signatures of that run and signs none of its own.
 */
/**
 * THE ENTRY HAS A RUN HERE (§13A, §13C, RULED 2026-11-02, kanban #1060): a signed result, a re-run, or a mark with a receipt on it. An entry with none of these has no run and goes
 * to VOID at final_after. "Nobody signed" alone cannot say that: a live seat holds its own receipts of a real run, and the seats may just not have 5 of them yet.
 */
export function holdsRun(round, roundIdBytes, entryIdBytes) {
  if (round.results(roundIdBytes, entryIdBytes).length) return true;
  if (typeof round.reruns === 'function' && round.reruns(roundIdBytes, entryIdBytes).length) return true;
  return typeof round.markIds === 'function' && round.markIds(roundIdBytes, entryIdBytes).some((id) => round.receiptCount(id) > 0);
}

function noQuorumWindow({ lookOnly = false, round, roundIdBytes, entryIdBytes, contract, committee, win, nowMs, playerPubkey, signatures, needed, why, extra = {} }) {
  const verify = (s, m, k) => verifyKept(s, m, k);
  const provenBy = (untilMs) => typeof round.provenTwoFirstMarks === 'function'
    && (typeof round.provenEquivocation === 'function' ? round.provenEquivocation : round.provenTwoFirstMarks).call(round, roundIdBytes, entryIdBytes, evidenceWindow(round, roundIdBytes, contract, untilMs)) === true;
  if (provenBy(win.finalAfterMs)) {
    const d = noQuorumOutcome({ signatures, needed, equivocationProven: true, state: null });
    const text = `${why} - ${d.why} (§13C)`;
    if (!lookOnly && typeof round.putNoQuorum === 'function' && nowMs <= BigInt(round.now())
      && round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: d.outcome, why: text }) === 1)
      console.log(`[close] ${hex(entryIdBytes).slice(0, 16)} ${d.outcome}: ${text}`);
    return { ...extra, state: d.outcome, noQuorum: true, why: text };
  }
  const holdsRound = nowMs < win.ownFinalAfterMs + NO_QUORUM_FINAL_GRACE_MS;
  const inside = round.reruns(roundIdBytes, entryIdBytes).filter((r) => {
    let x = null;
    try { x = decodeRerunResult(splitSignedRerun(r.bytes).body); } catch { return false; }
    return x.signedAtMs + FINAL_TOLERANCE_MS >= win.finalAfterMs && withinTolerance(x.signedAtMs, r.seenMs) && BigInt(r.seenMs) < win.rerunDeadlineMs;
  });
  const agreedOn = (recs) => rerunIsAgreed({ roundId: roundIdBytes, playerPubkey, contradictedRunId: NO_RUN, records: recs, signerNodes: committee, slots: contract.gameVerifySlots, verify });
  const signedInside = () => round.reruns(roundIdBytes, entryIdBytes).filter((r) => {
    let x = null;
    try { x = decodeRerunResult(splitSignedRerun(r.bytes).body); } catch { return false; }
    return x.signedAtMs + FINAL_TOLERANCE_MS >= win.finalAfterMs && BigInt(x.signedAtMs) < win.rerunDeadlineMs;
  });
  const onTime = agreedOn(inside);
  const heardRecords = !onTime.ok && nowMs >= win.rerunDeadlineMs ? signedInside() : null;
  const late = heardRecords ? agreedOn(heardRecords) : null;
  const heard = !!(late && late.ok);
  const rerun = heard ? late : onTime;
  const said = { agreed: rerun.agreed || 0, needed: rerun.needed || needed };
  const common = { finalAfterMs: win.ownFinalAfterMs, ...extra, noQuorumRerun: true, rerunWindowOpenMs: win.rerunOpenMs, rerunWindowCloseMs: win.rerunCloseMs, ownWindowCloseMs: win.ownCloseMs };
  if (!rerun.ok) {
    if (nowMs < win.rerunDeadlineMs)
      return { ...common, state: SUSPENDED, rerun: said, holdsRound, closesAtMs: win.rerunCloseMs, nextAtMs: win.rerunDeadlineMs,
        why: `${why} - the entry goes to the re-run window, which closes at ${utc(win.rerunCloseMs)}, and the round waits for it; re-run so far: ${rerun.why}` };
    const d = noQuorumOutcome({ signatures: said.agreed, needed: said.needed, equivocationProven: provenBy(win.rerunDeadlineMs), state: SUSPENDED });
    return { ...common, state: d.outcome, noQuorum: true, rerun: said, holdsRound,
      why: `${why} - ${d.why}: the re-run window closed at ${utc(win.rerunCloseMs)} with ${said.agreed} of ${said.needed} re-runs on one outcome (§13A, §13C)` };
  }
  const runHex = hex(rerun.runId);
  const bySeen = [...(heard ? heardRecords : inside)].sort((a, b) => a.seenMs - b.seenMs);
  let agreedAtMs = bySeen.length ? bySeen[bySeen.length - 1].seenMs : null;
  for (let k = 1; k <= bySeen.length; k++) if (agreedOn(bySeen.slice(0, k)).ok) { agreedAtMs = bySeen[k - 1].seenMs; break; }
  const agreed = { ...common, finalAfterMs: win.ownFinalAfterMs, rerun: { ...said, runId: runHex }, agreedAtMs, closesAtMs: win.ownCloseMs, ownWindowOpenMs: win.ownOpenMs,
    runId: runHex, rerunResult: rerun.result };
  const receipts = () => {
    const { bytes } = round.receipts(roundIdBytes, entryIdBytes);
    const out = [];
    for (let at = 0; at + SIGNED_RECEIPT_BYTES <= bytes.length; at += SIGNED_RECEIPT_BYTES) {
      try { out.push(decodeCheckpointReceipt(splitSignedReceipt(bytes.subarray(at, at + SIGNED_RECEIPT_BYTES)).body)); } catch { /* backs nothing */ }
    }
    return out;
  };
  const second = secondObjectionOf({ round, roundIdBytes, entryIdBytes, rerun, committee, receipts, win });
  if (second.inTime)
    return { ...agreed, state: VOID, secondObjection: true, objection: second.why,
      why: `a valid objection, received here at ${utc(second.at)} before ${utc(win.ownFinalAfterMs)}, contradicts the re-run that gave this entry its quorum: VOID, no other run (§13A)` };
  const fin = finalSigned({ roundId: roundIdBytes, entryId: entryIdBytes, runId: rerun.runId, records: round.finalSigs(roundIdBytes, entryIdBytes, rerun.runId),
    committee, slots: contract.settlementSlots, finalAfterMs: win.ownFinalAfterMs, verify });
  const finSaid = { signed: fin.signed, needed: fin.needed };
  if (fin.ok)
    return { ...agreed, state: FINAL, published: true, finalSigs: finSaid, lateObjection: second.held,
      why: `no quorum by final_after; re-run by ${rerun.agreed} of ${committee.length} seats inside the re-run window, signed FINAL by ${fin.signed} after its own window closed at ${utc(win.ownCloseMs)} (§13A, §13C)` };
  const posted = (beforeMs) => transcriptIsPublished({ roundId: roundIdBytes, playerPubkey, transcriptHash: rerun.result.transcriptHash,
    postings: round.postings(roundIdBytes, entryIdBytes).filter((p) => beforeMs === null || BigInt(p.seenMs) < BigInt(beforeMs)),
    signerNodes: committee, settlementSlots: contract.settlementSlots, verify });
  const nowPosted = posted(null);
  if (heard)
    return { ...agreed, state: PROVISIONALLY_FINAL, published: nowPosted.ok, posted: nowPosted.posted || 0, finalSigs: finSaid, holdsRound, askFinalOn: rerun.runId,
      why: `no quorum here by final_after; ${rerun.agreed} of ${committee.length} seats signed a re-run inside the window, which reached this seat after it closed at ${utc(win.rerunCloseMs)}: it takes their FINAL signatures (§13A)` };
  if (nowMs >= win.rerunDeadlineMs) {
    const inWindow = posted(win.rerunDeadlineMs);
    if (!inWindow.ok)
      return { ...agreed, state: VOID, noQuorum: true, published: false, posted: inWindow.posted || 0, finalSigs: finSaid, holdsRound,
        why: `the re-run agreed, and its transcript was not published by ${utc(win.rerunCloseMs)}: ${inWindow.posted || 0} of ${inWindow.needed || '?'} postings held in time - VOID (§13A, §13C)` };
  }
  if (nowMs < win.ownFinalAfterMs)
    return { ...agreed, state: PROVISIONALLY_FINAL, published: nowPosted.ok, posted: nowPosted.posted || 0, finalSigs: finSaid, holdsRound, nextAtMs: win.ownFinalAfterMs,
      why: `no quorum by final_after; re-run by ${rerun.agreed} of ${committee.length} seats: its own objection window closes at ${utc(win.ownCloseMs)}; FINAL is signed from ${utc(win.ownFinalAfterMs)} (§13A)` };
  return { ...agreed, state: PROVISIONALLY_FINAL, published: true, posted: nowPosted.posted, finalSigs: finSaid, holdsRound, lateObjection: second.held,
    signable: { runId: rerun.runId, finalAfterMs: win.ownFinalAfterMs },
    why: `re-run agreed; its own window closed at ${utc(win.ownCloseMs)} with no valid objection in time; ${fin.why}` };
}

/** How long an objection's check may hold the entry SUSPENDED here (kanban #1173): a replay answers in seconds; a check that never answered frees it. */
export const PENDING_OBJECTION_MS = 120000;

/**
 * WHERE THE ENTRY STANDS, ONE TRANSITION FUNCTION OVER WHAT THE EVIDENCE SAYS NOW (kanban #1173, the 2026-11-06 state-machine audit). `computed` is the
 * finality recomputed from the evidence (computeFinality); this step makes it monotonic where money moves on it:
 *  - FINAL is kept once reached (entry_finals) and never undone: an objection that reaches this seat after it is evidence (lateObjection), not a
 *    suspension. Before, the state was recomputed on every read, so an objection stored after the seat had signed FINAL, released P or acked, but
 *    dated before final_after, turned the entry back to SUSPENDED;
 *  - an objection still being checked (pending_objections, written at its arrival, before its replay) that arrived before the run's final_after
 *    holds the entry SUSPENDED (`pendingObjection`): no FINAL, no `signable`, so no FINAL signature, no P, no ack - until its check answered.
 * Every other state passes as computed. Kept only when asked at this seat's own clock: a look ahead (a caller's `now` past it) writes nothing.
 */
// `ignorePending` (kanban #1256, audit 3 #1210 FIXES-17): the objection intake's own read, made while its own pending row stands - that row is not
// held against the objection it was written for, and nothing is kept (no FINAL written) on such a read
export function finalityStep(round, roundIdBytes, entryIdBytes, computed, { now = round.now(), ignorePending = false } = {}) {
  const kept = typeof round.entryFinal === 'function' ? round.entryFinal(roundIdBytes, entryIdBytes) : null;
  if (kept) {
    if (computed && computed.state === FINAL && String(computed.runId) === kept.runId) return computed;
    return keptFinal(round, roundIdBytes, entryIdBytes, kept, computed);
  }
  if (!computed) return computed;
  const finalAfter = computed.finalAfterMs !== undefined && computed.finalAfterMs !== null ? BigInt(computed.finalAfterMs) : null;
  const pending = ignorePending ? null : pendingObjectionAt(round, roundIdBytes, entryIdBytes, now);
  if (pending !== null && (computed.state === FINAL || computed.signable) && (finalAfter === null || BigInt(pending) < finalAfter)) {
    const { signable: _signable, ...rest } = computed;
    return { ...rest, state: SUSPENDED, pendingObjection: true, pendingObjectionAtMs: pending, computedState: computed.state,
      why: `an objection reached this seat at ${utc(pending)}${finalAfter !== null ? `, before ${utc(finalAfter)}` : ''}, and its check has not answered: no FINAL signature, no P, no ack until it has (kanban #1173); the evidence alone reads ${computed.state}: ${computed.why}` };
  }
  if (!ignorePending && computed.state === FINAL && computed.runId && BigInt(now) <= BigInt(round.now()) && typeof round.putEntryFinal === 'function' && finalAfter !== null) {
    try {
      if (round.putEntryFinal({ roundId: roundIdBytes, entryId: entryIdBytes, runId: String(computed.runId), finalAfterMs: finalAfter, onRerun: !!(computed.rerun && computed.rerun.runId), atMs: now }))
        console.log(`#1173 [finality] ${hex(entryIdBytes).slice(0, 16)} FINAL on ${String(computed.runId).slice(0, 16)} kept: it is never undone here`);
    } catch { /* kept on the next read */ }
  }
  return computed;
}

/** The earliest objection still being checked here (kanban #1173), or null: a check of it still queued or running in this process holds it whatever
 * the row's age (kanban #1225); otherwise PENDING_OBJECTION_MS - or, given `heldUntilMs`, any row while the clock is before it (kanban #2272). */
function pendingObjectionAt(round, roundIdBytes, entryIdBytes, now, heldUntilMs = null) {
  if (typeof round.pendingObjectionAt !== 'function') return null;
  const checking = round.objectionChecks instanceof Map && (round.objectionChecks.get(hex(entryIdBytes)) || 0) > 0;
  const young = heldUntilMs !== null && BigInt(now) < BigInt(heldUntilMs);
  return round.pendingObjectionAt(roundIdBytes, entryIdBytes, checking || young ? 0 : Number(now) - PENDING_OBJECTION_MS);
}

/** The round's windows as they apply here (kanban #7788): a head-to-head round's by `h2hWindowMs`, any other's by its contract. Throws where they cannot be computed. */
function windowsHere(round, roundIdBytes, row) {
  const contract = decodeRoundContract(new Uint8Array(row.contract));
  let w = null; try { w = round.h2hWindowMs?.(roundIdBytes, contract) ?? null; } catch { w = null; }
  return windowsOf(w === null ? contract : { ...contract, objectionWindowMs: BigInt(w) });
}

/** Whether what arrived at `arrivedMs` is before the round's final_after, on this seat's clock (kanban #7788); false where no window can be computed. */
export function beforeFinalAfter(round, roundIdBytes, arrivedMs) {
  try { const row = round.get(roundIdBytes); return !!row && BigInt(arrivedMs) < windowsHere(round, roundIdBytes, row).finalAfterMs; } catch { return false; }
}

/**
 * UNTIL WHEN AN OBJECTION THIS SEAT CANNOT CHECK YET MAY HOLD ITS ENTRY (kanban #5219), or null: it holds nothing. An objection to the signed run, half way
 * from final_after to the re-run deadline (the end + 905 s): there the seats that signed FINAL short of the threshold write VOID for good, and an honest
 * winner lost the prize to seats still waiting for the day's level. Later ones hold an agreed re-run: half way into the time a round waits for its FINAL.
 * `quarters`: 3n is the last moment an ask of the seats begun after that may go on to (verify.js #namedBeyond).
 */
export function objectionWaitEndsMs(round, roundIdBytes, arrivedMs, quarters = 2n) {
  const row = typeof round.get === 'function' ? round.get(roundIdBytes) : null;
  if (!row) return null;
  const win = windowsHere(round, roundIdBytes, row);
  if (BigInt(arrivedMs) < win.finalAfterMs) return Number(win.finalAfterMs + ((win.rerunDeadlineMs - win.finalAfterMs) * quarters) / 4n);
  return BigInt(arrivedMs) < win.ownFinalAfterMs ? Number(win.ownFinalAfterMs + (NO_QUORUM_FINAL_GRACE_MS * quarters) / 4n) : null;
}

/** A kept FINAL, as the readers read one: its run, its final_after, its re-run's result when it is FINAL on one - whatever the evidence says now. */
function keptFinal(round, roundIdBytes, entryIdBytes, kept, computed) {
  let rerunResult = null;
  if (kept.onRerun && typeof round.reruns === 'function') {
    for (const r of round.reruns(roundIdBytes, entryIdBytes)) {
      try { const x = decodeRerunResult(splitSignedRerun(r.bytes).body); if (hex(runOf(x.result)) === kept.runId) { rerunResult = x.result; break; } } catch { /* not that one */ }
    }
  }
  const late = !!(computed && (computed.state === SUSPENDED || computed.objection || computed.lateObjection || computed.secondObjection));
  return { state: FINAL, kept: true, published: true, runId: kept.runId, finalAfterMs: BigInt(kept.finalAfterMs), keptAtMs: kept.atMs, lateObjection: late,
    ...(kept.onRerun ? { rerun: { runId: kept.runId }, ...(rerunResult ? { rerunResult } : {}) } : {}),
    why: `FINAL here on ${kept.runId.slice(0, 16)} since ${utc(kept.atMs)}, kept once reached (kanban #1173)${computed && computed.state !== FINAL ? `; the evidence now reads ${computed.state} - evidence only: ${computed.why}` : ''}` };
}

/**
 * Where one run stands on this node, now: `state` is null (no threshold yet), PROVISIONALLY_FINAL, FINAL or SUSPENDED
 * (or §13C's VOID/FORFEIT), with `why`, `closesAtMs`, and - when this seat may sign FINAL now - `signable`
 * ({ runId, finalAfterMs }). `nextAtMs`: the next instant at which the clock alone changes the answer, if any. Through
 * finalityStep (kanban #1173): FINAL kept once reached, and an objection being checked holds it SUSPENDED.
 */
// `lookOnly` (kanban #3244, 2.0's side of #2272): a read that decides nothing - no §13C outcome is written by it (the objection intake's
// look for a no-quorum re-run, made before the objection is stored)
export function resultFinality(round, roundIdBytes, entryIdBytes, { now = round.now(), ignorePending = false, lookOnly = false } = {}) {
  return finalityStep(round, roundIdBytes, entryIdBytes, computeFinality(round, roundIdBytes, entryIdBytes, { now, ignorePending, lookOnly }), { now, ignorePending });
}

/**
 * AN AGREED RE-RUN OF THE ENTRY, BY THE COMMITTEE'S THRESHOLD, WHATEVER THIS SEAT'S OWN WINDOW SAYS (kanban #1173, row (b)): the re-runs held here
 * that contradict the signed run (or, no quorum, name no run) and agree at the game's threshold. A seat that saw the objection late holds FINAL on the
 * first run; the committee's re-run still says what the entry's money is. Answers { ok, runId, result } or { ok: false }.
 */
export function agreedRerunOf(round, roundIdBytes, entryIdBytes) {
  try {
    const row = round.get(roundIdBytes);
    if (!row || typeof round.reruns !== 'function') return { ok: false };
    const records = round.reruns(roundIdBytes, entryIdBytes);
    if (!records.length) return { ok: false };
    const contract = decodeRoundContract(new Uint8Array(row.contract));
    const committee = round.signerNodes(roundIdBytes);
    const held = round.results(roundIdBytes, entryIdBytes);
    const seen = verifiedFinal(held.map((r) => r.bytes), { contract, signerNodes: committee });
    let playerPubkey = null;
    if (held.length) playerPubkey = decodePlayerResult(splitSignedResult(held[0].bytes).body).playerPubkey;
    else { const found = round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes)); playerPubkey = found ? found.entry.playerPubkey : null; }
    if (!playerPubkey) return { ok: false };
    const verify = (s, m, k) => verifyKept(s, m, k);
    const against = [...(seen.ok && seen.final ? [Uint8Array.from(Buffer.from(seen.runId, 'hex'))] : []), NO_RUN];
    for (const contradictedRunId of against) {
      const r = rerunIsAgreed({ roundId: roundIdBytes, playerPubkey, contradictedRunId, records, signerNodes: committee, slots: contract.gameVerifySlots, verify });
      if (r.ok) return { ok: true, runId: hex(r.runId), result: r.result };
    }
  } catch { /* no agreed re-run read here */ }
  return { ok: false };
}

function computeFinality(round, roundIdBytes, entryIdBytes, { now = round.now(), ignorePending = false, lookOnly = false } = {}) {
  const row = round.get(roundIdBytes);
  if (!row) return { state: null, why: 'no such round' };
  const contract = decodeRoundContract(new Uint8Array(row.contract));
  const committee = round.signerNodes(roundIdBytes);
  const held = round.results(roundIdBytes, entryIdBytes);
  const seen = verifiedFinal(held.map((r) => r.bytes), { contract, signerNodes: committee });
  let win = null;
  try { win = windowsOf(contract); } catch { win = null; }
  // THE HEAD-TO-HEAD AUDIT GATE (§13A.1 RULED 2026-11-10, kanban #1400, build #1412): a head-to-head round on the short window is FINAL in it only with two
  // drawn auditors' H2H_AUDITs over this seat's results, held in time; else its window is the long one (600 s) - never VOID for want of auditors. The
  // round answers the window to apply (`h2hWindowMs`), or null for any other round
  if (win && typeof round.h2hWindowMs === 'function') {
    let w = null; try { w = round.h2hWindowMs(roundIdBytes, contract); } catch { w = null; }
    if (w !== null && w !== undefined && BigInt(w) !== BigInt(contract.objectionWindowMs)) { try { win = windowsOf({ ...contract, objectionWindowMs: BigInt(w) }); } catch { /* the contract's own */ } }
  }
  // THE IN-TIME QUORUM (§13A "Results must be in before the window closes ... one that has not by window_close falls to
  // §13C's no-quorum rule"; §13CRULED 2026-10-04). The deadline is final_after - the round's end +
  // 600 s + 5 s, wall-clock ms - on this seat's clock, by when this seat HELD each result (a PlayerResult carries no
  // signed time, so its held time is its time, as for objections). Past it, only the results held before it count: a
  // threshold completed later, and a split with every seat up (no run at the threshold at all), are both no quorum in the
  // window, decided here once and written - FORFEIT on a proven equivocation (§13B), else VOID - so a result that lands
  // afterwards never turns it FINAL. A result arriving after an in-time threshold is only late and changes nothing.
  // Before (measured, spec audit #5/#6): the threshold counted whenever it arrived, and only unreachable or declining
  // peers ever reached §13C, so a 4-3 split with all seven up was never decided.
  if (win && BigInt(now) >= win.finalAfterMs) {
    const inTimeHeld = held.filter((r) => BigInt(r.seenMs) < win.finalAfterMs);
    const inTime = verifiedFinal(inTimeHeld.map((r) => r.bytes), { contract, signerNodes: committee });
    // ...where at least one result was held in time: a late threshold or a split. A seat holding none could not retrieve
    // the transcript or sign at all - §13C's other door, decided by the verifier with its own reason (#unretrievedPastWindow)
    // FROM PROTOCOL 22 THE SAME GOES FOR A SEAT THAT HOLDS A RESULT BUT NONE IN TIME, IF NO QUORUM IS HELD (kanban #1038): it was out, and came back to help complete the five.
    const goesToRerun = noQuorumGoesToRerun(contract);
    // AND A SEAT WITH NO RESULT THAT HOLDS A RUN OF THE ENTRY (RULED 2026-11-02, kanban #1060): 3 seats out before the receipts were pulled leave nobody able to sign, and the 4 left
    // hold their own receipts of a real run. It goes to the window too, and a seat coming back with its receipts can still complete the 5. No run, nothing here: §13C's door decides.
    if (goesToRerun && !held.length && inTime.ok && !(typeof round.entryVoid === 'function' && round.entryVoid(entryIdBytes)) && holdsRun(round, roundIdBytes, entryIdBytes)) {
      const had = round.noQuorum(entryIdBytes);
      if (had) return { state: had.outcome, why: had.why, noQuorum: true };
      const found = round.entriesOf(roundIdBytes).find((e) => hex(e.entryId) === hex(entryIdBytes));
      if (found) return noQuorumWindow({ lookOnly, round, roundIdBytes, entryIdBytes, contract, committee, win, nowMs: BigInt(now), playerPubkey: found.entry.playerPubkey, signatures: 0, needed: inTime.needed,
        why: `no signed result held by ${utc(win.finalAfterMs)} (the round's end + 600 s + 5 s), and a run of the entry is held here: it has receipted marks` });
    }
    const noneInTime = goesToRerun && inTime.ok && !inTime.final && !(inTime.agreed || 0) && held.length >= 1 && !(seen.ok && seen.final);
    if (noneInTime || (inTime.ok && !inTime.final && (inTime.agreed || 0) >= 1)) {
      const had = typeof round.noQuorum === 'function' ? round.noQuorum(entryIdBytes) : null;
      if (had) return { state: had.outcome, why: had.why, noQuorum: true };
      if (goesToRerun) {
        const { playerPubkey } = decodePlayerResult(splitSignedResult(held[0].bytes).body);
        return noQuorumWindow({ lookOnly, round, roundIdBytes, entryIdBytes, contract, committee, win, nowMs: BigInt(now), playerPubkey, signatures: inTime.agreed || 0, needed: inTime.needed,
          why: `no result at the threshold by ${utc(win.finalAfterMs)} (the round's end + 600 s + 5 s): ${inTime.agreed || 0} of ${inTime.needed} matching results held in time` });
      }
      const proven = typeof round.provenTwoFirstMarks === 'function'
        && (typeof round.provenEquivocation === 'function' ? round.provenEquivocation : round.provenTwoFirstMarks).call(round, roundIdBytes, entryIdBytes, evidenceWindow(round, roundIdBytes, contract, win.finalAfterMs)) === true;
      const d = noQuorumOutcome({ signatures: inTime.agreed || 0, needed: inTime.needed, equivocationProven: proven, state: null });
      if (d.outcome) {
        let late = '';
        if (seen.ok && seen.final) {
          const times = held.filter((r) => { try { return hex(runId(decodePlayerResult(splitSignedResult(r.bytes).body))) === seen.runId; } catch { return false; } })
            .map((r) => BigInt(r.seenMs)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
          const kth = times[inTime.needed - 1];
          if (kth !== undefined) late = `; the matching result that completed the threshold (${inTime.needed} of ${inTime.needed}) reached this seat at ${utc(kth)}, after the result window's deadline`;
        }
        const why = `no result at the threshold by ${utc(win.finalAfterMs)} (the round's end + 600 s + 5 s): ${inTime.agreed || 0} of ${inTime.needed} `
          + `matching results held in time${late} - ${d.why} (§13C)`;
        // written only when asked at this seat's own clock: a look ahead (a caller's `now` past it) decides nothing
        if (!lookOnly && typeof round.putNoQuorum === 'function' && BigInt(now) <= BigInt(round.now())
          && round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: d.outcome, why }) === 1)
          console.log(`[close] ${hex(entryIdBytes).slice(0, 16)} ${d.outcome}: ${why}`);
        return { state: d.outcome, why, noQuorum: true, inTime: inTime.agreed || 0, needed: inTime.needed };
      }
    }
  }
  if (!seen.ok || !seen.final) {
    // §13C'S NO-QUORUM OUTCOME (M3.3-34), on this signer node's own record once the
    // result window passed with no result at the threshold: VOID - or FORFEIT,
    // proven equivocation. Only where no quorum is: §14, reachable only from
    // PROVISIONAL.
    const nq = typeof round.noQuorum === 'function' ? round.noQuorum(entryIdBytes) : null;
    if (nq) return { state: nq.outcome, why: nq.why, noQuorum: true };
    return { state: null, why: seen.why || 'not final', nextAtMs: win ? win.finalAfterMs : null };
  }
  if (!win) return { state: PROVISIONALLY_FINAL, runId: seen.runId, why: 'the round\'s end cannot be computed from its contract, so no window can open or close' };

  // WHO SIGNED THE AGREED RUN, and when this node held each of them. The
  // same checks `verifiedFinal` counted under: a signer node, and a signature that
  // verifies. The store keeps one record per signer node.
  const signerNodes = new Set(committee.map(hex));
  const agreeing = [];
  let mine = null;
  for (const r of held) {
    let result, signature;
    try {
      const split = splitSignedResult(r.bytes);
      signature = split.signature;
      result = decodePlayerResult(split.body);
    } catch { continue; }
    const who = hex(result.nodePubkey);
    if (!signerNodes.has(who)) continue;
    let ok = false;
    ok = verifyKept(signature, resultId(result), result.nodePubkey);
    if (!ok) continue;
    const run = runId(result);
    if (who === hex(round.pubkey)) mine = run;
    if (hex(run) === seen.runId)
      agreeing.push({ run, nodePubkey: result.nodePubkey, seenMs: r.seenMs,
        playerPubkey: result.playerPubkey, transcriptHash: result.transcriptHash });
  }
  const signedResultId = agreeing[0].run;
  const verify = (s, m, k) => verifyKept(s, m, k);
  const nowMs = BigInt(now);
  const base = { runId: seen.runId, signers: agreeing.length, provisionalAtMs: Number(win.openMs),
    windowOpenMs: win.openMs, windowCloseMs: win.closeMs, finalAfterMs: win.finalAfterMs };
  const finalSigs = (run, finalAfterMs) => finalSigned({
    roundId: roundIdBytes, entryId: entryIdBytes, runId: run, records: round.finalSigs(roundIdBytes, entryIdBytes, run),
    committee, slots: contract.settlementSlots, finalAfterMs, verify,
  });
  // `beforeMs`: only the postings this seat held before it count (§13A,: published within the window)
  const postedFor = (transcriptHash, beforeMs = null) => transcriptIsPublished({
    roundId: roundIdBytes, playerPubkey: agreeing[0].playerPubkey, transcriptHash,
    postings: round.postings(roundIdBytes, entryIdBytes).filter((p) => beforeMs === null || BigInt(p.seenMs) < BigInt(beforeMs)),
    signerNodes: committee, settlementSlots: contract.settlementSlots, verify,
  });
  const receiptsHeld = () => {
    const { bytes } = round.receipts(roundIdBytes, entryIdBytes);
    const out = [];
    for (let at = 0; at + SIGNED_RECEIPT_BYTES <= bytes.length; at += SIGNED_RECEIPT_BYTES) {
      try {
        out.push(decodeCheckpointReceipt(splitSignedReceipt(bytes.subarray(at, at + SIGNED_RECEIPT_BYTES)).body));
      } catch { /* a record that does not decode backs nothing */ }
    }
    return out;
  };

  // THE OBJECTION, BY WHEN IT REACHED THIS SEAT (its own clock), and valid as ever: the committee's receipts, and this
  // node's replay differing.
  const filedAt = typeof round.objectedAt === 'function' ? round.objectedAt(roundIdBytes, entryIdBytes) : null;
  let objection = null;
  if (filedAt !== null && filedAt !== undefined)
    objection = objectionHolds({
      objection: { roundId: roundIdBytes, signedResultId, atMs: 0n },
      receipts: receiptsHeld(), committee, roundId: roundIdBytes, signedResultId,
      // AND THE OBJECTOR'S OWN EVIDENCE (§13A): a bundle is stored only once this seat's door replayed its
      // transcript under the round's core and found it contradicts the signed run - that replay counts beside this seat's.
      replayDiffers: (mine !== null && hex(mine) !== seen.runId) || dissentsOn(entryIdBytes)
        || (typeof round.objectionBundle === 'function' && round.objectionBundle(roundIdBytes, entryIdBytes) !== null),
    });
  const inTime = objection && objection.holds && BigInt(filedAt) < win.finalAfterMs;
  const lateObjection = !!(objection && objection.holds && !inTime);

  if (!inTime) {
    const common = { ...base, closesAtMs: win.closeMs, objection: objection && objection.why, lateObjection,
      ...(lateObjection ? { lateObjectionAtMs: filedAt } : {}) };
    // AN OBJECTION THAT REACHED THIS SEAT IN TIME AND IS STILL BEING CHECKED DECIDES NOTHING YET, NOR DOES THE CLOCK AROUND IT (kanban #2272, state
    // audit 2026-11-12): its check (a replay, FIFO per entry, on a loaded seat) may end after final_after. Before, a read in that gap found no stored
    // objection and wrote §13C's VOID here once and for good (the transcript not posted in time); the check then held, the objection was taken in time
    // and the entry read SUSPENDED - beside a no-quorum VOID the settlement, the finality watch and the restart read first, while a seat whose check
    // answered sooner held none. Now no §13C outcome is written in this branch while such a check stands: the entry reads SUSPENDED (pending) until it
    // answered - taken, the re-run decides it; refused, this branch decides as before. An in-time arrival may be up to 600 s old at final_after, so
    // the PENDING_OBJECTION_MS bound of a check that never answered runs from final_after here, not from the arrival
    const pendingAt = ignorePending ? null : pendingObjectionAt(round, roundIdBytes, entryIdBytes, now, win.finalAfterMs + BigInt(PENDING_OBJECTION_MS));
    const pendingInTime = pendingAt !== null && BigInt(pendingAt) < win.finalAfterMs;
    const holdPending = (outcome, why) => ({ ...common, state: SUSPENDED, pendingObjection: true, pendingObjectionAtMs: pendingAt, computedState: outcome,
      why: `an objection reached this seat at ${utc(pendingAt)}, before ${utc(win.finalAfterMs)}, and its check has not answered: nothing is decided here until it has (kanban #2272); the evidence alone reads ${outcome}: ${why}` });
    const fin = finalSigs(signedResultId, win.finalAfterMs);
    const said = { signed: fin.signed, needed: fin.needed };
    // A DECISION WRITTEN AT THIS SEAT STANDS from final_after on (a late posting's VOID, a late threshold's, a
    // split's - decided once), so FINAL signatures arriving afterwards never turn it back
    const decided = nowMs >= win.finalAfterMs && typeof round.noQuorum === 'function' ? round.noQuorum(entryIdBytes) : null;
    if (decided) return { ...common, state: decided.outcome, noQuorum: true, finalSigs: said, why: decided.why };
    if (fin.ok)
      return { ...common, state: FINAL, published: true, finalSigs: said,
        why: `signed FINAL by ${fin.signed} of ${committee.length} seats after the objection window closed at ${utc(win.closeMs)} with no valid objection in time` };
    // NOT FINAL BY THE RE-RUN WINDOW'S END, AT A SEAT THAT HELD NO VALID OBJECTION (WINDOW-LIVE-1155, 2026-10-02: "The
    // measured rounds that stayed PROVISIONALLY_FINAL are not done"). Measured: four seats upheld an objection and voided
    // the run at end + 1205 s; the other three, short of the five FINAL signatures, stayed PROVISIONALLY_FINAL for good.
    // §13C decides here too, once, at the same instant: VOID - or FORFEIT on a proven equivocation - and it is written, so
    // a FINAL signature arriving later does not turn it back. A run that did reach FINAL never comes here.
    // only a seat that signed FINAL itself, and in time - before the re-run window's end: one that never reached that step,
    // or reached it late (caught up after a restart, a test round dated 1970), would void a run the others are still
    // signing, so it decides nothing here
    const ownHex = round.pubkey ? toHex(round.pubkey) : null;
    const held = round.finalSigs(roundIdBytes, entryIdBytes, signedResultId);
    const signedOwn = ownHex !== null && held.some((r) => toHex(r.signerPubkey) === ownHex && BigInt(r.seenMs) < win.rerunDeadlineMs);
    // AND ONLY A SEAT THAT HEARD FROM ANOTHER (the 2026.1.9.11 release check, round 2927d830: seat 1, restarted inside the window, read no
    // peer addresses - "no chain view for that round" - so it held its own FINAL signature alone and signed VOID, while the other five
    // held FINAL 6 of 6): with no other seat's FINAL signature it cannot tell a run nobody finalised from one whose signatures never
    // reached it, and it decides nothing. A run nobody signs goes back to its player at the lock's expiry, as before this rule.
    const heardOthers = held.some((r) => toHex(r.signerPubkey) !== ownHex);
    if (nowMs >= win.rerunDeadlineMs && signedOwn && heardOthers) {
      const proven = typeof round.provenTwoFirstMarks === 'function'
        && (typeof round.provenEquivocation === 'function' ? round.provenEquivocation : round.provenTwoFirstMarks).call(round, roundIdBytes, entryIdBytes, evidenceWindow(round, roundIdBytes, contract, win.rerunDeadlineMs)) === true;
      const d = noQuorumOutcome({ signatures: fin.signed || 0, needed: fin.needed || 1, equivocationProven: proven, state: PROVISIONALLY_FINAL });
      if (d.outcome) {
        const why = `not FINAL by the re-run window's end at ${utc(win.rerunCloseMs)}: ${fin.signed || 0} of ${fin.needed} seats `
          + `signed FINAL - ${d.why} (§13C)`;
        if (pendingInTime) return holdPending(d.outcome, why);
        // written only when asked at this seat's own clock: a look ahead (a caller's `now` past it) decides nothing
        if (!lookOnly && typeof round.putNoQuorum === 'function' && nowMs <= BigInt(round.now()))
          round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: d.outcome, why });
        return { ...common, state: d.outcome, noQuorum: true, finalSigs: said, why };
      }
    }
    const published = postedFor(agreeing[0].transcriptHash);
    if (!(contract.publicationRelays || []).length)
      return { ...common, state: PROVISIONALLY_FINAL, published: false, posted: 0, finalSigs: said,
        why: 'the round contract names no publication relay, so no result of it can become final: a seat signs FINAL only once its transcript is posted' };
    if (nowMs < win.finalAfterMs)
      return { ...common, state: PROVISIONALLY_FINAL, published: published.ok, posted: published.posted || 0, finalSigs: said, nextAtMs: win.finalAfterMs,
        // the window that applies (kanban #1412: a head-to-head round audited in time said "+ 600 s" over its 5 s close)
        why: `the objection window closes at ${utc(win.closeMs)} (the round's end + ${Number(win.closeMs - win.openMs) / 1000} s); FINAL is signed from ${utc(win.finalAfterMs)}` };
    // PUBLISHED WITHIN THE WINDOW (§13A "Publication is a condition of finality ... posted by them to the round's
    // publication_relays[] within the window"; "a settlement seat that cannot retrieve the transcript within the result
    // window treats the entry as VOID"). Past final_after only the postings this seat held before it count: a
    // threshold of postings completed later is not publication in the window, and the entry is VOID - decided once and
    // written, so the late posting landing never turns it FINAL. A posting after an in-time threshold is only late.
    // THE TRANSCRIPT BY window_open + 120 s (§13A.1 RULED 2026-11-07, kanban #1306/#1331 (4)): "The transcript is posted by window_open + 120 s ... or the
    // result cannot reach FINAL" - the auditors race the clock the committee sets, so the committee may not hold the transcript back; from the
    // auditors' protocol (22) the deadline is window_open + 120 s, before it final_after as before
    const postBy = transcriptPostBy(contract, win);
    const inTimePosted = postedFor(agreeing[0].transcriptHash, postBy);
    // FROM PROTOCOL 22 AN IN-TIME QUORUM SHORT OF ITS POSTINGS GOES TO THE RE-RUN WINDOW, AND THE ROUND WAITS ON IT (RULED 2026-11-02, kanban #1047 point 2):
    // otherwise a slow seat voids an entry by posting late. A decision already written stood above.
    if (!inTimePosted.ok && noQuorumGoesToRerun(contract))
      return noQuorumWindow({ lookOnly, round, roundIdBytes, entryIdBytes, contract, committee, win, nowMs, playerPubkey: agreeing[0].playerPubkey, signatures: agreeing.length, needed: fin.needed || seen.needed,
        why: `the transcript was not published by the settlement threshold by ${utc(postBy)}: ${inTimePosted.posted || 0} of ${inTimePosted.needed || '?'} postings held in time`,
        // A SEAT THAT WAS OUT MAY BE THE ONLY ONE SHORT (measured on seven seats, two stopped to + 708 s: back, they held no posting in time while five seats had signed FINAL): it
        // still asks for FINAL on the run, and those signatures are dated from the first final_after
        extra: { unpublished: true, published: published.ok, posted: inTimePosted.posted || 0, finalSigs: said, finalAfterMs: win.finalAfterMs, askFinalOn: signedResultId } });
    if (!inTimePosted.ok) {
      const why = `the transcript was not published by the settlement threshold by ${utc(postBy)}${postBy === win.finalAfterMs ? ' (the round\'s end + 600 s + 5 s)' : ' (the window\'s open + 120 s)'}: `
        + `${inTimePosted.posted || 0} of ${inTimePosted.needed || '?'} postings held in time`
        + `${published.ok ? `; the posting that completed the threshold reached this seat at ${utc(published.atMs)}, after the result window's deadline` : ''}`
        + ' - a seat that cannot retrieve the transcript within the result window treats the entry as VOID (§13A, §13C)';
      if (pendingInTime) return holdPending(VOID, why);
      if (!lookOnly && typeof round.putNoQuorum === 'function' && nowMs <= BigInt(round.now())
        && round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: VOID, why }) === 1)
        console.log(`[close] ${hex(entryIdBytes).slice(0, 16)} VOID: ${why}`);
      return { ...common, state: VOID, noQuorum: true, unpublished: true, published: false, posted: inTimePosted.posted || 0, finalSigs: said, why };
    }
    return { ...common, state: PROVISIONALLY_FINAL, published: true, posted: inTimePosted.posted, finalSigs: said,
      signable: { runId: signedResultId, finalAfterMs: win.finalAfterMs },
      why: `the objection window closed at ${utc(win.closeMs)} with no valid objection in time; ${fin.why}` };
  }

  // A SUSPENDED RESULT IS DECIDED BY THE COMMITTEE'S RE-RUN (§13A), INSIDE THE RE-RUN WINDOW chained from the first
  // window's close: [end + 600 s, end + 1200 s). A re-run counts if signed after the objection was held here (less the
  // tolerance), arrived before this seat's end + 1205 s, and signed within the tolerance of this seat's clock at arrival.
  // No threshold by end + 1205 s is §13C's rule - FORFEIT if the player's equivocation is proven (§13B), VOID otherwise.
  const filedAtMs = Number(filedAt);
  const records = round.reruns(roundIdBytes, entryIdBytes).map((r) => {
    let x = null;
    try { x = decodeRerunResult(splitSignedRerun(r.bytes).body); } catch { x = null; }
    const counts = !!x && x.signedAtMs + FINAL_TOLERANCE_MS >= BigInt(filedAt) && withinTolerance(x.signedAtMs, r.seenMs)
      && BigInt(r.seenMs) < win.rerunDeadlineMs;
    return { ...r, counts };
  });
  const inside = records.filter((r) => r.counts);
  const agreedOn = (recs) => rerunIsAgreed({
    roundId: roundIdBytes, playerPubkey: agreeing[0].playerPubkey, contradictedRunId: agreeing[0].run,
    records: recs, signerNodes: committee, slots: contract.gameVerifySlots, verify,
  });
  const rerun = agreedOn(inside);
  const said = { agreed: rerun.agreed || 0, needed: rerun.needed };
  const common = { ...base, objection: objection && objection.why, filedAtMs, rerunWindowOpenMs: win.rerunOpenMs, rerunWindowCloseMs: win.rerunCloseMs };
  const suspended = { ...common, state: SUSPENDED, rerun: said, closesAtMs: win.rerunCloseMs };
  if (!rerun.ok) {
    // DECIDED ONCE (§13C): a §13C outcome this seat already wrote for the entry stands - evidence that reaches it later
    // does not turn a VOID into a FORFEIT.
    const had = typeof round.noQuorum === 'function' ? round.noQuorum(entryIdBytes) : null;
    if (had && nowMs >= win.rerunDeadlineMs)
      return { ...common, state: had.outcome, noQuorum: true, rerun: said, rerunWindowClosedAtMs: Number(win.rerunCloseMs), why: had.why };
    if (nowMs < win.rerunDeadlineMs)
      return { ...suspended, nextAtMs: win.rerunDeadlineMs,
        why: `a valid objection reached this seat at ${utc(filedAt)}, before ${utc(win.finalAfterMs)}: finality is suspended and the committee re-runs the canonical transcript until the re-run window closes at ${utc(win.rerunCloseMs)}; re-run so far: ${rerun.why}` };
    // §13C'S EVIDENCE: every pair this seat holds by the time it decides.
    const proven = typeof round.provenTwoFirstMarks === 'function'
      && (typeof round.provenEquivocation === 'function' ? round.provenEquivocation : round.provenTwoFirstMarks).call(round, roundIdBytes, entryIdBytes, evidenceWindow(round, roundIdBytes, contract, win.rerunDeadlineMs)) === true;
    const d = noQuorumOutcome({ signatures: rerun.agreed || 0, needed: rerun.needed || seen.needed, equivocationProven: proven, state: SUSPENDED });
    if (d.outcome) {
      const why = `${d.why} - the re-run window closed at ${utc(win.rerunCloseMs)} with ${rerun.agreed || 0} of `
        + `${rerun.needed || seen.needed} re-runs on one outcome (§13A, §13C)`;
      // WRITTEN ONCE, like every other §13C door (kanban #2326): unwritten, the seat read the entry as undecided for good
      // (decidedHere, resumingCloses) and a proof pulled after the deadline turned its VOID into a FORFEIT. Written only
      // when asked at this seat's own clock: a look ahead (a caller's `now` past it) decides nothing.
      if (!lookOnly && typeof round.putNoQuorum === 'function' && nowMs <= BigInt(round.now()))
        round.putNoQuorum({ entryId: entryIdBytes, roundId: roundIdBytes, outcome: d.outcome, why });
      return { ...common, state: d.outcome, noQuorum: true, rerun: said, rerunWindowClosedAtMs: Number(win.rerunCloseMs), why };
    }
    return { ...suspended, why: `the re-run window closed: ${d.why}` };
  }

  // THE RE-RUN'S OWN OBJECTION WINDOW (§13A): [end + 1200 s, end + 1800 s), FINAL on the re-run from end + 1805 s.
  const bySeen = [...inside].sort((a, b) => a.seenMs - b.seenMs);
  let agreedAtMs = bySeen.length ? bySeen[bySeen.length - 1].seenMs : null;
  for (let k = 1; k <= bySeen.length; k++) if (agreedOn(bySeen.slice(0, k)).ok) { agreedAtMs = bySeen[k - 1].seenMs; break; }
  const agreedCommon = { ...common, rerun: { ...said, runId: hex(rerun.runId) }, agreedAtMs, closesAtMs: win.ownCloseMs,
    ownWindowOpenMs: win.ownOpenMs, ownWindowCloseMs: win.ownCloseMs, finalAfterMs: win.ownFinalAfterMs,
    runId: hex(rerun.runId), contradictedRunId: seen.runId, ...(settlesOnRerun(contract) ? { rerunResult: rerun.result } : {}) };

  // A SECOND VALID OBJECTION, RECEIVED HERE BEFORE end + 1805 s, VOIDS THE ENTRY AT ONCE (§13A, slice C2b).
  const second = secondObjectionOf({ round, roundIdBytes, entryIdBytes, rerun, committee, receipts: receiptsHeld, win });
  if (second.inTime)
    return { ...agreedCommon, state: VOID, secondObjection: true, objection: second.why,
      why: `a second valid objection, received here at ${utc(second.at)} before ${utc(win.ownFinalAfterMs)}, contradicts the agreed re-run too: `
        + 'two contradicted quorums in one entry - VOID, no third run (13A)' };
  const lateSecond = second.held;
  const fin = finalSigs(rerun.runId, win.ownFinalAfterMs);
  const finSaid = { signed: fin.signed, needed: fin.needed };
  if (fin.ok)
    return { ...agreedCommon, state: FINAL, published: true, finalSigs: finSaid, lateObjection: lateSecond,
      why: `re-run by ${rerun.agreed} of ${committee.length} committee signer nodes, signed FINAL by ${fin.signed} seats after its own window closed at ${utc(win.ownCloseMs)}: the replay outcome is authoritative (13A)` };
  if (nowMs < win.ownFinalAfterMs)
    return { ...agreedCommon, state: PROVISIONALLY_FINAL, finalSigs: finSaid, nextAtMs: win.ownFinalAfterMs,
      why: `re-run by ${rerun.agreed} of ${committee.length} committee signer nodes: its own objection window closes at ${utc(win.ownCloseMs)}; FINAL is signed from ${utc(win.ownFinalAfterMs)} (13A)` };
  const posted = postedFor(rerun.result.transcriptHash);
  if (!posted.ok)
    return { ...agreedCommon, state: SUSPENDED, published: false, posted: posted.posted || 0, finalSigs: finSaid,
      why: `the re-run agreed, and its transcript is not posted: ${posted.why}` };
  return { ...agreedCommon, state: PROVISIONALLY_FINAL, published: true, posted: posted.posted, finalSigs: finSaid, lateObjection: lateSecond,
    signable: { runId: rerun.runId, finalAfterMs: win.ownFinalAfterMs },
    why: `re-run agreed; its own window closed at ${utc(win.ownCloseMs)} with no valid objection in time; ${fin.why}` };
}

/**
 * THE RESULT A FINAL ENTRY'S MONEY READS (§13A "the replay outcome is authoritative", kanban #1049): the agreed re-run's when `standing` is FINAL on one (a round of
 * protocol 22 and later), else this seat's own PlayerResult - decoded, or null when this seat signed none. Measured before: a seat that signed the contradicted run
 * read its own result in the table, the late plan, the forfeit door and the stake secret, so a loser by the re-run kept its stake and a winner's P was released.
 */
export function settledResult(round, roundIdBytes, entryIdBytes, standing) {
  if (standing && standing.state === FINAL && standing.rerunResult) return standing.rerunResult;
  const mine = round.results(roundIdBytes, entryIdBytes).find((r) => hex(r.nodePubkey) === hex(round.pubkey));
  return mine ? decodePlayerResult(splitSignedResult(mine.bytes).body) : null;
}

/** A FINAL re-run's result for this entry, for the readers that tally signed results; null with no re-run on record, without reading the finality. */
export function finalRerunResult(round, roundIdBytes, entryIdBytes) {
  if (typeof round.reruns !== 'function' || !round.reruns(roundIdBytes, entryIdBytes).length) return null;
  try { const s = resultFinality(round, roundIdBytes, entryIdBytes); return s.state === FINAL && s.rerunResult ? s.rerunResult : null; } catch { return null; }
}

/**
 * THIS SEAT'S FINAL SIGNATURE ON A RUN, NOW, or null when it would not sign: only a run `resultFinality` calls
 * `signable` (its window's close + 5 s passed on this seat's clock, the transcript posted, no valid objection received
 * in time) or already FINAL here. Signed fresh, at this seat's clock, every time it is asked - a signature counts only
 * within 5 s of the receiver's clock, so an old one is worth nothing. `sign(digest)` signs with this seat's key.
 */
export function finalSignatureNow(round, roundIdBytes, entryIdBytes, sign, { now = round.now() } = {}) {
  const f = resultFinality(round, roundIdBytes, entryIdBytes, { now });
  let run = null;
  if (f.signable) run = f.signable.runId;
  else if (f.state === FINAL && f.runId) run = typeof f.runId === 'string' ? Uint8Array.from(Buffer.from(f.runId, 'hex')) : f.runId;
  if (!run) return null;
  return signFinalSig({ roundId: roundIdBytes, entryId: entryIdBytes, runId: run, signerPubkey: round.pubkey, signedAtMs: BigInt(now) }, sign);
}

// THE CHAIN AS THIS NODE HOLDS IT, indexed once per view: a block's height by its hash, and its median time past (ms).
const indexOfView = new WeakMap();
export function chainIndex(round, roundIdBytes, contract) {
  if (typeof round.chainView !== 'function') return { ok: false, why: 'this signer node reads no chain' };
  let view = null;
  try { view = round.chainView(roundIdBytes, contract); } catch { view = null; }
  if (!view || view.pending || !Array.isArray(view.blocks) || !view.blocks.length)
    return { ok: false, why: 'this signer node has no chain view for that round yet' };
  let idx = indexOfView.get(view);
  if (!idx || idx.n !== view.blocks.length) {
    const headers = view.blocks.map((b) => b.header);
    const byHash = new Map();
    headers.forEach((h, i) => byHash.set(hex(blockHashOf(h)), view.firstHeight + i));
    const mtps = new Map();
    const mtpAt = (h) => {
      if (!mtps.has(h)) { const m = medianTimePast(headers, view.firstHeight, h); mtps.set(h, m === null ? null : m * 1000); }
      return mtps.get(h);
    };
    idx = { n: view.blocks.length, tip: view.firstHeight + headers.length - 1, firstHeight: view.firstHeight, mtpAt, headers,
      heightOf: (hash) => (hash ? byHash.get(hex(hash)) ?? null : null),
      tipHash: () => blockHashOf(headers[headers.length - 1]) };
    idx.orderOf = (hash) => { const h = idx.heightOf(hash); return h === null ? Infinity : h; };
    indexOfView.set(view, idx);
  }
  return { ok: true, ...idx };
}

/**
 * §13C'S RESULT WINDOW ON THE WALL CLOCK (§13A, WINDOW-10-SPEC, RULED 2026-10-01): "A result reaches
 * PROVISIONALLY_FINAL inside the window ... one that has not by window_close falls to §13C's no-quorum rule." The same
 * window as the objection window - the round's end to + 600 s - and this seat decides once its own clock reads the
 * close + 5 s, as it would sign FINAL. `window`: the evidence this seat holds by then (evidenceWindow), or null.
 */
export function resultWindow(round, roundIdBytes, contract) {
  let win;
  try { win = windowsOf(contract); } catch (e) { return { ok: false, why: e.message }; }
  const nowMs = BigInt(round.now());
  if (nowMs < win.finalAfterMs)
    return { ok: false, closesAtMs: win.closeMs, why: `the result window closes at ${utc(win.closeMs)} (the round's end + ${Number(win.closeMs - win.openMs) / 1000} s); nothing is decided before ${utc(win.finalAfterMs)}` };
  return { ok: true, openMs: win.openMs, closesAtMs: win.closeMs, window: evidenceWindow(round, roundIdBytes, contract, win.finalAfterMs) };
}

/**
 * THE EVIDENCE OF A WINDOW (§13C, WINDOW-10-SPEC): every record of a mark made before `untilMs` - the window's close + 5 s,
 * the instant a seat decides it - this seat's own by when it made it, a peer's by when that peer made it; whatever block
 * it names. A mark recorded later is a late mark, and counts in no decision; and the decision is written once
 * (no_quorum), so nothing that arrives after it changes it. (Round.markCounts reads `end.untilMs`.)
 */
export function evidenceWindow(round, roundIdBytes, contract, untilMs) {
  return { chain: null, end: { untilMs: BigInt(untilMs) } };
}
