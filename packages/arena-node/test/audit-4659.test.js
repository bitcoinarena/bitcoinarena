// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4659 (audit wf20 d0-longrun-donate-2) (a way around #3293 after a long pause): a gift or an item purchase is written ahead and
// paid; the tab closes, the laptop sleeps or the seats are unreachable, and the kept paid record is handed again days later
// (donation-gift-page.js / item-buy.js: "it is handed again, never paid again"). The seat read the network set vested at its tip and at most
// VESTING_STEPS_BACK (2) days below it - a record split at its round's census height and handed 3 days later was refused by every seat for
// good: the federation held the outputs, nothing indexed them, the developers never redeemed them.
// SAFE BEHAVIOUR asserted: a paid gift split as the protocol says for its own height is kept when handed again days later (the record's
// own signed date widens the window, bounded); a fresh record still gets only the two days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { keepDonationGift, networkSetsNear, resumedDaysOf, RESUMED_RECORD_DAYS_MAX } from '../src/donation-gift-seat.js';
import { donationGiftId, giftOutputs, GIFT_TO_NETWORK } from '../../arena-protocol/src/donation-gift.js';
import { vestedShares, VESTING_DAY_BLOCKS } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x77), DONOR = schnorr.getPublicKey(SECRET);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792240000000, DAY_MS = 86400000;
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const fedWith = (held) => ({ status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) });
const heldFor = (g) => new Map(g.outputs.map((o) => [`${toHex(g.txid)}:${o.outIdx}`, cid({ paymentImage: { kind: 'hash', bytes: g.donor }, amountMsat: o.msat, claimPk: o.pk, refundPk: o.pk, expiration: 0 })]));

// the protocol developers' set in force: one entry vesting from 80 % down to 20 % over 10 days from height 1000, one plain
const NETWORK_SET = [
  { recipientPk: pointKey(0x02, 0x31), label: 'founder', shareBps: 8000, vesting: { targetBps: 2000, startHeight: 1000, days: 10 } },
  { recipientPk: pointKey(0x02, 0x32), label: 'devs', shareBps: 2000 },
];
const CENSUS = 1000 + VESTING_DAY_BLOCKS - 10;   // the lobby round's census height
const LATER = CENSUS + 3 * VESTING_DAY_BLOCKS + 5;   // the seat's tip when the kept record is handed again, 3 days on
const setAt = () => NETWORK_SET;                 // no set change: only vesting moved

const paidGift = (txid, atMs = NOW) => {
  const outs = giftOutputs({ totalMsat: 1000000n, recipients: vestedShares(NETWORK_SET, CENSUS) }).map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
  const body = { target: GIFT_TO_NETWORK, gameDevPubkey: new Uint8Array(32), gameName: '', donor: DONOR, federationId: b32(0xfe), txid: b32(txid),
    totalMsat: 1000000n, outputs: outs, atMs: BigInt(atMs) };
  return { ...body, signature: schnorr.sign(donationGiftId(body), SECRET) };
};

test('kanban #4659: a paid gift split at its census height and handed again 3 days later is kept', async () => {
  const g = paidGift(0x7c), laterMs = NOW + 3 * DAY_MS, rows = [];
  // exactly what server.js POST /donation-gift networkSetOf hands keepDonationGift at that tip
  const got = await keepDonationGift({ g, recipients: vestedShares(NETWORK_SET, LATER), networkSets: networkSetsNear({ setAt, height: LATER, censusHeights: [], atMs: g.atMs, nowMs: laterMs }),
    port: fedWith(heldFor(g)), db: openStore(':memory:'), verify, keepRows: (r) => rows.push(...r), nowMs: laterMs });
  assert.equal(got.ok, true, `a paid gift handed 3 days later is refused by every seat, its outputs never indexed: ${got.why}`);
  assert.equal(rows.length, 2);
});

test('kanban #4659: a fresh record still gets only VESTING_STEPS_BACK days; the widening is bounded', async () => {
  const asked = [];
  networkSetsNear({ setAt: (h) => { asked.push(h); return NETWORK_SET; }, height: 100000, atMs: NOW, nowMs: NOW + 60000 });
  assert.equal(Math.min(...asked), 100000 - 3 * VESTING_DAY_BLOCKS, 'one day old: one more day than the two');
  asked.length = 0;
  networkSetsNear({ setAt: (h) => { asked.push(h); return NETWORK_SET; }, height: 100000 });
  assert.equal(Math.min(...asked), 100000 - 2 * VESTING_DAY_BLOCKS, 'no date: the two days as before');
  asked.length = 0;
  networkSetsNear({ setAt: (h) => { asked.push(h); return NETWORK_SET; }, height: 100000, atMs: 0, nowMs: NOW });
  assert.equal(Math.min(...asked), 100000 - (2 + RESUMED_RECORD_DAYS_MAX) * VESTING_DAY_BLOCKS, 'a record dated at 0 widens at most RESUMED_RECORD_DAYS_MAX');
  assert.equal(resumedDaysOf(NOW + DAY_MS, NOW), 0, 'a record dated ahead widens nothing');
  // a fresh gift with a split from 3 days before its tip is still refused
  const g = paidGift(0x7d, NOW + 3 * DAY_MS);
  const got = await keepDonationGift({ g, recipients: vestedShares(NETWORK_SET, LATER), networkSets: networkSetsNear({ setAt, height: LATER, atMs: NOW + 3 * DAY_MS, nowMs: NOW + 3 * DAY_MS }),
    port: fedWith(heldFor(g)), db: openStore(':memory:'), verify, keepRows: () => {}, nowMs: NOW + 3 * DAY_MS });
  assert.equal(got.ok, false);
  assert.match(got.why, /share/);
});
