// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4711 (wf1489 a20 d1-reorg-donate-1): an item on the reserves' terms is split by the page at today's fees (no height, no fees in force), while every
// seat checks it against feesAtHeight(its own chain tip) (server.js POST /item-purchase `fees: feesAtHeight(height)`). Once an accepted fee
// proposal is in force at the seats' tip - or for a seat whose tip is one block either side of its activation height - the paid purchase is
// refused after the sats went out. SAFE: buyItem pays only a purchase the seats, checking at the fees in force at their tip, keep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buyItem } from '../src/item-buy.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodePurchase, purchaseStands } from '../../arena-protocol/src/purchase.js';
import { FEES_TODAY, feesAt } from '../../arena-protocol/src/fee-proposal.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792090683000;
const NODES = [b32(0x31), b32(0x32), b32(0x33)];
const NODE_KEYS = NODES.map((s) => schnorr.getPublicKey(s));
const DRAWN = async () => ({ keys: new Set(NODE_KEYS.map(toHex)), threshold: 2 });
const V4 = { gameName: 'nextblock', gameDevPubkey: b32(0xde), version: 4, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: b32(1), configs: [b32(0x10)] }], runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 5,
  clients: [b32(0xc1)], gameDonationSetId: b32(0xd0), requiredProtocolVersion: RESERVES_VERSION,
  items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], signature: new Uint8Array(64) };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const BUYER = b32(0x77);
const player = { pubkey: schnorr.getPublicKey(BUYER), sign: (d) => schnorr.sign(d, BUYER) };
const ROUND = b32(0x5a);
const FED = 'fe'.repeat(32);
const RESERVE = pk33(0xc3);
const SEATS = ['https://s1', 'https://s2', 'https://s3', 'https://s4', 'https://s5', 'https://s6', 'https://s7'];
const finals = NODES.map((s) => signFinalSig({ roundId: ROUND, entryId: b32(1), runId: b32(2), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(NOW - 3600000) }, (d) => schnorr.sign(d, s)));

// an accepted fee proposal (a vote of the network) activating at height 120000: nodes 45 %, reserves 15 %, devs 40 %
const ACCEPTED = [{ proposal: 'ab'.repeat(32), activationHeight: 120000, fees: { ...FEES_TODAY, itemNodesPct: 45, itemReservesPct: 15 } }];
const TIP = 120001;   // the seats' chain tip: one block past the activation

// the seats' GET /fees: the set in force at their tip (server.js), or `feesAnswer` when given (null: the door is not there)
function seats({ feesAnswer } = {}) {
  const answers = [];
  const fetch = async (url, o = {}) => {
    if (url.includes('/fees')) {
      if (feesAnswer === null) return { ok: false, status: 404, text: async () => 'no' };
      const a = feesAnswer || { tip: TIP, inForce: feesAt({ height: TIP, accepted: ACCEPTED }), today: FEES_TODAY };
      const b = new TextEncoder().encode(JSON.stringify(a));
      return new Response(b, { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (url.endsWith('/reserves')) return { ok: true, json: async () => ({ federations: [{ federationId: FED, key: toHex(RESERVE) }] }) };
    if (url.includes('/served?')) return { ok: true, json: async () => ({ held: [{ roundId: toHex(ROUND), committee: NODE_KEYS.map(toHex), finals: finals.map(toHex), contract: 'cc' }] }) };
    if (url.endsWith('/item-purchase')) {
      // the seat's own check, as server.js runs it: purchaseStands at feesAtHeight(chain tip)
      const j = JSON.parse(o.body);
      const p = { ...decodePurchase(fromHex(j.purchase)), signature: fromHex(j.signature) };
      const served = { fromMs: p.servedFromMs, toMs: p.servedToMs, nodes: NODE_KEYS.map((k) => ({ key: toHex(k), rounds: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)), root: toHex(p.servedRoot) };
      const st = purchaseStands(p, { manifest: V4, networkSet: NET, gameSet: NET, served, verify, reserveKey: RESERVE, fees: feesAt({ height: TIP, accepted: ACCEPTED }) });
      answers.push(st);
      return st.ok ? { ok: true, status: 200, text: async () => '' } : { ok: false, status: 422, text: async () => st.why };
    }
    throw new Error(`no such door ${url}`);
  };
  return { fetch, answers };
}

const walletOf = (paid) => ({
  paySubmit: async (json) => { const outs = JSON.parse(json); paid.push(outs); return JSON.stringify({ txid: '9a'.repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })) }); },
  lockAccepted: async (s) => { const j = JSON.parse(s); return JSON.stringify({ donations: j.outputs.map((o) => ({ ...o, ids_match: true })) }); },
});
const buy = (fetch, wallet) => buyItem({ drawnOf: DRAWN, manifest: V4, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet, federationId: FED, player, seats: SEATS, fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex) });

test('kanban #4711: after a fee vote is in force at the seats\' tip, the item the page pays is one every seat keeps', async () => {
  const paid = [];
  const { fetch, answers } = seats();
  const r = await buy(fetch, walletOf(paid));
  const refused = answers.filter((a) => !a.ok).map((a) => a.why);
  assert.equal(paid.length, 1, `the page pays once: ${JSON.stringify({ ok: r.ok, step: r.step, why: r.why })}`);
  assert.equal(refused.length, 0, `every seat keeps the paid record: ${refused[0]}`);
  assert.ok(answers.length >= 2);
  assert.equal(r.ok, true, r.why);
  // nodes 45 % of 500 sat to the served nodes (here 3 keys), reserves 15 %: 75 sat
  assert.equal(r.reserveMsat, 75000n);
});

test('kanban #4711: without the seats agreeing on the fees in force, nothing is paid', async () => {
  for (const feesAnswer of [null, { tip: TIP, inForce: null }]) {
    const paid = [];
    const { fetch } = seats({ feesAnswer });
    const r = await buy(fetch, walletOf(paid));
    assert.equal(paid.length, 0, 'nothing paid');
    assert.equal(r.ok, false);
    assert.equal(r.step, 'fees', r.why);
  }
});
