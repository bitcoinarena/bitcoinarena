// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5991: the dashboard's step lines - a player's words, no console noise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readable } from './daily.mjs';
test('step lines become readable, noise is dropped', () => {
  assert.equal(readable('#5112 18:05:35Z 7s A pick index 1 seat3 ["✓seat570 ms"]'), 'A: picked seat3 as home base');
  assert.equal(readable('#5112 18:05:39Z 12s A create clicked seat3 t51129db9d65c'), 'A: creating a wallet');
  assert.equal(readable('#5112 18:05:46Z 19s A at https://seat3.testnet.bitcoinarena.io/site/verify-sw.html 6s after create'), 'A: on seat3, 6s after the wallet');
  assert.equal(readable('#5112 18:06:49Z 82s ROUND 32e70192f9429baa start 2026-12-20T18:07:00.000Z free false'), 'round 32e70192 starts 18:07Z, paid');
  assert.equal(readable('#5112 18:06:50Z 83s A clicked Play, the page picked undefined'), 'A: pressed Play');
  assert.equal(readable('#5112 18:05:39Z 12s A console [arena] census checked'), null);
  assert.equal(readable('#5112 18:05:44Z 16s SHOT /x/01-A-words.png'), null);
  assert.equal(readable('plain chrome noise'), null);
});
