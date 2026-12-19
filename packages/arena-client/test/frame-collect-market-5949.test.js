// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A COLLECT MAKES NO LOCK, SO A MARKET ROUND'S LOCK SPAN IS NOT ITS BUSINESS (kanban #5949, protocol-42 devnet, Up or Down round 5dcab6d9,
// 12-19: Up 50c against Down 50c matched, Up attested 7 of 7, the settlement paid the winner's key 100,980 msat - and the wallet frame, the
// only holder of a framed entry's round key, never collected it: 9 asks, each "not collected: no stake is locked to this round: that round
// names stake_expiry_blocks 496 where §23.1 rules 144"; the payout contract was still stored 18 min after the settlement). The frame collects
// from the round's decoded contract, which carries no marketTerms (the lobby sets them on its own rounds, page-collect-market.test.js);
// collectIntoPlayerWallet opened the wallet through the stake's checks (paysIntoALock) and threw before any redeem. The wallet a collect pays
// into is the player wallet of the round's federation, opened by that federation alone.
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookOwed, collectIntoPlayerWallet, playerWallet, ledgerRows } from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId, custodyFieldsAreValid } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';

const b32 = (n) => new Uint8Array(32).fill(n);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const now = BigInt(Date.now());
// the round as the wallet frame holds it: the decoded contract and its id - a market's lock span (496 blocks), no marketTerms
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 496, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round);
const seed = b32(0x51);
const mine = toHex(refundKeyOf(playerFor({ ...round, id: rid }, { seed, curve: pageCurve }).pubkey));
const PAYOUT = 100980n;   // both 50,490 msat stakes of the matched pair, to the Up side
function tabStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); },
    key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
// the round's seats after the settlement: the winner's payout named, its filled order's locks claimed (no stake lock listed, no forfeit)
const seats = ({ winner = true } = {}) => async (url) => {
  if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: '31'.repeat(32),
    moved: { payouts: [{ kind: 'signer node', pk: '02' + 'aa'.repeat(32), msat: '60' }, { kind: 'reserve', pk: '02' + 'ab'.repeat(32), msat: '204' },
      { kind: 'qualifier', pk: winner ? mine : '02' + 'ac'.repeat(32), msat: String(PAYOUT) }] } }), { status: 200 });
  if (url.includes('/stake-lock')) return new Response('[]', { status: 200 });
  if (url.includes('/forfeit')) return new Response('that order filled: its locks are claimed at resolution and its unfilled rest paid back there', { status: 409 });
  return new Response('no', { status: 404 });
};
const ask = { round, roundId: rid, seed, curve: pageCurve, nodes: ['http://a.test'] };

test('the fixture is the measured case: a 496-block lock span is refused as a stake\'s without the market\'s terms', async () => {
  const custody = custodyFieldsAreValid(round, { manifest: null });
  assert.equal(custody.ok, false);
  assert.match(custody.why, /stake_expiry_blocks 496 where §23\.1 rules 144/);
  // and a stake into such a round is still refused before any wallet is opened: the check stays where a lock is made
  await assert.rejects(playerWallet({ round, invite: INVITE, seed, storage: tabStorage(), LockClient: { join: async () => { throw new Error('a wallet was opened'); } } }),
    /no stake is locked to this round: that round names stake_expiry_blocks 496/);
});

test('the wallet frame collects a market round\'s payout from the decoded contract alone (no marketTerms): 100,980 msat into the player wallet', async () => {
  // the frame's look: no client (wallet-page.js collect), the settlement names this key's payout at output 2
  const look = await lookOwed({ ...ask, fetcher: seats(), storage: tabStorage(), LockClient: null });
  assert.equal(look.payout.state, 'owed');
  assert.equal(look.payoutMsat, PAYOUT);
  const spent = [], joined = [];
  let bal = 0n;
  const wallet = {
    async lockStatus() { return JSON.stringify({ block_count: 5284, stored: null }); },
    async balanceMsat() { return String(bal); },
    async refund(txid, outIdx, fields) { spent.push(`refund ${txid.slice(0, 4)}:${outIdx} ${JSON.parse(fields).amountMsat}`); bal += PAYOUT;
      return JSON.stringify({ accepted: true, amount_msat: Number(PAYOUT), balance_before: 0, balance_after: Number(PAYOUT), stored_before: { contract_id: 'p', blocks_left: 0 } }); },
    async redeem() { spent.push('redeem'); throw new Error('a filled order has no forfeit to redeem'); },
  };
  const store = tabStorage();
  const got = await collectIntoPlayerWallet({ ...ask, look, invite: INVITE, storage: store, fetcher: seats(),
    LockClient: { join: async (invite, fed) => { joined.push(fed); return wallet; }, lockAllowanceMsat: () => '0' } });
  assert.equal(got.collected, true, got.why || 'not collected');
  assert.deepEqual(joined, [toHex(round.federationId)], 'the player wallet of the round\'s federation');
  assert.deepEqual(spent, [`refund 3131:2 ${PAYOUT}`], 'the payout contract at the settlement\'s output 2, once');
  assert.equal(got.creditedMsat, PAYOUT);
  assert.deepEqual(ledgerRows(store, round.federationId).map((r) => [r.kind, r.msat]), [['winnings', String(PAYOUT)]]);
});

test('the loser\'s frame collect of the same round opens no wallet and collects nothing', async () => {
  const look = await lookOwed({ ...ask, fetcher: seats({ winner: false }), storage: tabStorage(), LockClient: null });
  assert.equal(look.payout.state, 'none');
  const got = await collectIntoPlayerWallet({ ...ask, look, invite: INVITE, storage: tabStorage(), fetcher: seats({ winner: false }),
    LockClient: { join: async () => { throw new Error('a wallet was opened with nothing owed'); } } });
  assert.equal(got.collected, false);
  assert.equal(got.creditedMsat, 0n);
});

test('a collect still refuses a round that names no federation, and one without an invite or a lock client', async () => {
  const look = { payoutMsat: PAYOUT, stakeMsat: 0n, refundMsat: 0n };
  await assert.rejects(collectIntoPlayerWallet({ ...ask, round: { ...round, custody: 'NONE', stakeMsat: 0n }, look, invite: INVITE, storage: tabStorage(), LockClient: { join: async () => ({}) } }));
  await assert.rejects(collectIntoPlayerWallet({ ...ask, look, invite: null, storage: tabStorage(), LockClient: { join: async () => ({}) } }), /invite/);
  await assert.rejects(collectIntoPlayerWallet({ ...ask, look, invite: INVITE, storage: tabStorage(), LockClient: null }), /lock client/);
});
