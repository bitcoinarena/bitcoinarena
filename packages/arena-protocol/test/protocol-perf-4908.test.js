// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Differential & bounded-cache tests for #4908 (onCurveX LRU, Shamir EEA, O(N log P) clearBatch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { onCurveX, isCompressedPoint, ON_CURVE_CACHE_MAX, onCurveCacheSize } from '../src/point.js';
import { splitSecret, reconstruct, openStake } from '../src/shares.js';
import { clearBatch, pickClearing, CLEAR_SCAN_MAX, YES, NO, PRICE_SCALE, orderNetMsat } from '../src/order-book.js';
import { sha256bytes } from '../src/sha256.js';

// Reference O(P * N) clearing price finder (the exact original algorithm) for differential testing.
function refClearingPrice(orders, feeBps) {
  const book = orders.map((o) => (o.sell
    ? { ...o, sold: o.outcome, outcome: 1 - o.outcome, price: PRICE_SCALE - o.price, fixed: o.sharesMsat }
    : { ...o, net: typeof o.net === 'bigint' ? o.net : orderNetMsat(o.stakeMsat, feeBps) }));
  const sides = [book.filter((o) => o.outcome === YES), book.filter((o) => o.outcome === NO)];
  const demandAt = (o, q) => (q <= o.price ? (o.net * PRICE_SCALE) / q : 0n);
  const want = (o, q) => (o.fixed !== undefined ? (q <= o.price ? o.fixed : 0n) : demandAt(o, q));
  const candidates = [...new Set(book.map((o) => String(o.outcome === YES ? o.price : PRICE_SCALE - o.price)))].map(BigInt).sort((a, b) => (a < b ? -1 : 1));
  let best = null;
  for (const pi of candidates) {
    const q = [pi, PRICE_SCALE - pi];
    const d = sides.map((s, k) => s.reduce((t, o) => t + want(o, q[k]), 0n));
    const v = d[0] < d[1] ? d[0] : d[1];
    if (v === 0n) continue;
    const gap = d[0] > d[1] ? d[0] - d[1] : d[1] - d[0];
    if (!best || v > best.v || (v === best.v && gap < best.gap)) best = { pi, v, gap };
  }
  return { price: best ? best.pi : null, matchedMsat: best ? best.v : 0n };
}

test('#4908 clearBatch O(N log P) binary search matches O(P * N) reference on 400 randomized books + plateaus', () => {
  let seed = 0x12345678;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };

  for (let trial = 0; trial < 400; trial++) {
    const n = 1 + (rng() % 60);
    const feeBps = rng() % 500;
    const orders = [];
    for (let i = 0; i < n; i++) {
      const outcome = rng() & 1 ? YES : NO;
      const sell = (rng() % 5) === 0;
      // Include dense price clusters & extreme prices to trigger exact (v, gap) plateaus.
      const pricePick = rng() % 10;
      const price = pricePick === 0 ? 1n
        : pricePick === 1 ? PRICE_SCALE - 1n
        : BigInt(1 + (rng() % 20)) * (PRICE_SCALE / 25n);
      const id = `${trial.toString(16).padStart(4, '0')}${i.toString(16).padStart(4, '0')}`;
      if (sell) {
        orders.push({ id, outcome, sell: true, price, sharesMsat: BigInt(1000 + (rng() % 500000)) });
      } else {
        orders.push({ id, outcome, price, stakeMsat: BigInt(1000 + (rng() % 500000)) });
      }
    }
    const ref = refClearingPrice(orders, feeBps);
    const got = clearBatch({ orders, feeBps });
    assert.equal(got.price, ref.price, `trial ${trial}: price mismatch got=${got.price} ref=${ref.price}`);
    assert.equal(got.matchedMsat, ref.matchedMsat, `trial ${trial}: matchedMsat mismatch got=${got.matchedMsat} ref=${ref.matchedMsat}`);
  }
});

// OWNER RULING 2026-12-16 (#4908): the search keeps the scan as its fallback and is bit-identical to it - the whole answer
// (price, matched, every fill row), not only the price.
function randomBook(rng, trial, n) {
  const orders = [];
  for (let i = 0; i < n; i++) {
    const outcome = rng() & 1 ? YES : NO;
    const sell = (rng() % 5) === 0;
    const pricePick = rng() % 10;
    const price = pricePick === 0 ? 1n
      : pricePick === 1 ? PRICE_SCALE - 1n
      : pricePick < 6 ? BigInt(1 + (rng() % 20)) * (PRICE_SCALE / 25n)   // dense clusters: plateaus
      : BigInt(1 + (rng() % Number(PRICE_SCALE - 2n)));                  // spread: many candidates
    const id = `${trial.toString(16).padStart(4, '0')}${i.toString(16).padStart(4, '0')}`;
    if (sell) orders.push({ id, outcome, sell: true, price, sharesMsat: BigInt(1000 + (rng() % 500000)) });
    else orders.push({ id, outcome, price, stakeMsat: BigInt(1000 + (rng() % 500000)) });
  }
  return orders;
}

