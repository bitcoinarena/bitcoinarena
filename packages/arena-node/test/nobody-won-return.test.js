// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NOBODY WON: a loser's stake lock is forfeited back to its player at settlement, not at expiry (2026-10-03, "1 is
// fine") - only on this signer node's own record: settlement ACCEPTED, no winner's share, the lock not claimed, no entry
// still inside its window; a walk-away (FORFEIT) never.
import { moneyWriters } from './money-store-stub.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Forfeit, lostForfeitAllowed } from '../src/forfeit.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { runOf } from '../../arena-protocol/src/rerun.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const lock = { outpoint: 'aa:0' };
const roundWith = (o = {}) => ({
  ...moneyWriters(),
  lockSettlement: () => ('settlement' in o ? o.settlement : { state: 'ACCEPTED' }),
  lockSettlementMoves: () => ('moves' in o ? o.moves : { claims: [], payouts: 7 }),
  lockSettlementShares: () => ('shares' in o ? o.shares : []),
  entriesOf: () => [],
});
const back = (round, outcome = 'FAILED') => new Forfeit(round, {}).nobodyWonReturn(new Uint8Array(32), new Uint8Array(32), lock, { outcome });

test('a FAILED run in a round that paid no winner gets its stake back at settlement', () => {
  assert.equal(back(roundWith()).ok, true);
  assert.equal(back(roundWith(), 'DELIVERED').ok, true);   // below the score: never at risk
});

test('never for a walk-away, a claimed lock, a paid winner, or before the settlement is ACCEPTED', () => {
  assert.match(back(roundWith(), 'FORFEIT').why, /walk-away/);
  assert.match(back(roundWith({ moves: { claims: ['aa:0'], payouts: 0 } })).why, /claimed/);
  assert.match(back(roundWith({ shares: [{ pubkey: new Uint8Array(32), msat: 1n }] })).why, /paid a winner/);
  assert.match(back(roundWith({ shares: null })).why, /paid a winner/);
  assert.match(back(roundWith({ settlement: { state: 'SUBMITTING' } })).why, /not ACCEPTED/);
  assert.match(back(roundWith({ settlement: null })).why, /not ACCEPTED/);
  assert.match(back(roundWith({ moves: null })).why, /no record/);
});

// ---- WHAT A SEAT SIGNS IS WHAT NO JUDGE HOLDS (kanban #6699): "the settlement paid no winner" is not "nobody won". A settlement that left the only loser's
// lock out, or was made while the winner was in its re-run window, pays nobody too, and lostForfeitAllowed names the forfeit an offence there.
const b32 = (n) => new Uint8Array(32).fill(n);
const seats = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(0x40 + n); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const contract = {
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: b32(1), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 600, exposureReference: 1000,
  corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 100, rankNumerator: 3, rankDenominator: 4, nodes: seats.map((s) => s.pubkey),
};
const RID = roundIdOf(contract);
/** Seat 1 of a round whose entries are FINAL here on these results, its settlement ACCEPTED with no share paid (its store is the real one, its finals kept). */
function seatOf(outcomes) {
  const round = new Round(openStore(':memory:'));
  const entries = outcomes.map((_, i) => ({ entryId: b32(0xe0 + i), entry: { roundId: RID, playerPubkey: b32(0xa0 + i) } }));
  const bodies = outcomes.map(([outcome, score], i) => ({ roundId: RID, playerPubkey: entries[i].entry.playerPubkey, outcome, score, transcriptHash: b32(0x44 + i), simCoreHash: b32(1), nodePubkey: seats[0].pubkey }));
  const at = (id) => entries.findIndex((e) => toHex(e.entryId) === toHex(id));
  Object.defineProperty(round, 'pubkey', { value: seats[0].pubkey });
  round.get = () => ({ contract: encodeRoundContract(contract) });
  round.entriesOf = () => entries;
  round.results = (_rid, eid) => [{ nodePubkey: seats[0].pubkey, seenMs: 1, bytes: joinSignedResult(encodePlayerResult(bodies[at(eid)]), schnorr.sign(resultId(bodies[at(eid)]), seats[0].secret)) }];
  round.entryFinal = (_rid, eid) => ({ runId: toHex(runOf(bodies[at(eid)])), finalAfterMs: String(windowsOf(contract).finalAfterMs), onRerun: false, atMs: 1 });
  round.putLockSettlement({ roundId: RID, txid: 'ab'.repeat(32), message: b32(5), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
  round.putLockSettlementMoves({ roundId: RID, txid: 'ab'.repeat(32), claims: [], payouts: 7 });
  round.putLockSettlementShares(RID, []);
  const eid = entries[outcomes.length - 1].entryId;
  return { signs: new Forfeit(round, {}).nobodyWonReturn(RID, eid, lock, { outcome: outcomes[outcomes.length - 1][0] }), judged: lostForfeitAllowed(round, RID, eid) };
}

test('#6699 a round somebody won, its settlement paying no share: the seat does not sign the loser\'s stake back, which a judge would hold against it', () => {
  const { signs, judged } = seatOf([['DELIVERED', 1000], ['FAILED', 0]]);
  assert.equal(judged.allowed, false, 'the judge calls that forfeit an offence');
  assert.equal(signs.ok, false);
  assert.match(signs.why, /of the round qualified.*at its lock's expiry/);
});

test('#6699 a round nobody won: the seat signs each lost stake back, and the judge allows it', () => {
  for (const outcomes of [[['FAILED', 0]], [['FAILED', 0], ['FAILED', 0]], [['DELIVERED', 99], ['FAILED', 0]], [['FORFEIT', 0], ['FAILED', 0]], [['FAILED', 0], ['DELIVERED', 99]]]) {
    const { signs, judged } = seatOf(outcomes);
    assert.equal(signs.ok, true, `${JSON.stringify(outcomes)}: ${signs.why}`);
    assert.equal(judged.allowed, true, `${JSON.stringify(outcomes)}: ${judged.why}`);
  }
});
