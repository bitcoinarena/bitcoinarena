// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c2-page-attest-1: the hosted Up or Down client (#4414) takes the price now from the FULLEST unsigned GET /book -
// the very pattern #3023 removed from the login page. One seat of 7 that pads its book with one extra made-up batch sets the
// tap's market order limit (price now + 10c): a fake 89,999 makes the limit 99,999 (the player pays up to ~1 sat a share on a
// 50/50 window), a fake 1 makes it 10,001 (the order never fills at the real 50c). Safe: the price is the one most seats hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function sandbox() {
  const W = {};
  for (const f of ['tools/hosted-games/hosted.js', 'tools/hosted-games/updown.js']) runInNewContext(readFileSync(join(ROOT, f), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  return W;
}

test('#4769 one hostile seat out of 7 does not set the hosted Up/Down order price with one padded batch', () => {
  const U = sandbox().ARENA_UPDOWN;
  const honest = { batches: [{ price: '49000' }, { price: '50000' }] };
  const hostileHigh = { batches: [{ price: '49000' }, { price: '50000' }, { price: '89999' }] };
  const hostileLow = { batches: [{ price: '49000' }, { price: '50000' }, { price: '1' }] };
  const six = Array.from({ length: 6 }, () => JSON.parse(JSON.stringify(honest)));
  const high = U.priceNow([...six, hostileHigh], 0);
  const low = U.priceNow([...six, hostileLow], 0);
  const most = (x) => Math.ceil(x.size * x.price / 100000 * 1.01);
  console.log('price now with the hostile high book:', high, '-> order limit', U.marketOrderOf({ side: 0, priceNow: high, stakeSats: 1000, nowMs: 0, most }).price);
  console.log('price now with the hostile low book:', low, '-> order limit', U.marketOrderOf({ side: 0, priceNow: low, stakeSats: 1000, nowMs: 0, most }).price);
  assert.equal(high, 50000, 'six seats hand 50000: one seat\'s extra batch must not move the price now');
  assert.equal(low, 50000, 'six seats hand 50000: one seat\'s extra batch must not move the price now');
});

test('#4769 a book one seat alone hands sets no price: half the scale, unless that seat is the whole committee', () => {
  const U = sandbox().ARENA_UPDOWN;
  const a = { batches: [{ price: '61000' }] }, b = { batches: [{ price: '61000' }, { price: '64000' }] };
  assert.equal(U.priceNow([a, b], 0), 50000, 'two seats that differ: no price both hand');
  assert.equal(U.priceNow([b], 0, 7), 50000, 'one answer of 7 seats');
  assert.equal(U.priceNow([b], 1, 1), 36000, 'the only seat of a one-seat committee');
  assert.equal(U.priceNow([a, b, JSON.parse(JSON.stringify(b))], 0, 7), 64000, 'two seats hand the same book');
  assert.equal(U.priceNow([a, a, b, b], 0, 7), 64000, 'a tie of agreeing groups goes to the fuller book');
});
