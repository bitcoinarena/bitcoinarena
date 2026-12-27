// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S DESK FOR HEAD-TO-HEAD AUDITS (spec §13A.1, RULED 2026-11-10 kanban #1400, build #1412): POST /h2h-audit takes an auditor's signed H2H_AUDIT
// of a head-to-head round when it stands (h2h-audit.js h2hAuditStands: signed, its VRF proof good and its beta that proof's, the node eligible and
// drawn - five expected - over the results this seat holds) and arrived before the round's 60 s window closed. One per node and round, kept in the
// store, so the window this seat applies (60 s with two, else 600 s) reads the same set after a restart.
//
// `contextFor(roundId)`: { ok, eligible, total, resultsHash, provisionalAtMs } or { ok: false, why } - the seat's own view: who may audit the round,
// the hash over its own agreed per-entry outcomes, and when its PROVISIONALLY_FINAL stood.
import { decodeH2hAudit, h2hAuditStands, h2hFinality, h2hResultsHash, h2hAuditId } from '../../arena-protocol/src/h2h-audit.js';
import { OBJECTION_WINDOW_H2H_MS } from '../../arena-protocol/src/constants.js';
import { AUDIT_TOLERANCE_MS } from '../../arena-protocol/src/auditor.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { verifiedFinal, runId as runIdOf } from './verdict.js';

/** What a seat signs when it hands an H2H_AUDIT (its bytes and the auditor's signature) on to the round's other seats. */
export const H2H_FORWARD_TAG = 'ARENA/v1/H2hAuditForward';
/**
 * THE LEAD BEFORE THE CLOSE (kanban #4559): a seat takes an H2H_AUDIT posted to it directly only while more than H2H_AUDIT_LEAD_MS of the 60 s window
 * remain, and only one signed within AUDIT_TOLERANCE_MS of its own clock and no later than the close less the lead, so its forward (one fetch, cut at
 * 8 s) reaches the round's other seats before their close too. Before this an H2H_AUDIT posted to some seats 1 ms before the close was kept there and
 * refused as late everywhere else: the seats held different auditor sets, built different settlement plans (one line per auditor) and the round
 * stalled, one seat FINAL at 60 s and the other on 600 s. A forward is still taken up to the close. The honest H2hAuditor stops posting at the lead.
 */
export const H2H_AUDIT_LEAD_MS = 10_000;
/** The lead for a short window of `windowMs` (60 s: 10 s; regtest's 5 s: 833 ms) - what the H2hAuditor keeps before the close it reads. */
export const h2hAuditLeadMs = (windowMs) => Math.min(H2H_AUDIT_LEAD_MS, Math.floor(Number(windowMs) / 6));
export const h2hForwardDigest = (body) => taggedHash(H2H_FORWARD_TAG, h2hAuditId(decodeH2hAudit(body.subarray(0, body.length - 64))));

/**
 * THE RESULTS AN H2H_AUDIT VOUCHES FOR, as a seat holds them: for every entry the outcome and score of the run its committee agreed (verifiedFinal over
 * the signed results, the 5 of 7). `entries` [{ entryId (bytes), results: [signed bytes] }]. Answers { ok, results, resultsHash } or { ok: false, why }
 * while an entry has no agreed run - an H2H_AUDIT is over every entry of the round.
 */
export function h2hAgreedResultsOf({ contract, committee, entries }) {
  if (!entries || !entries.length) return { ok: false, why: 'the round has no entry to audit' };
  const results = [];
  for (const e of entries) {
    const seen = verifiedFinal(e.results, { contract, signerNodes: committee });
    if (!seen.ok || !seen.final) return { ok: false, why: `entry ${toHex(e.entryId).slice(0, 16)} has no agreed result yet: ${seen.why}` };
    let r = null;
    for (const b of e.results) { try { const x = decodePlayerResult(splitSignedResult(b).body); if (toHex(runIdOf(x)) === seen.runId) { r = x; break; } } catch { /* not this one */ } }
    if (!r) return { ok: false, why: `entry ${toHex(e.entryId).slice(0, 16)}: no held result of its agreed run` };
    results.push({ entryId: e.entryId, outcome: r.outcome, score: Number(r.score), transcriptHash: r.transcriptHash });
  }
  return { ok: true, results, resultsHash: h2hResultsHash(results) };
}

