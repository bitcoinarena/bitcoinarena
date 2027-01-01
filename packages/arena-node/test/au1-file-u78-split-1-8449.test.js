// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #8449, the audit's case u78-split-1, as it was red: kept whole.
// au1-file-u78: a node drawn nowhere for a seating hands its PRESENT for it to chosen seats only, before the close. Those seats alone
// refute the census root that leaves it out (way around #1351, which covers only a DRAWN node's PRESENT).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';
import { signPresent, SEATING_ROLES } from '../../arena-protocol/src/seating.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const sk = (n) => new Uint8Array(32).fill(n);
const RID = new Uint8Array(32).fill(0x5e), CLOSE = 1_800_000_000_000n;

test('au1-file-u78-1 one node picks which seats refute the census that leaves it out: every seat must answer the same', () => {
  const N = toHex(schnorr.getPublicKey(sk(7))), DRAWN = toHex(schnorr.getPublicKey(sk(9)));   // N is NOT drawn for this seating
  const bookOf = () => presenceBook({ round: { db: openStore(':memory:'), now: () => Number(CLOSE) - 10000 }, verify,
    closeOfRound: () => CLOSE, rootOfRound: () => 'aa'.repeat(32), slotsOfRound: () => 5,
    roster: { committeeFor: () => ({ ok: true, drawn: [{ pubkey: fromHex(DRAWN) }] }) } });
  const chosen = bookOf(), other = bookOf();
  const took = chosen.takeProof(signPresent({ roundId: RID, role: SEATING_ROLES[0], nodePubkey: schnorr.getPublicKey(sk(7)) }, (m) => schnorr.sign(m, sk(7))));
  const w = { fromMs: CLOSE - 86400000n, toMs: CLOSE + 1000n };
  const claim = { claims: [{ node: N, proofs: [] }], certs: {} };
  const a = chosen.check(claim, { census: [N], w }), b = other.check(claim, { census: [N], w });
  console.log('  MEASURED:', JSON.stringify({ taken: took.ok, chosen: a.proof, other: b.proof }));
  assert.equal(a.proof === 'seen', b.proof === 'seen', `the seat the node chose refutes the claim (${a.proof}), the other does not (${b.proof})`);
});
