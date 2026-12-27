// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A KEY ON BOTH PAYEE LISTS (kanban #7454). A market's own donation set may name the seats' keys. What such a key is paid is held to what the node row's cap
// and the donation's cap leave together: the planner's own settlement is no OFF_TABLE_CLAIM whatever keys the set names, and one that pays more than both
// caps, or a stranger, is one all the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unpayableClaims, leftTheRound, entryPayeeKeys } from '../src/named-claim-payees.js';
import { bookLockSettlement } from '../src/lock-settlement.js';
import { donationSetStands, isRecipientKey } from '../src/donation.js';
import { marketTermsFit } from '../src/manifest.js';
import { DELIVERED } from '../src/payout.js';
import { refundKeyOf } from '../src/stake-lock.js';
import { toHex } from '../src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// an x-only key that is a real curve point (a donation set takes only points): the first one at or after a fixed start
const point = (n) => { const k = b32(n); for (let i = 0; i < 256; i++) { k[31] = i; if (isRecipientKey(refundKeyOf(k))) return k.slice(); } throw new Error('no point'); };
const RID = b32(0x5f), AGG = 'ab'.repeat(32), NO_FEES = { ppm: 0n, baseMsat: 0n };
const SEATS = [0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17].map(point);
const AUTHOR = refundKeyOf(point(0x21)), NETWORK = refundKeyOf(point(0x22)), RESERVE = refundKeyOf(point(0x23));
const NAMED = SEATS.slice(0, 5).map((k) => toHex(refundKeyOf(k))).sort();
const STAKE = 1000000n;

// what arena-claim-read says of the accepted settlement: one spend per claimed lock, the plan's payouts as its outputs
const readOf = (plan) => {
  const outputs = plan.payouts.map((p, i) => ({ out_idx: i, kind: 'outgoing', claim_pk: toHex(p.payoutPk), refund_pk: toHex(p.payoutPk), amount_msat: Number(p.msat) }));
  return plan.claims.map((c) => ({ kind: 'claim', txid: 'cc'.repeat(32), session: 3, outpoint: `${toHex(c.outpoint.txid)}:0`, named_keys: NAMED, agg_key: AGG, outputs,
    lock: { round_id: toHex(RID), amount_msat: Number(c.amountMsat), refund_pk: toHex(refundKeyOf(c.pubkey)), payment_image: c.kind === 'fee' ? { hash: '00' } : { point: '02' } } }));
};

