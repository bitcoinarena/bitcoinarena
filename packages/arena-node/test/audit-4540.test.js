// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4540 (WF20 d0-seat-h2h-1): ONE SEAT MAKES EVERY DRAWN AUDITOR SIGN A RESULTS HASH THE HONEST SEATS REFUSE (gap in #4512/#4513).
// h2hAuditorNet.dataFor reads GET /audit-run + GET /reveals from the first seat that answers and takes its `agreedHash` from that seat's entries
// (h2hAgreedResultsOf) without checking that an entry's bytes are the entry its id names, nor that a signed result is of that round and that entry
// (result.roundId / result.playerPubkey). A malicious first seat swaps two entries under each other's ids - entry bytes, reveal and the committee's
// signed results together - so its own data is self-consistent: the check gives the same (swapped) hash it "agreed". The #4512 next-seat loop runs
// only when the two differ, so the auditor signs the swapped hash, posts it, and marks the round 'audited' for good. Honest seats hold the true hash
// and refuse it: no head-to-head round ever reaches the 60 s window while that seat is first in the list.
// Safe behaviour: the auditor signs only the results the committee actually signed for each entry of THIS round (the true hash), using the
// honest next seat when the first seat's results are not bound to the entries it names.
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
const node = (i) => { const secret = taggedHash('test/wf20-d0-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/wf20-d0-round', Uint8Array.of(1));
const CLOSE = 1_000_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/wf20-d0-key', Uint8Array.of(n)), salt = taggedHash('test/wf20-d0-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/wf20-d0-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results, outcome, score };
};
// A plays 1 and wins, B plays 0 and loses; the committee signed exactly that
const A = mk(1, 1, DELIVERED, 2), B = mk(2, 0, FAILED, 0);
const E = [A, B];
const decide = (moves) => { const [x, y] = moves; return x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN }; };
// entry bytes in this fixture are the entry id (decodeEntry maps them back), as in r110; so the id of an entry's bytes is those bytes (server.js
// wires contracts.js entryId over the decoded entry)
const entryIdOf = (_e, bytes) => bytes;
const decodeEntry = (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const honestRun = { entries: E.map((e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results })) };
const honestRev = { reveals: E.map((e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) })) };
// the malicious first seat: A's id carries B's entry, B's reveal and B's signed results, and the other way round
const swapRun = { entries: [{ id: toHex(A.entryId), entry: toHex(B.entryId), results: B.results }, { id: toHex(B.entryId), entry: toHex(A.entryId), results: A.results }] };
const swapRev = { reveals: [{ entry: toHex(A.entryId), move: B.move, salt: toHex(B.salt), receivedMs: Number(CLOSE + 500n) },
  { entry: toHex(B.entryId), move: A.move, salt: toHex(A.salt), receivedMs: Number(CLOSE + 500n) }] };
const TRUE_HASH = h2hResultsHash(E.map((e) => ({ entryId: e.entryId, outcome: e.outcome, score: e.score })));

test('kanban #4540 a seat swapping two entries under each other\'s ids must not make the drawn auditor sign a hash the honest seats refuse', async () => {
  const fetcher = async (u) => {
    const bad = u.startsWith('http://seat-bad');
    const body = u.includes('/audit-run') ? (bad ? swapRun : honestRun) : (bad ? swapRev : honestRev);
    return { ok: true, json: async () => body };
  };
  const game = { decide, config: null, moveCount: 3, players: 2 };
  const netOf = (seats) => h2hAuditorNet({ seatsFor: () => seats, committeeFor: () => committee, contractOf: () => contract, decodeEntry, entryIdOf,
    decideFor: () => game, revealWindowOf: () => 10_000n, fetcher });
  // control: the honest seat alone gives the true hash
  const ctl = await netOf(['http://seat-good']).dataFor(RID);
  assert.equal(toHex(ctl.agreedHash), toHex(TRUE_HASH), 'control: the honest seat gives the committee\'s true results');

  const net = netOf(['http://seat-bad', 'http://seat-good']);
  const self = node(99);
  const posted = [];
  const auditor = new H2hAuditor({ selfKey: self.pubkey, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64), due: () => [{ roundId: RID, closeMs: 2_000_000 }],
    eligibleFor: () => ({ eligible: new Map([[toHex(self.pubkey), 1n]]), total: 1n }),
    dataFor: net.dataFor, post: async (bytes) => { posted.push(decodeH2hAudit(bytes)); return 1; }, now: () => 1_100_000 });
  const did = await auditor.pass();
  const signed = posted.map((a) => toHex(a.resultsHash));
  console.log(`  MEASURED d0-1: pass -> ${JSON.stringify(did)}; auditor's state ${auditor.done.get(toHex(RID))}; signed ${JSON.stringify(signed.map((h) => h.slice(0, 16)))}; true ${toHex(TRUE_HASH).slice(0, 16)}`);
  assert.ok(signed.every((h) => h === toHex(TRUE_HASH)), 'the auditor must never sign results other than what the committee signed for each entry');
  assert.ok(signed.length === 1, 'the auditor must audit the round with the honest seat\'s data');
});
