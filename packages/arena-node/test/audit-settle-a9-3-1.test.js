// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// audit-2026-11-28 settle r3 finding 1 (gap in #2835): a player joins a paid round whose fee gate mints and hands in their stake lock ONLY.
// stake-lock-signer-node.js:547 keeps the verified stake lock (putStakeLock) and at :550 returns 'waitsForFeeLock' before putStakeSeen: the
// stake is "kept, verified, and not seen - no play, no place in the settlement". They never hand the fee lock. The round settles without their
// entry (entriesOnRecord skips an unseen stake), but season-read.js entriesOf (#2835) keeps every entry with a stake lock row: their entry has
// no FINAL result and no amount (payoutMsat null), so seasonAccountOf refuses the round at every seat ("an entry of that round is not settled
// at that seat yet") for good. No seat signs the account: the round leaves the leaderboard payout and the board badge for every honest player.
// Safe behaviour: an entry whose stake this seat never counted (never seen) is no entry of the paid round's account, as in the settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { seasonRounds, signedSeasonRoundsJson } from '../src/season-read.js';
import { runId } from '../src/verdict.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { mergeSignedSeasonAccounts, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED, NEXTBLOCK_GAME_ID } from './plugins/hosted.js';

const STAKE = 100000n, FEE = 2000n, DONATION = 2000n, NET = STAKE - FEE - DONATION;
const SECRETS = [b32(0x31), b32(0x32)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const WINNER = schnorr.getPublicKey(b32(0x43)), LOSER = schnorr.getPublicKey(b32(0x44)), GRIEFER = schnorr.getPublicKey(b32(0x45));
const NOW = Date.UTC(2026, 10, 10);

const entryOf = (rid, key, i) => ({ roundId: rid, playerPubkey: key, sessionPubkey: b32(0x60 + i), stakeCommitment: b32(0x70 + i), stakeMsat: STAKE,
  feeMsat: FEE, donationMsat: DONATION, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80 + i),
  stakePoint: Uint8Array.from([2, ...b32(0x90 + i)]), feePreimage: b32(0x11), stakeLockOutpoint: { txid: b32(0xa0 + i), outIdx: 0n },
  feeLockOutpoint: { txid: b32(0x12 + i), outIdx: 0n }, claimKeyAttestationRef: b32(0) });

// one seat's store of the same settled paid round: the winner DELIVERED, the loser FAILED, both staked, played and FINAL
function seatStore(seat, { griefer }) {
  const store = openStore(':memory:');
  store.prepare('INSERT INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(SECRETS[seat], SEATS[seat]);
  const round = new Round(store, () => NOW, { plugins: HOSTED });
  const db = round.db;
  const contract = { ...contractFor(SEATS, 3000n, ['wss://r.example']), gameId: NEXTBLOCK_GAME_ID, stakeMsat: STAKE, startTimeMs: BigInt(NOW - 3600000), censusHeight: 900001 };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), 1);
  round.recordSignerNodes(rid, SEATS);
  [{ key: WINNER, outcome: 'DELIVERED', score: 500 }, { key: LOSER, outcome: 'FAILED', score: 200 }].forEach((p, i) => {
    const e = entryOf(rid, p.key, i);
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 1 + i);
    let run = null;
    for (let s = 0; s < 2; s++) {
      const r = { roundId: rid, playerPubkey: p.key, outcome: p.outcome, score: p.score, transcriptHash: b32(0xb0 + i), simCoreHash: contract.simCoreHash, nodePubkey: SEATS[s] };
      run = runId(r);
      db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(rid, eid, SEATS[s], resultId(r), joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[s])), 2);
    }
    for (let s = 0; s < 2; s++)
      db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, eid, run, SEATS[s], new Uint8Array(1), 3);
    round.putStakeLock({ entryId: eid, roundId: rid, outpoint: { txid: b32(0xa0 + i), outIdx: 0 }, fields: { amountMsat: String(NET) }, contractId: 'c' });
    round.putStakeSeen({ entryId: eid, paidMsat: NET, atMs: 1 });
  });
  if (griefer) {
    // the griefer's entry, and their stake lock as POST /lock keeps it in a round whose gate mints when no fee lock came with it
    // (stake-lock-signer-node.js:547 putStakeLock, then :550 returns waitsForFeeLock - no putStakeSeen). They never hand the fee lock.
    const e = entryOf(rid, GRIEFER, 2);
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), 3);
    round.putStakeLock({ entryId: eid, roundId: rid, outpoint: { txid: b32(0xa2), outIdx: 0 }, fields: { amountMsat: String(NET) }, contractId: 'g' });
    assert.equal(round.stakeSeen(eid), null, 'the griefer\'s stake is kept but never counted: no play, no place in the settlement');
  }
  // the round settled without the griefer's entry (entriesOnRecord skips a stake never seen): the loser's lock claimed, the winner paid
  round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b32(1), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
  round.putLockSettlementMoves({ roundId: rid, txid: 'ab'.repeat(32), claims: [`${toHex(b32(0xa1))}:0`], payouts: 1 });
  round.putLockSettlementShares(rid, [{ pubkey: WINNER, msat: 90000n }]);
  return { round, rid };
}

const answerOf = (round, rid, s) => {
  const rounds = seasonRounds(round, { games: new Set([toHex(NEXTBLOCK_GAME_ID)]), fromMs: NOW - 7 * 86400000, toMs: NOW });
  return signedSeasonRoundsJson(round, rounds, (d) => schnorr.sign(d, SECRETS[s])).filter((j) => j.roundId === toHex(rid));
};

const merged = (griefer) => {
  const a = seatStore(0, { griefer }), b = seatStore(1, { griefer });
  const ja = answerOf(a.round, a.rid, 0), jb = answerOf(b.round, b.rid, 1);
  const answers = new Map([['seat-0', seasonRoundsFromJson(ja)], ['seat-1', seasonRoundsFromJson(jb)]]);
  const m = mergeSignedSeasonAccounts(answers, { seatsOf: () => ({ ok: true, seats: SEATS.map(toHex), needed: 2 }), verify: (s, m2, k) => schnorr.verify(s, m2, k) });
  return { m, sigs: [ja[0] ? ja[0].sigs.length : 0, jb[0] ? jb[0].sigs.length : 0] };
};

test('settle a9-3-1: control - both seats sign the settled round\'s account and it counts', () => {
  const { m, sigs } = merged(false);
  assert.deepEqual(sigs, [1, 1]);
  assert.equal(m.rounds.length, 1);
});

test('settle a9-3-1: a stake lock handed without its fee lock (never counted) must not keep the settled round off the season', () => {
  const { m, sigs } = merged(true);
  assert.deepEqual(sigs, [1, 1], `each seat signs the settled round's account; excluded: ${JSON.stringify(m.excluded.map((x) => x.why))}`);
  assert.equal(m.rounds.length, 1, 'the settled round counts for the honest winner on the leaderboard payout and the board badge');
});