function settledMarket({ nodeBps, donationBps, reserveBps, gameSet, change = (outputs) => outputs, unread = {} }) {
  const terms = { nodeFeeBps: nodeBps, donationBps, ...(reserveBps ? { reserveBps } : {}), question: 'Up?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 60000n, sourceRule: 'r' };
  const fit = marketTermsFit(terms);
  assert.equal(fit.ok, true, `setup: the manifest rules take these terms: ${fit.why}`);
  const stands = donationSetStands(gameSet);
  assert.equal(stands.ok, true, `setup: the donation set stands: ${stands.why}`);
  const fee = (STAKE * BigInt(nodeBps + donationBps)) / 10000n;
  const orders = [0x31, 0x32].map((n) => { const pubkey = point(n); return { pubkey, entryId: toHex(pubkey), outcome: DELIVERED, score: 0, stakeMsat: STAKE, feeMsat: fee }; });
  const locks = new Map(orders.map((e, i) => [e.entryId, { outpoint: { txid: b32(0x40 + i), outIdx: 0n }, amountMsat: STAKE, refundPk: refundKeyOf(e.pubkey) }]));
  const feeLocks = new Map(orders.map((e, i) => [e.entryId, { outpoint: { txid: b32(0x60 + i), outIdx: 0n }, amountMsat: fee, preimage: b32(0x80 + i) }]));
  // two orders of one size matched: the first picked the outcome and is paid both stakes, the fees are all due
  const table = { feesDueMsat: 2n * fee, claimed: [{ entry: orders[0].entryId, stakeMsat: STAKE, feeMsat: fee, outMsat: 2n * STAKE }, { entry: orders[1].entryId, stakeMsat: STAKE, feeMsat: fee, outMsat: 0n }] };
  const plan = bookLockSettlement({ roundId: RID, table, entries: orders, locks, feeLocks, fees: NO_FEES, contract: { nodes: SEATS }, nodeBps, donationBps, reserveBps, reserveKey: RESERVE,
    donation: { recipients: { network: [{ recipientPk: NETWORK, shareBps: 10000, label: 'devs' }], game: gameSet } } });
  assert.equal(plan.ok, true, `setup: the honest plan is built: ${plan.why}`);
  assert.equal(plan.payouts.find((p) => p.kind === 'qualifier').msat, 2n * STAKE, 'setup: the winner is paid in full');
  // the payees as a seat reads them (server.js namedPayeesFor): its node row, the round's set, the hosted market's set, the book's rates
  const payees = { nodeKeys: new Set(SEATS.map((k) => toHex(refundKeyOf(k)))), donationKeys: new Set([toHex(NETWORK)]), reserveKeys: new Set([toHex(RESERVE)]),
    gameDonationKeys: new Set(gameSet.map((r) => toHex(r.recipientPk))), market: { nodeBps, donationBps }, fees: NO_FEES, ...unread };
  const entries = orders.map((e) => ({ roundId: RID, playerPubkey: e.pubkey }));
  const spends = readOf(plan).map((x) => ({ ...x, outputs: change(x.outputs.map((o) => ({ ...o }))) }));
  const found = unpayableClaims({ spends, roundId: toHex(RID), entries, payees });
  const left = leftTheRound({ spends, entryKeys: entryPayeeKeys(entries), payees });
  return { offences: found.map((x) => ({ offence: x.offence, why: x.why, offenders: x.offenders.length })), leftMsat: String(left.msat) };
}

const ordinary = [{ recipientPk: AUTHOR, shareBps: 10000, label: 'author' }];
const seatsNamed = [...ordinary, ...SEATS.map((k, i) => ({ recipientPk: refundKeyOf(k), shareBps: 0, label: `s${i}` }))];
const CLEAN = { offences: [], leftMsat: '0' };

test('control: the same markets with the author\'s own key alone read clean', () => {
  assert.deepEqual(settledMarket({ nodeBps: 40, donationBps: 0, reserveBps: 0, gameSet: ordinary }), CLEAN);
  assert.deepEqual(settledMarket({ nodeBps: 500, donationBps: 20, reserveBps: 20, gameSet: ordinary }), CLEAN);
});

test('a market without a donation (0.4 % node fee) whose set names the seats\' keys at share 0: its honest settlement is no offence', () => {
  assert.deepEqual(settledMarket({ nodeBps: 40, donationBps: 0, reserveBps: 0, gameSet: seatsNamed }), CLEAN);
});

test('a market with the reserve (5 % node fee, 0.2 % reserve) whose set names the seats\' keys at share 0: its honest settlement is no offence', () => {
  assert.deepEqual(settledMarket({ nodeBps: 500, donationBps: 20, reserveBps: 20, gameSet: seatsNamed }), CLEAN);
});

// a set where the author and a seat share the donation, and the seat is paid as both
const shared = [{ recipientPk: AUTHOR, shareBps: 5000, label: 'author' }, { recipientPk: refundKeyOf(SEATS[0]), shareBps: 5000, label: 's0' }];
test('a seat that is a real recipient of the donation is paid as both, and that is no offence', () => {
  assert.deepEqual(settledMarket({ nodeBps: 40, donationBps: 100, reserveBps: 0, gameSet: shared }), CLEAN);
});

const isSeat = (o) => SEATS.some((k) => toHex(refundKeyOf(k)) === o.refund_pk);
for (const [what, gameSet] of [['the author\'s key alone', ordinary], ['the seats\' keys too', seatsNamed]]) test(`the signers who pay a seat past the caps are named, the set holding ${what}`, () => {
  const terms = { nodeBps: 40, donationBps: 0, reserveBps: 0, gameSet };
  const more = settledMarket({ ...terms, change: (outputs) => { outputs.find(isSeat).amount_msat += 5000; return outputs; } });
  assert.deepEqual(more.offences.map((x) => [x.offence, x.offenders]), [['OFF_TABLE_CLAIM', 5]]);
  assert.equal(more.leftMsat, '5000');
  const stranger = settledMarket({ ...terms, change: (outputs) => { const key = toHex(refundKeyOf(point(0x51))), o = outputs.find(isSeat); o.claim_pk = key; o.refund_pk = key; return outputs; } });
  assert.deepEqual(stranger.offences.map((x) => [x.offence, x.offenders]), [['OFF_TABLE_CLAIM', 5]]);
  assert.ok(BigInt(stranger.leftMsat) > 0n);
});

for (const [what, unread] of [['the node keys', { nodeKeys: null }], ['the round\'s donation set', { donationKeys: null }], ['the market\'s set', { gameDonationKeys: null }]])
  test(`with ${what} unread an honest settlement is no offence, and nothing is counted as left`, () => {
    for (const x of [{ nodeBps: 40, donationBps: 0, reserveBps: 0, gameSet: seatsNamed }, { nodeBps: 40, donationBps: 100, reserveBps: 0, gameSet: shared }, { nodeBps: 500, donationBps: 20, reserveBps: 20, gameSet: seatsNamed }])
      assert.deepEqual(settledMarket({ ...x, unread }), CLEAN);
  });
