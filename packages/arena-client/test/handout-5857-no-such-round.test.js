// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5857 (#5112 diagnosis 2026-12-19, round bcf4dd73): the page listed 10 seats, the round sat on a 5-seat committee; all 5 took the
// handout and the 5 others answered 404 "this node holds no such round". The #4351 address rule counted those 5 as possible seats, so the need
// rose from 5 to 10 and the page refused its own join. A 404 "holds no such round" takes nothing, like the 409 non-signer answer.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { postHandout } from '../src/join.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = Array.from({ length: 10 }, (_, i) => b32(0x60 + i));
const pubs = secrets.map((s) => schnorr.getPublicKey(s));
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const seats = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
const signers = [0, 2, 4, 6, 8];                            // the round's 5-seat committee among the 10 listed
const keys = signers.map((i) => pubs[i]);
const stake = { body: new Uint8Array([1, 2, 3]), handout: { needed: 5 } };
const NO_ROUND = 'this node holds no such round, so it cannot say what its stakes open at';
const fetcherOf = ({ other = () => new Response(NO_ROUND, { status: 404 }), box = [] } = {}) => async (u) => {
  const i = seats.findIndex((s) => u.startsWith(s + '/'));
  if (u.includes('/identity')) {
    if (i < 0) return new Response('no', { status: 404 });
    return Response.json({ node: toHex(pubs[i]), sig: toHex(schnorr.sign(identityProofDigest(fromHex(new URL(u).searchParams.get('nonce'))), secrets[i])) });
  }
  if (box.some((b) => u.startsWith(b + '/'))) return new Response('taken', { status: 201, headers: { 'x-entry-close-in-ms': '3600000' } });
  if (i >= 0 && signers.includes(i)) return new Response('taken', { status: 201, headers: { 'x-entry-close-in-ms': '3600000' } });
  if (i >= 0) return other();
  return new Response('no', { status: 404 });
};
beforeEach(() => forgetProofs());

test('#5857: 5 keys, 10 listed, 5 take, 5 answer 404 "holds no such round" -> the join goes through', async () => {
  const put = await postHandout(stake, seats, { fetcher: fetcherOf(), keys, verify });
  assert.equal(put.ok, true, put.why);
  assert.equal(put.accepted, 5);
});

test('#5857: a seat that takes neither nor refuses (500) still counts as a possible seat -> refused', async () => {
  const put = await postHandout(stake, seats, { fetcher: fetcherOf({ other: () => new Response('busy', { status: 500 }) }), keys, verify });
  assert.equal(put.ok, false);
  assert.match(put.why, /listed addresses/);
});

test('#5857: a 404 with another reason still counts as a possible seat -> refused', async () => {
  const put = await postHandout(stake, seats, { fetcher: fetcherOf({ other: () => new Response('not found', { status: 404 }) }), keys, verify });
  assert.equal(put.ok, false);
});

test('#5857 keeps #4351: one box under two DNS names beside a refusing committee and 404 non-members does not pass', async () => {
  const box = ['https://box-a.example/s', 'https://box-b.example/s'];
  const fetcher = async (u) => {
    const i = seats.findIndex((s) => u.startsWith(s + '/'));
    if (i >= 0 && signers.includes(i) && !u.includes('/identity')) return new Response('handout refused: that table is full', { status: 409 });
    return fetcherOf({ box })(u);
  };
  const put = await postHandout({ ...stake, handout: { needed: 2 } }, [...seats, ...box], { fetcher, keys, verify });
  assert.equal(put.ok, false);
});
