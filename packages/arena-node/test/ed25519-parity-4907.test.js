// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Edge-case parity proof & bounded LRU cache test for native Ed25519 verification (kanban #4907).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  verifyEd25519,
  verifyEd25519Strict,
  verifyEd25519Compat,
  ED25519_KEY_CACHE_MAX,
  ed25519KeyCacheSize,
} from '../src/ed25519.js';

const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;
const toLE = (n) => {
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return b;
};
const fromLE = (b) => {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]);
  return n;
};

const nobleStrict = (sig, msg, pk) => {
  try { return ed25519.verify(sig, msg, pk, { zip215: false }); } catch { return false; }
};
const nobleDefault = (sig, msg, pk) => {
  try { return ed25519.verify(sig, msg, pk); } catch { return false; }
};

test('#4907 verifyEd25519Strict and verifyEd25519Compat match @noble/curves across all Ed25519 edge cases', () => {
  const msg = new TextEncoder().encode('ed25519-consensus-edge-cases');
  const G = ed25519.Point.BASE;
  const T2 = ed25519.Point.fromBytes(hex('ec' + 'ff'.repeat(30) + '7f'));
  const T8 = ed25519.Point.fromBytes(hex('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a'));
  const ID = hex('01' + '00'.repeat(31));

  const sk = new Uint8Array(32).fill(7);
  const pk = ed25519.getPublicKey(sk);
  const validSig = ed25519.sign(msg, sk);

  // Malleated S += L
  const sigPlusL = new Uint8Array(validSig);
  const sPlusL = fromLE(validSig.subarray(32)) + L;
  if (sPlusL < (1n << 256n)) sigPlusL.set(toLE(sPlusL), 32);

  // S == L
  const sigEqL = new Uint8Array(validSig);
  sigEqL.set(toLE(L), 32);

  // Valid A, small-order R = identity
  const a = 1234567n;
  const pkA = G.multiply(a).toBytes();
  const hD = fromLE(createHash('sha512').update(ID).update(pkA).update(msg).digest()) % L;
  const sigSmallR = new Uint8Array(64);
  sigSmallR.set(ID, 0);
  sigSmallR.set(toLE((hD * a) % L), 32);

  // Mixed-order A = aG + T2, even h and odd h
  const pkMixed = G.multiply(a).add(T2).toBytes();
  let sigMixedEven, sigMixedOdd;
  for (let ri = 1n; ri < 200n && (!sigMixedEven || !sigMixedOdd); ri++) {
    const Ri = G.multiply(ri).toBytes();
    const hraw = fromLE(createHash('sha512').update(Ri).update(pkMixed).update(msg).digest());
    const hm = hraw % L;
    if (!sigMixedEven && (hraw & 1n) === 0n && (hm & 1n) === 0n) {
      sigMixedEven = new Uint8Array(64); sigMixedEven.set(Ri, 0); sigMixedEven.set(toLE((ri + hm * a) % L), 32);
    }
    if (!sigMixedOdd && (hraw & 1n) === 1n && (hm & 1n) === 1n) {
      sigMixedOdd = new Uint8Array(64); sigMixedOdd.set(Ri, 0); sigMixedOdd.set(toLE((ri + hm * a) % L), 32);
    }
  }

  // Mixed-order R = rG + T2
  const rG = 999n;
  const RG = G.multiply(rG).add(T2).toBytes();
  const hG = fromLE(createHash('sha512').update(RG).update(pkA).update(msg).digest()) % L;
  const sigMixedR = new Uint8Array(64);
  sigMixedR.set(RG, 0);
  sigMixedR.set(toLE((rG + hG * a) % L), 32);

  const cases = [
    ['valid signature', validSig, msg, pk],
    ['valid signature, empty message', ed25519.sign(new Uint8Array(0), sk), new Uint8Array(0), pk],
    ['wrong message', validSig, new TextEncoder().encode('wrong'), pk],
    ['small-order A=id, R=id, S=0', hex('01' + '00'.repeat(63)), msg, ID],
    ['small-order A=id, R=T2, S=0', hex('ec' + 'ff'.repeat(30) + '7f' + '00'.repeat(32)), msg, ID],
    ['small-order A=T8, R=T8, S=0', hex('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a' + '00'.repeat(32)), msg, T8.toBytes()],
    ['all-zero sig + all-zero pubkey (order 4)', new Uint8Array(64), msg, new Uint8Array(32)],
    ['non-canonical A (y = p)', hex('01' + '00'.repeat(63)), msg, hex('ed' + 'ff'.repeat(30) + '7f')],
    ['non-canonical A (y = p + 1)', hex('01' + '00'.repeat(63)), msg, hex('ee' + 'ff'.repeat(30) + '7f')],
    ['non-canonical A (y = 0, sign = 1)', hex('01' + '00'.repeat(63)), msg, hex('00'.repeat(31) + '80')],
    ['non-canonical R (y = p)', hex('ed' + 'ff'.repeat(30) + '7f' + '00'.repeat(32)), msg, ID],
    ['S = L', sigEqL, msg, pk],
    ['S += L malleated', sigPlusL, msg, pk],
    ['valid A, small-order R = id', sigSmallR, msg, pkA],
    ['mixed-order A (h even)', sigMixedEven, msg, pkMixed],
    ['mixed-order A (h odd)', sigMixedOdd, msg, pkMixed],
    ['valid A, mixed-order R', sigMixedR, msg, pkA],
    ['short pubkey (31 bytes)', validSig, msg, pk.subarray(0, 31)],
    ['short sig (63 bytes)', validSig.subarray(0, 63), msg, pk],
  ];

  // Add all 8 torsion public keys with crafted cofactorless-matching S*G == R + h*T
  let cur = ed25519.Point.ZERO;
  for (let i = 0; i < 8; i++) {
    const tpk = cur.toBytes();
    cur = cur.add(T8);
    for (let s = 1n; s < 500n; s++) {
      const R = G.multiply(s).toBytes();
      const hraw = fromLE(createHash('sha512').update(R).update(tpk).update(msg).digest());
      if ((hraw % L) % 8n === 0n && hraw % 8n === 0n) {
        const sig = new Uint8Array(64); sig.set(R, 0); sig.set(toLE(s), 32);
        cases.push([`torsion pubkey #${i} with h%8==0`, sig, msg, tpk]);
        break;
      }
    }
  }

  for (const [name, sig, m, k] of cases) {
    const wantStrict = nobleStrict(sig, m, k);
    const gotStrict = verifyEd25519Strict(sig, m, k);
    assert.equal(gotStrict, wantStrict, `strict mismatch on "${name}": got=${gotStrict} want=${wantStrict}`);

    const wantCompat = nobleDefault(sig, m, k);
    const gotCompat = verifyEd25519Compat(sig, m, k);
    assert.equal(gotCompat, wantCompat, `compat mismatch on "${name}": got=${gotCompat} want=${wantCompat}`);

    // Pure node:crypto verifyEd25519 must NEVER accept anything nobleStrict rejects.
    if (verifyEd25519(sig, m, k)) {
      assert.equal(wantStrict, true, `native verifyEd25519 accepted "${name}" which nobleStrict rejected!`);
    }
  }
});

test('#4907 KeyObject LRU cache stays strictly bounded under random pubkey flood', () => {
  const msg = new Uint8Array(32).fill(1);
  const sig = new Uint8Array(64).fill(2);
  const count = ED25519_KEY_CACHE_MAX + 500;
  for (let i = 0; i < count; i++) {
    const pk = new Uint8Array(randomBytes(32));
    verifyEd25519(sig, msg, pk);
  }
  assert.ok(ed25519KeyCacheSize() <= ED25519_KEY_CACHE_MAX,
    `cache size ${ed25519KeyCacheSize()} exceeded max ${ED25519_KEY_CACHE_MAX}`);
});
