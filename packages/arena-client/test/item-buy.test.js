// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN IN-GAME ITEM BOUGHT FROM THE PAGE: served list, split, payment, signed record, handed to a seat - with seats and a wallet
// standing in, the record a seat receives is one purchaseStands takes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buyItem, ownedItems, itemsKeyFor, entryItemsFor, entryUnlocks, shopOf, itemUnlocksOf } from '../src/item-buy.js';
import { PAID_PURCHASE_PREFIX } from '../src/paid-records.js';
import { entryItemDigest, encodeEntryContract, decodeEntryContract, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { decodePurchase, purchaseStands, purchaseId, purchaseCheckDigest } from '../../arena-protocol/src/purchase.js';
import { RESERVES_VERSION } from '../../arena-protocol/src/constants.js';
import { DRAWN_SERVED_VERSION } from '../../arena-protocol/src/served-nodes.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';
import { MANIFEST_V3 } from '../../nextblock/plugin/nextblock-v3.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';  // kanban #1675: fixture keys are curve points
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

// kanban #3867: the page draws every round it credits - here the census draw of this round is its committee
const DRAWN = async () => ({ keys: new Set(NODE_KEYS_HEX()), threshold: 2 });
const NODE_KEYS_HEX = () => NODE_KEYS.map((k) => toHex(k));
const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792090683000;
const NODES = [b32(0x31), b32(0x32), b32(0x33)];
const NODE_KEYS = NODES.map((s) => schnorr.getPublicKey(s));
const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: 10 };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const BUYER = b32(0x77);
const player = { pubkey: schnorr.getPublicKey(BUYER), sign: (d) => schnorr.sign(d, BUYER) };
const ROUND = b32(0x5a);
const finals = NODES.map((s) => signFinalSig({ roundId: ROUND, entryId: b32(1), runId: b32(2), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(NOW - 3600000) }, (d) => schnorr.sign(d, s)));

function seatsWith({ keep = 200 } = {}) {
  const posted = [];
  const fetch = async (url, o = {}) => {
    if (url.includes('/served?')) return { ok: true, json: async () => ({ held: [{ roundId: toHex(ROUND), committee: NODE_KEYS.map(toHex), finals: finals.map(toHex), contract: 'cc' }] }) };
    if (url.endsWith('/item-purchase')) { posted.push(JSON.parse(o.body)); return { ok: keep === 200, status: keep, text: async () => 'not now' }; }
    // kanban #4178: the seat serves the records handed to it, with the purchase bytes and the buyer's signature
    if (url.includes('/items?')) return { ok: true, json: async () => ({ items: posted.map((x) => ({ id: toHex(purchaseId(decodePurchase(fromHex(x.purchase)))), itemId: 'large-truck', gameName: 'nextblock', gameDev: toHex(decodePurchase(fromHex(x.purchase)).gameDevPubkey), purchase: x.purchase, signature: x.signature })) }) };
    throw new Error(`no such door ${url}`);
  };
  return { fetch, posted };
}
// kanban #4110: the lock client's tagged lookup - a paySubmit that threw before handing the payment on is "not submitted"
const walletPaying = (fail = null, log = new Map()) => ({
  paySubmit: async (json, tag) => { if (fail) throw new Error(fail); const outs = JSON.parse(json); const a = { txid: '9a'.repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })), payouts: outs }; if (tag) log.set(tag, a); return JSON.stringify(a); },
  paySubmittedFor: async (tag) => JSON.stringify(log.has(tag) ? { state: 'submitted', submitted: log.get(tag), outcome: 'accepted' } : { state: 'not submitted' }),
  lockAccepted: async (s) => { const j = JSON.parse(s); return JSON.stringify({ donations: j.outputs.map((o) => ({ ...o, ids_match: true })) }); },
});

