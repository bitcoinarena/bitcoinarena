// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5390 (found as WF1489 r41): ONE SEAT MAKES EVERY DRAWN AUDITOR SIGN A RESULTS HASH THE HONEST SEATS REFUSE, BY LEAVING AN ENTRY OUT (way around #4540).
// #4540 binds every /audit-run row to the entry and round it names, but not that the rows are ALL the round's entries. A paying round has its two
// seated players A (wins) and B (loses) and a third entry C that took no seat (lockless: the committee signed it VOID 0, #4563). A malicious first
// seat serves /audit-run and /reveals with A and B only. Its agreed hash (over A, B) and the auditor's own check (over A, B) agree, the #4512 loop
// never runs, the auditor signs hash(A, B), posts it, and marks the round 'audited' for good. The honest seats hold hash(A, B, C) (auditEntries:
// every entry not void at the door) and refuse it: no H2H_AUDIT ever counts, the round goes to the 600 s window and the auditors are not paid.
// Safe behaviour: the auditor signs only the committee's results over every entry of the round (here hash(A, B, C), read from the honest seat).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H2hAuditor, h2hAuditorNet } from '../src/h2h-auditor.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { h2hResultsHash, decodeH2hAudit } from '../../arena-protocol/src/h2h-audit.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED, VOID } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const { schnorr } = await import('@noble/curves/secp256k1.js');
const node = (i) => { const secret = taggedHash('test/r41-h2h2-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/r41-h2h2-round', Uint8Array.of(1));
const CLOSE = 1_000_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/r41-h2h2-key', Uint8Array.of(n)), salt = taggedHash('test/r41-h2h2-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/r41-h2h2-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results, outcome, score };
};
// A plays 1 and wins, B plays 0 and loses, C took no seat (no lock): VOID 0 as every seat signs it
const A = mk(1, 1, DELIVERED, 2), B = mk(2, 0, FAILED, 0), C = mk(3, 2, VOID, 0);
const E = [A, B, C];
const decide = (moves) => { const [x, y] = moves; return x.move > y.move ? { [x.key]: VERDICT.WIN, [y.key]: VERDICT.LOSS } : { [x.key]: VERDICT.LOSS, [y.key]: VERDICT.WIN }; };
const entryIdOf = (_e, bytes) => bytes;
const decodeEntry = (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const row = (e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results });
const revRow = (e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) });
const honestRun = { entries: E.map(row) }, honestRev = { reveals: [A, B].map(revRow) };
const shortRun = { entries: [A, B].map(row) }, shortRev = { reveals: [A, B].map(revRow) };   // the first seat leaves C out
const TRUE_HASH = h2hResultsHash(E.map((e) => ({ entryId: e.entryId, outcome: e.outcome, score: e.score })));

test('r41-h2h-2: a seat that leaves an entry out of /audit-run must not make the drawn auditor sign a hash the honest seats refuse', async () => {
  const fetcher = async (u) => {
    const bad = u.startsWith('http://seat-bad');
    return { ok: true, json: async () => (u.includes('/audit-run') ? (bad ? shortRun : honestRun) : (bad ? shortRev : honestRev)) };
  };
  const game = { decide, config: null, moveCount: 3, players: 2 };
  const netOf = (seats) => h2hAuditorNet({ seatsFor: () => seats, committeeFor: () => committee, contractOf: () => contract, decodeEntry, entryIdOf,
    decideFor: () => game, revealWindowOf: () => 10_000n, fetcher });
  const ctl = await netOf(['http://seat-good']).dataFor(RID);
  assert.equal(toHex(ctl.agreedHash), toHex(TRUE_HASH), 'control: the honest seat gives the committee\'s results over all three entries');

  const net = netOf(['http://seat-bad', 'http://seat-good']);
  const self = node(99);
  const posted = [];
  const auditor = new H2hAuditor({ selfKey: self.pubkey, prove: () => new Uint8Array(81), outputOf: () => new Uint8Array(32),
    sign: () => new Uint8Array(64), due: () => [{ roundId: RID, closeMs: 2_000_000 }],
    eligibleFor: () => ({ eligible: new Map([[toHex(self.pubkey), 1n]]), total: 1n }),
    dataFor: net.dataFor, post: async (bytes) => { posted.push(decodeH2hAudit(bytes)); return 7; }, now: () => 1_100_000 });
  const did = await auditor.pass();
  const signed = posted.map((a) => toHex(a.resultsHash));
  console.log(`  MEASURED r41-h2h-2: pass ${JSON.stringify(did)}; state ${auditor.done.get(toHex(RID))}; signed ${JSON.stringify(signed.map((h) => h.slice(0, 16)))}; true ${toHex(TRUE_HASH).slice(0, 16)}`);
  assert.ok(signed.every((h) => h === toHex(TRUE_HASH)), 'the auditor must never sign a results hash over only part of the round\'s entries');
  assert.equal(signed.length, 1, 'the auditor must audit the round over every entry (the honest seat\'s data)');
});
