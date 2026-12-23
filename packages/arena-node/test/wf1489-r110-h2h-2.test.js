// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 r110 (find-only): ONE SEAT'S UNSIGNED /reveals ENDS EVERY HEAD-TO-HEAD AUDIT FOR GOOD. h2hAuditorNet.dataFor takes the reveals (move, salt and
// the self-declared receivedMs) from the first seat in the fixed auditSeats order that answers, and H2hAuditor.pass marks the round 'differs' - final,
// never read again - when the check over those reveals does not give the committee's agreed hash. A malicious first seat serves the honest /audit-run
// but a /reveals row with receivedMs past the reveal window (or no row): the check forfeits that player, the hash differs, and every drawn auditor
// (all read the same first seat) drops the round. No H2H_AUDIT is ever posted: the round goes to the 600 s window, the auditors are never paid, and the
// auditors' log calls an honest committee wrong. Safe behaviour: one seat's reveals that do not reproduce the agreed results are not final; the auditor
// reads the round's other seats before it gives up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { H2H_WIN_SCORE } from '../../arena-protocol/src/manifest.js';
import { AUDIT_PROOF_BYTES } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const { schnorr } = await import('@noble/curves/secp256k1.js');
const node = (i) => { const secret = taggedHash('test/r110b-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/r110b-round', Uint8Array.of(1));
const CLOSE = 1_000_000n, WINDOW = 10_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/r110b-key', Uint8Array.of(n)), salt = taggedHash('test/r110b-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/r110b-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results };
};
// player 1 played 1 and won, player 2 played 0 and lost: what five of seven seats signed
const E = [mk(1, 1, DELIVERED, H2H_WIN_SCORE), mk(2, 0, FAILED, 0)];
const decodeEntry = (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const decide = (moves) => Object.fromEntries(moves.map((m) => [m.key, m.move === 1 ? VERDICT.WIN : VERDICT.LOSS]));
const run = { entries: E.map((e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results })) };
const honestRev = { reveals: E.map((e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) })) };
// the malicious seat: the winner's reveal "taken" after the window (an unsigned number it alone states)
const badRev = { reveals: E.map((e, i) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + (i === 0 ? WINDOW + 1n : 500n)) })) };

function auditor(seats, posted) {
  const fetcher = async (u, o) => {
    if (o && o.method === 'POST') { posted.push(u); return { ok: true, status: 201 }; }
    const bad = u.startsWith('http://seat-bad');
    const body = u.includes('/audit-run') ? run : (bad ? badRev : honestRev);
    return { ok: true, status: 200, json: async () => body };
  };
  const net = h2hAuditorNet({ seatsFor: () => seats, committeeFor: () => committee, contractOf: () => contract, decodeEntry,
    decideFor: () => ({ decide, config: null, moveCount: 3, players: 2 }), revealWindowOf: () => WINDOW, fetcher });
  const a = new H2hAuditor({ selfKey: new Uint8Array(32).fill(9), prove: () => new Uint8Array(AUDIT_PROOF_BYTES), outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64), due: () => [{ roundId: RID, closeMs: 2_000_000 }], eligibleFor: () => null, ...net, now: () => 1_500_000 });
  a.drawOf = () => ({ drawn: true, pi: new Uint8Array(AUDIT_PROOF_BYTES), beta: new Uint8Array(32) });   // this node is drawn
  return a;
}

test('r110-2 one seat\'s forged reveal time must not end the head-to-head audit while the other seats hold the honest reveals', async () => {
  const ctlPosts = [];
  const ctl = auditor(['http://seat-good'], ctlPosts);
  const ctlDid = await ctl.pass();
  assert.ok(ctlDid[0] && ctlDid[0].audited === 2 && ctlPosts.length === 1, 'control: from the honest seat the auditor agrees and posts its H2H_AUDIT');
  const posts = [];
  const a = auditor(['http://seat-bad', 'http://seat-good'], posts);
  const did1 = await a.pass(), did2 = await a.pass();
  console.log(`  MEASURED r110-2: pass 1 ${JSON.stringify(did1)}, pass 2 ${JSON.stringify(did2)}; state ${a.done.get(toHex(RID))}; H2H_AUDIT posts ${posts.length}`);
  assert.notEqual(a.done.get(toHex(RID)), 'differs', 'one seat\'s unsigned reveal times must not settle the auditor\'s verdict on the round');
  assert.ok(posts.length >= 1, 'the auditor must post its H2H_AUDIT from the honest seats\' reveals');
});
