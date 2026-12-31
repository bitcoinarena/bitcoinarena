// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7968: a node that never said yes to a purchase and holds another list keeps it once enough other nodes have signed their yes.
// At the door POST /item-purchase. A test node reads no federation reserve key, so keepItemPurchase is handed one; all else is the node's own.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Roster } from '../src/roster.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { testDevKey } from './plugins/sign.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { NEXTBLOCK, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { MANIFEST_V3 } from '../../nextblock/plugin/nextblock-v3.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_KEYS_REGTEST as KEYS } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId, vestedShares } from '../../arena-protocol/src/donation.js';
import { encodePurchase, decodePurchase, purchaseId, purchaseImage, purchaseOutputsReserves, purchaseCheckDigest } from '../../arena-protocol/src/purchase.js';
import { servedNodesRoot } from '../../arena-protocol/src/served-nodes.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const RESERVE = Uint8Array.from([0x02, ...b32(0xc3)]);
const real = await import('../src/item-purchase-seat.js');
mock.module('../src/item-purchase-seat.js', { namedExports: { ...real, keepItemPurchase: (a) => real.keepItemPurchase({ ...a, reserveKey: RESERVE }) } });
// after the mock: the fixture loads server.js itself
const { serve } = await import('../src/server.js');
const { opts } = await import('./window-fixture.js');

const DEV = testDevKey('items dev 4020');
const { signature: _s, ...BODY } = MANIFEST_V3;
const MANIFEST = signManifest({ ...BODY, gameDevPubkey: DEV.pubkey, parentManifestId: new Uint8Array(32), version: 1, requiredProtocolVersion: RESERVES_VERSION }, DEV);
const GAME = { ...NEXTBLOCK, manifest: MANIFEST, gameId: gameIdOf(MANIFEST) };
const CENSUS_HEIGHT = 900000;
const secretOf = (i) => b32(0x90 + i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3, gameId: GAME.gameId, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(KEYS.recipients), censusHeight: CENSUS_HEIGHT, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: RESERVES_VERSION, nodes: [0, 1, 2].map((i) => fromHex(keyOf(i))),
};
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const held = new Map();
const fed = { status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) };

// a purchase paid on a list this node does not have: two rounds, the census' first three nodes
function bought(txid) {
  const to = Date.now() - 60000, from = to - 86400000;
  const nodes = [0, 1, 2].map((i) => ({ key: keyOf(i), rounds: 2 }));
  const rec = { gameDevPubkey: DEV.pubkey, gameName: MANIFEST.gameName, itemId: 'large-truck', priceSat: 500n, devsPct: 40, gameId: GAME.gameId, reserveKey: RESERVE, drawn: true, series: true,
    playerPubkey: schnorr.getPublicKey(b32(0x77)), federationId: TEST_FEDERATION_ID, txid: b32(txid), servedFromMs: BigInt(from), servedToMs: BigInt(to),
    servedRoot: servedNodesRoot({ fromMs: from, toMs: to, nodes }), boughtAtMs: BigInt(Date.now() - 1000),
    outputs: purchaseOutputsReserves({ priceSat: 500n, servedKeys: nodes.map((n) => n.key), networkSet: vestedShares(KEYS.recipients, CENSUS_HEIGHT), gameSet: GAME.donationSet, devsPct: 40, reserveKey: RESERVE })
      .outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })) };
  const p = decodePurchase(encodePurchase(rec));
  for (const o of p.outputs) held.set(`${toHex(p.txid)}:${o.outIdx}`, cid(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: purchaseImage(p) })));
  return { p, body: { purchase: toHex(encodePurchase(rec)), signature: toHex(schnorr.sign(purchaseId(rec), b32(0x77))), nodes } };
}
const yesOf = (i, over) => ({ node: keyOf(i), signature: toHex(schnorr.sign(purchaseCheckDigest(over), secretOf(i))) });
const yeses = (n, over) => Array.from({ length: n }, (_, i) => yesOf(i, over));

test('a purchase 5 of 7 nodes said yes to is kept by a node that did not, and goes on with the yeses; 4 are not enough', async (t) => {
  t.mock.method(Roster.prototype, 'censusFor', () => ({ ok: true, height: CENSUS_HEIGHT, entries: Array.from({ length: 7 }, (_, i) => ({ pubkey: fromHex(keyOf(i)), bondSats: 50000n, advert: { declares: { bondMinSats: 50000n } } })) }));
  const seen = [], handed = [];
  const srv = createServer((req, res) => {
    let b = ''; req.on('data', (x) => { b += x; });
    req.on('end', () => {
      seen.push(`${req.method} ${new URL(req.url, 'http://x').pathname}`);
      if (req.method === 'POST' && req.url === '/item-purchase') handed.push(JSON.parse(b));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url.startsWith('/served') ? '{"held":[]}' : '{"kept":"new"}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const start = async () => {
    const store = openStore(':memory:');
    new Round(store, () => Date.now(), { plugins: [GAME] }).open(contract);
    // the chain view the census height is found in (the census itself is the mock above): without a block there a round says nothing
    const view = { firstHeight: CENSUS_HEIGHT, blocks: [{ header: new Uint8Array(80) }] };
    return serve(store, { port: 0, ...opts, chainFor: () => view, plugins: [GAME], donationSets: [KEYS], stakeLocks: fed, inForceAt: () => RESERVES_VERSION, peers: [`http://127.0.0.1:${srv.address().port}`] });
  };
  const hand = async (d, body) => { const res = await fetch(`http://127.0.0.1:${d.port}/item-purchase`, { method: 'POST', body: JSON.stringify(body) }); return [res.status, await res.text()]; };
  let node = null, next = null;
  try {
    node = await start();
    const { p, body } = bought(0x61);
    const good = yeses(5, p);
    for (const [what, x] of [['4 yeses', { checked: yeses(4, p) }], ['one node twice', { checked: [...yeses(4, p), yesOf(0, p)] }],
      ['a false signature', { checked: [...yeses(4, p), { ...yesOf(4, p), signature: yesOf(3, p).signature }] }], ['a key outside the census', { checked: [...yeses(4, p), yesOf(20, p)] }],
      ['yeses over another price', { checked: yeses(5, { ...p, priceSat: 501n }) }], ['yeses over another root', { checked: yeses(5, { ...p, servedRoot: b32(9) }) }],
      ['nodes that do not give the root', { checked: good, nodes: body.nodes.slice(1) }], ['no nodes', { checked: good, nodes: undefined }]]) {
      seen.length = 0;
      const [status, why] = await hand(node, { ...body, ...x });
      assert.equal(status, 422, `${what}: ${why}`);
      assert.ok(seen.includes('GET /served'), `${what}: judged as before, by asking the others`);
    }
    seen.length = 0; handed.length = 0;
    const [status, said] = await hand(node, { ...body, checked: good });
    assert.equal(status, 200, said);
    assert.equal(JSON.parse(said).kept, 'new');
    assert.equal(seen.includes('GET /served'), false, 'the yeses passed the list: no node was asked');
    for (let i = 0; i < 50 && !handed.length; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual(handed[0]?.checked, good, 'the hand-on carries the yeses');
    assert.deepEqual(handed[0]?.nodes, body.nodes);
    next = await start();
    const [again, what] = await hand(next, handed[0]);
    assert.equal(again, 200, what);
    assert.equal(JSON.parse(what).kept, 'new');
  } finally { if (node) await node.close(); if (next) await next.close(); await new Promise((r) => srv.close(r)); }
});
