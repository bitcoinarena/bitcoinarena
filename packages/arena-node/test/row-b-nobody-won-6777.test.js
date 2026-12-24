// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// OFFENCE ROW (b) AT A SEAT THAT DOES NOT HOLD THE ROUND'S ENTRIES (kanban #6777). lostForfeitAllowed read "nobody won" off the entries the seat holds, so a
// seat with the contract alone, or without the winner's entry, found no winner, judged a true forfeit false and kept that answer. A seat says nobody won only
// from its own settlement: ACCEPTED, with no winner's share. The settlement rows are the real store's; the round, its entries and their results are injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { lostForfeitAllowed } from '../src/forfeit.js';
import { createProofJudge } from '../src/proof-judge.js';
import { encodeRoundContract, roundId as roundIdOf, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { joinNamedClaimEvidence, namedClaimProofBody, NAMED_ROW_FORFEIT } from '../../arena-protocol/src/named-claim-proof.js';
import { encodeSlashProof, encodeFraudProof } from '../../arena-protocol/src/slash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const committee = seats.map((s) => s.pubkey);
const contract = {
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: b32(1), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: committee,
};
const RID = roundIdOf(contract);
const entryOf = (n) => ({
  roundId: RID, playerPubkey: b32(0xa0 + n), sessionPubkey: b32(0x0b), stakeCommitment: b32(0x0c), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
  worldSecret: b32(n), vssSharesRef: new Uint8Array(32), stakePoint: secp256k1.getPublicKey(b32(0x10 + n), true), feePreimage: b32(0x20 + n),
  stakeLockOutpoint: { txid: b32(0x30 + n), outIdx: 0n }, feeLockOutpoint: { txid: b32(0x30 + n), outIdx: 1n }, claimKeyAttestationRef: new Uint8Array(32),
});
const WINNER = entryOf(1), LOSER = entryOf(2);
const EID = entryId(LOSER);
const RESULTS = new Map([[toHex(entryId(WINNER)), { outcome: 'DELIVERED', score: 1000 }], [toHex(EID), { outcome: 'FAILED', score: 0 }]]);
const READ = { finalityOf: () => ({ state: 'FINAL' }), settledOf: (_r, _rid, eid) => RESULTS.get(toHex(eid)) };

const TXID = 'ab'.repeat(32), OTHER = 'cd'.repeat(32);
const PAID_WINNER = [{ pubkey: WINNER.playerPubkey, msat: 98000n }];
/** A seat holding `entries` of the round, and, where `settled` is given, that settlement in its store. */
function seat(entries, settled = null) {
  const round = new Round(openStore(':memory:'));
  round.get = () => ({ contract: encodeRoundContract(contract) });
  round.entriesOf = () => entries.map((entry) => ({ entryId: entryId(entry), entry }));
  if (settled) {
    const { state = 'ACCEPTED', txid = TXID, movesTxid = txid, shares = [] } = settled;
    round.putLockSettlement({ roundId: RID, txid, message: b32(5), signature: new Uint8Array(64), state, why: '' });
    round.putLockSettlementMoves({ roundId: RID, txid: movesTxid, claims: [], payouts: shares.length });
    round.putLockSettlementShares(RID, shares);
  }
  return round;
}
const ask = (round) => lostForfeitAllowed(round, RID, EID, READ);

test('#6777 a seat with the contract alone, or without the winner\'s entry, cannot say', () => {
  for (const [name, round] of [['the contract alone', seat([])], ['without the winner\'s entry', seat([LOSER])]]) {
    const said = ask(round);
    assert.equal(said.allowed, null, `${name}: ${said.why}`);
    assert.match(said.why, /cannot say/);
  }
});

test('#6777 only an accepted settlement that paid no winner, its shares of the landed txid, says nobody won', () => {
  assert.equal(ask(seat([LOSER], { state: 'SUBMITTING' })).allowed, null, 'not accepted yet');
  assert.equal(ask(seat([LOSER], { shares: PAID_WINNER })).allowed, null, 'it paid a winner whose entry this seat lacks');
  assert.equal(ask(seat([LOSER], { movesTxid: OTHER })).allowed, null, 'the shares kept are another transaction\'s than the one accepted');
});

test('#6777 a round settled by federation has no row to hold its shares against: cannot say', () => {
  const round = seat([LOSER]);
  const federation = toHex(TEST_FEDERATION_ID);
  round.putFedLockSplit(RID, [federation]);
  round.putFedLockSettlement({ roundId: RID, federation, txid: TXID, message: b32(5), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
  round.putLockSettlementMoves({ roundId: RID, txid: 'federations', claims: [], payouts: 0 });
  round.putLockSettlementShares(RID, []);
  assert.equal(round.settlementState(RID), 'ACCEPTED');
  assert.equal(ask(round).allowed, null);
});

test('#6777 a round nobody won is still allowed at a seat of it that holds its entries and the accepted settlement', () => {
  const said = ask(seat([LOSER], {}));
  assert.equal(said.allowed, true, said.why);
  assert.match(said.why, /nobody won/);
});

test('#6777 as before: a held winner, ENTRY_VOID, an agreed re-run and a FORFEIT need no settlement', () => {
  assert.equal(ask(seat([WINNER, LOSER])).allowed, false);
  const voided = seat([]);
  voided.entryVoid = () => ({ learned: 'own' });
  assert.equal(ask(voided).allowed, true);
  assert.equal(lostForfeitAllowed(seat([]), RID, EID, { ...READ, rerunOf: () => ({ ok: true, runId: 'd2'.repeat(32), result: { outcome: 'DELIVERED', score: 1000 } }) }).allowed, true);
  assert.equal(lostForfeitAllowed(seat([LOSER], {}), RID, EID, { ...READ, settledOf: () => ({ outcome: 'FORFEIT', score: 0 }) }).allowed, false);
});

// a filed row (b): seat 2 signed the loser FAILED and is a named signer of the forfeit of its fee lock
const ACCUSED = seats[1];
const FORFEIT_TX = 'ee'.repeat(32);
function proofOfForfeit() {
  const body = { roundId: RID, playerPubkey: LOSER.playerPubkey, outcome: 'FAILED', score: 0, transcriptHash: b32(0x44), simCoreHash: b32(1), nodePubkey: ACCUSED.pubkey };
  const signedResult = joinSignedResult(encodePlayerResult(body), schnorr.sign(resultId(body), ACCUSED.secret));
  const advert = { nodePubkey: ACCUSED.pubkey, bondTxid: b32(0x91), bondVout: 1 };
  const proof = namedClaimProofBody({ row: NAMED_ROW_FORFEIT, roundId: RID, accused: ACCUSED.pubkey, spendTxid: FORFEIT_TX, entry: LOSER, advert });
  const evidence = joinNamedClaimEvidence(encodeSlashProof(proof), { row: NAMED_ROW_FORFEIT, config: Uint8Array.from([9]), firstSession: 3, sessions: [Uint8Array.from([1])], entry: LOSER, signedResult });
  return encodeFraudProof({ evidence, contract: encodeRoundContract(contract) });
}
function judgeAt(holder) {
  const outpoint = `${toHex(LOSER.feeLockOutpoint.txid)}:${LOSER.feeLockOutpoint.outIdx}`;
  const spends = [{ session: 3, txid: FORFEIT_TX, outpoint, kind: 'cancel', signers: [1, 2, 3, 4, 5], named_keys: seats.slice(1, 6).map((s) => toHex(s.pubkey)), lock: { round_id: toHex(RID) } }];
  return createProofJudge({ committeeOf: () => ({ ok: true, committee }), censusOf: () => ({ ok: true, entries: seats.map((s, i) => ({ pubkey: s.pubkey, txid: b32(0x90 + i), vout: i, advert: {} })) }),
    coreOf: () => null, beaconOf: () => ({ ok: false }), replayRunOf: () => null,
    claimRead: async (input) => ({ mode: 'arena-claim-read', federation_id: toHex(TEST_FEDERATION_ID), first_session: input.firstSession, sessions: input.sessions.length, unverified: [], spends }),
    lostForfeitOf: (_c, rid, eid) => lostForfeitAllowed(holder.round, rid, eid, READ) });
}

test('#6777 the judge: cannot say is not kept, and the same proof is judged true once the winner\'s entry is held', async () => {
  const bytes = proofOfForfeit();
  const holder = { round: seat([]) };
  const judge = judgeAt(holder);
  for (const round of [seat([]), seat([LOSER])]) {
    holder.round = round;
    const said = await judge(bytes);
    assert.equal(said.verdict, undefined, said.why);
    assert.match(said.why, /cannot be read here/);
  }
  holder.round = seat([WINNER, LOSER]);
  const held = await judge(bytes);
  assert.equal(held.verdict, true, held.why);
});

test('#6777 the judge holds a nobody-won return false at a seat whose settlement says so', async () => {
  const said = await judgeAt({ round: seat([LOSER], {}) })(proofOfForfeit());
  assert.equal(said.verdict, false, said.why);
  assert.match(said.why, /the protocol allows: nobody won/);
});
