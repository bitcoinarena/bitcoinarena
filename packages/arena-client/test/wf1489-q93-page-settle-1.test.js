// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-page-settle-1: ONE SEAT MAKES THE PAGE SHOW A PAYOUT THAT DOES NOT EXIST, ON ANY STORED OUTPOINT.
// lookOwed takes a settlement below the threshold (settlementOf `short`) when it pays this key, and reads the payout as
// 'owed' when `held(txid, at)` - the federation holds SOMETHING at that outpoint. It never checks that what is held there
// is this payout's contract (hash 0, the named msat, claim and refund = this key, expiry 0): one seat answers ACCEPTED with
// the txid of any other contract the federation still holds (another winner's uncollected payout, any stake lock) and any
// msat it likes, and the page says "<msat> msat payout - yours in the round's federation until you withdraw it", lifts the
// record's collect pause (owedMsat > 0: retried every pass) and offers Withdraw - for a round no honest seat settled.
// SAFE: a below-threshold settlement's payout is 'owed' only when the contract stored at its outpoint is the one its fields
// compute (the contract-id check heldByGuardians already does for locks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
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
const mine = toHex(refundKeyOf(player.pubkey));
// another contract the federation still holds (someone else's uncollected payout / a stake lock): not this key's
const OTHER_TXID = '7a'.repeat(32), OTHER_CONTRACT = 'ee'.repeat(32);
const THIS_PAYOUT_ID = 'dd'.repeat(32);   // what this payout's own fields compute to (the lock client's outgoingContractId)
const FAKE_MSAT = '1000000000000';

const seats = async (url) => {
  const host = new URL(url).host;
  if (url.includes('/lock-settlement')) {
    // the round never settled at the honest seat; the liar alone answers ACCEPTED, naming another contract's outpoint
    if (host !== 'liar.test') return new Response(JSON.stringify({ state: 'NONE' }), { status: 200 });
    return new Response(JSON.stringify({ state: 'ACCEPTED', txid: OTHER_TXID, moved: { payouts: [{ kind: 'qualifier', pk: mine, msat: FAKE_MSAT }] } }), { status: 200 });
  }
  if (url.includes('/stake-lock')) return new Response('[]', { status: 200 });
  return new Response('no', { status: 404 });
};
const wallet = {
  async lockStatus(txid) {
    if (txid === OTHER_TXID) return JSON.stringify({ block_count: 1000, stored: { contract_id: OTHER_CONTRACT, blocks_left: 0 } });
    return JSON.stringify({ block_count: 1000, stored: null });
  },
  async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
};
const LockClient = { outgoingContractId: () => THIS_PAYOUT_ID };

test('q93-1: one seat\'s below-threshold settlement naming another contract\'s outpoint is no payout owed to this key', async () => {
  const look = await PL.lookOwed({ round, roundId: rid, seed, curve: pageCurve, nodes: ['http://liar.test', 'http://honest.test'], fetcher: seats,
    client: wallet, LockClient });
  console.log(`  FACTS: payout ${JSON.stringify({ ...look.payout, msat: look.payout.msat === undefined ? undefined : String(look.payout.msat) })}; owedMsat ${look.owedMsat}; line "${PL.owedToLine(look)}"`);
  assert.notEqual(look.payout.state, 'owed',
    `one seat of two, below the settlement threshold, named outpoint ${OTHER_TXID.slice(0, 8)}:0 (contract ${OTHER_CONTRACT.slice(0, 8)}, not this payout's ${THIS_PAYOUT_ID.slice(0, 8)}) and the page reads ${look.payoutMsat} msat as this key's payout`);
  assert.equal(look.owedMsat, 0n, 'nothing is owed to this key in a round no threshold of seats settled');
});
