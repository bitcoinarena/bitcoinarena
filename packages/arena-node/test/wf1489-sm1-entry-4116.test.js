// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4116: the fix - POST /refused-lock keeps the lock only when every peer answered the ask (else 503, try again).
// kanban #1489 sm1-find-entry 1204-2 (state machine audit 2026-12-04, entry): #4079'S GUARD FAILS OPEN WHEN THE PEER IS NOT REACHED.
// #4079: POST /refused-lock on a head-to-head round first asks the round's peers (takeEntryParts) for a lock an entry held here names; a lock
// a peer took in time is staked and the door answers 409. But when that ask reaches no peer (seat 0 down or out of this seat's reach for a
// moment - the very case #4079 names: "posted by the player's own page while seat 0 was out of its reach") takeEntryParts takes nothing, the
// error is only logged, and the door goes on to keep the lock as refused (201). returnedHere (#1639) then refuses the close's repair once seat 0
// is back: seat 0 plays A vs B (B wins), seat 1 signs B VOID, the 2-of-2 never settles - the split #4079 fixed, reached again by one timeout.
// Invariant (docs/STATE-MACHINES.md #4079): a lock one seat verified for an entry before the close, of an entry every seat holds, is settled
// with the round at every seat; an unknown peer answer is no proof that no seat took it.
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

test('#1489 sm1-entry-1204-2: a lock seat 0 verified before the close is not kept as refused at seat 1 while seat 0 is out of its reach', { timeout: 110000 }, async () => {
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
    const peers1 = w.nodes[1].verifier.peers;
    w.nodes[1].verifier.peers = ['http://127.0.0.1:1'];   // seat 0 out of seat 1's reach for this one ask
    const ret = await fetch(`http://127.0.0.1:${w.nodes[1].port}/refused-lock?round=${toHex(w.rid)}`,
      { method: 'POST', body: JSON.stringify({ outpoint: `${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`, fields: lockFieldsToJson(b.fields) }) });
    const retText = (await ret.text()).slice(0, 160);
    w.nodes[1].verifier.peers = peers1;   // seat 0 back
    await closeRound(w);
    const settled = await untilSettled(w, 20000);
    const got = w.nodes.map((d) => ({ a: signedBy(w, d, a.eid), b: signedBy(w, d, b.eid), bStaked: !!d.round.stakeLock(b.eid), bSeen: !!d.round.stakeSeen(b.eid),
      bKeptAsRefused: !!(d.round.refusedLockAt && d.round.refusedLockAt(`${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`)) }));
    console.log('  FACTS (sm1-entry-1204-2):', JSON.stringify({ refusedLock: [ret.status, retText], got, state: settled && settled.state }));
    assert.equal(got[0].bStaked, got[1].bStaked,
      `seat 0 stakes B with the lock it verified before the close, seat 1 kept the same lock for its return (${ret.status} ${retText}) and refused it at its close: ${JSON.stringify(got)}`);
    assert.equal(settled && settled.state, 'ACCEPTED', `the round never settled - the honest winner B is not paid: ${JSON.stringify({ got, settled })}`);
  } finally { await w.close(); }
});
