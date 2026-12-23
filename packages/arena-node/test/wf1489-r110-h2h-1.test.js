// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 r110 (find-only): ONE SEAT SUPPRESSES EVERY HEAD-TO-HEAD AUDIT. h2hAuditorNet.dataFor reads GET /audit-run + GET /reveals from the round's
// seats in a fixed order (auditSeats: the committee's peers). When the first seat that answers both hands back entries whose results do not reach the
// committee's 5 of 7 (here: no results at all), dataFor returns null instead of trying the next seat - so the auditor retries that same seat every pass
// until the 60 s window closes. Every drawn auditor reads the same first seat, so no H2H_AUDIT is ever posted: every head-to-head round goes to the
// 600 s window and the 10 % auditor pay stays with the seats. Safe behaviour: a seat whose answer does not give agreed results is skipped like one
// that does not answer, and the honest next seat's data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h2hAuditorNet } from '../src/h2h-auditor.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';

const { schnorr } = await import('@noble/curves/secp256k1.js');
const node = (i) => { const secret = taggedHash('test/r110-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = Array.from({ length: 7 }, (_, i) => node(i));
const RID = taggedHash('test/r110-round', Uint8Array.of(1));
const CLOSE = 1_000_000n;
const contract = { gameVerifySlots: 7, entryCloseMs: CLOSE };
const committee = SEATS.map((s) => s.pubkey);
const mk = (n, move, outcome, score) => {
  const entryKey = taggedHash('test/r110-key', Uint8Array.of(n)), salt = taggedHash('test/r110-salt', Uint8Array.of(n));
  const entryId = taggedHash('test/r110-entry', Uint8Array.of(n));
  const commit = headToHeadCommit({ roundId: RID, entryKey, move, salt });
  // five of the seven seats sign the same run for this entry
  const results = SEATS.slice(0, 5).map((s) => { const r = { roundId: RID, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...entryId, 0xff)),
    simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
  return { entryId, entryKey, commit, salt, move, results };
};
const E = [mk(1, 1, DELIVERED, 2), mk(2, 0, FAILED, 0)];
const decodeEntry = (bytes) => { const e = E.find((x) => toHex(x.entryId) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; };
const honestRun = { entries: E.map((e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: e.results })) };
const honestRev = { reveals: E.map((e) => ({ entry: toHex(e.entryId), move: e.move, salt: toHex(e.salt), receivedMs: Number(CLOSE + 500n) })) };
// the malicious first seat: well-formed JSON, the entries named, no results (or 4 of them - anything short of the 5)
const badRun = { entries: E.map((e) => ({ id: toHex(e.entryId), entry: toHex(e.entryId), results: [] })) };

test('r110-1 one seat answering /audit-run without agreed results must not stop the auditor reading the honest next seat', async () => {
  const asked = [];
  const fetcher = async (u) => {
    asked.push(u);
    const bad = u.startsWith('http://seat-bad');
    const body = u.includes('/audit-run') ? (bad ? badRun : honestRun) : honestRev;
    return { ok: true, json: async () => body };
  };
  const net = h2hAuditorNet({ seatsFor: () => ['http://seat-bad', 'http://seat-good'], committeeFor: () => committee, contractOf: () => contract, decodeEntry,
    decideFor: () => ({ decide: () => ({}), config: null, moveCount: 3, players: 2 }), revealWindowOf: () => 10_000n, fetcher });
  // control: with the honest seat first, the auditor gets its data
  const ctl = await h2hAuditorNet({ seatsFor: () => ['http://seat-good'], committeeFor: () => committee, contractOf: () => contract, decodeEntry,
    decideFor: () => ({ decide: () => ({}), config: null, moveCount: 3, players: 2 }), revealWindowOf: () => 10_000n, fetcher }).dataFor(RID);
  assert.ok(ctl && ctl.agreedHash, 'control: the honest seat alone gives the auditor the agreed results');
  asked.length = 0;
  const got = await net.dataFor(RID);
  console.log(`  MEASURED r110-1: seats asked ${JSON.stringify(asked)}; dataFor -> ${got ? 'data' : 'null'}`);
  assert.ok(asked.some((u) => u.startsWith('http://seat-good')), 'the auditor must go on to the next seat when the first one gives no agreed results');
  assert.ok(got && got.agreedHash, 'the honest second seat\'s data must be used');
});
