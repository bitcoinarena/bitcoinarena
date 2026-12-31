// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 sm1 page-14 (state-machine audit on abf56bc20, SM-C4 paid record x a tab closed during paySubmit; the #2459 twin for the shop and gifts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { buyItem } from '../src/item-buy.js';
import { giftDonation } from '../src/donation-gift-page.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => Uint8Array.from([0x02, ...schnorr.getPublicKey(b32(n))]);   // on 1.9 a set key must be a real point (an even-y x-only key, 02-prefixed)
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792090683000;
const NODES = [b32(0x31), b32(0x32), b32(0x33)];
const NODE_KEYS = NODES.map((s) => schnorr.getPublicKey(s));
const DRAWN = async () => ({ keys: new Set(NODE_KEYS.map(toHex)) });   // 2.0 (#3867): the rounds' drawn committees
const MANIFEST = { gameDevPubkey: b32(0xde), gameName: 'nextblock', items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }], requiredProtocolVersion: 10 };
const NET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const BUYER = b32(0x77);
const player = { pubkey: schnorr.getPublicKey(BUYER), sign: (d) => schnorr.sign(d, BUYER) };
const ROUND = b32(0x5a);
const finals = NODES.map((s) => signFinalSig({ roundId: ROUND, entryId: b32(1), runId: b32(2), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(NOW - 3600000) }, (d) => schnorr.sign(d, s)));

