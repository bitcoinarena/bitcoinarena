// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125: one reading of a paid day round's locks at the seat - the stake secret, the forfeit door, the offence reading and the
// settlement all decide by dayLockFate (day-pot-seat.js) over the whole day, never by a run alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { FINAL } from '../../arena-protocol/src/objection.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { paidDayOf, dayPotOfRound, dayLockFate } from '../src/day-pot-seat.js';
import { lostForfeitAllowed } from '../src/forfeit.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const STAKE = 100000n, FEE = 10000n, NET = STAKE - FEE;
const RID = b32(9);
const contract = { protocolVersion: 43, stakeMsat: STAKE };

/** A round store stand-in: `n` players, attempt 0 paid, results as `results` (entry hex -> { state, outcome, score }). */
function fakeRound({ n, score = (i) => 1000 - i, paid = true, decided = true, voidEntry = null } = {}) {
  const entries = [];
  for (let i = 0; i < n; i++) {
    const pk = b32(0x10 + i);
    entries.push({ entryId: Uint8Array.from([0xa0, i, ...new Uint8Array(30)]), entry: { playerPubkey: pk, attempt: 0, stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n, feePreimage: b32(1) }, score: score(i) - 1 });
    entries.push({ entryId: Uint8Array.from([0xb0, i, ...new Uint8Array(30)]), entry: { playerPubkey: pk, attempt: 1, stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, feePreimage: b32(0) }, score: score(i) });
  }
  const byId = new Map(entries.map((e) => [toHex(e.entryId), e]));
  return {
    round: {
      get: (rid) => (toHex(rid) === toHex(RID) ? { contract: encodeRoundContractSafe() } : null),
      dayOf: () => ({ paid, stakeMsat: paid ? STAKE : 0n }),
      entriesOf: () => entries.map(({ entryId, entry }) => ({ entryId, entry })),
      entryVoid: (id) => voidEntry !== null && toHex(id) === toHex(entries[voidEntry].entryId),
      stakeSeen: () => true,
    },
    entries,
    finalityOf: (_r, _rid, id) => (decided ? { state: FINAL } : { state: null, why: 'not final' }),
    settledOf: (_r, _rid, id) => ({ outcome: 'DELIVERED', score: byId.get(toHex(id)).score }),
  };
}
// the reading decodes the stored contract only for dayOf, which the stand-in answers itself: any bytes that decode will do
let ENC = null;
function encodeRoundContractSafe() { return ENC; }

test('#5125 seat: setup - a stored contract the reading can decode', async () => {
  const { dayContract } = await import('../../arena-protocol/test/day-round-3990.test.js');
  ENC = encodeRoundContract(dayContract({ protocolVersion: 43 }));
  assert.ok(ENC.length > 0);
});

test('#5125 seat: a paid day round is read only as one; a free day round is not', () => {
  const paid = fakeRound({ n: 3 });
  assert.ok(paidDayOf(paid.round, RID));
  assert.equal(paidDayOf(fakeRound({ n: 3, paid: false }).round, RID), null);
  assert.equal(paidDayOf(paid.round, b32(1)), null);
});

test('#5125 seat: nothing moves before every entry of the day is decided here', () => {
  const f = fakeRound({ n: 4, decided: false });
  const got = dayPotOfRound(f.round, RID, f);
  assert.equal(got.ok, false);
  assert.match(got.why, /not decided here yet/);
  assert.equal(dayLockFate(f.round, RID, f.entries[0].entryId, f).ok, false);
  assert.equal(lostForfeitAllowed(f.round, RID, f.entries[0].entryId, { finalityOf: f.finalityOf, settledOf: f.settledOf }).allowed, null);
});

test('#5125 seat: 4 players - the winner\'s lock returns (forfeit allowed), the others\' are claimed (stake secret released), later attempts hold no lock', () => {
  const f = fakeRound({ n: 4 });
  const fate = (i, a = 0) => dayLockFate(f.round, RID, f.entries[i * 2 + a].entryId, f);
  assert.equal(fate(0).action, 'RETURN');
  assert.equal(fate(0).row.payoutMsat, 4n * NET);
  for (const i of [1, 2, 3]) { assert.equal(fate(i).action, 'CLAIM'); assert.equal(fate(i).row.payoutMsat, 0n); }
  assert.equal(fate(0, 1).action, 'NONE');
  const opts = { finalityOf: f.finalityOf, settledOf: f.settledOf };
  assert.equal(lostForfeitAllowed(f.round, RID, f.entries[0].entryId, opts).allowed, true, 'returning the winner\'s lock is no offence');
  assert.equal(lostForfeitAllowed(f.round, RID, f.entries[2].entryId, opts).allowed, false, 'returning a claimed lock is');
});

test('#5125 seat: 2 players - the day is void, every lock returns at once', () => {
  const f = fakeRound({ n: 2 });
  for (const i of [0, 1]) assert.equal(dayLockFate(f.round, RID, f.entries[i * 2].entryId, f).action, 'RETURN');
  assert.equal(dayPotOfRound(f.round, RID, f).table.refunded, true);
});