test('#4908 clearBatch: search, scan and auto give the bit-identical whole answer on 600 books of 1..400 orders', () => {
  let seed = 0x0badf00d;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  let searched = 0;
  for (let trial = 0; trial < 600; trial++) {
    const n = trial < 400 ? 1 + (rng() % 60) : 61 + (rng() % 340);
    const feeBps = rng() % 500;
    const orders = randomBook(rng, trial, n);
    const scan = clearBatch({ orders, feeBps }, { search: 'scan' });
    const binary = clearBatch({ orders, feeBps }, { search: 'binary' });
    const auto = clearBatch({ orders, feeBps });
    assert.deepEqual(binary, scan, `trial ${trial} (${n} orders): the search differs from the scan`);
    assert.deepEqual(auto, scan, `trial ${trial} (${n} orders): auto differs from the scan`);
    // a candidate is every limit as the price of YES it means; a sell is a buy of the other side at 1 - p
    const yesPrice = (o) => { const side = o.sell ? 1 - o.outcome : o.outcome; const p = o.sell ? PRICE_SCALE - o.price : o.price; return side === YES ? p : PRICE_SCALE - p; };
    const cands = new Set(orders.map((o) => String(yesPrice(o)))).size;
    if (cands > CLEAR_SCAN_MAX) searched++;
  }
  assert.ok(searched >= 100, `auto took the search path on ${searched} books only`);
});

test('#4908 pickClearing falls back to the scan when the demands it sees are not monotone', () => {
  // the demands run the wrong way (d0 rises, d1 falls): not a book clearBatch can build. The search alone would answer index 0
  // (nothing matched); the premise check sees the first two probes break it and the scan answers index 50 (500 matched).
  const pts = Array.from({ length: 100 }, (_, i) => {
    const d0 = BigInt(i * 10), d1 = BigInt(1000 - i * 10);
    const v = d0 < d1 ? d0 : d1, gap = d0 > d1 ? d0 - d1 : d1 - d0;
    return { pi: BigInt(i + 1), v, gap, d: [d0, d1] };
  });
  const evalAt = (i) => pts[i];
  assert.deepEqual(pickClearing(pts.length, evalAt, 'binary'), pickClearing(pts.length, evalAt, 'scan'));
  assert.deepEqual(pickClearing(pts.length, evalAt, 'auto'), pickClearing(pts.length, evalAt, 'scan'));
  assert.equal(pickClearing(pts.length, evalAt, 'binary').v, 500n);
  const throws = (i) => { if (i === 49) throw new Error('boom'); return pts[i]; };
  assert.throws(() => pickClearing(pts.length, throws, 'scan'));
});

test('#4908 Shamir reconstruct & openStake with EEA match exact preimage across thresholds and subsets', () => {
  for (const [needed, total] of [[2, 3], [3, 5], [5, 7]]) {
    const secret = new Uint8Array(randomBytes(32));
    secret[0] &= 0x7f; // strictly < FIELD
    const commitment = sha256bytes(secret);
    const coefficients = Array.from({ length: needed - 1 }, (_, i) => BigInt(101 + i * 97));
    const { shares } = splitSecret(secret, { needed, signerNodes: total, coefficients });

    // Reconstruct from non-contiguous subset
    const subset = shares.filter((_, idx) => idx !== 1).slice(0, needed);
    assert.deepEqual(reconstruct(subset, { needed, stakeCommitment: commitment }), secret);

    const opened = openStake(shares, { needed, stakeCommitment: commitment });
    assert.equal(opened.ok, true);
    assert.deepEqual(opened.preimage, secret);
    assert.equal(opened.refused, 0);
  }
});

test('#4908 onCurveX bounded LRU cache matches curve math and stays bounded under random key flood', () => {
  // Known edge cases: 0xff*32 (>= P) is false; generator G.x is true
  const ff32 = new Uint8Array(32).fill(0xff);
  assert.equal(onCurveX(ff32), false);
  const gx = Uint8Array.from(Buffer.from('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex'));
  assert.equal(onCurveX(gx), true);
  assert.equal(onCurveX(gx), true); // cache hit
  const compG = new Uint8Array(33);
  compG[0] = 0x02;
  compG.set(gx, 1);
  assert.equal(isCompressedPoint(compG), true);

  for (let i = 0; i < ON_CURVE_CACHE_MAX + 500; i++) {
    onCurveX(new Uint8Array(randomBytes(32)));
  }
  assert.ok(onCurveCacheSize() <= ON_CURVE_CACHE_MAX,
    `onCurveX cache size ${onCurveCacheSize()} exceeded max ${ON_CURVE_CACHE_MAX}`);
});
