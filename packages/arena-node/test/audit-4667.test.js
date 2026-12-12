// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4667 (wf20 d1 outsider/donate 1): POST /donation-gift is open to anyone. A stranger mints a fresh donor key per request and signs a
// zap (target 2, one output to refundKeyOf(any identity), the exact split) naming a made-up transaction: every local check of
// giftStands passes (his own signature, the split), and keepDonationGift then asks the federation (port.status, and the
// contract id run) for every such junk gift - no per-seat budget, as #2752/#4298 gave POST /lock. Each costs a read on the
// stake-lock lane every honest stake and fee check waits in.
// SAFE: a seat asks the federation for at most a bounded number of unpaid gifts a second (the lockless-probe budget is 16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { keepDonationGift } from '../src/donation-gift-seat.js';
import { donationGiftId, giftOutputs, playerGiftRecipients, GIFT_TO_PLAYER } from '../../arena-protocol/src/donation-gift.js';

const NOW = 1792240000000;
const verify = (s, m, k) => schnorr.verify(s, m, k);

test('a stranger\'s junk self-signed zaps (fresh keys, made-up txids) are not each a federation read', async () => {
  const db = openStore(':memory:');
  let statusAsks = 0, idAsks = 0;
  const port = { status: async () => { statusAsks++; return { blockCount: 1, stored: null }; }, contractId: async () => { idAsks++; return 'x'; } };
  const player = schnorr.getPublicKey(new Uint8Array(32).fill(0x42));
  const recipients = playerGiftRecipients(player);
  const N = 200;
  let refused = 0;
  for (let i = 0; i < N; i++) {
    const secret = new Uint8Array(randomBytes(32));
    const body = { target: GIFT_TO_PLAYER, gameDevPubkey: player, gameName: '', donor: schnorr.getPublicKey(secret), federationId: new Uint8Array(32).fill(0xfe),
      txid: new Uint8Array(randomBytes(32)), totalMsat: 1000n, outputs: giftOutputs({ totalMsat: 1000n, recipients }).map((o, j) => ({ outIdx: j, pk: o.pk, msat: o.msat })), atMs: BigInt(NOW) };
    const g = { ...body, signature: schnorr.sign(donationGiftId(body), secret) };
    const r = await keepDonationGift({ g, recipients, port, db, verify, keepRows: () => {}, nowMs: NOW });
    if (!r.ok) refused++;
  }
  assert.equal(refused, N, 'none of the junk gifts is kept');
  console.log(`federation status reads: ${statusAsks}, contract id runs: ${idAsks}, for ${N} junk gifts in one second`);
  assert.ok(statusAsks <= 16, `a seat asked the federation ${statusAsks} times for ${N} unpaid junk gifts in one second (budget 16, as #4298)`);
});
