// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4623 (wf20 d0-game-halt 1): POST /audit replays every entry of the round at the AUDIT's VRF tick (ctx.tickHashAt -> verifier.stateHashAt, a
// worker-pool replay per entry) BEFORE the AUDIT's signature, the node's eligibility and its VRF draw are checked. Anybody can make a valid
// VRF proof under a fresh key of its own, and each fresh key names another tick t, so each unsigned, never-drawn AUDIT costs the seat a full
// replay of every run of the round (a hostile game's core makes each replay as slow as its sandbox allows). Safe: an AUDIT from a node
// that is not eligible, not drawn or whose signature does not verify is refused without any replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createAuditDesk } from '../src/audit-seat.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { auditAlpha, auditId, encodeAudit, auditResultsHash, vrfSecretFor, AUDIT_TICK_VERSION } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const roundId = taggedHash('test/round', Uint8Array.of(20));
const E1 = new Uint8Array(32).fill(1), RUN = new Uint8Array(32).fill(3);
const resultsHash = auditResultsHash([{ entryId: E1, resultDigest: RUN }]);
const honest = schnorr.getPublicKey(taggedHash('test/honest-auditor', new Uint8Array(1)));

test('kanban #4623: an AUDIT from a stranger key (not eligible, bad signature) is refused before the seat replays any run', async () => {
  const replays = [];
  const desk = createAuditDesk({ db: new DatabaseSync(':memory:'), now: () => 1_900_000, vrf, verify,
    contextFor: async () => ({ ok: true, eligible: new Map([[toHex(honest), 1n]]), total: 1n, closeMs: 2_000_000, resultsHash,
      protocolVersion: AUDIT_TICK_VERSION, runTicks: 9000, tickHashAt: async (t) => { replays.push(t); await new Promise((r) => setTimeout(r, 5)); return new Uint8Array(32); } }) });
  const answers = [];
  for (let i = 0; i < 20; i++) {
    const secret = taggedHash('test/stranger', Uint8Array.of(i)), node = schnorr.getPublicKey(secret);
    const pi = vrf.prove(vrfSecretFor(secret, secp256k1.Point), auditAlpha(roundId));   // a stranger's own, valid VRF proof
    const a = { roundId, resultsHash, nodePubkey: node, atMs: 1_900_000n, vrfProof: pi, tickHash: new Uint8Array(32).fill(9) };
    void auditId;
    const body = new Uint8Array([...encodeAudit(a), ...new Uint8Array(64).fill(0x42)]);   // not even signed
    const got = await desk.take(body);
    answers.push(got.ok);
  }
  console.log(`  MEASURED kanban #4623: 20 unsigned AUDITs from 20 ineligible fresh keys -> ${replays.length} replay sets of every entry, at ${new Set(replays).size} distinct ticks; any taken: ${answers.some(Boolean)}`);
  assert.equal(answers.some(Boolean), false);
  assert.equal(replays.length, 0, 'the seat replayed the round\'s runs for AUDITs that are unsigned and from nodes that may not audit');
});