test('bought: the split paid in one transaction, the signed record handed to a seat, and it stands there', async () => {
  const { fetch, posted } = seatsWith();
  const r = await buyItem({ drawnOf: DRAWN, manifest: MANIFEST, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet: walletPaying(), federationId: 'fe'.repeat(32),
    player, seats: ['https://s1', 'https://s2'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex) });
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([r.keptBy, r.priceSat, r.outputs, posted.length], ['https://s1', 500n, 5, 2]);   // kanban #2420: handed to every seat, kept by two
  const p = { ...decodePurchase(fromHex(posted[0].purchase)), signature: fromHex(posted[0].signature) };
  assert.equal(p.outputs.reduce((t, o) => t + o.msat, 0n), 500000n, 'the whole price, to the msat');
  const served = { fromMs: p.servedFromMs, toMs: p.servedToMs, nodes: NODE_KEYS.map((k) => ({ key: toHex(k), rounds: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)), root: toHex(p.servedRoot) };
  assert.equal(purchaseStands(p, { manifest: MANIFEST, networkSet: NET, gameSet: NET, served, verify }).ok, true);
  assert.deepEqual((await ownedItems({ seats: ['https://s1'], player: player.pubkey, fetch })).map((i) => i.itemId), ['large-truck']);
});

// THE BUYER'S DEVELOPERS' SHARE (2026-10-16: "if the ingame donations are zero the price is 250 Sats instead of 500
// sats. Node fees are never optional."): at 0 % the three nodes alone are paid, 250 sat, and the record a seat gets stands
// each case that buys again takes a store of its own, as a browser of its own would: an item kept there is not paid a second time (kanban #7968)
const emptyStore = () => { const kept = new Map(); return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } }; };

test('bought at 0 %: the nodes\' half alone, 250 sat, the record version 11 standing at the seat; a share not offered is refused', async () => {
  const { fetch, posted } = seatsWith();
  const r = await buyItem({ drawnOf: DRAWN, manifest: MANIFEST, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet: walletPaying(), federationId: 'fe'.repeat(32),
    player, seats: ['https://s1'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), devsPct: 0, storage: emptyStore() });
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([r.priceSat, r.paidSat, r.devsPct, r.outputs], [500n, 250n, 0, 3]);
  const p = { ...decodePurchase(fromHex(posted[0].purchase)), signature: fromHex(posted[0].signature) };
  assert.equal(p.devsPct, 0);
  assert.equal(p.outputs.reduce((t, o) => t + o.msat, 0n), 249999n, '3 x 83333 msat: the nodes\' half, floored per node');
  const served = { fromMs: p.servedFromMs, toMs: p.servedToMs, nodes: NODE_KEYS.map((k) => ({ key: toHex(k), rounds: 1 })).sort((a, b) => (a.key < b.key ? -1 : 1)), root: toHex(p.servedRoot) };
  assert.equal(purchaseStands(p, { manifest: MANIFEST, networkSet: NET, gameSet: NET, served, verify }).ok, true);
  const odd = await buyItem({ drawnOf: DRAWN, manifest: MANIFEST, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet: walletPaying(), federationId: 'fe'.repeat(32),
    player, seats: ['https://s1'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), devsPct: 25 });
  assert.deepEqual([odd.ok, odd.step], [false, 'share']);
});

