// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4693 (wf20 d0-pat-halt-2, P5 no limits): a seat's relay sweep (audit-seat.js fromRelays, kanban #1331 (2)) reads GET /audits?full=1 at each of a round's
// publication relays and runs take() on EVERY row the relay lists - no cap on the list, and take() asks contextFor (the round's agreedRunsOf: every
// entry's signed results verified again) before any cheap check. One hostile relay seat lists tens of thousands of junk AUDITs (one honest AUDIT's
// bytes with its atMs varied, the signature broken) and holds each seat of the round in that many context builds and signature checks.
// SAFE: a relay's answer is cut to a bound (at most one AUDIT per eligible node, or a fixed small number) before anything is checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createAuditDesk } from '../src/audit-seat.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { vrfSecretFor, auditAlpha, auditResultsHash, encodeAudit, decodeAudit, auditId } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const secret = taggedHash('test/wf20-2', new Uint8Array(1)), node = schnorr.getPublicKey(secret);
const roundId = taggedHash('test/round', Uint8Array.of(9));
const resultsHash = auditResultsHash([{ entryId: new Uint8Array(32).fill(1), resultDigest: new Uint8Array(32).fill(2) }]);
const CLOSE = 2_000_000;
const vrfProof = vrf.prove(vrfSecretFor(secret, secp256k1.Point), auditAlpha(roundId));

test('#4693 one relay\'s padded GET /audits answer does not make the seat check every listed AUDIT', async () => {
  let contexts = 0;
  const ctx = { ok: true, eligible: new Map([[toHex(node), 1n]]), total: 1n, closeMs: CLOSE, resultsHash };
  const desk = createAuditDesk({ db: new DatabaseSync(':memory:'), now: () => CLOSE + 60_000, contextFor: async () => { contexts += 1; return ctx; }, vrf, verify });
  const N = 20_000;
  const rows = Array.from({ length: N }, (_, i) => {
    const atMs = CLOSE - 60_000 - i;
    const bytes = encodeAudit({ roundId, resultsHash, nodePubkey: node, atMs: BigInt(atMs), vrfProof });
    return { node: toHex(node), atMs, arrivedMs: atMs, forwarded: false, contradicted: null, audit: toHex(bytes) + '00'.repeat(64) };
  });
  const fetcher = async () => ({ ok: true, json: async () => ({ round: toHex(roundId), audits: rows }) });
  const t0 = Date.now();
  const got = await desk.fromRelays(roundId, ['https://hostile-relay.example'], { fetcher });
  const ms = Date.now() - t0;
  console.log('  MEASURED:', JSON.stringify({ listed: N, contextBuilds: contexts, taken: got.taken, ms }));
  assert.equal(got.taken, 0);
  assert.ok(contexts <= 256, `one relay's list of ${N} junk AUDITs cost ${contexts} context builds (each re-verifying the round's results) and ${ms} ms of signature checks`);
});

test('#4693 the junk rows of one node do not keep that node\'s good AUDIT on another relay out; a foreign or ineligible row costs nothing', async () => {
  let contexts = 0, verifies = 0;
  const ctx = { ok: true, eligible: new Map([[toHex(node), 1n]]), total: 1n, closeMs: CLOSE, resultsHash };
  const desk = createAuditDesk({ db: new DatabaseSync(':memory:'), now: () => CLOSE + 60_000, contextFor: async () => { contexts += 1; return ctx; }, vrf, verify: (...a) => { verifies += 1; return verify(...a); } });
  const atMs = CLOSE - 120_000;
  const bytes = encodeAudit({ roundId, resultsHash, nodePubkey: node, atMs: BigInt(atMs), vrfProof });
  const good = toHex(bytes) + toHex(schnorr.sign(auditId(decodeAudit(bytes)), secret));
  const other = schnorr.getPublicKey(taggedHash('test/wf20-2', Uint8Array.of(2)));
  const junk = Array.from({ length: 5000 }, () => ({ node: toHex(node), atMs, arrivedMs: atMs, forwarded: false, audit: toHex(bytes) + '00'.repeat(64) }))
    .concat(Array.from({ length: 5000 }, () => ({ node: toHex(other), atMs, arrivedMs: atMs, forwarded: false,
      audit: toHex(encodeAudit({ roundId, resultsHash, nodePubkey: other, atMs: BigInt(atMs), vrfProof })) + '00'.repeat(64) })))
    .concat(Array.from({ length: 5000 }, () => ({ node: toHex(node), atMs, arrivedMs: atMs, forwarded: false,
      audit: toHex(encodeAudit({ roundId: new Uint8Array(32).fill(7), resultsHash, nodePubkey: node, atMs: BigInt(atMs), vrfProof })) + '00'.repeat(64) })));
  // two honest relays hold the good AUDIT: since kanban #4879 an AUDIT counts from the relays when a majority of them hold it in time
  const held1 = [{ node: toHex(node), atMs, arrivedMs: atMs, forwarded: false, audit: good }];
  const answers = { 'https://hostile.example': junk, 'https://honest.example': held1, 'https://honest2.example': held1 };
  const fetcher = async (url) => ({ ok: true, json: async () => ({ audits: answers[url.slice(0, url.indexOf('/audits'))] }) });
  const got = await desk.fromRelays(roundId, ['https://hostile.example', 'https://honest.example', 'https://honest2.example'], { fetcher });
  console.log('  MEASURED:', JSON.stringify({ got, contexts, verifies, held: desk.held(roundId).length }));
  assert.ok(contexts <= 2, `${contexts} context builds`);
  assert.ok(verifies <= 4, `${verifies} signature checks`);
  assert.deepEqual(desk.held(roundId), [toHex(node)], 'the good AUDIT on the honest relay was kept out');
});
