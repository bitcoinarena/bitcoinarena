// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4759 (audit wf20-c1-outsider-faucet-1)
// wf20 c1 outsider/faucet 1 (gap in #4092): a stranger who read a public open RPS round id taps it first with one fresh key from each of
// OPPONENT_TAP_KEYS IPv4 /24s (Tor exits, VPS) and re-posts the row. The real player's own verified tap from a ninth network is then dropped:
// no network holds more than one key, so the "network holding the most" rule (#4092) never pushes one out, and the test opponent's
// known-player fast path never sees the player's key.
// Safe behaviour: a verified tap from a network holding no key of the row is kept (one key per network at least).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { opponentWant, opponentWants, OPPONENT_TAP_KEYS } from '../src/faucet.js';
import { presenceId } from '../../arena-protocol/src/match.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const hex = (b) => Buffer.from(b).toString('hex');
const freshKey = () => (schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey());
const tapOf = (round, priv = freshKey()) => { const key = hex(schnorr.getPublicKey(priv)); return { key, sig: hex(schnorr.sign(presenceId({ roundId: fromHex(round), identityKey: fromHex(key) }), priv)) }; };
const round = 'ab'.repeat(32);

test('a real player\'s verified tap from a new network is kept after strangers tapped first from one key per network', () => {
  const wants = new Map();
  for (let i = 0; i < OPPONENT_TAP_KEYS; i++) opponentWant(wants, round, 1000 + i, tapOf(round), `198.51.${100 + i}.9`);
  const player = tapOf(round);
  opponentWant(wants, round, 2000, player, '203.0.113.7');
  const row = opponentWants(wants, 2100).find((x) => x.round === round);
  assert.ok(row.tapKeys.includes(player.key), `the player's tap key is dropped: the row keeps only the ${row.tapKeys.length} strangers' keys`);
});
