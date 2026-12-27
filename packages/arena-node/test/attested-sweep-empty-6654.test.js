// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #6654, REVIEW: WHAT LEAVES THE ATTESTED SWEEP, AND WHAT MUST NOT. Runs server.js' own sweep over a real store with a fake settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Round } from '../src/round.js';
import { openStore, CLOSED } from '../src/store.js';
import * as backoff from '../src/settle-backoff.js';
import { keptGameIds } from '../src/reserve-book.js';
import { createAttestedSweep } from '../src/attested-sweep.js';
import { timerPasses } from '../src/timer-pass.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i > 0 && j > i, a); return SRC.slice(i, j); };
const DAY = 86400000, NOW = 1798012800000, id = (n) => Buffer.alloc(32, n);

const FIXED = { protocolVersion: 40, networkId: id(0x4e), gameId: id(0x21), configHash: id(0x22), simCoreHash: id(0x23), startTimeMs: 1000000n, entryCloseMs: 1045000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, slashMinimumServed: 20, slashRemainder: 'SPLIT',
  donationSetId: id(0x24), censusHeight: 900000, censusConfirmations: 6, censusRoot: id(0x25), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7, stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 9000,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [] };

/** The seat's sweep (attested-sweep.js) over a real store: `pass()` is one turn of its timer; `settle(n)` answers for the settlement, `deadline(n)` is a round's market deadline. */
function seat({ settle = () => ({ ok: false, code: 'NO_COUNTED_ENTRY', why: 'no counted entry' }), deadline = () => null } = {}) {
  const db = openStore(), s = { now: NOW, asked: [], handed: [] };
  const round = new Round(db, () => s.now);
  s.round = round;
  s.closed = (n, agoMs) => {
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(id(n), encodeRoundContract({ ...FIXED, blockTicks: 9000 + n }), CLOSED, 1, NOW - agoMs);
    round.putOutcomeAttestation({ bodyId: id(n), roundId: id(n), outcome: 0, observedAtMs: 1, bytes: new Uint8Array(9), receivedMs: 1 });
  };
  s.entry = (n) => db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(id(100 + n), id(n), Buffer.alloc(4), 1);
  s.lock = (n) => db.prepare('INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, ?)').run(id(100 + n), id(n), `${n}:0`, '{}', 'c', 1);
  const sweep = createAttestedSweep({ roundOf: () => round, settlementsOf: () => ({ settle: async (r) => { s.asked.push(r[0]); return settle(r[0]); } }), chainTip: null,
    deadlineOf: (c) => deadline(Number(c.blockTicks) - 9000), handOn: async (r) => { s.handed.push(r[0]); }, timerPass: timerPasses({ stopped: () => false }).pass, sweepMs: 1000000, noEntryWaitMs: 1800000 });
  Object.assign(s, { start: sweep.soon, running: sweep.running, pass: sweep.pass, again: sweep.again, stop: sweep.stop });
  return s;
}

test('#7117 a round that was VOID and left the sweep is asked again once an outcome was taken late', async () => {
  const s = seat({ settle: () => ({ ok: true, state: 'VOID', why: 'no outcome' }) }); s.closed(1, DAY); s.entry(1); s.start();
  await s.pass(); await s.pass(); await s.pass();
  assert.deepEqual(s.asked, [1], 'VOID is final'); assert.equal(s.running(), false);
  s.again(toHex(id(1))); await s.pass();
  assert.deepEqual(s.asked, [1, 1]); s.stop();
});

test('#6654 only the old empty round leaves: a young one, one with an entry and one with a lock alone are asked', async () => {
  const s = seat(); s.closed(1, 22 * DAY); s.closed(2, 20 * DAY); s.closed(3, 60 * DAY); s.closed(4, 60 * DAY);
  s.entry(3); s.lock(4); s.start(); await s.pass();
  assert.deepEqual(s.asked, s.asked.filter((n) => n !== 1)); assert.deepEqual([...s.asked].sort(), [2, 3, 4]);
});

test('#6654 an entry and its lock that arrive after the round left: the sweep takes it after a restart, the retry of closed lock rounds at once', async () => {
  const s = seat(); s.closed(1, 22 * DAY); s.start(); await s.pass();
  assert.deepEqual(s.asked, []); assert.equal(s.running(), false, 'nothing waits: the sweep ends');
  s.entry(1); s.lock(1);
  assert.equal(s.round.emptyClosedMs(id(1)), null);
  assert.deepEqual(s.round.closedLockRoundsUnsettled(0, s.now).map((r) => r[0]), [1], 'settlement.js retryUnsettled asks it on');
});

test('#6654 an attestation of an empty old round still inside its hand-on time is handed on once more before the round leaves', async () => {
  const s = seat({ deadline: () => NOW + 1000 }); s.closed(1, 22 * DAY); s.start(); await s.pass();
  assert.deepEqual(s.handed, [1], 'handOutcomeOn keeps its own timer from here'); assert.deepEqual(s.asked, []);
});

test('#6654 more than 200 rounds in one pass: the loop is let go, and a round attested meanwhile is not lost', async () => {
  const s = seat(); for (let n = 1; n <= 250; n++) s.closed(n, 22 * DAY);
  s.start(); const p = s.pass(); await Promise.resolve(); await Promise.resolve();
  s.closed(251, DAY); s.start();                       // a fresh attestation while the pass waits
  await p; assert.equal(s.running(), true, 'the sweep goes on'); await s.pass();
  assert.deepEqual(s.asked, [251]);
});

// A day grid's market locks run up to 2,015 blocks (lock-expiry.js, kanban #5866), about 14 days at 10 minutes a block. A seat that holds nothing of a book
// round still fetches the book when another seat asks it to sign (settlement.js #attestedPlan -> #bookPlan -> orderBook.sync); by its own sweep only
// as long as the round is in it
test('#6654 a round is not let go while a lock of it can still be alive', () => {
  assert.ok(backoff.EMPTY_ROUND_DONE_MS >= 2015 * 600000, `let go after ${backoff.EMPTY_ROUND_DONE_MS / DAY} days, a grid's locks run ${(2015 * 600000 / DAY).toFixed(1)}`);
});

test('#6654 GET /reserves after a new game version: an old round keeps its own game, its name is read from the games hosted now, a new round names the new one', () => {
  const v1 = '11'.repeat(32), v2 = '22'.repeat(32), games = { aa: v1, bb: v2 }, hosted = new Map([[v1, { name: 'next-block v1' }]]); let read = 0;
  const round = { contractOf: (r) => { read += 1; const g = games[toHex(r).slice(0, 2)]; return g ? { gameId: fromHex(g) } : null; } };
  const gameOf = new Function('round', 'keptGameIds', 'fromHex', 'toHex', 'hosted', `${cut('  const gameIdOfRound = keptGameIds(', '  // (a reserve output a payout spent')} return gameOfRound;`)(round, keptGameIds, fromHex, toHex, hosted);
  const a = 'aa'.repeat(32), b = 'bb'.repeat(32);
  assert.equal(gameOf(a), 'next-block v1'); assert.equal(gameOf(b), '22222222', 'not hosted yet: its id');
  hosted.set(v2, { name: 'next-block v2' });
  assert.equal(gameOf(b), 'next-block v2', 'the name is never kept'); assert.equal(gameOf(a), 'next-block v1');
  hosted.delete(v1); assert.equal(gameOf(a), '11111111');
  assert.equal(read, 2, 'each round read once'); assert.equal(gameOf('cc'.repeat(32)), null); assert.equal(gameOf('no hex'), null);
});
