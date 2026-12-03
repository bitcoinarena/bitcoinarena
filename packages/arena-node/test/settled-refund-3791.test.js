// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3791 (feedback #554, #555, #570): the explorer showed RPS rounds as "Refunded" (100 sat each) while the wallet held no refund row
// and the rounds were found by no scan. A head-to-head round nobody was played against is FINAL VOID for every entry and settles nothing
// (#2872: its stake comes back at once by the seats' forfeit) - so it has no lock_settlements row, and GET /settled, which listed only
// rounds with one, never named it. The seed's owed scan (spec §24: "for contracts not yet redeemed, the client asks each seat ... /settled")
// is the only way a page that does not keep the round's record finds that stake, so the refund was found by nothing.
// Now /settled also lists a round whose verified locks come back without a settlement, with the refund keys of those locks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { resultFinality } from '../src/finality.js';

const untilFinal = async (w, eids) => { for (const stop = Date.now() + 40000; Date.now() < stop; await new Promise((r) => setTimeout(r, 250)))
  if (w.nodes.every((d) => eids.every((e) => resultFinality(d.round, w.rid, e).state === 'FINAL'))) return true; return false; };

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const ROCK = 0;
const GRACE = 60000;
const mk = (n) => ({ name: `p${n}`, key: b32(0x60 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

test('#3791 GET /settled names a refunded head-to-head round (FINAL VOID, no settlement) with its player\'s refund key', { timeout: 120000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], unenteredGraceMs: GRACE }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 145000 });   // entry close well over 30 s ahead: a key formed later is VOID (#4056)
  const base = (d) => `http://127.0.0.1:${d.port}`;
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const s1 = new Uint8Array(randomBytes(32));
    const a = await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: s1 }, noMarks: true });
    const askedFrom = testNow() - 60000;
    skipTo(Number(w.c.entryCloseMs) + 500);
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/reveal?entry=${toHex(a.eid)}`, { method: 'POST', body: JSON.stringify({ move: ROCK, salt: toHex(s1) }) })));
    await closeRound(w);
    assert.ok(await untilFinal(w, [a.eid]), 'the lone entry is final on both seats');
    const tx = await (await fetch(`${base(w.nodes[0])}/tx?id=${toHex(a.eid)}`)).json();
    const forfeit = await fetch(`${base(w.nodes[0])}/forfeit?round=${toHex(w.rid)}&entry=${toHex(a.eid)}`);
    const refundPk = toHex(a.fields.refundPk).toLowerCase();
    const lists = await Promise.all(w.nodes.map(async (d) => (await fetch(`${base(d)}/settled?since=${askedFrom}`)).json()));
    const listed = lists.map((l) => (l.rounds || []).find((r) => r.id === toHex(w.rid)) || null);
    console.log('  FACTS #3791:', JSON.stringify({ explorer: tx.result && tx.result.state, forfeit: forfeit.status,
      settlement: w.nodes.map((d) => (d.round.lockSettlement(w.rid) || { state: 'NONE' }).state), settled: listed.map((r) => r && { state: r.state, refunds: r.refunds.length }) }));
    // the explorer and the seats' forfeit agree the stake comes back now - the round settles nothing
    assert.equal(tx.result && tx.result.state, 'refunded');
    assert.equal(forfeit.status, 200);
    assert.ok(w.nodes.every((d) => !d.round.lockSettlement(w.rid)), 'a round nobody was played against has no settlement');
    // and the seed's owed scan finds it: every seat lists the round with the player's refund key, its list signed as before
    for (const [i, r] of listed.entries()) {
      assert.ok(r, `seat ${i}'s /settled does not name the refunded round ${toHex(w.rid).slice(0, 8)}`);
      assert.ok(r.refunds.includes(refundPk), `seat ${i} names the round without the player's refund key`);
      assert.deepEqual(r.payouts, []);
      assert.ok(Number(r.madeMs) >= askedFrom && Number(r.madeMs) <= testNow() + 1000, `madeMs ${r.madeMs} is the time the round's locks came back`);
    }
    // asked from after that time, the round is not named again
    const later = await (await fetch(`${base(w.nodes[0])}/settled?since=${testNow() + 60000}`)).json();
    assert.ok(!(later.rounds || []).some((r) => r.id === toHex(w.rid)), 'a since after the refund names the round still');
  } finally { await w.close(); }
});
