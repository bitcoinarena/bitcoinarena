// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4879 (wf20 f0-seat-halt-1)
// wf20 f0-seat-halt-1: ONE publication relay (a seat) backdates an AUDIT's relay arrival time. The auditor signs its AUDIT only after the
// round's window closed (atMs backdated to before the close), the hostile relay lists it as held directly at arrivedMs = atMs, and every
// honest seat that sweeps the round's relays after the close takes it as an AUDIT that counted in time - on that one relay's word, while the
// round's other relays never held it. Safe: an AUDIT this seat first sees after the close does not count on one relay's unsigned arrivedMs
// alone when the round's other relays answered and none held it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createAuditDesk } from '../src/audit-seat.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { vrfSecretFor, auditAlpha, auditResultsHash, encodeAudit, auditId } from '../../arena-protocol/src/auditor.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';

const { secp256k1, schnorr } = await import('@noble/curves/secp256k1.js');
const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI });
const verify = (sig, msg, pk) => { try { return schnorr.verify(sig, msg, pk); } catch { return false; } };
const secret = taggedHash('test/wf20-audit', new Uint8Array(1)), node = schnorr.getPublicKey(secret);
const roundId = taggedHash('test/round', Uint8Array.of(9));
const resultsHash = auditResultsHash([{ entryId: new Uint8Array(32).fill(1), resultDigest: new Uint8Array(32).fill(2) }]);
const CLOSE = 2_000_000;
const ctx = { ok: true, eligible: new Map([[toHex(node), 1n]]), total: 1n, closeMs: CLOSE, resultsHash };
const auditAt = (atMs) => {
  const a = { roundId, resultsHash, nodePubkey: node, atMs: BigInt(atMs), vrfProof: vrf.prove(vrfSecretFor(secret, secp256k1.Point), auditAlpha(roundId)) };
  const sig = schnorr.sign(auditId(a), secret), bytes = encodeAudit(a);
  const out = new Uint8Array(bytes.length + 64); out.set(bytes); out.set(sig, bytes.length); return out;
};

test('one hostile relay seat backdates a post-close AUDIT: the other relays never held it, yet it counts', async () => {
  const now = CLOSE + 600_000;                       // the auditor signs ten minutes after the close, seeing the round settled
  const backdated = 1_900_000;                       // its signed time, put before the close
  const desk = createAuditDesk({ db: new DatabaseSync(':memory:'), now: () => now, contextFor: async () => ctx, vrf, verify });
  // the AUDIT was never posted to any seat before the close: an honest seat refuses it directly
  const direct = await desk.take(auditAt(backdated));
  assert.equal(direct.ok, false);
  const fetcher = async (url) => {
    if (url.startsWith('https://evil')) return new Response(JSON.stringify({ audits: [{ node: toHex(node), atMs: backdated, arrivedMs: backdated, forwarded: false, audit: toHex(auditAt(backdated)) }] }), { status: 200 });
    return new Response(JSON.stringify({ audits: [] }), { status: 200 });   // the honest relays held nothing
  };
  const got = await desk.fromRelays(roundId, ['https://evil.example', 'https://honest1.example', 'https://honest2.example'], { fetcher });
  console.log('  MEASURED:', JSON.stringify({ direct: direct.why, sweep: got, held: desk.held(roundId) }));
  assert.deepEqual(desk.held(roundId), [], 'an AUDIT signed after the close counts on one relay\'s self-declared arrivedMs');
});

test('#4879 an AUDIT a majority of the round\'s relays held in time still counts; a minority (one relay of three) or a late arrival does not', async () => {
  const now = CLOSE + 600_000, atMs = 1_900_000;
  const mk = () => createAuditDesk({ db: new DatabaseSync(':memory:'), now: () => now, contextFor: async () => ctx, vrf, verify });
  const row = (arrivedMs) => ({ node: toHex(node), atMs, arrivedMs, forwarded: false, audit: toHex(auditAt(atMs)) });
  const relays = ['https://a.example', 'https://b.example', 'https://c.example'];
  const run = async (answers) => { const d = mk(); await d.fromRelays(roundId, relays, { fetcher: async (url) => new Response(JSON.stringify({ audits: answers[url.slice(0, url.indexOf('/audits'))] || [] }), { status: 200 }) }); return d.held(roundId); };
  assert.deepEqual(await run({ 'https://a.example': [row(atMs + 100)], 'https://b.example': [row(atMs + 900)] }), [toHex(node)], 'held in time by 2 of 3 relays');
  assert.deepEqual(await run({ 'https://a.example': [row(atMs)], 'https://b.example': [row(CLOSE + 10)] }), [], 'the second relay held it after the close');
  assert.deepEqual(await run({ 'https://a.example': [row(atMs)], 'https://b.example': [row(atMs + 60_000)] }), [], 'the vouching arrival is outside the 5 s tolerance');
  // one relay listed twice is one relay
  const d = mk();
  await d.fromRelays(roundId, ['https://a.example', 'https://a.example/', 'https://c.example'], { fetcher: async (url) => new Response(JSON.stringify({ audits: url.startsWith('https://a.') ? [row(atMs)] : [] }), { status: 200 }) });
  assert.deepEqual(d.held(roundId), []);
});
