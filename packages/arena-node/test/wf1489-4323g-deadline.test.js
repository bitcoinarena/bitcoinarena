// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4323, ruling #4408 (comment 12834): A LOSER WHOSE SHARES CANNOT BE GATHERED. Before the deadline G = final_after + 30 min a lock whose
// P this seat could not open holds the build, as before. From G the plan carries every claimed loser's P (each seat checks P*G == the stake point
// itself, no shares needed), a lock is left out only when no seat holds its P, and a seat holding the P of a lock a plan leaves out refuses that
// plan and sends the P with its refusal, so the next build claims it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as curve from '../src/curve.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { LockSettlement, decodeCarried, GATHER_DEADLINE_MS } from '../src/settlement.js';
import { StakeSecrets } from '../src/stake-secret.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { sha256 } from '../../arena-protocol/src/hash.js';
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
const RID = b32(0x72);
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

const P = (e) => b32(0x50 + ENTRIES.indexOf(e));
const pointOf = (p) => curve.pointFromScalar(BigInt('0x' + toHex(p)));
const G_AT = windowsOf({ ...contractOf(TEST_FEDERATION_ID), nodes: NODES }).finalAfterMs + GATHER_DEADLINE_MS;
const TOO_FEW = { ok: false, held: 4, why: '4 of 5 shares: a stake nobody can open stays in flight' };

function seat(openOf, { at }) {
  const round = new Round(openStore(':memory:'), () => NOW, { plugins: HOSTED });
  const encoded = encodeRoundContract({ ...contractOf(TEST_FEDERATION_ID), nodes: NODES });
  round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: encoded } : null);
  const idx = (eid) => ENTRIES.findIndex((e) => toHex(e.entryId) === toHex(eid));
  round.stakeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:0`, fields: fields(STAKE - FEE, i) }; };
  round.feeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:1`, fields: fields(FEE, i) }; };
  // the transaction's id names the stake locks it claims: two plans that claim other locks are other bytes
  const port = { fees: async () => NO_FEES, settle: async (x) => ({ message: '00',
    txid: toHex(sha256(Buffer.from(x.claims.filter((c) => c.kind !== 'fee').map((c) => toHex(c.pubkey)).join(',')))) }) };
  // THE REAL StakeSecrets.offer (P*G == the stake point), over a handout whose A0 is the entry's stake point; open() as the seat gathered
  const stakeSecrets = new StakeSecrets(round, { curve, random: (n) => crypto.getRandomValues(new Uint8Array(n)) });
  stakeSecrets.handoutOf = (eid) => { const e = ENTRIES[idx(eid)]; const sp = pointOf(P(e));
    return { ok: true, entry: { stakePoint: sp, stakeCommitment: b32(0xee) }, handout: { commitments: [sp] } }; };
  stakeSecrets.open = async ({ entryId }) => stakeSecrets.offeredKept.get(toHex(entryId)) || openOf(ENTRIES[idx(entryId)]);
  const ls = new LockSettlement(round, { curve, port, stakeSecrets, random: (n) => crypto.getRandomValues(new Uint8Array(n)), now: () => Number(at),
    dkg: { signerNodeFor: () => ({ ok: true, signerNode: { id: 1, share: 7n }, pool: { groupPublicKey: CLAIM_PK } }) },
    feesFor: () => IN_FORCE, donationTargetFor: () => ({ ok: true, target: TARGET }), reserveKeyFor: async () => RK,
    signerNodesFor: () => ({ gameVerify: NODES, settlement: NODES }), winnings: { sendsFor: () => new Map() } });
  ls.entriesOnRecord = () => ({ ok: true, entries: ENTRIES.map((e) => ({ ...e })), leftOut: [] });
  return { ls, round, stakeSecrets };
}
const TARGET = { network: [{ recipientPk: pointKey(0x02, 0xa1), shareBps: 10000, label: 'dev' }], game: [{ recipientPk: pointKey(0x02, 0xa2), shareBps: 10000, label: 'game' }] };
const RK = pointKey(0x02, 0xe5);
const stakeClaims = (claims) => claims.filter((c) => c.kind !== 'fee');
const opens = (e) => ({ ok: true, preimage: P(e) });
const wire = (carry) => decodeCarried(new Uint8Array(Buffer.from(JSON.stringify(carry))));   // as POST /settle-commit's body reads it

test('#4408: before G a lock whose P this seat could not gather holds the build, as today; nothing is carried', async () => {
  const { ls } = seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT - 1n });
  const m = await ls.message(RID);
  assert.equal(m.ok, false);
  assert.match(m.why, /could not be opened/);
  const ok = await seat(opens, { at: G_AT - 1n }).ls.message(RID);
  assert.equal(ok.ok, true, ok.why);
  assert.equal(ok.carry, undefined);
  assert.equal(seat(opens, { at: G_AT - 1n }).ls.carryFor(RID, ok), null, 'no P travels before G');
});