test('#5125 seat: an ENTRY_VOID paid entry is no player (3 -> 2: void)', () => {
  const f = fakeRound({ n: 3, voidEntry: 4 });
  const got = dayPotOfRound(f.round, RID, f);
  assert.equal(got.ok, true);
  assert.equal(got.table.refunded, true);
});

// RULING ON #5202 POINT 3: the FINAL is the evidence, not this seat's own signature
import { encodePlayerResult } from '../../arena-protocol/src/result.js';
import { runId } from '../src/verdict.js';
import { finalResultOf, noteDayTip, dayExpiryHeightOf } from '../src/day-pot-seat.js';

/** A peer's signed result of entry `i`'s run (the signature is not read: the FINAL's run id binds the bytes). */
const peerResult = (pk, score, node = 0x77) => ({ roundId: RID, playerPubkey: pk, outcome: 'DELIVERED', score, transcriptHash: b32(0x31), simCoreHash: b32(0x32), nodePubkey: b32(node) });
const signedBytes = (r) => Uint8Array.from([...encodePlayerResult(r), ...new Uint8Array(64)]);

test('#5125/#5202 seat: a seat missing its own result takes the FINAL\'s score from a peer\'s result and builds the same table', () => {
  const f = fakeRound({ n: 4 });
  const missing = f.entries[3];   // player 1's free attempt 1 (its best run): this seat signed no result of it
  const r = peerResult(missing.entry.playerPubkey, missing.score);
  const finalRun = toHex(runId(r));
  const finalityOf = (_r, _rid, id) => ({ state: FINAL, runId: toHex(id) === toHex(missing.entryId) ? finalRun : 'aa'.repeat(32) });
  const settledOf = (_r, _rid, id, st) => (toHex(id) === toHex(missing.entryId) ? null : f.settledOf(_r, _rid, id, st));
  const round = { ...f.round, results: (_rid, id) => (toHex(id) === toHex(missing.entryId)
    ? [{ nodePubkey: b32(0x78), bytes: signedBytes(peerResult(missing.entry.playerPubkey, missing.score + 500, 0x78)) }, { nodePubkey: b32(0x77), bytes: signedBytes(r) }] : []) };
  assert.equal(finalResultOf(round, RID, missing.entryId, finalityOf(null, null, missing.entryId), { settledOf }).score, missing.score,
    'the result whose run id is the FINAL\'s - never another peer\'s different run');
  const mine = dayPotOfRound(f.round, RID, f), got = dayPotOfRound(round, RID, { finalityOf, settledOf });
  assert.equal(got.ok, true, got.why);
  assert.deepEqual(got.table.rows.map((x) => [x.entryId, x.payoutMsat]), mine.table.rows.map((x) => [x.entryId, x.payoutMsat]), 'the same table as a seat that holds its own result');
});

test('#5125/#5202 seat: no result of the FINAL run at all - the seat abstains: no table, no lock moves, no ack built on a missing score', () => {
  const f = fakeRound({ n: 4 });
  const missing = f.entries[3];
  const finalityOf = () => ({ state: FINAL, runId: 'bb'.repeat(32) });
  const settledOf = (_r, _rid, id, st) => (toHex(id) === toHex(missing.entryId) ? null : f.settledOf(_r, _rid, id, st));
  const round = { ...f.round, results: () => [] };
  const got = dayPotOfRound(round, RID, { finalityOf, settledOf });
  assert.equal(got.ok, false);
  assert.equal(got.abstain, true);
  assert.match(got.why, /holds no result of its FINAL run: it abstains/);
  assert.equal(dayLockFate(round, RID, f.entries[0].entryId, { finalityOf, settledOf }).ok, false, 'neither a stake secret nor a forfeit moves');
});

test('#5125/#5202 seat: the chain within 144 blocks of the locks\' expiry before the settlement - the day is refunded whole at this seat, and stays so', () => {
  const f = fakeRound({ n: 4 });
  const c = { censusHeight: 1000, stakeExpiryBlocks: 3024 };
  assert.equal(noteDayTip(f.round, RID, c, 3000), null, '1,024 blocks left: nothing');
  assert.equal(dayLockFate(f.round, RID, f.entries[2].entryId, f).action, 'CLAIM');
  assert.match(noteDayTip(f.round, RID, c, 4024 - 143), /fewer than 144 blocks left/);
  assert.equal(dayPotOfRound(f.round, RID, f).table.refunded, true);
  assert.equal(dayLockFate(f.round, RID, f.entries[2].entryId, f).action, 'RETURN', 'the loser\'s lock now returns, its stake secret stays sealed');
  assert.ok(noteDayTip(f.round, RID, c, 10), 'a lower tip read later (a reorg) does not undo it');
  assert.equal(dayExpiryHeightOf(f.round, c), 4024);
  assert.equal(dayExpiryHeightOf({ ...f.round, dayOf: () => ({ paid: false }) }, c), null, 'a free day round names no height');
});
