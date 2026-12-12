// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4671 (wf1489 a20 c1-longrun-attest-2, gap in #4199 / #4192): a market round nobody entered and nobody attested goes VOID at its deadline. One
// unauthenticated GET /outcome?round=<id> after it (or the page's own GET /api/rounds, which calls outcomeOf for every finished round)
// runs marketFinalityOf -> marketStateOf, which PERSISTS the VOID in market_states. market_states has a round_id column, so
// transcript-prune.js usedMarkerTables counts it as a mark of use: the round, with every committee and seating row, is never pruned
// again - and a market_states row can never be deleted (its trigger). A stranger who reads /outcome of every old market round keeps them all.
// SAFE BEHAVIOUR: reading a round's (deadline VOID) outcome does not exempt an otherwise unused round from the unused-round prune.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marketStateOf, DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
import { Round } from '../src/round.js';
import { openStore } from '../src/store.js';
import { pruneUnusedRounds } from '../src/transcript-prune.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { MARKET_STATE } from '../../arena-protocol/src/attested.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { testAttestedGame } from './plugins/sign.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// AN ATTESTED MARKET WITH TERMS (an Up/Down-like market): deadline = entry close + 600 s + 1 h
const MARKET = testAttestedGame({ name: 'btc-updown-wf20-c1', outcomes: ['Up', 'Down'],
  marketTerms: { nodeFeeBps: 100, donationBps: 50, question: 'Up or down?', resolveAfterCloseMs: 600000n, deadlineAfterResolveMs: 3600000n, sourceRule: 'attestors' } });
const BASE = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(1),
  startTimeMs: 0n, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
};
const S = 1788200000000n;
const M = { ...BASE, protocolVersion: 2, gameId: MARKET.registration.gameId, simCoreHash: new Uint8Array(32),
  configHash: new Uint8Array(32), startTimeMs: S - 900000n, entryCloseMs: S - 60000n, stakeMsat: 1_000_000n };
const RID = roundId(M);
const DEADLINE = Number(M.entryCloseMs) + 600000 + 3600000;
const LATER = DEADLINE + 3 * 86400000;   // far past end + W + the claim window

function seat() {
  const clock = { ms: DEADLINE + DEADLINE_VOID_GRACE_MS + 1 };
  const round = new Round(openStore(':memory:'), () => clock.ms, { plugins: [MARKET.registration] });
  round.db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(RID, encodeRoundContract(M), 1);
  round.db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(RID, b32(0x99));
  return { round, clock };
}
const held = (round) => round.db.prepare('SELECT COUNT(*) c FROM rounds WHERE round_id = ?').get(RID).c;

test('one stranger GET /outcome of an unused, VOID market round keeps it (and its committee rows) from the unused-round prune forever', () => {
  // CONTROL: nobody read its outcome - the unused round goes once its time passed
  { const { round } = seat();
    const p = pruneUnusedRounds({ db: round.db, nowMs: LATER });
    assert.equal(held(round), 0, `control: the unused market round is pruned (deleted ${p.deleted})`); }
  // THE READ: GET /outcome -> outcomeOf -> marketFinalityOf -> marketStateOf persists VOID (deadline)
  { const { round, clock } = seat();
    const st = marketStateOf(round, RID, { contract: M, manifest: MARKET.registration.manifest, nowMs: clock.ms });
    assert.equal(st.state, MARKET_STATE.VOID);
    const rows = round.db.prepare('SELECT COUNT(*) c FROM market_states WHERE round_id = ?').get(RID).c;
    const p = pruneUnusedRounds({ db: round.db, nowMs: LATER });
    const p2 = pruneUnusedRounds({ db: round.db, nowMs: LATER + 365 * 86400000 });
    console.log(`market_states rows after one read: ${rows}; prune passes deleted ${p.deleted} and (a year later) ${p2.deleted}; round still held: ${held(round)}; signer_nodes rows: ${round.db.prepare('SELECT COUNT(*) c FROM signer_nodes WHERE round_id = ?').get(RID).c}`);
    assert.equal(held(round), 0, 'one read of a VOID round\'s outcome must not keep an unused round (and its committee rows) forever'); }
});

test('kanban #4671: only a deadline VOID marks nothing - any other market state still keeps its round, and a held round\'s VOID is never deleted', () => {
  const { round } = seat();
  const put = round.db.prepare('INSERT INTO market_states (round_id, state, reason, at_ms) VALUES (?, ?, ?, 1)');
  put.run(RID, 'VOID', 'dispute');
  pruneUnusedRounds({ db: round.db, nowMs: LATER });
  assert.equal(held(round), 1, 'a dispute VOID still marks its round used');
  assert.throws(() => round.db.prepare('DELETE FROM market_states WHERE round_id = ?').run(RID), /never deleted/);
  const { round: r2, clock } = seat();
  marketStateOf(r2, RID, { contract: M, manifest: MARKET.registration.manifest, nowMs: clock.ms });
  assert.throws(() => r2.db.prepare('DELETE FROM market_states WHERE round_id = ?').run(RID), /never deleted/, 'a held round\'s deadline VOID is never deleted');
  pruneUnusedRounds({ db: r2.db, nowMs: LATER });
  assert.equal(held(r2), 0);
  assert.equal(r2.db.prepare('SELECT COUNT(*) c FROM market_states WHERE round_id = ?').get(RID).c, 0, 'the deadline VOID went with its round');
});
