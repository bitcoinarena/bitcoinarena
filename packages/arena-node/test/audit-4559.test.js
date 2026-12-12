// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4559 (wf20 d0-longrun-h2h-1): an H2H_AUDIT taken at one seat just before the 60 s close and forwarded after it splits the seats
// window, kept across a restart, and the window the seat applies: 60 s with two distinct auditors over its results, else 600 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { createH2hAuditDesk } from '../src/h2h-audit-desk.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { auditAlpha, vrfSecretFor, auditEligible } from '../../arena-protocol/src/auditor.js';
import { isH2hAuditor, encodeH2hAudit, h2hAuditId } from '../../arena-protocol/src/h2h-audit.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const node = (i) => { const secret = taggedHash('test/h2h-desk-node', Uint8Array.of(i >> 8, i & 255)); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const N = 40, BOND_MIN = 50_000n;
const census = Array.from({ length: N }, (_, i) => ({ pubkey: node(i).pubkey, roles: ['audit'], bondSats: BOND_MIN, operatorId: `op${i}` }));
const { eligible, total } = auditEligible({ entries: census, bondMinSats: BOND_MIN });
const drawnFor = (rid) => Array.from({ length: N }, (_, i) => node(i)).filter((nd) => {
  const pi = vrf.prove(vrfSecretFor(nd.secret, secp256k1.Point), auditAlpha(rid)); return isH2hAuditor({ beta: vrf.proofToHash(pi), weight: eligible.get(toHex(nd.pubkey)), total }); });
let RID = null, DRAWN = [];
for (let i = 0; i < 80 && DRAWN.length < 3; i++) { RID = taggedHash('test/h2h-desk-round', Uint8Array.of(i)); DRAWN = drawnFor(RID); }
const RESULTS = taggedHash('test/h2h-desk-results', Uint8Array.of(1));
const P = 1_000_000;
const posted = (nd, { resultsHash = RESULTS, atMs = BigInt(P + 5000) } = {}) => {
  const pi = vrf.prove(vrfSecretFor(nd.secret, secp256k1.Point), auditAlpha(RID));
  const a = { roundId: RID, resultsHash, nodePubkey: nd.pubkey, atMs, beta: vrf.proofToHash(pi), vrfProof: pi };
  const bytes = encodeH2hAudit(a), sig = schnorr.sign(h2hAuditId(a), nd.secret);
  const body = new Uint8Array(bytes.length + 64); body.set(bytes); body.set(sig, bytes.length); return body; };

// SAFE BEHAVIOUR: every seat of the round ends up holding the same H2H_AUDIT set (the settlement's auditor lines and the 60 s / 600 s window are
// read from it, "the same set on every seat by the forwarding rule"). Either a seat refuses an H2H_AUDIT too close to the close for its forward to
// reach the others (as AUDIT_LEAD_MS does for the ordinary AUDIT), or a seat takes a forward of one that a seat of the round held in time.
test('wf20-d0-longrun-h2h-1: H2H_AUDITs posted to one seat 1 ms before the close leave the round\'s seats holding different sets', async () => {
  const ctx = { ok: true, eligible, total, resultsHash: RESULTS, provisionalAtMs: P };
  const close = P + 60_000;
  const clockA = { now: close - 1 }, clockB = { now: close - 1 };
  const mk = (clock, tag) => { const file = join(mkdtempSync(join(tmpdir(), `h2hsplit-${tag}-`)), 'seat.db'); const s = openStore(file);
    return createH2hAuditDesk({ db: s.db || s, now: () => clock.now, contextFor: async () => ctx, vrf, verify }); };
  const A = mk(clockA, 'a'), B = mk(clockB, 'b');
  // two drawn auditors (an auditor running late, or one timing it on purpose) post only to seat A, 1 ms before the window closes
  const bodies = [posted(DRAWN[0], { atMs: BigInt(close - 1) }), posted(DRAWN[1], { atMs: BigInt(close - 1) })];
  const atA = [];
  for (const b of bodies) atA.push(await A.take(b));
  // seat A forwards each at once (server.js forwardH2hAudit); the forward reaches seat B 50 ms later - after the close on B's clock
  clockB.now = close + 50;
  const atB = [];
  for (const b of bodies) atB.push(await B.take(b, { forwarded: true }));
  clockA.now = clockB.now = P + 61_000;
  const heldA = A.held(RID).map((x) => toHex(x.nodePubkey)).sort(), heldB = B.held(RID).map((x) => toHex(x.nodePubkey)).sort();
  const wA = await A.windowOf(RID), wB = await B.windowOf(RID);
  console.log('  MEASURED wf20-d0-longrun-h2h-1:', JSON.stringify({ atA: atA.map((x) => x.ok && x.kept), atB: atB.map((x) => x.ok ? 'kept' : x.why),
    heldA: heldA.length, heldB: heldB.length, windowA: [wA.window, wA.final], windowB: [wB.window, wB.final] }));
  assert.deepEqual(heldA, heldB, 'the seats hold different H2H_AUDIT sets: their settlement plans name different auditor lines');
  assert.equal(wA.window, wB.window, 'one seat is FINAL at 60 s, the other waits 600 s');
});