export function createH2hAuditDesk({ db, now = () => Date.now(), contextFor, vrf, verify }) {
  db.exec(`CREATE TABLE IF NOT EXISTS h2h_audits (
    round_id BLOB NOT NULL, node BLOB NOT NULL, bytes BLOB NOT NULL, signature BLOB NOT NULL, results_hash BLOB NOT NULL, at_ms INTEGER NOT NULL,
    arrived_ms INTEGER NOT NULL, forwarded INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (round_id, node))`);
  const insert = db.prepare('INSERT OR IGNORE INTO h2h_audits (round_id, node, bytes, signature, results_hash, at_ms, arrived_ms, forwarded) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const rows = db.prepare('SELECT node, bytes, signature, results_hash, at_ms, arrived_ms, forwarded FROM h2h_audits WHERE round_id = ? ORDER BY node');

  /** An H2H_AUDIT as posted: its bytes and the node's 64-byte signature after them. Answers { ok, kept, round, node } or { ok: false, status, why }. */
  async function take(body, { forwarded = false } = {}) {
    const arrived = now();
    if (!(body instanceof Uint8Array) || body.length <= 64) return { ok: false, status: 400, why: 'an H2H_AUDIT is posted as its bytes and its 64-byte signature' };
    const bytes = body.subarray(0, body.length - 64), signature = body.subarray(body.length - 64);
    let a;
    try { a = decodeH2hAudit(bytes); } catch (e) { return { ok: false, status: 400, why: `that is not an H2H_AUDIT: ${e.message}` }; }
    const ctx = await contextFor(a.roundId);
    if (!ctx || !ctx.ok) return { ok: false, status: 409, why: (ctx && ctx.why) || 'this seat holds nothing to check that H2H_AUDIT against' };
    const closeMs = BigInt(ctx.provisionalAtMs) + OBJECTION_WINDOW_H2H_MS;
    if (BigInt(arrived) > closeMs) return { ok: false, status: 409, why: 'the round\'s 60 s window has closed: an H2H_AUDIT counts only before it (the round finishes on the 600 s window)' };
    // kanban #4559: signed no later than the close less the lead (the same answer at every seat: it reads the bytes), and a direct post taken only
    // before that lead and signed within the tolerance of this seat's clock - a forward from a seat of the round counts up to the close
    const leadMs = BigInt(H2H_AUDIT_LEAD_MS);
    if (a.atMs > closeMs - leadMs) return { ok: false, status: 409, why: `an H2H_AUDIT is signed at least ${H2H_AUDIT_LEAD_MS / 1000} s before the 60 s window closes, so its forward reaches every seat in time` };
    if (!forwarded) {
      if (BigInt(arrived) > closeMs - leadMs) return { ok: false, status: 409, why: `an H2H_AUDIT is posted at least ${H2H_AUDIT_LEAD_MS / 1000} s before the 60 s window closes, so its forward reaches every seat in time` };
      const d = a.atMs - BigInt(arrived);
      if ((d < 0n ? -d : d) > BigInt(AUDIT_TOLERANCE_MS)) return { ok: false, status: 409, why: `an H2H_AUDIT's signed time is within ${AUDIT_TOLERANCE_MS / 1000} s of the seat's clock` };
    }
    const st = h2hAuditStands(a, { signature, vrf, verify, eligible: ctx.eligible, total: ctx.total, resultsHash: ctx.resultsHash, windowCloseMs: closeMs });
    if (!st.ok) return { ok: false, status: 409, why: st.why };
    const r = insert.run(a.roundId, a.nodePubkey, bytes, signature, a.resultsHash, Number(a.atMs), arrived, forwarded ? 1 : 0);
    return { ok: true, kept: r.changes > 0, round: toHex(a.roundId), node: toHex(a.nodePubkey), body };
  }

  /** The H2H_AUDITs held for a round, as h2hFinality reads them. */
  const held = (roundId) => rows.all(roundId).map((r) => ({ nodePubkey: new Uint8Array(r.node), resultsHash: new Uint8Array(r.results_hash), heldAtMs: BigInt(r.arrived_ms) }));
  /** What GET /h2h-audits answers. */
  const list = (roundId) => rows.all(roundId).map((r) => ({ node: toHex(new Uint8Array(r.node)), atMs: Number(r.at_ms), arrivedMs: Number(r.arrived_ms), forwarded: !!r.forwarded,
    audit: toHex(new Uint8Array(r.bytes)) + toHex(new Uint8Array(r.signature)) }));
  /**
   * THE WINDOW THIS SEAT APPLIES to a head-to-head round with the short window: 60 s when two distinct drawn auditors' H2H_AUDITs over its results
   * hash arrived in time, else 600 s (never VOID for want of auditors). `committeeFinal`: whether the committee's 5 of 7 stands.
   */
  async function windowOf(roundId, { committeeFinal = true } = {}) {
    const ctx = await contextFor(roundId);
    if (!ctx || !ctx.ok) return { ok: false, why: (ctx && ctx.why) || 'no context for that round' };
    const f = h2hFinality({ provisionalAtMs: ctx.provisionalAtMs, committeeFinal, audits: held(roundId), resultsHash: ctx.resultsHash, nowMs: now() });
    return { ok: true, ...f };
  }
  return { take, held, list, windowOf };
}
