// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// BIP-340 official test vectors, randomized parity proof vs @noble/curves/secp256k1.js,
// WASM checksum verification, and pure-JS fallback test (kanban #4910).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { schnorr as nobleSchnorr } from '@noble/curves/secp256k1.js';
import { schnorr, schnorrBackend, verifySchnorr, signSchnorr, getPublicKeySchnorr } from '../src/schnorr.js';

const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// All 15 official BIP-340 test vectors (bitcoin/bips/bip-0340/test-vectors.csv, indices 0..14):
// [index, secretKeyHex|null, pubKeyHex, auxRandHex|null, msgHex, sigHex, expectedValid, comment]
const BIP340_VECTORS = [
  [0,
    '0000000000000000000000000000000000000000000000000000000000000003',
    'F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9',
    '0000000000000000000000000000000000000000000000000000000000000000',
    '0000000000000000000000000000000000000000000000000000000000000000',
    'E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA821525F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0',
    true, 'BIP-340 #0'],
  [1,
    'B7E151628AED2A6ABF7158809CF4F3C762E7160F38B4DA56A784D9045190CFEF',
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    '0000000000000000000000000000000000000000000000000000000000000001',
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '6896BD60EEAE296DB48A229FF71DFE071BDE413E6D43F917DC8DCF8C78DE33418906D11AC976ABCCB20B091292BFF4EA897EFCB639EA871CFA95F6DE339E4B0A',
    true, 'BIP-340 #1'],
  [2,
    'C90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B14E5C9',
    'DD308AFEC5777E13121FA72B9CC1B7CC0139715309B086C960E18FD969774EB8',
    'C87AA53824B4D7AE2EB035A2B5BBBCCC080E76CDC6D1692C4B0B62D798E6D906',
    '7E2D58D8B3BCDF1ABADEC7829054F90DDA9805AAB56C77333024B9D0A508B75C',
    '5831AAEED7B44BB74E5EAB94BA9D4294C49BCF2A60728D8B4C200F50DD313C1BAB745879A5AD954A72C45A91C3A51D3C7ADEA98D82F8481E0E1E03674A6F3FB7',
    true, 'BIP-340 #2'],
  [3,
    '0B432B2677937381AEF05BB02A66ECD012773062CF3FA2549E44F58ED2401710',
    '25D1DFF95105F5253C4022F628A996AD3A0D95FBF21D468A1B33F8C160D8F517',
    'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
    'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
    '7EB0509757E246F19449885651611CB965ECC1A187DD51B64FDA1EDC9637D5EC97582B9CB13DB3933705B32BA982AF5AF25FD78881EBB32771FC5922EFC66EA3',
    true, 'BIP-340 #3 (test message all 0xFF, odd R.y negation)'],
  [4,
    null,
    'D69C3509BB99E412E68B0FE8544E72837DFA30746D8BE2AA65975F29D22DC7B9',
    null,
    '4DF3C3F68FCC83B27E9D42C90431A72499F17875C81A599B566C9889B9696703',
    '00000000000000000000003B78CE563F89A0ED9414F5AA28AD0D96D6795F9C6376AFB1548AF603B3EB45C9F8207DEE1060CB71C04E80F593060B07D28308D7F4',
    true, 'BIP-340 #4 (small r)'],
  [5,
    null,
    'EEFDEA4CDB677750A420FEE807EACF21EB9898AE79B9768766E4FAA04A2D4A34',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '6CFF5C3BA86C69EA4B7376F31A9BCB4F74C1976089B2D9963DA2E5543E17776969E89B4C5564D00349106B8497785DD7D1D713A8AE82B32FA79D5F7FC407D39B',
    false, 'BIP-340 #5 (pubkey not on curve)'],
  [6,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    'FFF97BD5755EEEA420453A14355235D382F6472F8568A18B2F057A14602975563CC27944640AC607CD107AE10923D9EF7A73C643E166BE5EBEAFA34B1AC553E2',
    false, 'BIP-340 #6 (has_even_y(R) is false)'],
  [7,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '1FA62E331EDBC21C394792D2AB1100A7B432B013DF3F6FF4F99FCB33E0E1515F28890B3EDB6E7189B630448B515CE4F8622A954CFE545735AAEA5134FCCDB2BD',
    false, 'BIP-340 #7 (negated message)'],
  [8,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '6CFF5C3BA86C69EA4B7376F31A9BCB4F74C1976089B2D9963DA2E5543E177769961764B3AA9B2FFCB6EF947B6887A226E8D7C93E00C5ED0C1834FF0D0C2E6DA6',
    false, 'BIP-340 #8 (negated s)'],
  [9,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '0000000000000000000000000000000000000000000000000000000000000000123DDA8328AF9C23A94C1FEECFD123BA4FB73476F0D594DCB65C6425BD186051',
    false, 'BIP-340 #9 (R is point at infinity / x=0 not on curve)'],
  [10,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '000000000000000000000000000000000000000000000000000000000000000176AFB1548AF603B3EB45C9F8207DEE1060CB71C04E80F593060B07D28308D7F4',
    false, 'BIP-340 #10 (x(R) not on curve)'],
  [11,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '4A298DACAE57395A15D0795DDBFD1DCB564DA82B0F269BC70A74F8220429BA1D1E51A22CCEC35599B8F266912281F8365FFC2D035A230434A1A64DC59F7013FD',
    false, 'BIP-340 #11 (x(R) == x(G), wrong s)'],
  [12,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F69E89B4C5564D00349106B8497785DD7D1D713A8AE82B32FA79D5F7FC407D39B',
    false, 'BIP-340 #12 (x(R) == p, overflow)'],
  [13,
    null,
    'DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '6CFF5C3BA86C69EA4B7376F31A9BCB4F74C1976089B2D9963DA2E5543E177769FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141',
    false, 'BIP-340 #13 (s == n, overflow)'],
  [14,
    null,
    'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC30',
    null,
    '243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89',
    '6CFF5C3BA86C69EA4B7376F31A9BCB4F74C1976089B2D9963DA2E5543E17776969E89B4C5564D00349106B8497785DD7D1D713A8AE82B32FA79D5F7FC407D39B',
    false, 'BIP-340 #14 (pubkey x > p)'],
];

