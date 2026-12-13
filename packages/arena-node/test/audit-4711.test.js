// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4711 (wf1489 a20 d1-reorg-donate-1), the seat's half: an item on the reserves' terms is split by the page at the fees in force as
// most seats name them (GET /fees); a seat a block or a few either side of an accepted fee change's activation checked it at its own tip's
// set alone and refused the paid record. keepItemPurchase now also takes the sets in force near its tip (`feeSets`, server.js) - and still
// refuses a split no such set makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { keepItemPurchase } from '../src/item-purchase-seat.js';
import { purchaseOutputsReserves, purchaseId } from '../../arena-protocol/src/purchase.js';
import { gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { SERVED_WINDOW_MS } from '../../arena-protocol/src/served-nodes.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const SECRET = b32(0x77), BUYER = schnorr.getPublicKey(SECRET);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const V4 = { gameName: 'nextblock', gameDevPubkey: b32(0xde), version: 4, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: b32(1), configs: [b32(0x10)] }], runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 5,
  clients: [b32(0xc1)], gameDonationSetId: b32(0xd0), requiredProtocolVersion: RESERVES_VERSION,
  items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], signature: new Uint8Array(64) };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const NODES = Array.from({ length: 3 }, (_, i) => ({ key: (i + 1).toString(16).padStart(2, '0').repeat(32), rounds: 1 }));
const RESERVE = pk33(0xc3);
const TO = 1792090683000n, FROM = TO - BigInt(SERVED_WINDOW_MS);
const SERVED = { fromMs: FROM, toMs: TO, nodes: NODES, root: 'ab'.repeat(32) };
const VOTED = Object.freeze({ ...FEES_TODAY, itemNodesPct: 45, itemReservesPct: 15 });
const OTHER = Object.freeze({ ...FEES_TODAY, itemNodesPct: 50, itemReservesPct: 10 });

function bought(fees) {
  const { outputs } = purchaseOutputsReserves({ priceSat: 500n, servedKeys: NODES.map((n) => n.key), networkSet: NET, gameSet: NET, devsPct: 40, reserveKey: RESERVE, fees });
  const p = { gameDevPubkey: V4.gameDevPubkey, gameName: 'nextblock', itemId: 'large-truck', priceSat: 500n, devsPct: 40, gameId: gameIdOf(V4), reserveKey: RESERVE,
    playerPubkey: BUYER, federationId: b32(0xfe), txid: b32(0x7a), servedFromMs: FROM, servedToMs: TO, servedRoot: b32(0xab),
    outputs: outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })), boughtAtMs: TO + 60000n };
  return { ...p, signature: schnorr.sign(purchaseId(p), SECRET) };
}
// no federation port: a purchase that stands answers 503 (cannot check its outputs), one that does not stand 422
const keep = (p, extra) => keepItemPurchase({ p, manifest: V4, networkSet: NET, gameSet: NET, served: SERVED, port: null, db: openStore(':memory:'), verify, reserveKey: RESERVE, ...extra });

test('kanban #4711: split at the voted fees, a seat whose tip is still below the activation takes it from the set in force a block above', async () => {
  const p = bought(VOTED);
  const before = await keep(p, { fees: FEES_TODAY });
  assert.equal(before.status, 422, 'at its tip\'s set alone it is not the split');
  const after = await keep(p, { fees: FEES_TODAY, feeSets: [VOTED] });
  assert.equal(after.status, 503, `it stands under the near set (only the federation check is left): ${after.why}`);
});

test('kanban #4711: a split no fee set near the tip makes is still refused', async () => {
  const p = bought(OTHER);
  const r = await keep(p, { fees: VOTED, feeSets: [FEES_TODAY] });
  assert.equal(r.status, 422, r.why);
});
