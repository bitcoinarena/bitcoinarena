// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT client a10-1-1 (gap in #1531 / #3745): redeemStake asks forfeitOf for EVERY lock findLock names - made-up ones
// included - one lock after another, BEFORE heldByGuardians drops the locks the federation does not hold. #1531 capped one
// seat's locks at LOCKS_PER_SEAT (8) and #3745 made one forfeitOf ask every seat at once (one SEAT_READ_MS per ask), but
// the per-lock loop stayed serial: ONE seat of the round lists 8 made-up locks under the player's refund key and holds
// GET /forfeit for their entry ids, so the stake's collect waits 8 x SEAT_READ_MS (15 s) = 120 s before the real lock is
// redeemed; with its /stake-lock answered after 10 s (inside SEAT_READ_MS) the record's look and collect take ~140 s,
// past COLLECT_RECORD_MS (120 s), on every pass and after every reload.
// SAFE: one record's look and collect of the stake owed by forfeit finishes inside the page's per-record bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as PL from '../src/page-lock.js';
import { playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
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
const CLAIM_SECRET = b32(0x77);
const CLAIM_PK = Uint8Array.from([0x02, ...schnorr.getPublicKey(CLAIM_SECRET)]);
const STORED = 'c0'.repeat(32);
const REAL_TXID = 'cd'.repeat(32);
const REAL_ENTRY = 'ee'.repeat(32);
const fields = { paymentImage: { kind: 'point', bytes: Uint8Array.from([0x03, ...b32(0x5e)]) }, amountMsat: 980000n, claimPk: CLAIM_PK, refundPk: refundKeyOf(player.pubkey), expiration: 464 };
const realForfeit = toHex(schnorr.sign(fromHex(STORED), CLAIM_SECRET));
const realLock = { entryId: REAL_ENTRY, outpoint: `${REAL_TXID}:0`, fields: lockFieldsToJson(fields), contractId: STORED };
// the bad seat's 8 made-up locks under the player's refund key: outpoints the federation holds nothing at, made-up entry ids
const madeUp = Array.from({ length: PL.LOCKS_PER_SEAT || 8 }, (_, i) => ({ entryId: (0xa0 + i).toString(16).repeat(32), outpoint: `${(0x10 + i).toString(16).repeat(32)}:${i}`, fields: lockFieldsToJson(fields) }));

let forfeitAsksAtBad = 0;
const fetcher = async (url, opts = {}) => {
  const u = new URL(url);
  const bad = u.host === 'bad.test';
  if (url.includes('/lock-settlement')) return new Response(JSON.stringify({ state: 'ACCEPTED', txid: 'ef'.repeat(32), moved: { payouts: [{ kind: 'qualifier', pk: mine, msat: '978000' }] } }), { status: 200 });
  // the bad seat answers where the locks are well inside SEAT_READ_MS (10 s), as a slow seat may
  if (url.includes('/stake-lock')) { if (bad) await new Promise((r) => setTimeout(r, 10000)); return new Response(JSON.stringify(bad ? madeUp : [realLock]), { status: 200 }); }
  if (url.includes('/forfeit')) {
    const entry = u.searchParams.get('entry');
    if (bad && entry !== REAL_ENTRY) {
      forfeitAsksAtBad++;
      // the bad seat takes the ask for its own made-up entries and never answers it: only the page's own deadline ends it
      return new Promise((_, no) => { const s = opts.signal; if (s) s.addEventListener('abort', () => no(s.reason || new Error('aborted')), { once: true }); });
    }
    if (entry === REAL_ENTRY) return new Response(JSON.stringify({ signature: realForfeit, contractId: STORED, claimPk: toHex(CLAIM_PK) }), { status: 200 });
    return new Response('no such entry', { status: 404 });
  }
  return new Response('no', { status: 404 });
};
const LockClient = { outgoingContractId: () => STORED };
let redeemed = 0;
const wallet = {
  async lockStatus(txid) { return JSON.stringify(txid === REAL_TXID ? { block_count: 364, stored: { contract_id: STORED, blocks_left: 100 } } : { block_count: 364, stored: null }); },
  async redeem(txid) { if (txid === REAL_TXID) redeemed++; return JSON.stringify({ accepted: txid === REAL_TXID, amount_msat: 980000, balance_before: '0', balance_after: '975000', txid: 'ab'.repeat(32) }); },
  async withdrawableMsat() { return '0'; }, async balanceMsat() { return '0'; },
};

test('a10-1-1: one seat\'s made-up locks do not hold the stake\'s forfeit redeem past the page\'s per-record collect bound', { timeout: 400000 }, async () => {
  const nodes = ['http://bad.test', 'http://honest.test'];
  const t0 = Date.now();
  let look = null, back = null, why = null, lookMs = null;
  try {
    // the page's bounded step of one record: the look, then the collect of what it owes (collectOwed -> returnStake -> redeemStake)
    await PL.collectWithin(async () => {
      look = await PL.lookOwed({ round, roundId: rid, seed, curve: pageCurve, nodes, fetcher, client: wallet, LockClient });
      lookMs = Date.now() - t0;
      back = await PL.returnStake({ round, roundId: rid, invite: 'x', seed, curve: pageCurve, LockClient, storage: null, nodes, fetcher, client: wallet,
        forfeited: look.stake.state === 'owed' && look.stake.how === 'forfeit' });
    });
  } catch (e) { why = e.message; }
  const facts = { ms: Date.now() - t0, lookMs, boundMs: PL.COLLECT_RECORD_MS, forfeitAsksAtBad, redeemed, stake: look ? `${look.stake.state}/${look.stake.how}` : null, back: back ? back.ok : null, why };
  console.log('  FACTS a10-1-1:', JSON.stringify(facts));
  assert.equal(why, null, `the record's look and stake collect ran past the page's ${PL.COLLECT_RECORD_MS} ms bound (${forfeitAsksAtBad} held forfeit asks of made-up locks): ${why}`);
  assert.equal(back && back.ok, true);
});
