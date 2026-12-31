// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// DONATE TO THE DEVELOPERS FROM THE PAGE (2026-10-17): the amounts the popup takes, the split paid in ONE
// transaction to the set's keys with the donor's key as their image, the record the seats read, handed to the first seat that keeps it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { giftDonation, giftAmountOf, giftRecipientsLine } from '../src/donation-gift-page.js';
import { ledgerRows, ledgerHistory } from '../src/page-lock.js';
import { decodeDonationGift, donationGiftId, giftStands, GIFT_TO_GAME, GIFT_TO_NETWORK } from '../../arena-protocol/src/donation-gift.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';  // kanban #1675: fixture keys are curve points

const b32 = (n) => new Uint8Array(32).fill(n);
const pk33 = (n) => pointKey(0x02, n);
const SET = [{ recipientPk: pk33(0x11), label: 'dev a', shareBps: 6667 }, { recipientPk: pk33(0x12), label: 'dev b', shareBps: 3333 }];
const SECRET = b32(0x77), donor = { pubkey: schnorr.getPublicKey(SECRET), sign: (m) => schnorr.sign(m, SECRET) };
const verify = (s, m, k) => schnorr.verify(s, m, k);
const TXID = 'ab'.repeat(32);
const wallet = (paid) => ({
  paySubmit: async (j) => { paid.push(JSON.parse(j)); return JSON.stringify({ txid: TXID, outputs: [] }); },
  lockAccepted: async () => JSON.stringify({ donations: paid[paid.length - 1].map((o, i) => ({ out_idx: i, recipient_pk: o.pk, amount_msat: o.msat, ids_match: true })) }) });

test('the amounts: whole sat from 1 to 10,000,000; the shares line', () => {
  assert.deepEqual(giftAmountOf('1,000'), { ok: true, sat: 1000 });
  assert.deepEqual(giftAmountOf(' 21 '), { ok: true, sat: 21 });
  for (const bad of ['', '0', '1.5', '-3', 'abc', '10000001']) assert.equal(giftAmountOf(bad).ok, false, bad);
  assert.equal(giftRecipientsLine(SET), 'dev a 66.67 % · dev b 33.33 %');
});

test('a gift to a game\'s developers: one payment of the split, the donor\'s image, a record the seats keep', async () => {
  const paid = [], posted = [];
  const fetch = async (u, o) => { posted.push({ u, body: JSON.parse(o.body) }); return u.startsWith('https://s1') ? new Response('down', { status: 503 }) : new Response('{}', { status: 200 }); };
  const got = await giftDonation({ game: { gameDevPubkey: b32(0xde), gameName: 'nextblock' }, recipients: SET, sat: 500, wallet: wallet(paid),
    federationId: 'fe'.repeat(32), donor, seats: ['https://s1.example', 'https://s2.example', 'https://s3.example'], fetch, nowMs: () => 1792240000000 });
  assert.deepEqual([got.ok, got.sat, got.outputs, got.keptBy, got.txid], [true, 500, 2, 'https://s2.example', TXID]);
  // kanban #2420: every seat gets the record, and one seat's 200 alone is not "kept" - two must keep it, else it is kept for a retry
  assert.deepEqual(posted.map((x) => x.u.split('/donation-gift')[0]), ['https://s1.example', 'https://s2.example', 'https://s3.example']);
  const one = await giftDonation({ game: { gameDevPubkey: b32(0xde), gameName: 'nextblock' }, recipients: SET, sat: 500, wallet: wallet(paid),
    federationId: 'fe'.repeat(32), donor, seats: ['https://s1.example', 'https://s2.example'], fetch, nowMs: () => 1792240000000 });
  assert.deepEqual([one.ok, one.step, typeof one.retry], [false, 'record', 'string']);
  assert.deepEqual(paid[0], [{ pk: toHex(pk33(0x11)), msat: '333350', image: toHex(donor.pubkey) }, { pk: toHex(pk33(0x12)), msat: '166650', image: toHex(donor.pubkey) }]);
  const g = { ...decodeDonationGift(fromHex(posted[1].body.gift)), signature: fromHex(posted[1].body.signature) };
  assert.deepEqual([g.target, g.gameName, g.totalMsat, toHex(g.donor)], [GIFT_TO_GAME, 'nextblock', 500000n, toHex(donor.pubkey)]);
  assert.deepEqual(giftStands(g, { recipients: SET, verify, nowMs: 1792240000000 }), { ok: true, id: donationGiftId(g) }, 'the seats\' own rule takes it');
});

