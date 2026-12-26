// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageCurve } from '../src/page-curve.js';
import { feldmanGroup, combine as seatCombine, tweakPoint as seatTweakPoint } from '../../arena-node/src/curve.js';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';

test('the page verifies a node advert the way the daemon signed it', () => {
  const secret = new Uint8Array(32).fill(7);
  secret[31] = 9;
  const pub = schnorr.getPublicKey(secret);
  const msg = new Uint8Array(32).fill(1);
  const sig = schnorr.sign(msg, secret);
  assert.equal(pageCurve.verify(sig, msg, pub), true);
  assert.equal(pageCurve.verify(sig, new Uint8Array(32).fill(2), pub), false);
});

test('the page curve is the daemon curve', () => {
  const secret = new Uint8Array(32).fill(7);
  secret[31] = 9;
  assert.deepEqual(pageCurve.pointX(secret), feldmanGroup.pointX(secret));
  const their = feldmanGroup.pointX(new Uint8Array(32).fill(3));
  assert.deepEqual(pageCurve.ecdhShared(secret, their),
    feldmanGroup.ecdhShared(secret, their));
});

const N = secp256k1.Point.Fn.ORDER;
const be = (n) => Uint8Array.from(n.toString(16).padStart(64, '0').match(/../g).map((h) => parseInt(h, 16)));
const num = (b) => BigInt(`0x${Buffer.from(b).toString('hex')}`);
const keyOf = (i) => schnorr.getPublicKey(new Uint8Array(32).fill(i));
const noPointX = (() => { for (let x = 1n; ; x++) { try { schnorr.utils.lift_x(x); } catch { return be(x); } } })();
const answered = (f) => { try { return { got: f() }; } catch { return { threw: true }; } };

test('the page adds bond keys as a seat does, and refuses what it refused', () => {
  const term = (key, coefficient) => ({ key, coefficient: be(coefficient) });
  const [a, b, c] = [keyOf(3), keyOf(5), keyOf(11)];   // no small multiples of each other: 2 a + b would be no point
  const sums = [[term(a, 1n)], [term(a, 2n), term(b, 1n)], [term(a, N - 1n), term(b, 7n), term(c, num(new Uint8Array(32).fill(0xab)))]];
  for (const terms of sums) {
    const got = pageCurve.bondCombine(terms);
    assert.deepEqual(got, seatCombine(terms));
    got.fill(0);
    assert.deepEqual(pageCurve.bondCombine(terms), seatCombine(terms), 'a caller that writes into an answer changes no other');
  }
  const refused = {
    'no terms': [], 'a zero coefficient alone': [term(a, 0n)], 'a coefficient of the group order': [term(a, N)],
    'a coefficient over it': [term(a, N + 2n), term(b, 1n)], 'a key that is no point': [term(noPointX, 3n)],
    'terms that cancel': [term(a, 5n), term(a, N - 5n)],
  };
  for (const [what, terms] of Object.entries(refused)) {
    assert.deepEqual(answered(() => pageCurve.bondCombine(terms)), { threw: true }, `page: ${what}`);
    assert.deepEqual(answered(() => seatCombine(terms)), { threw: true }, `seat: ${what}`);
  }
  // the one place the two differ, as before: beside another term a seat adds nothing for zero, the page refuses it
  assert.deepEqual(answered(() => pageCurve.bondCombine([term(a, 0n), term(b, 1n)])), { threw: true });
});

test('the page tweaks a key as a seat does, asked once or again', () => {
  const secret = new Uint8Array(32).fill(4);
  const key = keyOf(4);
  const d = num(secret) % N;
  const evenD = secp256k1.Point.BASE.multiply(d).toAffine().y & 1n ? N - d : d;   // lift_x(key) = evenD * G
  for (const t of [be(1n), be(N - 1n), new Uint8Array(32).fill(0x5c)]) {
    const want = seatTweakPoint(key, t);
    const got = pageCurve.bondTweakPoint(key, t);
    assert.deepEqual(got, want);
    got.outputKey.fill(0);
    got.parity = 9;
    const again = pageCurve.bondTweakPoint(key, t);
    assert.deepEqual(again, want);
    again.outputKey.fill(0);
    assert.deepEqual(pageCurve.bondTweakPoint(key, t), want);
  }
  const refused = { 'a zero tweak': [key, be(0n)], 'a tweak of the group order': [key, be(N)], 'a key that is no point': [noPointX, be(1n)],
    'a tweak that cancels the key': [key, be(N - evenD)], 'no key': [new Uint8Array(0), be(1n)] };
  for (const [what, [p, t]] of Object.entries(refused)) {
    for (const time of ['first', 'second']) assert.deepEqual(answered(() => pageCurve.bondTweakPoint(p, t)), { threw: true }, `page, ${time}: ${what}`);
    assert.deepEqual(answered(() => seatTweakPoint(p, t)), { threw: true }, `seat: ${what}`);
  }
});

test('a kept check is found only under all of its bytes, each at its own length', () => {
  const secret = new Uint8Array(32).fill(11);
  const key = schnorr.getPublicKey(secret);
  const msg = new Uint8Array(32).fill(12);
  const sig = schnorr.sign(msg, secret);
  assert.equal(pageCurve.verify(sig, msg, key), true);
  const flipped = (b) => { const c = b.slice(); c[c.length - 1] ^= 1; return c; };
  assert.equal(pageCurve.verify(flipped(sig), msg, key), false);
  assert.equal(pageCurve.verify(sig, flipped(msg), key), false);
  assert.equal(pageCurve.verify(sig, msg, keyOf(13)), false);
  // the same bytes in a row, cut elsewhere
  assert.equal(pageCurve.verify(sig.subarray(0, 63), Uint8Array.of(sig[63], ...msg), key), false);
  assert.equal(pageCurve.verify(sig, msg.subarray(0, 31), Uint8Array.of(msg[31], ...key)), false);
  for (const bad of [[sig, msg, undefined], [null, msg, key], [sig, 'a message', key], [Array.from(sig), msg, key], [sig, msg, key.subarray(1)]])
    assert.equal(pageCurve.verify(...bad), false);
  // a caller that writes into what it passed gets the answer of the bytes it passes now
  const passed = sig.slice();
  assert.equal(pageCurve.verify(passed, msg, key), true);
  passed[0] ^= 1;
  assert.equal(pageCurve.verify(passed, msg, key), false);
  passed[0] ^= 1;
  assert.equal(pageCurve.verify(passed, msg, key), true);
});

test('the page loads the curve before it joins', () => {
  const page = readFileSync(
    new URL('../../../src/arena-ui/index.html',
      import.meta.url).pathname, 'utf8');
  const curveTag = page.indexOf('src="arena-curve.js"');
  const joinCall = page.indexOf('joinTheRoundIfOneWasNamed');
  assert.ok(curveTag >= 0, 'the page never loads arena-curve.js');
  assert.ok(joinCall > curveTag, 'the curve script is not in front of the join');
  assert.ok(!page.includes('so it is not joining'),
    'a named round still refuses the signer node in silence');
  assert.ok(page.includes('id="arena-players"'), 'the page never shows who is in the round');
});