test('#4408: shares held back from one seat only - after G the plan carries P from another seat; the slow seat checks P*G and signs the same bytes', async () => {
  const A = seat(opens, { at: G_AT });
  const B = seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT });
  const mA = await A.ls.message(RID);
  assert.equal(mA.ok, true, mA.why);
  assert.equal(stakeClaims(mA.claims).length, 2);
  const carry = A.ls.carryFor(RID, mA);
  assert.equal(carry.opened.length, 2, 'every claimed loser\'s P travels with the plan');
  // B alone (no P carried) would leave L2 out after G: other bytes
  const alone = await seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT }).ls.message(RID);
  assert.notEqual(alone.txid, mA.txid);
  // with A's carried P: checked (P*G == stake point) and the same plan built
  const c = await B.ls.commit(RID, { txid: mA.txid, carried: wire(carry) });
  assert.equal(c.ok, true, `the slow seat refused the plan that carries the P it could not gather: ${c.why}`);
  const mB = await B.ls.message(RID);
  assert.equal(mB.txid, mA.txid, 'the slow seat built the same settlement');
  assert.equal(stakeClaims(mB.claims).length, 2);
});

test('#4408: a carried P that is not the scalar of the stake point is not taken', async () => {
  const B = seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT });
  const bad = { opened: [[toHex(L2.entryId), toHex(b32(0x99))]], leftOut: [] };
  const c = await B.ls.commit(RID, { txid: 'cd'.repeat(32), carried: wire(bad) });
  assert.equal(c.ok, false);
  assert.equal(B.stakeSecrets.offeredKept.has(toHex(L2.entryId)), false, 'a false P is never kept');
  const m = await B.ls.message(RID);
  assert.equal(stakeClaims(m.claims).length, 1, 'L2 stays left out at this seat');
});

test('#4408: three colluding seats withhold - no seat holds P, the lock is left out at G, the rest settles at every seat alike', async () => {
  const A = seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT });
  const B = seat((e) => (e === L2 ? { ...TOO_FEW, held: 3 } : opens(e)), { at: G_AT });
  const mA = await A.ls.message(RID), mB = await B.ls.message(RID);
  assert.equal(mA.ok, true, `the round stayed frozen past G: ${mA.why}`);
  assert.equal(mA.txid, mB.txid, 'both seats left the same lock out');
  assert.deepEqual(stakeClaims(mA.claims).map((x) => toHex(x.pubkey)), [toHex(L1.pubkey)]);
  assert.ok(mA.claims.some((x) => x.kind === 'fee'), 'the fee locks are claimed');
  assert.deepEqual(mA.plan.unopened.map((u) => toHex(u.pubkey)), [toHex(L2.pubkey)], 'the settlement names the lock');
  assert.match(mA.plan.unopened[0].why, /could not be opened by any seat/);
  assert.deepEqual(A.ls.carryFor(RID, mA).leftOut, [toHex(L2.pubkey)]);
  const c = await B.ls.commit(RID, { txid: mA.txid, carried: wire(A.ls.carryFor(RID, mA)) });
  assert.equal(c.ok, true, c.why);
});

test('#4408: a proposer that leaves out a lock another seat opened is refused with P; the next build claims it', async () => {
  const A = seat((e) => (e === L2 ? TOO_FEW : opens(e)), { at: G_AT });
  const B = seat(opens, { at: G_AT });
  const mA = await A.ls.message(RID);
  assert.equal(stakeClaims(mA.claims).length, 1, 'the proposer holds no P for L2 and left it out');
  const c = await B.ls.commit(RID, { txid: mA.txid, carried: wire(A.ls.carryFor(RID, mA)) });
  assert.equal(c.ok, false);
  assert.match(c.why, /holds the P of a lock that plan leaves out/);
  assert.ok(c.why.includes(`opened=${toHex(L2.entryId)}:${toHex(P(L2))}`), 'the refusal sends that P');
  assert.equal(A.ls.takeRefusedP(RID, [`http://b: ${c.why}`]), 1, 'the proposer takes the P (checked P*G)');
  const again = await A.ls.message(RID);
  assert.equal(stakeClaims(again.claims).length, 2, 'the next build claims the lock');
  assert.equal(again.plan.unopened, undefined);
  const mB = await B.ls.message(RID);
  assert.equal(again.txid, mB.txid);
  assert.equal((await B.ls.commit(RID, { txid: again.txid, carried: wire(A.ls.carryFor(RID, again)) })).ok, true);
  // and the real StakeSecrets.open answers the offered P
  const viaOpen = await StakeSecrets.prototype.open.call(A.stakeSecrets, { roundId: RID, entryId: L2.entryId, needed: 5 });
  assert.equal(toHex(viaOpen.preimage), toHex(P(L2)));
});
