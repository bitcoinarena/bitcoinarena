// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91-seat-client-1: ONE SEAT NAMES ANOTHER PLAYER'S REAL LOCK IN ITS /stake-lock ANSWER.
//
// lookOwed asks "a forfeit for every lock held" (kanban #1238). findLock never checks that a named lock refunds to THIS seed's key, and
// heldByGuardians only checks that the guardians hold the named fields at the named outpoint. So one seat of the round adds to its answer
// a lock that is real and held - another player's, or the seat operator's own lock in the same federation with a far expiry - with its
// true fields. Every seat refuses that lock's forfeit (it is not this player's), the loop breaks, and the winner's own stake, whose forfeit
// every honest seat gives, reads 'waiting' instead of 'owed by forfeit': the collect never redeems it, and expiredBack waits for the
// foreign lock's expiry too.
//
// Safe behaviour: a lock that does not refund to this seed's key is not this player's stake; the winner's stake is owed by its forfeit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const now = BigInt(Date.now());
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round);
const seed = b32(0x51);
const player = playerFor({ ...round, id: rid }, { seed, curve: pageCurve });
const CLAIM_SECRET = b32(0x77);
const CLAIM_PK = Uint8Array.from([0x02, ...schnorr.getPublicKey(CLAIM_SECRET)]);
// the winner's own lock, and another player's real lock in the same round and federation (the seat operator's own entry, far expiry)
const MINE_ID = 'c0'.repeat(32), OTHER_ID = 'c1'.repeat(32);
const MINE_AT = `${'cd'.repeat(32)}:0`, OTHER_AT = `${'ce'.repeat(32)}:1`;
const fields = { paymentImage: { kind: 'point', bytes: Uint8Array.from([0x03, ...b32(0x5e)]) }, amountMsat: 980000n, claimPk: CLAIM_PK, refundPk: refundKeyOf(player.pubkey), expiration: 464 };
const OTHER_REFUND = Uint8Array.from([0x02, ...schnorr.getPublicKey(b32(0x42))]);
const otherFields = { paymentImage: { kind: 'point', bytes: Uint8Array.from([0x03, ...b32(0x5f)]) }, amountMsat: 1000n, claimPk: CLAIM_PK, refundPk: OTHER_REFUND, expiration: 900000 };
const realForfeit = toHex(schnorr.sign(fromHex(MINE_ID), CLAIM_SECRET));

const seats = ({ liar }) => async (url) => {
  const host = new URL(url).host;
  if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: 'ef'.repeat(32), moved: { payouts: [] } }), { status: 200 });
  if (url.includes('/stake-lock')) {
    const list = [{ entryId: 'ee'.repeat(32), outpoint: MINE_AT, fields: lockFieldsToJson(fields), contractId: MINE_ID }];
    // the one lying seat adds a lock that is real and held, but refunds to another key
    if (liar && host === 'liar.test') list.push({ entryId: 'dd'.repeat(32), outpoint: OTHER_AT, fields: lockFieldsToJson(otherFields), contractId: OTHER_ID });
    return new Response(JSON.stringify(list), { status: 200 });
  }
  if (url.includes('/forfeit')) {
    // every seat (the liar too) forfeits the winner's own lock; nobody forfeits the other player's lock
    if (url.includes(`entry=${'ee'.repeat(32)}`)) return new Response(JSON.stringify({ signature: realForfeit, contractId: MINE_ID, claimPk: toHex(CLAIM_PK) }), { status: 200 });
    return new Response('that run is FAILED with score 0 and this round\'s minimum is 1: not a qualifier', { status: 409 });
  }
  return new Response('no', { status: 404 });
};
// the guardians hold both locks: the winner's (100 blocks before its expiry) and the other player's (far expiry)
const wallet = {
  async lockStatus(txid, outIdx) {
    const at = `${txid}:${outIdx}`;
    if (at === MINE_AT) return JSON.stringify({ block_count: 364, stored: { contract_id: MINE_ID, blocks_left: 100 } });
    if (at === OTHER_AT) return JSON.stringify({ block_count: 364, stored: { contract_id: OTHER_ID, blocks_left: 899636 } });
    return JSON.stringify({ block_count: 364, stored: null });
  },
  async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
};
// the lock client's own contract id of a lock's fields: each named lock's fields compute the id the guardians hold there
const LockClient = { outgoingContractId: (j) => (JSON.parse(j).refund_pk || JSON.parse(j).refundPk || '').toLowerCase() === toHex(OTHER_REFUND) ? OTHER_ID : MINE_ID };

test('q91-1: one seat naming another player\'s held lock does not hold back a winner\'s stake owed by forfeit', async () => {
  const nodes = ['http://honest-a.test', 'http://honest-b.test', 'http://liar.test'];
  const look = (liar) => PL.lookOwed({ round, roundId: rid, seed, curve: pageCurve, nodes, fetcher: seats({ liar }), client: wallet, LockClient });
  const control = await look(false);
  const attacked = await look(true);
  const facts = { control: `${control.stake.state}/${control.stake.how || ''} ${control.stakeMsat}`, attacked: `${attacked.stake.state}/${attacked.stake.how || ''} ${attacked.stakeMsat}`, why: String(attacked.stake.why || '').slice(0, 140) };
  console.log('  FACTS q91-1:', JSON.stringify(facts));
  assert.deepEqual([control.stake.state, control.stake.how], ['owed', 'forfeit'], 'control: the winner\'s stake is owed by its forfeit');
  assert.deepEqual([attacked.stake.state, attacked.stake.how], ['owed', 'forfeit'], 'one seat\'s extra lock (another refund key) held the winner\'s forfeit back');
  assert.equal(attacked.stakeMsat, 980000n);
});

test('q91-1b: the same extra lock makes redeemStake throw, so returnStake never redeems the winner\'s forfeited stake', async () => {
  const nodes = ['http://honest-a.test', 'http://honest-b.test', 'http://liar.test'];
  const redeemed = [];
  const client = { ...wallet, async redeem(txid, outIdx) { redeemed.push(`${txid}:${outIdx}`); return JSON.stringify({ accepted: true, amount_msat: '980000' }); } };
  const run = async (liar) => { try { const r = await PL.redeemStake({ round, roundId: rid, seed, curve: pageCurve, LockClient, nodes, fetcher: seats({ liar }), client }); return `redeemed ${r.redeems.length}`; } catch (e) { return `threw: ${e.message.slice(0, 100)}`; } };
  const control = await run(false);
  const attacked = await run(true);
  console.log('  FACTS q91-1b:', JSON.stringify({ control, attacked, redeemed }));
  assert.equal(control, 'redeemed 1');
  assert.equal(attacked, 'redeemed 1', 'one seat\'s extra lock (another refund key) made the winner\'s redeem throw');
});
