// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit #1489 sm1-round-1206-1 (state machine: a table's claim-key epoch x a round's locks x its settlement, kanban #4450).
// A table committee's claim key is per committee, not per round. A round R opens on key epoch 0; W enters and locks to K0. The epoch-0
// key loses a holder for 30 minutes, key epoch 1 forms (K1), and the lock door (claimKeyOf -> dkg.signerNodeFor(nodes), the NEWEST formed
// key) now takes L1's and L2's locks to K1 in the same round. The epoch-0 holder comes back (the 4450 test's "returning holder"): this seat
// holds BOTH keys' shares. Ruling #4450 (4): "locks made to the old key settle by it if it can still sign". But planOf reads ONE key for the
// round (roundLockKeyOf: the first lock of entriesOf) and refuses the whole plan when any lock names the other key: no winner is paid, no fee
// lock claimed, every lock only returns at expiry. Which key is "the round's" also depends on the order of this seat's own locks.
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
const K0 = Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x33))]);
const K1 = Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x34))]);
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
const fields = (msat, i, k) => ({ paymentImage: { kind: 'hash', bytes: '' }, amountMsat: String(msat), claimPk: toHex(k), refundPk: toHex(pointKey(0x02, 0x10 + i)), expiration: 1000 });
const W = { entryId: b32(0x61), pubkey: b32(0x41), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb1), frontendPk: SITE, outcome: DELIVERED, score: 5 };
const L1 = { entryId: b32(0x62), pubkey: b32(0x42), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb2), frontendPk: SITE, outcome: FAILED, score: 0 };
const L2 = { entryId: b32(0x63), pubkey: b32(0x43), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(0xb3), frontendPk: SITE, outcome: FAILED, score: 0 };
const ENTRIES = [W, L1, L2];
const NO_FEES = { ppm: 0n, baseMsat: 0n };
const NOT_OPENED = { ok: false, definitive: true, held: 5, why: 'those shares do not open that stake: not the committed preimage' };


// W locked under epoch 0 (before the key was made again), L1 and L2 under epoch 1
const KEY_OF = [K0, K1, K1];
function seat(order = ENTRIES, { signs = [K0, K1] } = {}) {
  const round = new Round(openStore(':memory:'), () => NOW, { plugins: HOSTED });
  const encoded = encodeRoundContract({ ...contractOf(TEST_FEDERATION_ID), nodes: NODES });
  round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: encoded } : null);
  const idx = (eid) => ENTRIES.findIndex((e) => toHex(e.entryId) === toHex(eid));
  round.entriesOf = () => order.map((e) => ({ entryId: e.entryId, pubkey: e.pubkey }));
  round.stakeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:0`, fields: fields(STAKE - FEE, i, KEY_OF[i]) }; };
  round.feeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:1`, fields: fields(FEE, i, KEY_OF[i]) }; };
  const port = { fees: async () => NO_FEES, settle: async () => ({ message: '00', txid: 'ab'.repeat(32) }) };
  const stakeSecrets = { open: async () => ({ ok: true, preimage: b32(0x55) }) };
  // this seat holds a share of both epochs' keys (dkg.signerNodeFor answers the key a lock names; with none, the newest: K1)
  const dkg = { signerNodeFor: (_nodes, o = {}) => {
    const k = o.claimPk instanceof Uint8Array ? o.claimPk : K1;
    if (!signs.some((x) => toHex(x) === toHex(k))) return { ok: false, why: 'this node holds no share of the claim key that names (of any key epoch of that committee)' };
    return { ok: true, signerNode: { id: 1 }, pool: { groupPublicKey: k } }; },
    // kanban #4461: the key epoch each formed key is (K0 epoch 0, K1 epoch 1), share or not
    claimKeyEpoch: (_nodes, pk) => (toHex(pk) === toHex(K0) ? 0 : toHex(pk) === toHex(K1) ? 1 : null) };
  const ls = new LockSettlement(round, { curve, port, stakeSecrets, random: (n) => crypto.getRandomValues(new Uint8Array(n)), now: () => NOW,
    dkg, feesFor: () => IN_FORCE, donationTargetFor: () => ({ ok: true, target: TARGET }), reserveKeyFor: async () => RK,
    signerNodesFor: () => ({ gameVerify: NODES, settlement: NODES }), winnings: { sendsFor: () => new Map() } });
  ls.entriesOnRecord = () => ({ ok: true, entries: ENTRIES.map((e) => ({ ...e })), leftOut: [] });
  return { ls, round };
}
const TARGET = { network: [{ recipientPk: pointKey(0x02, 0xa1), shareBps: 10000, label: 'dev' }], game: [{ recipientPk: pointKey(0x02, 0xa2), shareBps: 10000, label: 'game' }] };
const RK = pointKey(0x02, 0xe5);

