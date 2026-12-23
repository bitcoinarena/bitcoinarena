// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4563 (WF20 d0-collusion-h2h-1): ONE LOCKLESS (UNSEATED) ENTRY ENDS EVERY HEAD-TO-HEAD AUDIT OF ITS ROUND. Every seat plays only the seated
// entries of a paid head-to-head round (verify.js #headToHeadClose: `seated`, the certified lock set's lowest ids from 33) and signs VOID 0 for any
// other entry (`results[hex] || VOID`). GET /audit-run serves every entry not void at the door (auditEntries), the unseated one with its agreed VOID
// results too, so h2hAgreedResultsOf agrees over all three. But the auditor's own check (h2h-audit.js h2hCheck -> headToHeadResults) knows nothing of
// seating: the unseated entry has no reveal (POST /reveal refuses it) and is judged FORFEIT, so the auditor's results hash never equals the committee's
// and the round is marked 'differs' at every drawn auditor, at every seat in turn. No H2H_AUDIT is ever posted: one free lockless entry by a stranger
// (or an honest player's failed lock) puts every paid short-window head-to-head round on the 600 s window, the auditors are never paid, and every
// auditor logs the honest committee as wrong. Safe behaviour: an honest committee's results over seated + unseated entries are agreed by the auditor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { H2H_WIN_SCORE } from '../../arena-protocol/src/manifest.js';
import { AUDIT_PROOF_BYTES } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED, VOID } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const { schnorr } = await import('@noble/curves/secp256k1.js');
const node = (i) => { const secret = taggedHash('test/wf20d0-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/wf20d0-round', Uint8Array.of(1));
const CLOSE = 1_000_000n, WINDOW = 10_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/wf20d0-key', Uint8Array.of(n)), salt = taggedHash('test/wf20d0-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/wf20d0-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results };
};
const decodeEntryOf = (E) => (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const decide = (moves) => Object.fromEntries(moves.map((m) => [m.key, m.move === 1 ? VERDICT.WIN : VERDICT.LOSS]));

function auditor(E, revealed, posted) {
  const run = { entries: E.map((e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results })) };
  // what an honest seat's GET /reveals serves: the seated players' reveals (the unseated entry's POST /reveal was refused: it takes no seat)
  const rev = { reveals: revealed.map((e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) })) };
  const fetcher = async (u, o) => {
    if (o && o.method === 'POST') { posted.push(u); return { ok: true, status: 201 }; }
    return { ok: true, status: 200, json: async () => (u.includes('/audit-run') ? run : rev) };
  };
  const net = h2hAuditorNet({ seatsFor: () => SEATS.map((_, i) => `http://seat-${i}`), committeeFor: () => committee, contractOf: () => contract,
    decodeEntry: decodeEntryOf(E), decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => WINDOW, fetcher });
  const a = new H2hAuditor({ selfKey: new Uint8Array(32).fill(9), prove: () => new Uint8Array(AUDIT_PROOF_BYTES), outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64), due: () => [{ roundId: RID, closeMs: 2_000_000 }], eligibleFor: () => null, ...net, now: () => 1_500_000 });
  a.drawOf = () => ({ drawn: true, pi: new Uint8Array(AUDIT_PROOF_BYTES), beta: new Uint8Array(32) });   // this node is drawn
  return a;
}

test('wf20-d0-1 an honest committee\'s results of a paid h2h round holding one unseated (lockless) entry must be agreed by the drawn auditor', async () => {
  const W = mk(1, 1, DELIVERED, H2H_WIN_SCORE), L = mk(2, 0, FAILED, 0);
  // control: the two seated players only - the auditor agrees and posts to every seat
  const ctlPosts = [];
  const ctl = auditor([W, L], [W, L], ctlPosts);
  const ctlDid = await ctl.pass();
  assert.ok(ctlDid[0] && ctlDid[0].audited === 2 && ctlPosts.length === 7, `control: the auditor agrees and posts (${JSON.stringify(ctlDid)})`);
  // the same round plus a stranger's lockless entry: no seat played it, every seat signed it VOID 0 (verify.js #headToHeadClose)
  const S = mk(3, 2, VOID, 0);
  const posts = [];
  const a = auditor([W, L, S], [W, L], posts);
  const did = await a.pass();
  console.log(`  MEASURED wf20-d0-1: with one unseated VOID entry -> ${JSON.stringify(did)}; state ${a.done.get(toHex(RID))}; H2H_AUDIT posts ${posts.length} (control ${ctlPosts.length})`);
  assert.notEqual(a.done.get(toHex(RID)), 'differs', 'an honest committee\'s VOID for an unseated entry must not make the auditor call the round wrong');
  assert.ok(posts.length >= 1, 'the auditor must post its H2H_AUDIT for the honest round');
});

test('kanban #4563: a committee that signs a seated forfeiter VOID (its opponent still the winner) is still found to differ', async () => {
  const W = mk(1, 1, DELIVERED, H2H_WIN_SCORE), L = mk(2, 0, VOID, 0);   // L seated, no reveal: FORFEIT at an honest seat, VOID here
  const posts = [];
  const a = auditor([W, L], [W], posts);
  await a.pass();
  assert.equal(a.done.get(toHex(RID)), 'differs');
  assert.equal(posts.length, 0);
});
