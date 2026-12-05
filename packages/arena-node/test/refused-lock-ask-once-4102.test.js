// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70-gossip-1 (attack run #4086, outsider): POST /refused-lock (kanban #4079) runs takeEntryParts against every peer of a
// head-to-head round on EVERY post, before any federation check and with no gate (no pull in flight joined, no miss kept - the #2744 /
// #2854 rule for GET /share, /proof-pull and /forfeit). The post needs only public fields: the round id, an entry's stake-lock outpoint,
// the player's refund key and the stake point (all in the entry contract). For a lockless entry (any stranger can stand one) the pull never
// takes a lock, so every post is again one GET /order-locks (+ /payout-address) at each peer: one stranger request -> n-1 peer reads, unbounded.
// Safe behaviour: a burst of posts for one entry costs the peers one pull (joined / kept a moment), not one per post.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const KEY_LEAD_MS = 35000;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const SLACK_MS = 25000;
const ROCK = 0;
const mk = (n) => ({ name: `p${n}`, key: b32(0x70 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

test('#4102 (r70-gossip-1): each stranger POST /refused-lock for a lockless entry fans out to every peer again', { timeout: 110000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + SLACK_MS + KEY_LEAD_MS });
  const real = globalThis.fetch;
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: new Uint8Array(randomBytes(32)) }, noMarks: true });
    // the attacker's own entry: held at both seats, its lock never handed to any seat
    const x = await lockAndPlay(w, mk(2), { hidden: { move: ROCK, salt: new Uint8Array(randomBytes(32)) }, noMarks: true, only: [] });
    assert.ok(!w.nodes[1].round.stakeLock(x.eid), 'precondition: the entry holds no lock at seat 1');
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    const peerReads = [];
    globalThis.fetch = (u, init) => { const s = String(typeof u === 'string' || u instanceof URL ? u : u.url); if (/\/order-locks\?|\/payout-address\?/.test(s)) peerReads.push(s.replace(/\?.*/, '')); return real(u, init); };
    const body = JSON.stringify({ outpoint: `${toHex(x.outpoint.txid)}:${x.outpoint.outIdx}`, fields: lockFieldsToJson(x.fields) });
    const POSTS = 12;
    const statuses = [];
    for (let i = 0; i < POSTS; i++) {
      const r = await real(`http://127.0.0.1:${w.nodes[1].port}/refused-lock?round=${toHex(w.rid)}`, { method: 'POST', body });
      statuses.push(r.status); await r.text();
    }
    const orderLockReads = peerReads.filter((p) => p.endsWith('/order-locks')).length;
    console.log('  FACTS (r70-gossip-1):', JSON.stringify({ posts: POSTS, statuses, orderLockReads, allPeerReads: peerReads.length }));
    assert.ok(orderLockReads <= 2, `${POSTS} stranger posts of public fields made seat 1 read its peer's GET /order-locks ${orderLockReads} times (${peerReads.length} peer reads): no gate on the #4079 pull`);
  } finally { globalThis.fetch = real; await w.close(); }
});
