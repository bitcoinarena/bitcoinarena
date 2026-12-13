// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4811 (wf20 d2-update-donate-1): a game update (new manifest version, new item price) lands between an item's payment and its record.
// The paid write-ahead record keeps no price; the next Buy press finishes it from the NEW manifest, so the signed purchase record
// names the new price over outputs that paid the old one - a record no seat can keep, under any version: paid, item never delivered.
// SAFE: the record finished after an update names what was paid, and stands against the version it was paid under.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buyItem } from '../src/item-buy.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodePurchase, purchaseStands, purchaseId } from '../../arena-protocol/src/purchase.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const NODE_KEYS_HEX = () => NODE_KEYS.map((k) => toHex(k));
const DRAWN = async () => ({ keys: new Set(NODE_KEYS_HEX()), threshold: 2 });
const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792090683000;
const NODES = [b32(0x31), b32(0x32), b32(0x33)];
const NODE_KEYS = NODES.map((s) => schnorr.getPublicKey(s));
const V1 = { gameDevPubkey: b32(0xde), gameName: 'nextblock', version: 1, items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: 10 };
// the developer's update: same key, same name, next version, the item's price raised
const V2 = { ...V1, version: 2, items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 600n, unlock: b32(0xa1) }] };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const BUYER = b32(0x77);
const player = { pubkey: schnorr.getPublicKey(BUYER), sign: (d) => schnorr.sign(d, BUYER) };
const ROUND = b32(0x5a);
const finals = NODES.map((s) => signFinalSig({ roundId: ROUND, entryId: b32(1), runId: b32(2), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(NOW - 3600000) }, (d) => schnorr.sign(d, s)));

function seats() {
  const posted = [];
  const fetch = async (url, o = {}) => {
    if (url.includes('/served?')) return { ok: true, json: async () => ({ held: [{ roundId: toHex(ROUND), committee: NODE_KEYS.map(toHex), finals: finals.map(toHex), contract: 'cc' }] }) };
    if (url.endsWith('/item-purchase')) { posted.push(JSON.parse(o.body)); return { ok: true, status: 200, text: async () => 'kept' }; }
    throw new Error(`no such door ${url}`);
  };
  return { fetch, posted };
}

test('an item paid under version 1 and finished after the update to version 2: the record names what was paid and stands', async () => {
  const { fetch, posted } = seats();
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  const log = new Map();
  let paid = 0;
  const wallet = (acceptance) => ({
    paySubmit: async (json, tag) => { paid++; const outs = JSON.parse(json); const a = { txid: '9a'.repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })) }; if (tag) log.set(tag, a); return JSON.stringify(a); },
    paySubmittedFor: async (tag) => JSON.stringify(log.has(tag) ? { state: 'submitted', submitted: log.get(tag) } : { state: 'not submitted' }),
    lockAccepted: acceptance,
  });
  const base = { itemId: 'large-truck', networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player, seats: ['https://s1', 'https://s2'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage, drawnOf: DRAWN };
  // press 1 under version 1: paid, the guardians' acceptance not read (a dropped socket) - kept as paid, to be finished on the next press
  const first = await buyItem({ ...base, manifest: V1, wallet: wallet(async () => { throw new Error('websocket closed'); }) });
  assert.deepEqual([first.ok, first.step, paid], [false, 'record', 1], first.why);
  // the game updates; the shop now shows version 2 (shopOf: the newest selling version) and the player presses Buy again
  const again = await buyItem({ ...base, manifest: V2, wallet: wallet(async (s) => JSON.stringify({ donations: JSON.parse(s).outputs.map((o) => ({ ...o, ids_match: true })) })) });
  assert.equal(paid, 1, 'nothing paid twice');
  assert.equal(posted.length > 0, true, 'a record was handed');
  const p = { ...decodePurchase(fromHex(posted[posted.length - 1].purchase)), signature: fromHex(posted[posted.length - 1].signature) };
  const paidMsat = p.outputs.reduce((t, o) => t + o.msat, 0n);
  const served = { fromMs: p.servedFromMs, toMs: p.servedToMs, nodes: NODE_KEYS.map((k) => ({ key: toHex(k), rounds: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)), root: toHex(p.servedRoot) };
  const underV1 = purchaseStands(p, { manifest: V1, networkSet: NET, gameSet: NET, served, verify });
  const underV2 = purchaseStands(p, { manifest: V2, networkSet: NET, gameSet: NET, served, verify });
  console.log(JSON.stringify({ again: { ok: again.ok, priceSat: String(again.priceSat) }, recordPriceSat: String(p.priceSat), paidMsat: String(paidMsat), underV1, underV2 }, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  assert.equal(p.priceSat, 500n, `the record names the price paid (${paidMsat} msat), not the new version's`);
  assert.ok(underV1.ok || underV2.ok, `the paid record stands under some version of the game: v1 ${underV1.why}; v2 ${underV2.why}`);
});

test('an item paid under version 1 and finished after an update that no longer sells it: still finished at the price paid', async () => {
  const { fetch, posted } = seats();
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  const log = new Map();
  let paid = 0;
  const wallet = (acceptance) => ({
    paySubmit: async (json, tag) => { paid++; const outs = JSON.parse(json); const a = { txid: '9b'.repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })) }; if (tag) log.set(tag, a); return JSON.stringify(a); },
    paySubmittedFor: async (tag) => JSON.stringify(log.has(tag) ? { state: 'submitted', submitted: log.get(tag) } : { state: 'not submitted' }),
    lockAccepted: acceptance,
  });
  const base = { itemId: 'large-truck', networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player, seats: ['https://s1', 'https://s2'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage, drawnOf: DRAWN };
  const first = await buyItem({ ...base, manifest: V1, wallet: wallet(async () => { throw new Error('websocket closed'); }) });
  assert.deepEqual([first.ok, first.step, paid], [false, 'record', 1], first.why);
  const V3 = { ...V1, version: 3, items: [{ id: 'small-truck', name: 'Small truck', priceSat: 100n, unlock: b32(0xa2) }] };
  const again = await buyItem({ ...base, manifest: V3, wallet: wallet(async (s) => JSON.stringify({ donations: JSON.parse(s).outputs.map((o) => ({ ...o, ids_match: true })) })) });
  assert.equal(paid, 1, 'nothing paid twice');
  assert.equal(again.ok, true, again.why);
  const p = { ...decodePurchase(fromHex(posted[posted.length - 1].purchase)), signature: fromHex(posted[posted.length - 1].signature) };
  assert.equal(p.priceSat, 500n);
  const served = { fromMs: p.servedFromMs, toMs: p.servedToMs, nodes: NODE_KEYS.map((k) => ({ key: toHex(k), rounds: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)), root: toHex(p.servedRoot) };
  const st = purchaseStands(p, { manifest: V1, networkSet: NET, gameSet: NET, served, verify });
  assert.ok(st.ok, st.why);
  // and a fresh press under V3 still refuses the item it does not sell, nothing paid
  const fresh = await buyItem({ ...base, manifest: V3, wallet: wallet(async () => '{}') });
  assert.deepEqual([fresh.ok, fresh.step, paid], [false, 'item', 1]);
});
