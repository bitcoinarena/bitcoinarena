// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test'; import assert from 'node:assert/strict';
import { readable } from './daily.mjs';
test('owner 2026-12-20: page lines say where, the wallet and what the page says - also without a player tag', () => {
  assert.equal(readable('#5112 21:18:04Z 600s PAGE https://seat5.testnet.bitcoinarena.io/site/ :: ♥ Donate Docs Feedback Get 300 sats UI 2026.2.0-rc.5 ← 3,000 sat ⚙ ☰ 3,000 sat 105 arriving ⚙ ☰ Console BITCOIN ARENA Bitcoin Up or Down This window’s market'),
    'in the lobby on seat5 · wallet 3,000 sat (+105 arriving) · Bitcoin Up or Down This window’s market');
  assert.equal(readable('#5112 21:20:02Z 700s PAGE https://seat1.testnet.bitcoinarena.io/play/0401 :: ← Arena Bitcoin Up or Down▲▼ PAID Compact Advanced BTC up or down'),
    'in the game on seat1 · Bitcoin Up or Down▲▼ PAID Compact Advanced BTC up or down');
  assert.equal(readable('#5112 20:23:10Z 200s A PAGE https://seat2.testnet.bitcoinarena.io/site/ :: ♥ Donate Docs ← – sat ⚙ ☰ – sat ⚙ ☰ BITCOIN ARENA Orange Pill Run Free'),
    'A: in the lobby on seat2 · wallet still opening · Orange Pill Run Free');
});