// seats that refuse every record until `up` is set, then keep it
function seats() {
  const st = { up: false, kept: [] };
  st.fetch = async (url, o = {}) => {
    if (url.includes('/served?')) return { ok: true, json: async () => ({ held: [{ roundId: toHex(ROUND), committee: NODE_KEYS.map(toHex), finals: finals.map(toHex) }] }) };
    if (url.endsWith('/item-purchase') || url.endsWith('/donation-gift')) {
      if (!st.up) return { ok: false, status: 503, text: async () => 'restarting' };
      st.kept.push(JSON.parse(o.body)); return { ok: true, status: 201, text: async () => 'kept' };
    }
    throw new Error(`no such door ${url}`);
  };
  return st;
}
// a wallet that counts what it paid
function wallet() {
  const w = { paid: 0, payments: 0 };
  w.paySubmit = async (json) => { const outs = JSON.parse(json); w.payments++; w.paid += outs.reduce((t, o) => t + Number(o.msat), 0);
    return JSON.stringify({ txid: String(w.payments).padStart(2, '0').repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })), payouts: outs }); };
  w.lockAccepted = async (s) => { const j = JSON.parse(s); return JSON.stringify({ donations: j.outputs.map((o) => ({ ...o, ids_match: true })) }); };
  return w;
}
// A WRITE-AHEAD WITH NO ANSWER IS DROPPED, AND THE NEXT PRESS PAYS AGAIN. buyItem / giftDonation write the purchase (gift) ahead of paySubmit
// (#2274) and its transaction once paySubmit answers. A tab closed after the lock client handed the payment to the guardians and before it answered
// leaves a write-ahead with `submitted: null` while the federation accepted the payment. The next page's press finds it, DROPS it ("look at the
// wallet history before buying again") and pays nothing; the press after that pays the same item (gift) a second time, and the first payment -
// outputs held by the federation for the nodes and developers - is named by no record, so the item it paid for is never delivered. The stake
// lock's twin (#2459) asks the wallet's operation log by a tag, and refuses a second lock when the wallet cannot say; the shop drops and repays.
// Invariant (#2274): one item (one gift press), one payment - a payment whose outcome is unknown is never paid over.

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const shared = () => mem();   // localStorage: the closed tab and the next page share it (index.html hands vault())
// the closed tab's wallet: its payment reaches the guardians (counted), the answer never comes back to the page
function closingWallet(count) {
  return { paySubmit: async (json) => { const outs = JSON.parse(json); count.payments++; count.paid += outs.reduce((t, o) => t + Number(o.msat), 0); return new Promise(() => {}); },
    lockAccepted: async () => new Promise(() => {}) };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

// each press a tab of its own, its locks its own: one process would share them, and a tab that closed - here a promise that never ends - would
// hold the item's lock for good, so the next press never reached what this case drives (kanban #7968)
const OWN_LOCKS = { request: (name, options, run) => run({}) };

test('sm1 page-14: an item paid by a tab that closed before paySubmit answered is not paid again by the next page', async () => {
  const s = seats(); s.up = true; const L = shared();
  const count = { payments: 0, paid: 0 };
  const base = { locks: OWN_LOCKS, manifest: MANIFEST, itemId: 'large-truck', networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player,
    seats: ['https://s1', 'https://s2'], fetch: s.fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage: L, drawnOf: DRAWN };
  void buyItem({ ...base, wallet: closingWallet(count) });
  await tick();
  assert.equal(count.payments, 1, 'the first press paid (the guardians took the transaction)');
  // --- the tab is closed. The next page, its wallet the same player's (it pays from the same notes' successors) ---
  const w = wallet();
  const second = await buyItem({ ...base, wallet: w });
  const third = await buyItem({ ...base, wallet: w });
  const payments = count.payments + w.payments, paid = count.paid + w.paid;
  console.log(`  FACTS sm1-page-14: press 2 ${JSON.stringify({ ok: second.ok, step: second.step, why: String(second.why || '').slice(0, 120) })}; press 3 ${JSON.stringify({ ok: third.ok, step: third.step })}; `
    + `payments ${payments}, ${paid} msat for one ${MANIFEST.items[0].priceSat} sat item; records the seats keep ${s.kept.length}`);
  assert.equal(payments, 1, `the item was paid ${payments} times (${paid} msat for one ${MANIFEST.items[0].priceSat} sat item): the first payment's write-ahead was dropped unanswered, and the next press paid again`);
});

test('sm1 page-14: a gift paid by a tab that closed before paySubmit answered is not paid again by the next page', async () => {
  const s = seats(); s.up = true; const L = shared();
  const count = { payments: 0, paid: 0 };
  const base = { recipients: NET, sat: 1000, federationId: 'fe'.repeat(32), donor: player, seats: ['https://s1'], fetch: s.fetch, storage: L, nowMs: () => NOW };
  void giftDonation({ ...base, wallet: closingWallet(count) });
  await tick();
  assert.equal(count.payments, 1);
  const w = wallet();
  const second = await giftDonation({ ...base, wallet: w });
  const third = await giftDonation({ ...base, wallet: w });
  const payments = count.payments + w.payments;
  console.log(`  FACTS sm1-page-14 gift: press 2 ${JSON.stringify({ ok: second.ok, step: second.step })}; press 3 ${JSON.stringify({ ok: third.ok, step: third.step })}; payments ${payments}`);
  assert.equal(payments, 1, `the gift was paid ${payments} times for one press whose tab closed while paying`);
});

// ---- kanban #4110, spec #4441 (d) + (c): the lock client's tagged lookup ----
// The wallet's operation log as the lock client keeps it: paySubmit(payouts, tag) writes the tag with the transaction before it is handed
// on, paySubmittedFor(tag) reads it back. `reach`: whether the closed tab's payment got as far as that write.
function taggedLog() { return new Map(); }
const answerOf = (outs, n) => ({ txid: String(n).padStart(2, '0').repeat(32), outputs: outs.map((o, i) => ({ out_idx: i, amount_msat: o.msat, recipient_pk: o.pk })) });
function taggedClosing(log, count, reach = true) {
  return { paySubmit: async (json, tag) => { if (!reach) return new Promise(() => {}); const outs = JSON.parse(json); count.payments++; log.set(tag, answerOf(outs, 90 + count.payments)); return new Promise(() => {}); },
    paySubmittedFor: async (tag) => JSON.stringify(log.has(tag) ? { state: 'submitted', submitted: log.get(tag), outcome: 'accepted' } : { state: 'not submitted' }),
    lockAccepted: async () => new Promise(() => {}) };
}
function taggedWallet(log) {
  const w = wallet();
  const pay = w.paySubmit;
  w.paySubmit = async (json, tag) => { const a = await pay(json); if (tag) log.set(tag, JSON.parse(a)); return a; };
  w.paySubmittedFor = async (tag) => JSON.stringify(log.has(tag) ? { state: 'submitted', submitted: log.get(tag), outcome: 'accepted' } : { state: 'not submitted' });
  return w;
}
const itemBase = (s, L) => ({ locks: OWN_LOCKS, manifest: MANIFEST, itemId: 'large-truck', networkSet: NET, gameSet: NET, federationId: 'fe'.repeat(32), player,
  seats: ['https://s1', 'https://s2'], fetch: s.fetch, verify, nowMs: () => NOW, bondedKeys: NODE_KEYS.map(toHex), storage: L, drawnOf: DRAWN });
const giftBase = (s, L) => ({ recipients: NET, sat: 1000, federationId: 'fe'.repeat(32), donor: player, seats: ['https://s1'], fetch: s.fetch, storage: L, nowMs: () => NOW });

test('#4110 submitted: the next press finds the closed tab\'s tagged payment, writes its record and pays nothing again (item and gift)', async () => {
  for (const [run, base] of [[buyItem, itemBase], [giftDonation, giftBase]]) {
    const s = seats(); s.up = true; const L = shared(); const log = taggedLog(); const count = { payments: 0 };
    void run({ ...base(s, L), wallet: taggedClosing(log, count) });
    await tick();
    assert.equal(count.payments, 1);
    const w = taggedWallet(log);
    const second = await run({ ...base(s, L), wallet: w });
    assert.equal(second.ok, true, second.why);
    assert.equal(second.txid, log.values().next().value.txid, 'finished from the earlier payment');
    assert.equal(w.payments, 0, 'nothing paid again');
    assert.ok(s.kept.length >= 1, 'the earlier payment\'s record is handed to the seats');
  }
});

test('#4110 not submitted: a write-ahead whose payment never left is dropped and paid once', async () => {
  for (const [run, base] of [[buyItem, itemBase], [giftDonation, giftBase]]) {
    const s = seats(); s.up = true; const L = shared(); const log = taggedLog(); const count = { payments: 0 };
    void run({ ...base(s, L), wallet: taggedClosing(log, count, false) });
    await tick();
    const w = taggedWallet(log);
    const second = await run({ ...base(s, L), wallet: w });
    assert.equal(second.ok, true, second.why);
    assert.equal(count.payments + w.payments, 1, 'one payment');
  }
});

test('#4110 cannot say: refused by name, paid again only after the explicit second step', async () => {
  for (const [run, base, what] of [[buyItem, itemBase, 'item'], [giftDonation, giftBase, 'gift']]) {
    const s = seats(); s.up = true; const L = shared(); const count = { payments: 0, paid: 0 };
    void run({ ...base(s, L), wallet: closingWallet(count) });   // a lock client without paySubmittedFor
    await tick();
    const w = wallet();
    const second = await run({ ...base(s, L), wallet: w });
    assert.equal(second.ok, false); assert.equal(second.unsure, true);
    assert.match(second.why, new RegExp(`^An earlier payment of \\d+ sat for this ${what} may have gone out\\. Your wallet cannot tell any more, and your wallet history does not show it\\. Pay again only if you accept that you may pay twice\\.`));
    assert.equal(w.payments, 0);
    const again = await run({ ...base(s, L), wallet: w, payAgain: true });
    assert.equal(again.ok, true, again.why);
    assert.equal(w.payments, 1, 'paid again on the player\'s word only');
  }
});

test('#4110 a thrown paySubmit asks the lookup first: handed on - finished; not handed on - dropped', async () => {
  for (const [run, base] of [[buyItem, itemBase], [giftDonation, giftBase]]) {
    const s = seats(); s.up = true; const L = shared(); const log = taggedLog();
    const w = taggedWallet(log); const pay = w.paySubmit;
    w.paySubmit = async (json, tag) => { await pay(json, tag); throw new Error('connection lost'); };
    const got = await run({ ...base(s, L), wallet: w });
    assert.equal(got.ok, true, got.why); assert.equal(w.payments, 1);
    const s2 = seats(); s2.up = true; const L2 = shared(); const log2 = taggedLog();
    const w2 = taggedWallet(log2); w2.paySubmit = async () => { throw new Error('not enough e-cash'); };
    const got2 = await run({ ...base(s2, L2), wallet: w2 });
    assert.equal(got2.ok, false); assert.notEqual(got2.unsure, true);
    const w3 = taggedWallet(log2);
    const got3 = await run({ ...base(s2, L2), wallet: w3 });
    assert.equal(got3.ok, true, got3.why); assert.equal(w3.payments, 1);
  }
});