test('to the protocol developers; nothing is paid for a bad amount; a seat that keeps nothing is said', async () => {
  const paid = [];
  const fail = async () => new Response('no', { status: 422 });
  const net = await giftDonation({ game: null, recipients: SET, sat: 100, wallet: wallet(paid), federationId: 'fe'.repeat(32), donor, seats: ['https://s.example'], fetch: fail });
  assert.equal(net.ok, false); assert.equal(net.step, 'record'); assert.match(net.why, /paid \(transaction ab/);
  assert.equal(decodeDonationGift(fromHex(JSON.parse(net.retry).gift)).target, GIFT_TO_NETWORK);
  const before = paid.length;
  assert.equal((await giftDonation({ recipients: SET, sat: '0', wallet: wallet(paid), federationId: 'fe'.repeat(32), donor, seats: [], fetch: fail })).step, 'amount');
  assert.equal(paid.length, before, 'nothing paid');
});

test('a paid gift is a row of the wallet\'s history, with its transaction and to whom, even when no seat keeps the record (kanban #682)', async () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const fed = 'fe'.repeat(32);
  const ok = async () => new Response('{}', { status: 200 }), fail = async () => new Response('no', { status: 422 });
  await giftDonation({ game: { gameDevPubkey: b32(0xde), gameName: 'btc-updown-15m' }, recipients: SET, sat: 100, wallet: wallet([]), federationId: fed, donor, seats: ['https://s.example'], fetch: ok, storage });
  await giftDonation({ recipients: SET, sat: 21, wallet: wallet([]), federationId: fed, donor, seats: ['https://s.example'], fetch: fail, storage });
  await giftDonation({ recipients: SET, sat: '0', wallet: wallet([]), federationId: fed, donor, seats: [], fetch: ok, storage });
  const rows = ledgerRows(storage, fed).map(({ atMs, ...r }) => r);
  assert.deepEqual(rows, [{ kind: 'donation', msat: '100000', round: null, txid: TXID, to: 'app:btc-updown-15m' },
    { kind: 'donation', msat: '21000', round: null, txid: TXID, to: 'network' }], 'the refused amount paid nothing and wrote nothing');
  assert.equal(ledgerHistory(ledgerRows(storage, fed)).length, 2, 'drawn as two rows');
});

// KANBAN #3081 (feedback #360, as the item purchase): a gift the guardians refuse is not paid - nothing kept as paid, no history row
test('#3081 a gift the guardians refuse is not paid: the record is dropped', async () => {
  const kept = new Map(), storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const fed = 'fe'.repeat(32), paid = [];
  const refusing = { ...wallet(paid), lockAccepted: async () => { throw new Error('the guardians did not accept the lock transaction: The transaction had an invalid input: 2-The note is already spent'); } };
  const r = await giftDonation({ recipients: SET, sat: 21, wallet: refusing, federationId: fed, donor, seats: ['https://s.example'], fetch: async () => new Response('{}', { status: 200 }), storage });
  assert.equal(r.ok, false); assert.match(r.why, /not paid: the federation refused the payment/);
  assert.deepEqual([...kept.keys()].filter((k) => !/ledger/i.test(k)), [], 'no paid record kept');
  assert.equal(ledgerRows(storage, fed).length, 0, 'no history row for a refused payment');
});

// kanban #8255: the donation popup's `give` of the page itself (index.html), the world around it stubbed
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
function pageGive({ frame = true, check = true, mine }) {
  const at = PAGE.indexOf('give: async (sat) => {'); assert.ok(at > 0, 'the page\'s give');
  let d = 0, end = PAGE.indexOf('{', at);
  for (; end < PAGE.length; end++) { if (PAGE[end] === '{') d++; else if (PAGE[end] === '}' && --d === 0) break; }
  const seen = { asked: [], paid: [] };
  const window = {};
  if (check) window.ARENA_POCKET_MINE = async (...a) => { seen.asked.push(a); return mine; };
  if (frame) window.ARENA_POCKET = {};
  const stubs = { window, sessionStorage: { getItem: () => null }, itemsKey: () => ({ pubkey: 'p', sign() {} }), wallets: [{ msat: 10n ** 9n, c: {}, fid: 'fed' }], sets: { set: [], seats: [] },
    origin: 'o', vault: () => ({}), fetch: async () => { throw new Error('no network'); }, console: { log() {} },
    ARENACLIENT: { giftDonation: async (o) => { seen.paid.push(o.sat); return { ok: true, txid: 'tx' }; } } };
  return { seen, give: new Function(...Object.keys(stubs), `return ({ ${PAGE.slice(at, end + 1)} }).give;`)(...Object.values(stubs)) };
}

test('#8255 the tab\'s pocket check says no: nothing is paid and the words say so', async () => {
  const w = pageGive({ mine: { ok: false, why: 'the wallet is not connected yet' } });
  const got = await w.give(500);
  assert.equal(w.seen.asked.length, 1, 'asked once');
  assert.deepEqual(w.seen.paid, [], 'nothing paid');
  assert.deepEqual(got, { ok: false, tell: 'Nothing was given now: the wallet is not connected yet.' });
});

test('#8255 the tab\'s pocket check says yes: paid as before, asked once', async () => {
  const w = pageGive({ mine: { ok: true } });
  assert.equal((await w.give(500)).ok, true);
  assert.deepEqual([w.seen.paid, w.seen.asked], [[500], [[15000, 15000]]]);
});

test('#8255 no wallet frame module: not asked, paid as before', async () => {
  const w = pageGive({ frame: false, mine: { ok: false, why: 'x' } });
  assert.equal((await w.give(500)).ok, true);
  assert.deepEqual([w.seen.paid, w.seen.asked], [[500], []]);
});

test('#8261 wallet frame module there, pocket check missing: nothing is given', async () => {
  const w = pageGive({ check: false });
  const got = await w.give(500);
  assert.deepEqual(w.seen.paid, [], 'nothing paid');
  assert.deepEqual(got, { ok: false, tell: 'Nothing was given now: this page cannot ask whose pocket this is.' });
});
