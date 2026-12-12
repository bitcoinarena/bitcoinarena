// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4600 (audit wf20 d0-reorg-donate-1) (chain-view lag; a way around #3293): the page splits a gift to the protocol developers over the network
// set IN FORCE AT A LOBBY ROUND'S CENSUS HEIGHT (index.html -> fetchDonationSet, donation-pay.js: set.validFrom <= round.censusHeight),
// pays the outputs, then posts the record. The seat (server.js POST /donation-gift networkSetOf) picks the set in force at ITS CHAIN
// TIP (donationSetInForce({ height: chainTip() })) and only adds that set's vesting steps (vestedSetsNear). When the developers'
// approved change (validFrom = deciding approval's at_height + 1) lies between the round's census height and the seat's tip - every
// change, for as long as the lobby still lists rounds of the older census (a day's series shares one) - every seat refuses the record
// after the federation already holds the outputs: the developers' rows are never indexed and the donor's sats are gone.
// SAFE BEHAVIOUR asserted: a gift split exactly as the set in force at its round's census height says is kept by a seat a few blocks ahead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { keepDonationGift, networkSetsNear } from '../src/donation-gift-seat.js';
import { donationGiftId, giftOutputs, GIFT_TO_NETWORK } from '../../arena-protocol/src/donation-gift.js';
import { vestedShares, donationSetId } from '../../arena-protocol/src/donation.js';
import { donationSetInForce } from '../../arena-protocol/src/authority.js';
import { donationProposalId, donationApprovalDigest, approvedDonationSets } from '../../arena-protocol/src/donation-vote.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x77), DONOR = schnorr.getPublicKey(SECRET);
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1792240000000;
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const fedWith = (held) => ({ status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) });
const heldFor = (g) => new Map(g.outputs.map((o) => [`${toHex(g.txid)}:${o.outIdx}`, cid({ paymentImage: { kind: 'hash', bytes: g.donor }, amountMsat: o.msat, claimPk: o.pk, refundPk: o.pk, expiration: 0 })]));

const sk = (n) => { const b = new Uint8Array(32); b[31] = n; b[0] = 1; return b; };
const pk = (n) => secp256k1.getPublicKey(sk(n), true);
const sign = (digest, n) => secp256k1.sign(digest, sk(n));
const verifySecp256k1 = (sig, digest, key) => secp256k1.verify(sig, digest, key);
const NET = b32(7);
const PARENT = [{ recipientPk: pk(1), shareBps: 6667, label: 'dev a' }, { recipientPk: pk(2), shareBps: 3333, label: 'dev b' }];
const NEW = [{ recipientPk: pk(1), shareBps: 6000, label: 'dev a' }, { recipientPk: pk(2), shareBps: 3000, label: 'dev b' }, { recipientPk: pk(3), shareBps: 1000, label: 'dev c' }];

const CENSUS = 156760;      // the lobby round's census height: the parent set is in force there
const APPROVED_AT = 156762; // dev a's accepting approval: the change is in force from 156763
const TIP = 156780;         // the seat's chain tip, 20 blocks later

test('a gift split over the set in force at its round\'s census height is kept by a seat whose tip passed a set change', async () => {
  const p0 = { networkId: NET, serial: 4n, parentSetId: donationSetId(PARENT), proposer: pk(2), recipients: NEW };
  const p = { ...p0, signature: sign(donationProposalId(p0), 2) };
  const a0 = { proposalId: donationProposalId(p), atHeight: APPROVED_AT, accept: true, signer: pk(1) };
  const approval = { ...a0, signature: sign(donationApprovalDigest(a0), 1) };
  const known = [{ networkId: NET, serial: 3n, validFrom: 156038, recipients: PARENT }];
  const { sets } = await approvedDonationSets({ networkId: NET, known, ballots: [{ proposal: p, approvals: [approval] }], verifySecp256k1 });
  const signed = (x) => ({ ...x, signature: new Uint8Array(64).fill(1) });
  const all = [signed({ networkId: NET, serial: 3n, validFrom: 156038, recipients: PARENT }), signed({ networkId: NET, serial: 4n, validFrom: 156000, recipients: NEW })];
  const inForce = (height) => donationSetInForce({ networkId: NET, authority: b32(0), recovery: b32(1), sets: all, height, verify: () => true, approved: [...sets] });

  // THE PAGE: the set in force at the round's census height (fetchDonationSet), the gift split over it and paid
  const atCensus = inForce(CENSUS);
  assert.equal(atCensus.serial, 3n, 'the parent set is in force at the round\'s census height');
  const totalMsat = 1000000n;
  const outs = giftOutputs({ totalMsat, recipients: vestedShares(atCensus.recipients, CENSUS) }).map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat }));
  const body = { target: GIFT_TO_NETWORK, gameDevPubkey: new Uint8Array(32), gameName: '', donor: DONOR, federationId: b32(0xfe), txid: b32(0x7a),
    totalMsat, outputs: outs, atMs: BigInt(NOW) };
  const g = { ...body, signature: schnorr.sign(donationGiftId(body), SECRET) };
  const port = fedWith(heldFor(g));   // the federation holds these outputs: the donor's sats have left the wallet

  // THE SEAT (server.js networkSetOf): the set in force at its own chain tip, and its vesting steps below
  const setAt = (h) => { const f = inForce(h); return f.ok ? f.recipients : null; };
  const atTip = inForce(TIP);
  assert.equal(atTip.serial, 4n, 'the developers\' change is in force at the seat\'s tip');
  const rows = [];
  const got = await keepDonationGift({ g, recipients: vestedShares(atTip.recipients, TIP), networkSets: networkSetsNear({ setAt, height: TIP, censusHeights: [CENSUS] }), port,
    db: openStore(':memory:'), verify, keepRows: (r) => rows.push(...r), nowMs: NOW });
  assert.equal(got.ok, true, `the paid gift is refused by every seat past the change, its outputs never indexed for the developers: ${got.why}`);
  assert.equal(rows.length, 2);
});

test('kanban #4600: only census heights at most the tip and at most VESTING_STEPS_BACK days below it are read, the tip\'s set first', () => {
  const asked = [];
  const A = [{ recipientPk: pk(1), shareBps: 10000, label: 'a' }], B = [{ recipientPk: pk(2), shareBps: 10000, label: 'b' }];
  const setAt = (h) => { asked.push(h); return h >= 1000 ? A : B; };
  const got = networkSetsNear({ setAt, height: 1000, censusHeights: [1001, 999, 1000 - 289, 'x'] });
  assert.equal(got[0], A, 'the tip\'s set first');
  assert.equal(got.length, 2, 'the tip\'s set and the one in force below the change, once each');
  assert.ok(!asked.includes(1001), 'no height above the tip');
  assert.ok(!asked.includes(1000 - 289), 'no height more than two vesting days below the tip');
  assert.deepEqual(networkSetsNear({ setAt: () => null, height: 1000, censusHeights: [999] }), [], 'no set in force: none');
});
