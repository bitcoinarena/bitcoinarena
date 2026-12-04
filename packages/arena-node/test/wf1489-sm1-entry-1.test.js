// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1-find-entry 1 (state machine audit, entry): THE RETURN DOOR WINS OVER THE CLOSE'S REPAIR OF A LOCK A PEER TOOK IN TIME.
// A head-to-head lock that reached seat 0 before the entry close and missed seat 1 (seat 1 unreachable that moment, or the relay's post
// landing after the close) is pulled by seat 1 at its close (membersKnown -> takeEntryParts, #2483: one committee seat's signed word in a
// 2-of-2). But from entry close + unenteredGraceMs (120 s) on, POST /refused-lock at seat 1 keeps that very lock as a refused-round lock:
// the entry holds no lock there and its stake is not seen (enteredWith is false), and the door never asks the peers. From then on
// returnedHere (#1639) refuses the lock in verifyStakeLock - also on the close's repair. The post needs no attacker: the page's lookOwed
// hands a lock to every seat's /refused-lock whenever no seat it reaches names it (seat 0 unreachable from the page for a moment), and any
// stranger can post the public fields.
// Seat 0 plays A vs B (B wins), seat 1 plays A alone (VOID) and B unlocked (VOID): no outcome reaches the 2-of-2, the round never settles,
// B is never paid; B's lock is CLAIMING-capable at seat 0 and RETURNING-capable at seat 1, so neither the settlement nor the forfeit gathers.
// Invariant: a lock one seat verified for an entry before the close and every seat holds the entry of is settled with the round at every
// seat, never kept for its return at one of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const KEY_LEAD_MS = 35000;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const SLACK_MS = 25000;
const ROCK = 0, PAPER = 1;
const mk = (n) => ({ name: `p${n}`, key: b32(0x70 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const reveal = async (w, played, move, s) => Promise.all(w.nodes.map(async (d) => {
  const r = await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) });
  return r.status;
}));
const signedBy = (w, d, eid) => d.round.results(w.rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome} ${p.score}`; });

test('#1489 sm1-entry-1: a lock seat 0 verified before the close, kept as refused at seat 1 after the grace, splits the round', { timeout: 110000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + SLACK_MS + KEY_LEAD_MS });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = salt(), sb = salt();
    const a = await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: sa }, noMarks: true });
    const b = await lockAndPlay(w, mk(2), { hidden: { move: PAPER, salt: sb }, noMarks: true, only: [0] });
    assert.ok(w.nodes[0].round.stakeSeen(b.eid), 'precondition: seat 0 counted B\'s stake before the close');
    skipTo(Number(w.c.entryCloseMs) + 500);
    await reveal(w, a, ROCK, sa);
    await reveal(w, b, PAPER, sb);
    // the unentered grace (120 s) has passed; seat 1 has not closed the round yet (it was down, or its close still waits on seat 0)
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    const ret = await fetch(`http://127.0.0.1:${w.nodes[1].port}/refused-lock?round=${toHex(w.rid)}`,
      { method: 'POST', body: JSON.stringify({ outpoint: `${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`, fields: lockFieldsToJson(b.fields) }) });
    const retText = (await ret.text()).slice(0, 160);
    await closeRound(w);
    const settled = await untilSettled(w, 20000);
    const got = w.nodes.map((d) => ({ a: signedBy(w, d, a.eid), b: signedBy(w, d, b.eid), bStaked: !!d.round.stakeLock(b.eid), bSeen: !!d.round.stakeSeen(b.eid),
      bKeptAsRefused: !!(d.round.refusedLockAt && d.round.refusedLockAt(`${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`)) }));
    console.log('  FACTS (sm1-entry-1):', JSON.stringify({ refusedLock: [ret.status, retText], got, state: settled && settled.state }));
    assert.equal(got[0].bStaked, got[1].bStaked,
      `seat 0 stakes B with the lock it verified before the close, seat 1 kept the same lock for its return (${ret.status} ${retText}) and refused it at its close: ${JSON.stringify(got)}`);
    assert.equal(settled && settled.state, 'ACCEPTED', `the round never settled - the honest winner B is not paid: ${JSON.stringify({ got, settled })}`);
  } finally { await w.close(); }
});
