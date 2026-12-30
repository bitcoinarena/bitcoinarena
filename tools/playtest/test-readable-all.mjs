// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readable } from './daily.mjs';
const R = (x) => readable('#5112 21:00:00Z 10s ' + x);
test('owner 2026-12-20: the frequent step lines of every game read as plain words', () => {
  assert.equal(R('REQFAIL GET https://seat-host.internal/price-samples?round=ab&since=1 net::ERR_FAILED'), 'a request failed: price-samples from a private address (ERR_FAILED)');
  assert.equal(R('HTTP 403 GET https://seat3.testnet.bitcoinarena.io/transcript?round=ab'), 'transcript from seat3 answered 403');
  assert.equal(R('ROUND 0401aabbccdd start 2026-12-20T21:15:00.000Z end 2026-12-20T21:30:00.000Z free false'), 'round 0401aabb from 21:15 to 21:30Z, paid');
  assert.equal(R('A clicked Verify later'), 'A: backup check skipped (verify later)');
  assert.equal(R('B MOVED Paper'), 'B: chose Paper');
  assert.equal(R('A #5121 faucet before null after null NOT funded'), 'A: faucet: nothing sent (balance not read yet)');
  assert.equal(R('rounds of orange-pill-run 1 candidates 1'), 'found 1 listed round(s) of orange-pill-run, 1 to join');
  assert.equal(R('A joined by itself (its tile) the page picked d83ce77209387ffa'), 'A: joined round d83ce772 from its tile');
  assert.equal(R('B LIMIT set: price 50 shares 2 expires at the close'), 'B: limit order set, price 50, 2 shares');
  assert.equal(R('B CONFIRMED (overlay)'), 'B: order confirmed');
  assert.equal(R('A clicked Play the page picked undefined'), 'A: pressed Play');
  assert.equal(R('WEBGL {"webgl2":true,"renderer":"x"}'), 'the browser has WebGL 2');
});