test('sm1-round-1206-1: a round whose locks span a claim-key epoch change still settles the locks this seat can sign (ruling #4450 (4))', async () => {
  const { ls } = seat();
  const p = await ls.planOf(RID, { withSends: true });
  console.log(`  planOf: ok=${p.ok} why=${p.why || '-'}`);
  assert.equal(p.ok, true, `a round with locks under key epochs 0 and 1 (this seat holds both shares) is never settled: ${p.why}`);
});

test('sm1-round-1206-1: the key a round settles under does not depend on the order of this seat\'s own lock rows', async () => {
  const a = await seat([W, L1, L2]).ls.planOf(RID, { withSends: true });
  const b = await seat([L1, W, L2]).ls.planOf(RID, { withSends: true });
  console.log(`  order W first: ${a.ok ? toHex(a.claimPk).slice(0, 12) : a.why}; order L1 first: ${b.ok ? toHex(b.claimPk).slice(0, 12) : b.why}`);
  assert.equal(a.ok && b.ok, true, `refused: ${a.why || b.why}`);
});

// RULING #4472 (spec, 2026-12-06): one key per round - the lowest key epoch among its locks; a lock to another key is no entry of the round
// (a gone stake, back at expiry); the round's key unable to sign - nothing is claimed.
import { roundLockKeyOf } from '../src/settlement.js';
const outpointsOf = (p) => JSON.stringify(p, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v));

test('#4472: the round settles by K0 (the lowest epoch) with W\'s entry; L1 and L2 (locked to K1) are left out, nothing of theirs claimed', async () => {
  const { ls, round } = seat([L1, L2, W]);
  assert.equal(toHex(roundLockKeyOf(round, RID, ls.dkg, NODES)), toHex(K0), 'the round\'s key is the lowest epoch\'s, whatever the row order');
  const p = await ls.planOf(RID, { withSends: true });
  assert.equal(p.ok, true, p.why);
  assert.equal(toHex(p.claimPk), toHex(K0));
  const all = outpointsOf(p);
  for (const i of [1, 2]) assert.ok(!all.includes(toHex(b32(0x90 + i))), `a K1 lock (entry ${i}) was claimed under the K0 round`);
});

test('#4472: two seats with different row orders pick the same key', () => {
  const a = seat([W, L1, L2]), b = seat([L2, L1, W]);
  assert.equal(toHex(roundLockKeyOf(a.round, RID, a.ls.dkg, NODES)), toHex(roundLockKeyOf(b.round, RID, b.ls.dkg, NODES)));
  // a seat that knows no epoch of either key still picks one key for every order (by its bytes)
  const blind = { signerNodeFor: a.ls.dkg.signerNodeFor };
  assert.equal(toHex(roundLockKeyOf(a.round, RID, blind, NODES)), toHex(roundLockKeyOf(b.round, RID, blind, NODES)));
});

test('#4472: the round\'s key K0 cannot sign here (its holders gone) - nothing is claimed, every lock goes back at expiry', async () => {
  const { ls } = seat(ENTRIES, { signs: [K1] });
  const p = await ls.planOf(RID, { withSends: true });
  assert.equal(p.ok, false, 'a K0 round was settled by K1');
  assert.match(p.why, /no share of the round's claim key/);
});
