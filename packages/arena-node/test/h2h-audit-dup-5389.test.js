// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 r41 (find-only): ONE SEAT ENDS EVERY HEAD-TO-HEAD AUDIT FOR GOOD WITH A DUPLICATED /audit-run ROW (way around #4512/#4513/#4540).
// h2hAuditorNet.dataFor takes the first seat in the fixed auditSeats order whose /audit-run gives agreed results. A malicious first seat serves the
// honest rows plus one entry row twice (same bytes, same id, same committee results - all bound, #4540). h2hAgreedResultsOf accepts it; then
// h2hCheckAsync throws DecideFailed('two entries share an id') and H2hAuditor.pass marks the round 'no answer' - final, the next seat is never
// asked. Every drawn auditor reads the same first seat: no H2H_AUDIT, every head-to-head round on the 600 s window, the auditors' pay lost.
// Safe behaviour: a seat's malformed answer is skipped like no answer; the honest next seat's data is audited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { h2hResultsHash, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const { schnorr } = await import('@noble/curves/secp256k1.js');
const node = (i) => { const secret = taggedHash('test/r41-h2h-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/r41-h2h-round', Uint8Array.of(1));
const CLOSE = 1_000_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/r41-h2h-key', Uint8Array.of(n)), salt = taggedHash('test/r41-h2h-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/r41-h2h-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results, outcome, score };
};
const A = mk(1, 1, DELIVERED, 2), B = mk(2, 0, FAILED, 0);
const E = [A, B];
const decide = (moves) => { const [x, y] = moves; return x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN }; };
const entryIdOf = (_e, bytes) => bytes;
const decodeEntry = (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const row = (e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results });
const honestRun = { entries: E.map(row) };
// the first seat's one change: A's row once more, or in place of B's (as many rows as the round has entries)
const DUPS = { 'once more': [row(A), row(B), row(A)], 'in place of the other entry\'s': [row(A), row(A)] };
const rev = { reveals: E.map((e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) })) };
const TRUE_HASH = h2hResultsHash(E.map((e) => ({ entryId: e.entryId, outcome: e.outcome, score: e.score })));

for (const [how, rows] of Object.entries(DUPS)) test(`r41-h2h-1: one seat\'s row ${how} must not end the audit of the round for every drawn auditor`, async () => {
  const dupRun = { entries: rows };
  const fetcher = async (u) => {
    const bad = u.startsWith('http://seat-bad');
    return { ok: true, json: async () => (u.includes('/audit-run') ? (bad ? dupRun : honestRun) : rev) };
  };
  const game = { decide, config: null, moveCount: 3, players: 2 };
  const netOf = (seats) => h2hAuditorNet({ seatsFor: () => seats, committeeFor: () => committee, contractOf: () => contract, decodeEntry, entryIdOf,
    decideFor: () => game, revealWindowOf: () => 10_000n, fetcher });
  const ctl = await netOf(['http://seat-good']).dataFor(RID);
  assert.equal(toHex(ctl.agreedHash), toHex(TRUE_HASH), 'control: the honest seat gives the committee\'s results');

  const net = netOf(['http://seat-bad', 'http://seat-good']);
  const self = node(99);
  const posted = [];
  const auditor = new H2hAuditor({ selfKey: self.pubkey, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64), due: () => [{ roundId: RID, closeMs: 2_000_000 }],
    eligibleFor: () => ({ eligible: new Map([[toHex(self.pubkey), 1n]]), total: 1n }),
    dataFor: net.dataFor, post: async (bytes) => { posted.push(decodeH2hAudit(bytes)); return 7; }, now: () => 1_100_000 });
  const did1 = await auditor.pass();
  const did2 = await auditor.pass();
  console.log(`  MEASURED r41-h2h-1: pass1 ${JSON.stringify(did1)} pass2 ${JSON.stringify(did2)}; state ${auditor.done.get(toHex(RID))}; posted ${posted.length}`);
  assert.equal(posted.length, 1, 'the drawn auditor must audit the round with the honest next seat\'s data');
  assert.equal(toHex(posted[0].resultsHash), toHex(TRUE_HASH));
});
