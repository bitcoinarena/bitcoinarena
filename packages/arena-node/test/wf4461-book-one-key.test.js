// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { VALUE_HELD_OUTCOME } from '../src/game-market.js';
import { LockSettlement } from '../src/settlement.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { encodeRoundContract, roundId, encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { encodeValueAttestation, valueAttestationBodyId } from '../../arena-protocol/src/scalar.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { SCALAR_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { testAttestedGame, attestorSignValue } from './plugins/sign.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const TERMS = { nodeFeeBps: 100, donationBps: 50, question: 'BTC/USD at 18:00 UTC, in points of a 0..100 index?', resolveAfterCloseMs: 600000n,
  deadlineAfterResolveMs: 3600000n, sourceRule: 'the index as three exchanges print it at the resolution time' };
const MARKET = testAttestedGame({ name: 'index-at-18-wf4461-book', outcomes: ['LONG', 'SHORT'], marketTerms: TERMS, scalar: { low: 0n, high: 100n, unit: 'points' },
  requiredProtocolVersion: SCALAR_VERSION });
const [A0, , A2] = MARKET.attestors;
const BASE = {
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, simCoreHash: new Uint8Array(32),
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656,
  spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
};
const S = 1788200000000n;
const STAKE = 1_000_000n;
const RESOLVE_AT = S + TERMS.resolveAfterCloseMs;



// kanban #4461 (ruling #4472 3): AN ORDER-BOOK ROUND UNDER ONE KEY PER ROUND. L (LONG) and H (SHORT) locked to K0, the round's key (epoch 0);
// X (SHORT) locked to K1 (epoch 1) reached the book anyway (an old seat's door). Before: the whole book refused "a lock of this round names another
// claim key than the round's" - nothing claimed. Now X is no position of the round: not in the pool, not claimed, back at expiry; L and H settle.
test('#4461 book: an order locked to another key than the round\'s is left out of the book; the others settle by the round\'s key', async () => {
  const M = { ...BASE, protocolVersion: SCALAR_VERSION, gameId: MARKET.registration.gameId, startTimeMs: S - 900000n, entryCloseMs: S, stakeMsat: STAKE };
  const rid = roundId(M);
  const clock = { ms: Number(RESOLVE_AT) + 1000 };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [MARKET.registration] });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(M), 1);
  const K0 = new Uint8Array(33).fill(2), K1 = Uint8Array.from([3, ...new Uint8Array(32).fill(7)]);
  const list = [['X', 1, K1], ['L', 0, K0], ['H', 1, K0]].map(([name, pick, key], i) => {
    const entryId = b32(0x30 + i);
    const playerPubkey = schnorr.getPublicKey(b32(0x70 + i));
    const bytes = encodeEntryContract({ roundId: rid, playerPubkey, sessionPubkey: b32(0x60 + i), stakeCommitment: b32(0x61), stakeMsat: STAKE, feeMsat: 0n,
      donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0x62),
      stakeLockOutpoint: { txid: b32(0x50 + i), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x58 + i), outIdx: 0n }, claimKeyAttestationRef: b32(0x63),
      pick, limitPrice: 50000, orderExpiryMs: 0n });
    return { name, entryId, bytes, entry: decodeEntryContract(bytes), key };
  });
  const byId = (eid) => list.find((o) => toHex(o.entryId) === toHex(eid));
  const view = Object.assign(Object.create(round), {
    entry: (eid) => { const o = byId(eid); return o ? o.bytes : null; },
    entriesOf: () => list.map((o) => ({ entryId: o.entryId, entry: o.entry })),
    stakeSeen: () => ({ paidMsat: STAKE, seenMs: 1 }),
    stakeLock: (eid) => { const o = byId(eid); return o ? { outpoint: `${toHex(b32(0x50 + eid[0] - 0x30))}:0`, verifiedMs: 1,
      fields: lockFieldsToJson({ paymentImage: { kind: 'hash', bytes: b32(9) }, amountMsat: STAKE, claimPk: o.key, refundPk: refundKeyOf(o.entry.playerPubkey), expiration: 1000 }) } : null; },
    feeLock: () => null,
    lockSettlement: () => null,
    fedLockSettlementsOf: () => [],
  });
  // THE BOOK, as its certified batches leave it: each order filled for its whole stake (one unit at 0.5)
  const positions = new Map(list.map((o) => [toHex(o.entryId), { entry: toHex(o.entryId), outcome: o.entry.pick, N: STAKE, F: 0n, cost: STAKE, buyFee: 0n, sellDebt: 0n, sellFee: 0n, cancelled: false, filledBeforeCancel: false,
    shares: o.entry.pick === 0 ? [2n * STAKE, 0n] : [0n, 2n * STAKE] }]));
  const orderBook = { isBook: () => true, sync: async () => ({ ok: true }), pending: () => [],
    ledger: () => ({ ok: true, positions, market: { nodeBps: 0, donationBps: 0, reserveBps: 0 } }) };
  const body = { roundId: rid, value: 40n, observedAtMs: RESOLVE_AT };
  const a = { ...body, signatures: [A0, A2].map((x) => attestorSignValue(x, body)) };
  round.putOutcomeAttestation({ bodyId: valueAttestationBodyId(a), roundId: rid, outcome: VALUE_HELD_OUTCOME, observedAtMs: a.observedAtMs, bytes: encodeValueAttestation(a), receivedMs: clock.ms });
  clock.ms += 600001;
  // this seat holds both keys (K0 epoch 0, K1 epoch 1): the round's is K0 whatever the order of its rows
  const dkg = { signerNodeFor: (_n, o = {}) => ({ ok: true, pool: { groupPublicKey: o.claimPk instanceof Uint8Array ? o.claimPk : K1 } }),
    claimKeyEpoch: (_n, pk) => (toHex(pk) === toHex(K0) ? 0 : toHex(pk) === toHex(K1) ? 1 : null) };
  const settlement = new LockSettlement(view, { dkg, orderBook, port: { settle: async () => ({}), fees: async () => ({ ppm: 0n, baseMsat: 0n }) } });
  const plan = await settlement.planOf(rid);
  console.log(`  planOf: ok=${plan.ok} why=${plan.why || '-'}`);
  assert.equal(plan.ok, true, plan.why);
  assert.equal(toHex(plan.claimPk), toHex(K0), 'the book settles by the round\'s key, epoch 0');
  const claimed = new Set((plan.plan.claims || []).map((c) => toHex(c.pubkey)));
  assert.equal(claimed.has(toHex(list[0].entry.playerPubkey)), false, 'X (locked to K1) is not claimed: it goes back at expiry');
  assert.ok(claimed.size > 0, 'the book\'s own locks are claimed');
});
