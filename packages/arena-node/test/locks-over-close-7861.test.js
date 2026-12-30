// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7861: a head-to-head seat asks for a missed lock just before the entry close. When the federation answers after the close, the lock is asked
// for again at the round's close and keeps the time the threshold of seats took it; a move already held here closes the pull as it closes the door.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { H2H_REVEAL_HOLD_MS } from '../src/server.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));
const START_DEADLINE = 300, BLOCK_TICKS = 600, SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const ROCK = 0, PAPER = 1;
const mk = (n) => ({ name: `p${n}`, key: b32(0x50 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

// three seats; seat 2 holds both entries and misses the second player's `doors`
async function table(doors, serve = {}) {
  const port = lockPort(), status = port.status.bind(port), hook = { onStatus: null };
  port.status = async (o) => { const a = await status(o); await hook.onStatus?.(); return a; };
  const w = await lockRound({ n: 3, port, serveOpts: { plugins: [NEXTBLOCK, RPS], entryCloseGraceMs: 15000, ...serve }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 60000 });
  const real = globalThis.fetch, away = String(w.nodes[2].port);
  let down = false, refused = 0;
  globalThis.fetch = (url, ...a) => {
    const u = new URL(String(url && url.url ? url.url : url));
    if (down && u.port === away && doors.includes(u.pathname)) { refused++; return Promise.reject(new Error('away')); }
    return real(url, ...a);
  };
  const close = async () => { globalThis.fetch = real; await w.close(); };
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const salts = [0, 1].map(() => new Uint8Array(randomBytes(32)));
    const a = await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: salts[0] }, noMarks: true });
    down = true;
    const b = await lockAndPlay(w, mk(2), { hidden: { move: PAPER, salt: salts[1] }, noMarks: true, only: [0, 1] });
    for (let was = -1; refused === 0 || was !== refused;) { was = refused; await pause(6000); }
    down = false;
    const d = w.nodes[2];
    assert.ok(d.round.entry(b.eid) && !d.round.stakeSeen(b.eid), 'seat 2 holds the entry and misses its lock');
    const reveal = (i, p, move, s) => real(`http://127.0.0.1:${w.nodes[i].port}/reveal?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) });
    const reveals = () => Promise.all(w.nodes.flatMap((_, i) => [reveal(i, a, ROCK, salts[0]), reveal(i, b, PAPER, salts[1])]));
    const results = (eid) => w.nodes.map((n) => n.round.results(w.rid, eid).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body)).map((p) => `${p.outcome} ${p.score}`));
    return { w, a, b, d, hook, close, salts, reveal, reveals, results };
  } catch (e) { await close(); throw e; }
}

for (const [what, doors, crossing] of [['stake lock', ['/lock', '/fee-lock', '/order-locks'], 1], ['fee lock', ['/lock', '/fee-lock', '/order-locks'], 2]]) {
  test(`#7861 a pull whose ${what} is answered after the entry close does not cost the player his seat here`, async () => {
    const t = await table(doors);
    try {
      const closeMs = Number(t.w.c.entryCloseMs);
      skipTo(closeMs - 3000);
      let asked = 0;
      t.hook.onStatus = () => { if (++asked === crossing) skipTo(closeMs + 200); };
      await t.d.pullOpenLocks();
      t.hook.onStatus = null;
      const after = { asked, stake: t.d.round.stakeLock(t.b.eid)?.verifiedMs - closeMs, fee: t.d.round.feeLock(t.b.eid)?.verifiedMs - closeMs };
      skipTo(closeMs + H2H_REVEAL_HOLD_MS + 100);
      await t.reveals();
      await closeRound(t.w);
      await untilSettled(t.w, 20000);
      const seen = t.d.round.stakeSeen(t.b.eid), seated = t.d.round.seatedEntriesOf(t.w.rid, t.w.c.stakeMsat).length;
      console.log(`  MEASURED #7861 ${what} over the close:`, JSON.stringify({ after, seenBeforeCloseMs: seen ? closeMs - Number(seen.seenMs) : null, seated, results: t.results(t.b.eid) }));
      assert.ok(asked >= crossing, 'the federation was asked before the close');
      assert.equal(seated, 2, 'seat 2 does not seat both players');
      assert.ok(Number(seen.seenMs) < closeMs);
      assert.ok(t.results(t.b.eid)[2].some((r) => r.startsWith('DELIVERED')), 'the honest player has no DELIVERED result at seat 2');
    } finally { await t.close(); }
  });
}

test('#7861 a lock asked for at /refused-lock before the entry close and answered after it is not kept as refused', async () => {
  const refusing = { why: null };
  const t = await table(['/lock', '/fee-lock', '/order-locks'], { refusedFor: () => refusing.why });
  try {
    const closeMs = Number(t.w.c.entryCloseMs);
    const hand = () => fetch(`http://127.0.0.1:${t.d.port}/refused-lock?round=${toHex(t.w.rid)}`, { method: 'POST',
      body: JSON.stringify({ outpoint: `${toHex(t.b.outpoint.txid)}:${t.b.outpoint.outIdx}`, fields: lockFieldsToJson(t.b.fields) }) });
    skipTo(closeMs - 3000);
    refusing.why = 'test: this signer node refuses the round';
    let asked = 0;
    t.hook.onStatus = () => { if (++asked === 1) skipTo(closeMs + 200); };
    const first = await hand(), firstWhy = await first.text();
    t.hook.onStatus = null;
    assert.ok(asked >= 1, 'the federation was asked before the close');
    assert.equal(first.status, 503, `not "try again": ${first.status} ${firstWhy}`);
    assert.match(firstWhy, /try again/);
    assert.ok(!t.d.round.stakeLock(t.b.eid), 'the late answer stored nothing');
    await pause(10500);   // one ask of the peers is kept for 10 s (kanban #4102): the next ask begins after the close
    const second = await hand(), secondWhy = await second.text();
    assert.equal(second.status, 409, `${second.status} ${secondWhy}`);
    assert.match(secondWhy, /took it in time/);
    assert.ok(Number(t.d.round.stakeLock(t.b.eid)?.verifiedMs) < closeMs, 'the lock is held with the threshold\'s time');
  } finally { await t.close(); }
});

test('#7861 a lock is not pulled on one seat\'s word once a move of the round is held here', async () => {
  const t = await table(['/lock', '/fee-lock', '/order-locks']);
  try {
    skipTo(Number(t.w.c.entryCloseMs) - 3000);
    const held = t.d.round.revealsOf.bind(t.d.round);
    t.d.round.revealsOf = () => [{ entryId: t.a.eid }];   // this seat's clock runs behind: a move reached it before its own entry close
    // seat 1 names no lock: one seat's word is left, and the round needs two
    const lock = t.w.nodes[1].round.stakeLock.bind(t.w.nodes[1].round), fee = t.w.nodes[1].round.feeLock.bind(t.w.nodes[1].round);
    t.w.nodes[1].round.stakeLock = () => null; t.w.nodes[1].round.feeLock = () => null;
    let asked = 0; t.hook.onStatus = () => { asked++; };
    await t.d.pullOpenLocks();
    const onOne = !!t.d.round.stakeLock(t.b.eid);
    t.d.round.revealsOf = held; t.w.nodes[1].round.stakeLock = lock; t.w.nodes[1].round.feeLock = fee;
    console.log('  MEASURED #7861 move held:', JSON.stringify({ onOne, asked }));
    assert.equal(onOne, false, 'the door refuses this lock, the pull took it from one seat');
  } finally { await t.close(); }
});
