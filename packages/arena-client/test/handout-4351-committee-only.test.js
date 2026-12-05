// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4351 regression (preview UI 776, 2026-12-05 19:23Z): the #4351 address rule needed (listed - n) + needed = (14 - 7) + 5 = 12 addresses
// to take the handout, but the 7 listed seats outside the handout's 7-seat committee refuse it by design (409 "this node is not one of the signer
// nodes that handout was dealt to"), so no paid entry passed. SAFE: those answers are not names to add; one box under two DNS names still is not
// two seats (wf1489-n91-fixbypass-h2h-2 stays green).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { postHandout } from '../src/join.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = Array.from({ length: 14 }, (_, i) => b32(0x40 + i));
const pubs = secrets.map((s) => schnorr.getPublicKey(s));
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const seats = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
const signers = [0, 2, 4, 6, 8, 10, 12];                    // the handout's 7-seat committee among the 14 listed
const keys = signers.map((i) => pubs[i]);
const stake = { body: new Uint8Array([1, 2, 3]), handout: { needed: 5 } };
const NOT_SIGNER = 'this node is not one of the signer nodes that handout was dealt to';
const fetcherOf = ({ slowNonSignerMs = 0, box = [] } = {}) => async (u) => {
  const i = seats.findIndex((s) => u.startsWith(s + '/'));
  if (u.includes('/identity')) {
    if (i < 0) return new Response('no', { status: 404 });
    return Response.json({ node: toHex(pubs[i]), sig: toHex(schnorr.sign(identityProofDigest(fromHex(new URL(u).searchParams.get('nonce'))), secrets[i])) });
  }
  if (box.some((b) => u.startsWith(b + '/'))) return new Response('taken', { status: 201, headers: { 'x-entry-close-in-ms': '3600000' } });
  if (i >= 0 && signers.includes(i)) return new Response('taken', { status: 201, headers: { 'x-entry-close-in-ms': '3600000' } });
  if (i >= 0) { if (slowNonSignerMs) await new Promise((r) => setTimeout(r, slowNonSignerMs)); return new Response(NOT_SIGNER, { status: 409 }); }
  return new Response('no', { status: 404 });
};
beforeEach(() => forgetProofs());

test('#4351 regression: 14 listed seats, 7 signers take, 7 non-signers refuse by design -> the join passes', async () => {
  const put = await postHandout(stake, seats, { fetcher: fetcherOf(), keys, verify });
  assert.equal(put.ok, true, put.why);
  assert.equal(put.accepted, 7);
});

test('#4351 regression: a non-signer answering after the grace does not refuse the join', async () => {
  const put = await postHandout(stake, seats, { fetcher: fetcherOf({ slowNonSignerMs: 600 }), keys, verify, graceMs: 50 });
  assert.equal(put.ok, true, put.why);
});

test('#4351 still: one box under two DNS names beside a full committee and 7 non-signers does not pass', async () => {
  const box = ['https://box-a.example/s', 'https://box-b.example/s'];
  const fetcher = async (u) => {
    const i = seats.findIndex((s) => u.startsWith(s + '/'));
    if (i >= 0 && signers.includes(i) && !u.includes('/identity')) return new Response('handout refused: that table is full', { status: 409 });
    return fetcherOf({ box })(u);
  };
  const put = await postHandout({ ...stake, handout: { needed: 2 } }, [...seats, ...box], { fetcher, keys, verify });
  assert.equal(put.ok, false);
});