test('refused by step: an item not sold, a payment that fails, a record no seat keeps (paid, kept for a retry)', async () => {
  const { fetch } = seatsWith();
  const base = { storage: emptyStore(), manifest: MANIFEST, networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player, seats: ['https://s1'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex) };
  assert.deepEqual(Object.entries(await buyItem({ drawnOf: DRAWN, ...base, itemId: 'gold-truck', wallet: walletPaying() })).filter(([k]) => k !== 'why'), [['ok', false], ['step', 'item']]);
  const failed = await buyItem({ drawnOf: DRAWN, ...base, itemId: 'large-truck', wallet: walletPaying('Balance is too low') });
  assert.deepEqual([failed.ok, failed.step], [false, 'payment']); assert.match(failed.why, /Balance is too low/);
  const notKept = seatsWith({ keep: 409 });
  const r = await buyItem({ drawnOf: DRAWN, ...base, fetch: notKept.fetch, itemId: 'large-truck', wallet: walletPaying() });
  assert.deepEqual([r.ok, r.step], [false, 'record']); assert.match(r.why, /paid \(transaction 9a9a.*no seat kept the record yet: https:\/\/s1: 409 not now/);
  assert.ok(r.retry && r.purchaseId, 'the record to hand again');
});

// KANBAN #3081 (feedback #360): a payment the guardians refuse (its input already spent - another tab merged those notes) is not paid: the record
// is dropped and the next press pays anew; before, it was kept as "paid, acceptance not read yet" and handed again forever
test('#3081 refused by the guardians: not paid, the kept record dropped, the next press buys', async () => {
  const { fetch, posted } = seatsWith();
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  const base = { manifest: MANIFEST, networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player, seats: ['https://s1'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage };
  const refusing = { ...walletPaying(), lockAccepted: async () => { throw new Error('the guardians did not accept the lock transaction: The transaction had an invalid input: 2-The note is already spent'); } };
  const r = await buyItem({ drawnOf: DRAWN, ...base, itemId: 'large-truck', wallet: refusing });
  assert.deepEqual([r.ok, r.step], [false, 'payment']); assert.match(r.why, /not paid: the federation refused the payment \(The transaction had an invalid input/);
  assert.equal(kept.size, 0, 'nothing kept as paid');
  const again = await buyItem({ drawnOf: DRAWN, ...base, itemId: 'large-truck', wallet: walletPaying() });
  assert.equal(again.ok, true, again.why); assert.equal(posted.length, 1);
});

// TWO GAMES OF ONE NAME (kanban #4234, #7696): another developer's game may carry this game's name and sell an item of the same id. A purchase kept from
// it - paid, no seat keeps the record - and naming its developer is not taken for this game's item
const COPYCAT = { ...MANIFEST, gameDevPubkey: b32(0xee) };
const OLD_KEY = `${PAID_PURCHASE_PREFIX}nextblock.large-truck.${toHex(player.pubkey).slice(0, 16)}`;   // as records were kept before #4234
function shopper() {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
  const paying = walletPaying(), paid = [];
  const wallet = { ...paying, paySubmit: async (json, tag) => { paid.push(tag); return JSON.stringify({ ...JSON.parse(await paying.paySubmit(json, tag)), txid: toHex(b32(0x90 + paid.length)) }); } };
  const buy = async (manifest, keep) => {
    const { fetch, posted } = seatsWith({ keep });
    const r = await buyItem({ drawnOf: DRAWN, manifest, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet, federationId: 'fe'.repeat(32),
      player, seats: ['https://s1', 'https://s2'], fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage });
    return { r, handed: posted.map((x) => decodePurchase(fromHex(x.purchase))).map((d) => [toHex(d.gameDevPubkey), toHex(d.txid)]) };
  };
  // the one kept record, moved to the key of before #4234 and naming `dev`, or none
  const underOldKey = (dev) => { const [[k, v]] = kept; const { gameDevPubkey, ...rec } = JSON.parse(v); kept.delete(k); kept.set(OLD_KEY, JSON.stringify(dev ? { ...rec, gameDevPubkey: dev } : rec)); };
  const records = () => [...kept.keys()].filter((k) => k !== 'arena.bought').length;   // the row of what was bought (kanban #7968) is no record
  return { kept, paid, buy, underOldKey, records };
}
const REAL = toHex(MANIFEST.gameDevPubkey), OTHER = toHex(COPYCAT.gameDevPubkey), tx = (n) => toHex(b32(0x90 + n));

for (const old of [false, true]) {
  test(`#7696 a purchase kept from another developer's game of the same name${old ? ', under the old key,' : ''} is not taken for this game's: the item is paid and its record names this game's developer`, async () => {
    const { paid, buy, underOldKey, records } = shopper();
    const copy = await buy(COPYCAT, 409);
    assert.deepEqual([copy.r.ok, copy.r.paid, paid.length, records()], [false, true, 1, 1], 'the copycat\'s item is paid and its record kept here');
    if (old) underOldKey(OTHER);
    const real = await buy(MANIFEST, 200);
    assert.equal(real.r.ok, true, real.r.why);
    assert.equal(real.r.earlier, undefined, 'a purchase of its own, not an earlier one');
    assert.equal(paid.length, 2, 'this game\'s item is paid, once');
    assert.deepEqual(real.handed, [[REAL, tx(2)], [REAL, tx(2)]]);
    assert.equal(records(), 1, 'the copycat\'s record is still kept');
  });
}

for (const dev of [null, REAL]) {
  test(`#7696 a purchase of this game kept under the old key, naming ${dev ? 'this' : 'no'} developer, goes on: handed again, nothing paid again`, async () => {
    const { paid, buy, underOldKey, records } = shopper();
    assert.equal((await buy(MANIFEST, 409)).r.paid, true);
    underOldKey(dev);
    const { r, handed } = await buy(MANIFEST, 200);
    assert.deepEqual([r.ok, r.earlier, paid.length, records()], [true, true, 1, 0]);
    assert.deepEqual(handed, [[REAL, tx(1)], [REAL, tx(1)]]);
  });
}

// THE ITEMS IN A RUN: one items key in every round, its proof per entry, the shop of a game, the unlocks a run starts with
const CURVE = { pointX: (sk) => schnorr.getPublicKey(sk), signSchnorr: (m, sk) => schnorr.sign(m, sk) };

test('the items key is the same in every round and not a round key; it proves an owned item for exactly one entry', () => {
  const seed = b32(0x42);
  const k = itemsKeyFor(seed, CURVE), again = itemsKeyFor(seed, CURVE);
  assert.equal(toHex(k.pubkey), toHex(again.pubkey));
  assert.notEqual(toHex(k.pubkey), toHex(itemsKeyFor(b32(0x43), CURVE).pubkey));
  const owned = [{ id: toHex(b32(0xd1)), itemId: 'large-truck', gameDev: toHex(b32(0xde)) }, { id: toHex(b32(0xd2)), itemId: 'not-sold', gameDev: toHex(b32(0xde)) }];   // kanban #4187: seats answer gameDev
  const round = { protocolVersion: 10 };
  const items = entryItemsFor({ round, roundId: b32(1), playerPubkey: b32(2), owned, manifest: MANIFEST, key: k });
  assert.deepEqual(items.map((i) => i.itemId), ['large-truck'], 'only what the game sells');
  assert.ok(schnorr.verify(items[0].ownerSig, entryItemDigest({ roundId: b32(1), playerPubkey: b32(2), purchaseId: b32(0xd1) }), k.pubkey), 'signed for this entry by the items key');
  assert.equal(schnorr.verify(items[0].ownerSig, entryItemDigest({ roundId: b32(1), playerPubkey: b32(3), purchaseId: b32(0xd1) }), k.pubkey), false, 'not for another entry');
  assert.deepEqual(entryItemsFor({ round: { protocolVersion: 9 }, roundId: b32(1), playerPubkey: b32(2), owned, manifest: MANIFEST, key: k }), [], 'none before version 10');
  assert.deepEqual(entryItemsFor({ round, roundId: b32(1), playerPubkey: b32(2), owned, use: [], manifest: MANIFEST, key: k }), [], 'none when the player plays without it');
  // the entry carries them, and the run starts with their unlocks
  const entry = { roundId: b32(1), playerPubkey: b32(2), sessionPubkey: b32(3), stakeCommitment: b32(4), stakeMsat: 1000n, feeMsat: 50n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(5), vssSharesRef: b32(6), stakePoint: new Uint8Array(33).fill(7), feePreimage: b32(8), stakeLockOutpoint: { txid: b32(9), outIdx: 0n },
    feeLockOutpoint: { txid: b32(9), outIdx: 1n }, claimKeyAttestationRef: b32(10), items };
  const back = decodeEntryContract(encodeEntryContract(entry));
  assert.deepEqual(entryUnlocks(back, MANIFEST), [toHex(b32(0xa1))]);
  assert.deepEqual(entryUnlocks({}, MANIFEST), []);
});

test('the shop of a game is its newest version that sells anything', () => {
  const v1 = { id: 'a', manifest: { gameName: 'nextblock', version: 1 } };
  const v3 = { id: 'c', manifest: { ...MANIFEST, version: 3 } };
  const other = { id: 'x', manifest: { gameName: 'rps', version: 4, items: MANIFEST.items } };
  assert.equal(shopOf([v1], 'nextblock'), null);
  const shop = shopOf([v1, v3, other], 'nextblock');
  assert.equal(shop.game.id, 'c');
  assert.deepEqual(shop.items, [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, gameDev: toHex(MANIFEST.gameDevPubkey) }]);
  assert.deepEqual(itemUnlocksOf(MANIFEST), { 'large-truck': toHex(b32(0xa1)) });
});

// A WHOLE PURCHASE AND THE NODES' NO (kanban #7967, #7968): seven listed nodes, each with its own key, answer the question the page asks
// before it pays, over POST /item-purchase/check; a yes is signed over the digest of what was asked. The page pays only on five of seven.
const SEVEN = [0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37].map(b32);
const SEVEN_KEYS = SEVEN.map((s) => toHex(schnorr.getPublicKey(s)));
const SEVEN_SEATS = SEVEN.map((_, i) => `https://s${i + 1}`);
const V4 = { ...MANIFEST_V3, version: 4, requiredProtocolVersion: RESERVES_VERSION, signature: new Uint8Array(64) };
const FED = 'fe'.repeat(32);
const WHY_NOT = 'this node counts another list';

// a round of the version from which the page marks a purchase as drawn, and so asks the nodes before it pays
const drawnContract = () => ({
  networkId: NETWORK_ID_REGTEST, configHash: b32(3), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3, gameId: b32(4), simCoreHash: b32(5),
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 100, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: DRAWN_SERVED_VERSION,
  nodes: SEVEN.slice(0, 3).map((s) => schnorr.getPublicKey(s)),
});

// one answer a node, in the order of the seats: 'yes', 'no', or 'false' (a yes whose signature is not over what was asked)
async function buyAsking(answers) {
  const asked = new Set(), payments = [];
  const contract = drawnContract();
  const rid = toHex(roundId(contract));
  const signed = SEVEN.slice(0, 3).map((s) => signFinalSig({ roundId: roundId(contract), entryId: b32(1), runId: b32(2), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(NOW - 3600000) }, (d) => schnorr.sign(d, s)));
  const fetch = async (url, o = {}) => {
    const i = Number((url.match(/^https:\/\/s(\d)\//) || [])[1]) - 1;
    if (url.endsWith('/fees')) return { ok: true, json: async () => ({ inForce: FEES_TODAY }) };
    if (url.endsWith('/reserves')) return { ok: true, json: async () => ({ federations: [{ federationId: FED, key: toHex(pk33(0xc3)) }] }) };
    if (url.includes('/served?')) return { ok: true, json: async () => ({ held: [{ roundId: rid, committee: SEVEN_KEYS.slice(0, 3), finals: signed.map(toHex), contract: toHex(encodeRoundContract(contract)) }] }) };
    if (url.endsWith('/item-purchase/check')) {
      asked.add(url);
      if (answers[i] === 'no') return { ok: true, status: 200, json: async () => ({ ok: false, why: WHY_NOT }) };
      const b = JSON.parse(o.body);
      const digest = purchaseCheckDigest({ gameDevPubkey: fromHex(b.gameDevPubkey), gameName: b.gameName, itemId: b.itemId, priceSat: BigInt(b.priceSat), gameId: fromHex(b.gameId),
        playerPubkey: fromHex(b.playerPubkey), servedFromMs: BigInt(b.servedFromMs), servedToMs: BigInt(b.servedToMs), servedRoot: fromHex(b.servedRoot) });
      const signature = toHex(schnorr.sign(answers[i] === 'false' ? b32(0x01) : digest, SEVEN[i]));
      return { ok: true, status: 200, json: async () => ({ ok: true, root: b.servedRoot, node: SEVEN_KEYS[i], signature }) };
    }
    if (url.endsWith('/item-purchase')) return { ok: true, status: 200, text: async () => '' };
    throw new Error(`no such door ${url}`);
  };
  const paying = walletPaying();
  const wallet = { ...paying, paySubmit: async (json, tag) => { payments.push(tag); return paying.paySubmit(json, tag); } };
  const r = await buyItem({ drawnOf: async () => ({ keys: new Set(SEVEN_KEYS), threshold: 2 }), manifest: V4, itemId: 'large-truck', networkSet: NET, gameSet: NET, wallet,
    federationId: FED, player, seats: SEVEN_SEATS, fetch, verify, nowMs: () => NOW, bondedKeys: SEVEN_KEYS, storage: emptyStore() });
  return { r, asked: asked.size, payments: payments.length };
}
const refusedUnpaid = ({ r, asked, payments }) => {
  assert.equal(payments, 0, 'nothing paid');
  assert.deepEqual([r.ok, r.step], [false, 'served'], r.why);
  assert.match(r.why, /^Nothing was paid/);
  assert.equal(asked, 7, 'the question reached every node');
};

test('#7967 all seven nodes say no: nothing paid, and the buyer reads why', async () => {
  const got = await buyAsking(['no', 'no', 'no', 'no', 'no', 'no', 'no']);
  refusedUnpaid(got);
  assert.match(got.r.why, /7 nodes were asked, 0 would keep this purchase\. The most frequent reason: this node counts another list\./);
});

test('#7967 four signed yeses and three noes are not enough: nothing paid', async () => {
  const got = await buyAsking(['yes', 'yes', 'yes', 'yes', 'no', 'no', 'no']);
  refusedUnpaid(got);
  assert.match(got.r.why, /7 nodes were asked, 4 would keep this purchase/);
});

test('#7967 five signed yeses and two noes: the wallet pays exactly once', async () => {
  const { r, asked, payments } = await buyAsking(['yes', 'yes', 'yes', 'yes', 'yes', 'no', 'no']);
  assert.deepEqual([r.ok, payments, asked], [true, 1, 7], r.why);
});

test('#7967 five yeses, one with a false signature, count as four: nothing paid', async () => {
  const got = await buyAsking(['yes', 'yes', 'yes', 'yes', 'false', 'no', 'no']);
  refusedUnpaid(got);
  assert.match(got.r.why, /7 nodes were asked, 4 would keep this purchase/);
});
