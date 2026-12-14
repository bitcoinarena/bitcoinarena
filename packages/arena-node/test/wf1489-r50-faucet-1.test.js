// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r50 faucet-1 (find-only): #3729 lists every verified tap key so a stranger's extra tap "must not cost a known player the fast path"
// (rps-opponent.mjs). A row keeps at most OPPONENT_TAP_KEYS keys, first come - a stranger who reads the public round id and taps it with
// OPPONENT_TAP_KEYS fresh keys before the real player fills the row, and the real (KNOWN) player's own signed tap is never listed.
// Safe behaviour: a real player's signed tap is listed whatever strangers tapped before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { opponentWant, opponentWants, OPPONENT_TAP_KEYS } from '../src/faucet.js';
import { tapKeysOf } from '../src/opponent-trigger.js';
import { presenceId } from '../../arena-protocol/src/match.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const hex = (b) => Buffer.from(b).toString('hex');
const freshKey = () => (schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey());
const tapOf = (round, priv = freshKey()) => { const key = hex(schnorr.getPublicKey(priv)); return { key, sig: hex(schnorr.sign(presenceId({ roundId: fromHex(round), identityKey: fromHex(key) }), priv)) }; };
const round = 'ef'.repeat(32);

test('r50-faucet-1: a stranger\'s OPPONENT_TAP_KEYS taps first do not keep the real player\'s tap key off the row', () => {
  const wants = new Map();
  // the stranger, one /64, taps the public round id with fresh keys
  for (let i = 0; i < OPPONENT_TAP_KEYS; i++) opponentWant(wants, round, 1000 + i, tapOf(round), '2001:db8:1:2::1');
  // the real player (a KNOWN key at the test opponent) taps its own table
  const player = tapOf(round);
  opponentWant(wants, round, 2000, player, '203.0.113.7');
  const row = opponentWants(wants, 2100).find((x) => x.round === round);
  const known = new Set([player.key]);
  assert.ok(tapKeysOf(row).some((t) => known.has(t)), `the known player's tap key is not on the row: ${row.tapKeys.length} keys, all the stranger's - the bot's fast path (rps-opponent.mjs line 331) never fires`);
});