test('#4910 WASM backend loads with verified SHA-256 checksum', () => {
  assert.equal(schnorrBackend(), 'wasm', 'expected tiny-secp256k1 WASM backend to be active');
});

test('#4910 official BIP-340 test vectors (0..14): exact verify, sign, and pubkey parity with @noble/curves', () => {
  for (const [idx, skHex, pkHex, auxHex, msgHex, sigHex, expectedValid, desc] of BIP340_VECTORS) {
    const pk = hex(pkHex);
    const msg = hex(msgHex);
    const sig = hex(sigHex);

    const gotWasm = verifySchnorr(sig, msg, pk);
    let gotNoble = false;
    try { gotNoble = nobleSchnorr.verify(sig, msg, pk); } catch { gotNoble = false; }

    assert.equal(gotWasm, expectedValid, `vector #${idx} (${desc}): wasm=${gotWasm} expected=${expectedValid}`);
    assert.equal(gotWasm, gotNoble, `vector #${idx} (${desc}): wasm=${gotWasm} !== noble=${gotNoble}`);

    if (skHex !== null) {
      const sk = hex(skHex);
      const aux = hex(auxHex);
      assert.deepEqual(getPublicKeySchnorr(sk), pk, `vector #${idx}: getPublicKey mismatch`);
      assert.deepEqual(getPublicKeySchnorr(sk), nobleSchnorr.getPublicKey(sk), `vector #${idx}: pubkey vs noble`);

      const signedWasm = signSchnorr(msg, sk, aux);
      const signedNoble = nobleSchnorr.sign(msg, sk, aux);
      assert.deepEqual(signedWasm, sig, `vector #${idx}: sign mismatch vs BIP-340 vector`);
      assert.deepEqual(signedWasm, signedNoble, `vector #${idx}: sign mismatch vs noble`);
    }
  }
});

