// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Preloaded into a tool's own process (node --import): when the tool stops, this writes to TAG_PROBE_OUT the tag switch the tool named
// and what that process signs under it - a gateway claim, duty tickets and founding ids on both sides of testnet4's point. The tools
// reach their own tag use only on a full chain and federation; this signs with the module instance they named their network in.
import { writeFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { tagSwitch } from '../../arena-protocol/src/tag-switch.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { dutyTicket } from '../../arena-protocol/src/duty.js';
import { foundingId } from '../../arena-protocol/src/guardian-founding.js';

const secret = new Uint8Array(32).fill(9);
const hex = (b) => Buffer.from(b).toString('hex');
const CLAIM = { node: hex(schnorr.getPublicKey(secret)), federationId: 'ab'.repeat(32), gatewayUrl: 'https://gw.example/',
  lightningPubkey: `02${'cd'.repeat(32)}`, capacitySats: 1, pegInSats: 1, atMs: Date.parse('2026-12-01T00:00:00Z') };

process.on('exit', () => {
  let seen;
  try {
    const k = new Uint8Array(32).fill(7), seed = new Uint8Array(32).fill(3);
    seen = { tagSwitch: tagSwitch(), claim: signGatewayClaim(CLAIM, (h) => schnorr.sign(h, secret, new Uint8Array(32))),
      duty: [497904, 497905].map((slot) => dutyTicket(new Uint8Array(32), slot, k).toString(16)),
      founding: [157063, 157064].map((h) => hex(foundingId(seed, h))) };
  } catch (e) { seen = { error: e.message }; }
  writeFileSync(process.env.TAG_PROBE_OUT, JSON.stringify(seen));
});
