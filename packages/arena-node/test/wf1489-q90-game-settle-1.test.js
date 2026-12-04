// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-game-settle-1 (malicious game author): a game's OWN donation set (the one its signed manifest names by
// gameDonationSetId, carried in its plugin package as `donationSet`) has no bound on its recipients. The network's sets
// were bounded after #3051/#3148 (network-check.js NETWORK_PACKAGE_MAX_SET_BYTES), the game's were not: a developer signs
// a set of 65535 key recipients (one holding all 10000 bps, the rest 0 bps - donationSetStands allows a 0 share), and every
// paid entry of that game makes the seat's verifyDonationOutputs -> donationOutputsExpected -> splitTwoSets ->
// donationSetStands lift every one of those keys with a BigInt square root on the seat's main thread, before the
// federation is asked anything. Again at every settlement split of every entry (lock-settlement.js splitDonation).
//
// SAFE BEHAVIOUR: a game's donation set is bounded like the network's (refused when it is signed / hosted), or the check of
// one entry's donation finishes well inside ASK_MS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';

import { verifyDonationOutputs } from '../src/stake-lock-signer-node.js';
import { donationSetId, encodeDonationSet } from '../../arena-protocol/src/donation.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const ASK_MS = 2000;
const N = 65535;

function bigGameSet() {
  const out = [];
  const sk = new Uint8Array(32);
  for (let i = 1; i <= N; i++) {
    sk[28] = (i >>> 24) & 255; sk[29] = (i >>> 16) & 255; sk[30] = (i >>> 8) & 255; sk[31] = i & 255;
    out.push({ recipientPk: secp256k1.getPublicKey(sk, true), shareBps: i === 1 ? 10000 : 0, label: '' });
  }
  return out;
}

test('a game donation set of 65535 recipients is refused, or one entry\'s donation check is quick', async () => {
  const game = bigGameSet();
  const network = [{ recipientPk: pointKey(0x02, 0xa1), shareBps: 10000, label: 'protocol' }];
  let signable = true, bytes = 0;
  try { bytes = encodeDonationSet(game).length; donationSetId(game); } catch { signable = false; }
  if (!signable) return;   // bounded at the encoder: the safe behaviour
  console.log(`a game donation set of ${N} recipients encodes (${bytes} bytes) and has an id`);

  const entry = { donationMsat: 2000n, roundId: new Uint8Array(32), playerPubkey: new Uint8Array(32).fill(7),
    donationOutpoints: [{ txid: new Uint8Array(32).fill(1), outIdx: 0 }, { txid: new Uint8Array(32).fill(2), outIdx: 0 }] };
  const port = { status: async () => null, contractId: async () => 'x' };
  const round = { donationOutputAt: () => null };
  const t = Date.now();
  const r = await verifyDonationOutputs({ round, port, entry, entryIdBytes: new Uint8Array(32).fill(9),
    recipients: { network, game }, federationId: 'f' });
  const ms = Date.now() - t;
  console.log(`verifyDonationOutputs held the seat ${ms} ms for one entry (${r.ok ? 'ok' : r.why})`);
  assert.ok(ms < ASK_MS, `one entry's donation check over a ${N}-recipient game set held the seat's thread ${ms} ms (ASK_MS ${ASK_MS})`);
});