test('#4910 randomized parity: 300 valid, mutated, non-32-byte, and malformed inputs match @noble/curves bit-for-bit', () => {
  const safeNoble = (s, m, k) => { try { return nobleSchnorr.verify(s, m, k) === true; } catch { return false; } };

  for (let i = 0; i < 100; i++) {
    const sk = nobleSchnorr.utils.randomSecretKey();
    const pk = getPublicKeySchnorr(sk);
    assert.deepEqual(pk, nobleSchnorr.getPublicKey(sk));

    const msg = new Uint8Array(randomBytes(32));
    const aux = new Uint8Array(randomBytes(32));
    const sigWasm = signSchnorr(msg, sk, aux);
    const sigNoble = nobleSchnorr.sign(msg, sk, aux);
    assert.deepEqual(sigWasm, sigNoble, `trial ${i}: deterministic sign mismatch`);
    assert.equal(verifySchnorr(sigWasm, msg, pk), true);
    assert.equal(safeNoble(sigWasm, msg, pk), true);

    // Mutate one random byte in sig, msg, or pk
    const badSig = new Uint8Array(sigWasm);
    badSig[i % 64] ^= 1 << (i % 8);
    assert.equal(verifySchnorr(badSig, msg, pk), safeNoble(badSig, msg, pk), `trial ${i}: mutated sig`);

    const badMsg = new Uint8Array(msg);
    badMsg[i % 32] ^= 1 << (i % 8);
    assert.equal(verifySchnorr(sigWasm, badMsg, pk), safeNoble(sigWasm, badMsg, pk), `trial ${i}: mutated msg`);

    const badPk = new Uint8Array(pk);
    badPk[i % 32] ^= 1 << (i % 8);
    assert.equal(verifySchnorr(sigWasm, msg, badPk), safeNoble(sigWasm, msg, badPk), `trial ${i}: mutated pk`);
  }

  // Random garbage + malformed lengths + non-32-byte messages
  for (let i = 0; i < 50; i++) {
    const sig = new Uint8Array(randomBytes(64));
    const msg = new Uint8Array(randomBytes(32));
    const pk = new Uint8Array(randomBytes(32));
    assert.equal(verifySchnorr(sig, msg, pk), safeNoble(sig, msg, pk), `garbage ${i}`);
  }
  const sk = nobleSchnorr.utils.randomSecretKey();
  const pk = getPublicKeySchnorr(sk);
  for (const len of [0, 1, 31, 33, 64]) {
    const msg = new Uint8Array(randomBytes(len));
    const sig = signSchnorr(msg, sk);
    assert.equal(verifySchnorr(sig, msg, pk), safeNoble(sig, msg, pk), `non-32-byte msg len=${len}`);
  }
  // malformed shapes: whatever @noble/curves does (an answer or a throw), the same here
  const same = (s, m, k, what) => {
    let a, b;
    try { a = { v: verifySchnorr(s, m, k) }; } catch { a = 'throws'; }
    try { b = { v: nobleSchnorr.verify(s, m, k) }; } catch { b = 'throws'; }
    assert.deepEqual(a, b, what);
  };
  same(new Uint8Array(63), new Uint8Array(32), pk, 'a 63-byte signature');
  same(new Uint8Array(64), new Uint8Array(32), new Uint8Array(31), 'a 31-byte key');
  same(null, new Uint8Array(32), pk, 'no signature');
  same(new Uint8Array(64), new Uint8Array(32), new Uint8Array(32), 'all zero');
});

// OWNER RULING 2026-12-16 (#4910): signing takes RANDOM aux, not libsecp256k1's deterministic no-aux nonce
test('#4910 sign with no aux is randomized (two signatures differ) and both verify, under WASM and @noble/curves', () => {
  const sk = nobleSchnorr.utils.randomSecretKey();
  const pk = getPublicKeySchnorr(sk);
  const msg = new Uint8Array(randomBytes(32));
  const a = signSchnorr(msg, sk);
  const b = schnorr.sign(msg, sk);
  assert.notDeepEqual(a, b, 'two signatures without aux must not be the same (deterministic nonce)');
  for (const s of [a, b]) {
    assert.equal(verifySchnorr(s, msg, pk), true);
    assert.equal(nobleSchnorr.verify(s, msg, pk), true);
  }
  // nor is it the zero-aux signature
  assert.notDeepEqual(a, signSchnorr(msg, sk, new Uint8Array(32)));
});

test('#4910 a key WASM refuses is answered by @noble/curves (the same throw), never a WASM-only answer', () => {
  const msg = new Uint8Array(32).fill(1);
  for (const sk of [new Uint8Array(32), new Uint8Array(32).fill(0xff)]) {   // zero and >= n: no secret key
    assert.throws(() => signSchnorr(msg, sk));
    assert.throws(() => nobleSchnorr.sign(msg, sk));
    assert.throws(() => getPublicKeySchnorr(sk));
  }
});

test('#4910 pure-JS fallback works cleanly when WASM is disabled', () => {
  const out = execFileSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import { schnorr, schnorrBackend } from './src/schnorr.js';
     const sk = schnorr.utils.randomSecretKey();
     const pk = schnorr.getPublicKey(sk);
     const msg = new Uint8Array(32).fill(7);
     const sig = schnorr.sign(msg, sk);
     console.log(JSON.stringify({ backend: schnorrBackend(), ok: schnorr.verify(sig, msg, pk) }));`,
  ], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, ARENA_SCHNORR_PURE_JS: '1' },
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(out.trim()), { backend: 'js', ok: true });
});
