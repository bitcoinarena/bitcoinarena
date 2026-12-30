// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CHOICE OF MEMBERS IS ONE PROPOSAL (kanban #7305): the lists of a proposal are taken in their order only, and its proposer is in its Q.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { makeProposal, makeAbandon, proposalDigest, proposalValid, proposerOf, encodeAttemptMessage, decodeAttemptMessage } from '../src/dkg-attempts.js';

const rand = (n) => new Uint8Array(randomBytes(n));
const seats = Array.from({ length: 7 }, () => { const sk = rand(32); return { sk, pk: schnorr.getPublicKey(sk) }; })
  .sort((a, b) => (toHex(a.pk) < toHex(b.pk) ? -1 : 1));
const S = seats.map((x) => x.pk), epochId = rand(32), t = 5;
const verify = (sig, d, k) => schnorr.verify(sig, d, k);
const ids = S.map((dealer) => ({ dealer, id: rand(32) }));
const claimPk = Uint8Array.of(2, ...rand(32));
const signer = (pk) => { const s = seats.find((x) => toHex(x.pk) === toHex(pk)); return (d) => schnorr.sign(d, s.sk); };
const abandons = (n) => seats.slice(0, n).map((x) => makeAbandon({ epochId, k: 0, signer: x.pk }, signer(x.pk)));
const make = (k, q = ids) => makeProposal({ epochId, k, proposer: proposerOf(S, k), q, claimPk, abandons: k ? abandons(3) : [] }, signer(proposerOf(S, k)));
/** The same proposal with changed lists, signed again by its own proposer, over the wire. */
const again = (p, lists) => { const x = { ...p, ...lists }; x.digest = proposalDigest(x); x.sig = signer(p.proposer)(x.digest); return decodeAttemptMessage(encodeAttemptMessage(x)); };
const ok = (p) => proposalValid(p, { epochId, S, t, verify }).ok;

test('#7305: the same Q in another order is no second proposal', () => { const p = make(0); assert.equal(ok(again(p, { q: [...p.q].reverse() })), false); });
test('#7305: the same ABANDONs in another order are no second proposal', () => { const p = make(1); assert.equal(ok(again(p, { abandons: [...p.abandons].reverse() })), false); });
test('#7305: a Q without its own proposer is refused', () => { assert.equal(ok(make(0, ids.filter((h) => toHex(h.dealer) !== toHex(S[0])))), false); });
// green on both trees: what makeProposal has always made, of all members and with a slow one left out
test('control: a proposal as every tree makes it is taken', () => { for (const k of [0, 1]) { assert.equal(ok(make(k)), true); assert.equal(ok(make(k, ids.slice(0, 6))), true); } });
