// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 seat-h2h 1 (gap in #2901 b / #3297 / #3915): ONE committee seat's signed lock-set view naming an entry nobody holds is "work" at
// every honest seat. The #2901 b gate steps a paid head-to-head round only when this seat holds a handout/entry, a certificate, or a view
// naming an entry (lockSets.heardEntries) - and any one committee key's view counts. A dishonest seat M POSTs, at each round's close, a view
// of its own naming a made-up entry id to its six peers: every honest seat then signs its own view, pulls every peer every LOCK_SET_PULL_MS for
// the window, signs and certifies an empty set - the load #2901 / #3915 removed, back for every round of the RPS grid, for one signature a round.
//
// SAFE BEHAVIOUR: a round nobody entered at any honest seat gets no lock-set work at the honest seats because one seat says so (as in
// lock-set-idle-2901.test.js) - one key's view naming an entry no honest seat holds is no reason to step the round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound } from './lock-round-fixture.js';
import { wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { LOCK_SET_VERSION } from '../../arena-protocol/src/constants.js';
import { LOCK_SET_WINDOW_MS, lockSetOf, lockSetId, lockSetViewId } from '../../arena-protocol/src/lock-set.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: LOCK_SET_VERSION };

test('q93-seat-h2h-1: one seat\'s signed view naming a made-up entry makes every honest seat do lock-set work for a round nobody entered', async () => {
  const w = await lockRound({ n: 7, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 25000 });
  // count the honest seats' pulls of GET /lock-set (LockSetBook's default fetchFn calls the global fetch at call time)
  const realFetch = globalThis.fetch;
  let pulls = 0;
  globalThis.fetch = (u, o = {}) => { if (String(u).includes('/lock-set?round=') && (!o.method || o.method === 'GET')) pulls++; return realFetch(u, o); };
  try {
    const M = w.nodes[6], honest = w.nodes.slice(0, 6);
    const close = Number(w.c.entryCloseMs);
    skipTo(Number(w.c.committeeTimeMs) + 20);
    skipTo(close + 10);
    // M's one view: a made-up entry id, signed by M's own committee key, at a time inside the window
    const fake = toHex(new Uint8Array(randomBytes(32)));
    const atMs = close + 10;
    const set = lockSetOf({ roundId: w.rid, entries: [fake] });
    const sig = schnorr.sign(lockSetViewId({ setId: lockSetId(set), atMs }), M.round.identity.secret);
    const view = { key: toHex(M.round.pubkey), atMs, entries: set.entries.map(toHex), sig: toHex(sig) };
    for (const d of honest) {
      const r = await realFetch(`http://127.0.0.1:${d.port}/lock-set?round=${toHex(w.rid)}`, { method: 'POST', body: JSON.stringify({ views: [view] }) });
      await r.text();
    }
    const pullsBefore = pulls;
    await wait(LOCK_SET_WINDOW_MS + 1500);
    const ownViews = honest.map((d) => d.round.db.prepare('SELECT COUNT(*) AS n FROM lock_set_views WHERE round_id = ?').get(Buffer.from(w.rid)).n);
    const certified = honest.map((d) => !!d.lockSets.certified(w.rid));
    const heard = honest.map((d) => d.lockSets.heardEntries(w.rid));
    console.log(`[q93-1] honest seats heard an entry: ${heard.join(',')}; signed their own view: ${ownViews.join(',')}; certified: ${certified.join(',')}; GET /lock-set pulls in the window: ${pulls - pullsBefore}`);
    assert.deepEqual(ownViews, honest.map(() => 0), 'an honest seat holding nothing signed a lock-set view of the round because one seat\'s view named a made-up entry');
    assert.deepEqual(certified, honest.map(() => false), 'the honest seats certified a lock set of a round nobody entered, on one seat\'s word');
    assert.ok(pulls - pullsBefore < 12, `the honest seats pulled their peers ${pulls - pullsBefore} times for a round nobody entered`);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
