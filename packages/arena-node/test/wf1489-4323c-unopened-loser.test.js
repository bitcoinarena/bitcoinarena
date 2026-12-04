// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4323 part C (ruling #4360 C, audit #4138): ONE LOSER NEVER FREEZES A ROUND. A loser whose shares were gathered and do not open
// its stake (a hash-locked entry that dealt another secret, Decision B) made Settlement.message() refuse the whole round ("a loser's P
// could not be opened"): no winner paid, no fee lock claimed, every lock expiring back. Now that lock is left out - it expires back to its
// player - and the round settles for everybody else, the settlement naming the lock it left out. Too few shares still waits (not definitive).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { LockSettlement } from '../src/settlement.js';
import { encodeRoundContract, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { GIFTS_IN_FEE_LOCK_VERSION, MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { FEES_TODAY } from '../../arena-protocol/src/fee-proposal.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { HOSTED } from './plugins/hosted.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1788700000000;
const STAKE = 100000n, FEE = 10000n;   // protocol 27: the whole 10 % in the fee lock
const RID = b32(0x71);
const CLAIM_PK = Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x33))]);
const NODES = [b32(8), b32(9)];
const SITE = pointKey(0x03, 0x5e);   // the website both entries came through
const FED_A = b32(0xaa);
const contractOf = (federationId) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: BigInt(NOW), randomnessRule: 'bitcoin-block-hash', startTimeMs: BigInt(NOW) + MIN_ENTRY_WINDOW_MS,
  entryCloseMs: BigInt(NOW) + MIN_ENTRY_WINDOW_MS + 200000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: STAKE, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: GIFTS_IN_FEE_LOCK_VERSION });
const IN_FORCE = FEES_TODAY;
const fields = (msat, i) => ({ paymentImage: { kind: 'hash', bytes: '' }, amountMsat: String(msat), claimPk: toHex(CLAIM_PK), refundPk: toHex(pointKey(0x02, 0x10 + i)), expiration: 1000 });
const W = { entryId: b32(0x61), pubkey: b32(0x41), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb1), frontendPk: SITE, outcome: DELIVERED, score: 5 };
const L1 = { entryId: b32(0x62), pubkey: b32(0x42), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb2), frontendPk: SITE, outcome: FAILED, score: 0 };
const L2 = { entryId: b32(0x63), pubkey: b32(0x43), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb3), frontendPk: SITE, outcome: FAILED, score: 0 };
const ENTRIES = [W, L1, L2];
const NO_FEES = { ppm: 0n, baseMsat: 0n };
const NOT_OPENED = { ok: false, definitive: true, held: 5, why: 'those shares do not open that stake: not the committed preimage' };

function seat(openOf) {
  const round = new Round(openStore(':memory:'), () => NOW, { plugins: HOSTED });
  const encoded = encodeRoundContract({ ...contractOf(TEST_FEDERATION_ID), nodes: NODES });
  round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: encoded } : null);
  const idx = (eid) => ENTRIES.findIndex((e) => toHex(e.entryId) === toHex(eid));
  round.stakeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:0`, fields: fields(STAKE - FEE, i) }; };
  round.feeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:1`, fields: fields(FEE, i) }; };
  const settled = [];
  const port = { fees: async () => NO_FEES, settle: async (x) => { settled.push(x); return { message: '00', txid: 'ab'.repeat(32) }; } };
  const stakeSecrets = { open: async ({ entryId }) => openOf(ENTRIES[idx(entryId)]) };
  const ls = new LockSettlement(round, { curve, port, stakeSecrets, random: (n) => crypto.getRandomValues(new Uint8Array(n)), now: () => NOW,   // before G (ruling #4408)
    dkg: { signerNodeFor: () => ({ ok: true, signerNode: { id: 1 }, pool: { groupPublicKey: CLAIM_PK } }) },
    feesFor: () => IN_FORCE, donationTargetFor: () => ({ ok: true, target: TARGET }), reserveKeyFor: async () => RK,
    signerNodesFor: () => ({ gameVerify: NODES, settlement: NODES }), winnings: { sendsFor: () => new Map() } });
  ls.entriesOnRecord = () => ({ ok: true, entries: ENTRIES.map((e) => ({ ...e })), leftOut: [] });
  return { ls, round, settled };
}
const TARGET = { network: [{ recipientPk: pointKey(0x02, 0xa1), shareBps: 10000, label: 'dev' }], game: [{ recipientPk: pointKey(0x02, 0xa2), shareBps: 10000, label: 'game' }] };
const RK = pointKey(0x02, 0xe5);
const stakeClaims = (claims) => claims.filter((c) => c.kind !== 'fee');
const winnerPaid = (payouts) => payouts.filter((p) => (p.kind || 'qualifier') === 'qualifier').reduce((t, p) => t + p.msat, 0n);

test('#4323 C: every loser opened - the round settles as today, both losers\' locks claimed', async () => {
  const { ls } = seat(() => ({ ok: true, preimage: b32(0x55) }));
  const m = await ls.message(RID);
  assert.equal(m.ok, true, m.why);
  assert.equal(stakeClaims(m.claims).length, 2);
  assert.equal(m.plan.unopened, undefined, 'nothing left out');
});

test('#4323 C: one loser whose shares do not open its stake is left out; the round settles for everybody else', async () => {
  const { ls, round } = seat((e) => (e === L2 ? NOT_OPENED : { ok: true, preimage: b32(0x55) }));
  const all = await seat(() => ({ ok: true, preimage: b32(0x55) })).ls.message(RID);
  const m = await ls.message(RID);
  assert.equal(m.ok, true, `one unopenable loser refused the whole round's settlement: ${m.why}`);
  const stakes = stakeClaims(m.claims);
  assert.equal(stakes.length, 1, 'only the opened loser\'s lock is claimed');
  assert.equal(toHex(stakes[0].pubkey), toHex(L1.pubkey));
  assert.ok(m.claims.filter((c) => c.kind === 'fee').length >= 1, 'the fee locks are still claimed');
  const paid = winnerPaid(m.plan.payouts), paidAll = winnerPaid(all.plan.payouts);
  console.log(`  winner paid ${paid} msat with one loser left out, ${paidAll} msat with both claimed`);
  assert.ok(paid > 0n && paid < paidAll, 'the winner is paid from the other loser\'s lock, less by the left-out stake');
  assert.deepEqual(m.plan.unopened.map((u) => toHex(u.pubkey)), [toHex(L2.pubkey)], 'the settlement names the lock it left out');
  assert.match(m.plan.unopened[0].why, /do not open/);
  assert.equal(ls.summary(RID).unopened[0].pk, toHex(L2.pubkey));
  assert.equal(round.lockUnopened(RID).has(toHex(L2.pubkey)), true, 'kept in the store');
  // and the plan rebuilt from the store (no preimage opened) leaves the same lock out
  const again = await ls.planOf(RID, { withSends: true });
  assert.equal(stakeClaims(again.plan.claims).length, 1);
});

test('#4323 C: too few shares is not definitive - before G (ruling #4408) the round waits, nothing is left out', async () => {
  const { ls } = seat((e) => (e === L2 ? { ok: false, held: 3, why: '3 of 5 shares: a stake nobody can open stays in flight' } : { ok: true, preimage: b32(0x55) }));
  const m = await ls.message(RID);
  assert.equal(m.ok, false);
  assert.match(m.why, /could not be opened/);
});
