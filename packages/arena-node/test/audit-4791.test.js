// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4791 (audit wf20 c2-outsider-census #1): POST /absent offers for a census root - a stranger's later offers must never push out
// the posting node's claim held earlier for it (claimsFor's promise, kanban #1367), and an offer the census refutes frees its place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore } from '../src/store.js';
import { presenceBook, PROOF_ROLES } from '../src/presence-book.js';

const hex32 = (s) => createHash('sha256').update(String(s)).digest('hex');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const book = () => presenceBook({ round: { db: openStore(':memory:'), now: () => Date.now() }, roster: {}, verify: () => false,
  closeOfRound: () => null, rootOfRound: () => null });
const junk = (i) => ({ claims: [{ node: hex32(`junk ${i}`), proofs: [] }], certs: {} });

test('audit-4791: 16 stranger offers for a census root do not push out the posting node\'s claim held for it', async () => {
  const p = book();
  const ROOT = hex32('the census root a 22 round names');
  const real = { claims: [{ node: hex32('absent node X'), proofs: [1, 2, 3].map((i) => ({ roundId: hex32(`seat ${i}`), role: PROOF_ROLES[0] })) }], certs: {} };
  assert.equal(p.keepClaim(ROOT, real).ok, true);
  await pause(5);
  const took = [];
  for (let i = 0; i < 40; i++) took.push(p.keepClaim(ROOT, junk(i)).ok);
  const held = p.claimsFor(ROOT);
  assert.equal(held.some((c) => c.claims.length === 1 && c.claims[0].node === real.claims[0].node), true, 'the posting node\'s claim was pushed out');
  assert.equal(held.length, 16, 'at most 16 offers are held for a root');
  assert.equal(took.filter(Boolean).length, 15, 'offers past the 16th are refused, never kept in an earlier one\'s place');
  // the same offer again is still taken (it is already held)
  assert.equal(p.keepClaim(ROOT, real).ok, true);
});

test('audit-4791: an offer the census refutes is dropped and frees its place', () => {
  const p = book();
  const ROOT = hex32('another root');
  for (let i = 0; i < 16; i++) assert.equal(p.keepClaim(ROOT, junk(i)).ok, true);
  const late = { claims: [{ node: hex32('late real'), proofs: [] }], certs: {} };
  assert.equal(p.keepClaim(ROOT, late).ok, false);
  const first = p.claimsFor(ROOT)[0];
  assert.equal(p.dropOffer(ROOT, first), true);
  assert.equal(p.claimsFor(ROOT).length, 15);
  assert.equal(p.keepClaim(ROOT, late).ok, true);
  assert.equal(p.claimsFor(ROOT).some((c) => c.claims[0].node === hex32('late real')), true);
});
