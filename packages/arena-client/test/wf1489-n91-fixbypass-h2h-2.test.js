// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack n91 (fix bypass, h2h-2): THE #3753 FIX COUNTS ONE BOX UNDER TWO DNS NAMES AS TWO SEATS.
// #3753 (the gap in #3694): one box named under two PATHS of one host took any handout and met the threshold alone, so the head-to-head
// pre-lock recheck (h2hLockRecheck -> postHandout) passed on a table every honest seat called full; the page locked, every seat refused the
// entry, the lock's fee parts were spent. The fix groups the link's URLs by host (seat-identity.js seatsOf): a host is one seat unless each URL
// proves a distinct key of the handout's signer nodes. A host name costs nothing: the same box under box-a.example and box-b.example is two
// hosts, each a URL alone on its host, so neither is asked to prove anything and each counts as a seat - the #3593 lesson (DNS names, not
// paths) never reached this door. Role (c): the link's author; the box proves no key of the round's committee at all.
// SAFE: a URL that proves no key of the handout's signer nodes, under whatever name, does not make up the seats the stake needs, so the
// recheck does not pass a table every committee seat refused.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { postHandout } from '../src/join.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = [b32(0x51), b32(0x52), b32(0x53)];
const keys = secrets.map((s) => schnorr.getPublicKey(s));
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
// the live layout: the round's seats behind one tunnel host, each proving its own key
const seats = ['https://seats.example/guardian-1', 'https://seats.example/guardian-2', 'https://seats.example/guardian-3'];
const stake = { body: new Uint8Array([1, 2, 3]), handout: { needed: 2 } };
const proof = (i, u) => Response.json({ node: toHex(keys[i]), sig: toHex(schnorr.sign(identityProofDigest(fromHex(new URL(u).searchParams.get('nonce'))), secrets[i])) });
const fetcherOf = (box) => async (u) => {
  const i = seats.findIndex((s) => u.startsWith(s + '/'));
  const b = box.findIndex((s) => u.startsWith(s + '/'));
  if (u.includes('/identity')) return i >= 0 ? proof(i, u) : new Response('no', { status: 404 });
  if (b >= 0) return new Response('taken', { status: 201, headers: { 'x-entry-close-in-ms': '3600000' } });
  return new Response('handout refused: that table is full', { status: 409 });   // every committee seat: the table is full
};
beforeEach(() => forgetProofs());

test('wf1489-n91-fixbypass-h2h-2 control: two PATHS of one box on a full table do not pass (the #3753 fix)', async () => {
  const box = ['https://box.example/s0', 'https://box.example/s1'];
  const put = await postHandout(stake, [...seats, ...box], { fetcher: fetcherOf(box), keys, verify });
  assert.equal(put.ok, false);
});

test('wf1489-n91-fixbypass-h2h-2: two DNS NAMES of one box on a full table pass the pre-lock handout threshold', async () => {
  const box = ['https://box-a.example/s', 'https://box-b.example/s'];
  const put = await postHandout(stake, [...seats, ...box], { fetcher: fetcherOf(box), keys, verify });
  console.log('  FACTS:', JSON.stringify({ ok: put.ok, accepted: put.accepted, needed: put.needed, refused: put.refused.length }));
  assert.equal(put.ok, false, `every one of the round's ${seats.length} seats refused the handout (table full), yet postHandout says ok with ${put.accepted} `
    + `"seats" - the one box under two host names, which proves no key of the handout's signer nodes - so h2hLockRecheck lets the page lock`);
});
