// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5144, RULED #5363 (comment 15947, follow-up to #5219): a day round's level seed had the 2 s ASK_MS of every small ask - at version
// 40 one Orange Pill Run try takes 1.3-3.0 s on a seat host under load, so whether a seat had a seed depended on its speed (round id 3 timed
// out). Now no wall clock decides it: the seed is derived off the request thread once per round and kept on disk; an ask meanwhile is
// "not ready"; a local guard (LEVEL_SEED_GUARD_MS a call, LEVEL_SEED_TRY_GUARD_MS a try) ends a hung core, and hitting it is no answer -
// derived again, nothing kept, nothing signed. Seats have the same seed or none yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore, coreFiles, LEVEL_SEED_GUARD_MS, LEVEL_SEED_TRY_GUARD_MS, ASK_MS } from '../src/core-sandbox.js';
import { LevelSeeds, deriveLevelSeed, seedSlot, NOT_READY_SAID, LEVEL_SEED_RETRY_MS } from '../src/level-seed.js';
import { DayLevel } from '../src/day-level.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { checkLevel } from '../../orange-pill-run/src/level-check.mjs';
import { OPR_TEST_MANIFEST } from '../../arena-protocol/test/day-round-3990.test.js';

const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));
const RID3 = (3).toString(16).padStart(64, '0');   // measured: refused at ASK_MS on the seat host, k = 0, two scripted players
const CANDLES_HASH = 'aa'.repeat(32);
const opr = () => ({ ...[...oprRegistration(OPR_TEST_MANIFEST).cores.values()][0], v40: true });
const one = (src) => ({ files: new Map([['core.mjs', src]]), entry: 'core.mjs' });
// a store as day-level.js keeps it, in memory (the restart test below uses the real one on a database)
const memStore = () => { const m = new Map(); return { m, seedKept: (rh, slot) => m.get(`${rh}|${slot}`) || null, keepSeed: (rh, slot, v) => { m.set(`${rh}|${slot}`, v); } }; };
// a seat: its own sandbox per derivation, with the guards it is given (a fresh core each time, as the seat's call threads are)
const seatOf = ({ files, guard = {}, store = memStore(), now = () => Date.now() } = {}) => {
  const boxes = [];
  const seeds = new LevelSeeds({ store, now, log: () => {}, sandboxOf: () => { const b = loadCore(files, { v40: true, ...guard }); boxes.push(b); return b; } });
  return { seeds, store, boxes, end: () => { for (const b of boxes) try { b.end(); } catch { /* gone */ } } };
};
const askOf = (core, roundHex = RID3) => ({ roundHex, core, config: {}, candles: day.candles, candlesHash: CANDLES_HASH });

test('#5363 the guards are the ruled ones, and ASK_MS is not the level seed\'s', () => {
  assert.equal(LEVEL_SEED_GUARD_MS, 120000);
  assert.equal(LEVEL_SEED_TRY_GUARD_MS, 10000);
  assert.ok(ASK_MS < LEVEL_SEED_GUARD_MS);
});

test('#5363 1: round id 3 - a seat whose core is slow and one whose core is not get the same seed; an ask meanwhile is "not ready"', async () => {
  const core = opr(), files = coreFiles(core);
  // the slow seat: its first derivation is cut by its guard (as ASK_MS cut it before) - no answer, nothing kept, derived again
  let t = 0;
  const slow = seatOf({ files, guard: { seedMs: 50 }, now: () => t });
  const fast = seatOf({ files });
  try {
    const a0 = slow.seeds.ask(askOf(core)), b0 = fast.seeds.ask(askOf(core));
    assert.deepEqual(a0, { ready: false, why: NOT_READY_SAID }, 'an ask while it is derived: not ready, not refused');
    assert.deepEqual(b0, { ready: false, why: NOT_READY_SAID });
    assert.deepEqual(slow.seeds.ask(askOf(core)), { ready: false, why: NOT_READY_SAID }, 'asked again meanwhile: still not ready, not a second derivation');
    assert.equal(await slow.seeds.pending(RID3, core, {}), null, 'the guard cut it: no answer');
    assert.equal(slow.store.m.size, 0, 'nothing kept: never "no seed"');
    const cut = slow.seeds.ask(askOf(core));
    assert.equal(cut.ready, false); assert.match(cut.why, /^not ready/);
    const got = await fast.seeds.pending(RID3, core, {});
    console.log('  FACTS 5363 fast seat:', JSON.stringify(got));
    // later, with its guard as the seat has it, the slow seat derives again and gets the very same seed
    slow.boxes.length = 0;
    const again = seatOf({ files, store: slow.store, now: () => t });
    slow.seeds.sandboxOf = again.seeds.sandboxOf;
    t += LEVEL_SEED_RETRY_MS + 1;
    assert.deepEqual(slow.seeds.ask(askOf(core)), { ready: false, why: NOT_READY_SAID });
    const late = await slow.seeds.pending(RID3, core, {});
    again.end();
    console.log('  FACTS 5363 slow seat, derived again:', JSON.stringify(late));
    const want = checkLevel(day.candles, RID3).seed;
    assert.equal(got.seed, want); assert.equal(late.seed, want);
    assert.deepEqual(slow.seeds.ask(askOf(core)), { ready: true, seed: want, k: 0 });
    assert.deepEqual(fast.seeds.ask(askOf(core)), { ready: true, seed: want, k: 0 });
  } finally { slow.end(); fast.end(); }
});

test('#5363 1: a core that hangs hits the guard - the seat abstains, keeps nothing, derives again; a try that hangs alike', async () => {
  let t = 0, calls = 0;
  const hang = one('export const CORE = { name: "t", levelSeed() { for (;;) {} } };\n');
  const s = seatOf({ files: hang, guard: { seedMs: 300 }, now: () => t });
  const counted = s.seeds.sandboxOf;
  s.seeds.sandboxOf = (c) => { calls++; return counted(c); };
  const core = { url: 'hang', hash: '11'.repeat(32), v40: true };
  try {
    s.seeds.ask(askOf(core, 'cd'.repeat(32)));
    assert.equal(await s.seeds.pending('cd'.repeat(32), core, {}), null);
    assert.equal(s.store.m.size, 0);
    const meanwhile = s.seeds.ask(askOf(core, 'cd'.repeat(32)));
    assert.equal(meanwhile.ready, false); assert.match(meanwhile.why, /no answer from its core yet: derived again/);
    assert.equal(calls, 1, 'not derived again before the retry time');
    t += LEVEL_SEED_RETRY_MS + 1;
    s.seeds.ask(askOf(core, 'cd'.repeat(32)));
    await s.seeds.pending('cd'.repeat(32), core, {});
    assert.equal(calls, 2, 'derived again after the retry time');
    assert.equal(s.store.m.size, 0);
  } finally { s.end(); }
  // a levelSeedTry core whose try 2 hangs: that try's own guard ends it - no answer for the round, nothing kept
  const tryHang = one('export const CORE = { name: "t", levelSeedTry(c, r, cfg, i) { if (i === 2) for (;;) {} return { seed: 5, k: i, none: true }; } };\n');
  const box = loadCore(tryHang, { v40: true, seedTryMs: 300 });
  try {
    const t0 = Date.now();
    await assert.rejects(deriveLevelSeed(box, { candles: [], roundId: 'ee', config: {} }), /did not stop within 300 ms \(levelSeedTry\)/);
    assert.ok(Date.now() - t0 < 5000, 'ended by the try\'s guard, not the call\'s');
  } finally { try { box.end(); } catch { /* gone */ } }
});

test('#5363 1: the seed is kept on disk; after a restart the seat reads it and derives nothing', async () => {
  const store = openStore(':memory:');
  const round = new Round(store, () => Date.now(), { plugins: [] });
  const core = opr(), files = coreFiles(core), rh = RID3;
  const before = new DayLevel(round, { log: () => {} });
  const s = seatOf({ files, store: before });
  let v;
  try { s.seeds.ask(askOf(core, rh)); v = await s.seeds.pending(rh, core, {}); } finally { s.end(); }
  assert.ok(Number.isSafeInteger(v.seed));
  assert.ok(round.db.prepare('SELECT value FROM day_level WHERE round = ? AND slot = ?').get(rh, seedSlot(core, {})), 'on the database');
  // the restart: new objects on the same database, and a core that would refuse if it were asked
  const after = new DayLevel(round, { log: () => {} });
  const seeds = new LevelSeeds({ store: after, log: () => {}, sandboxOf: () => { throw new Error('derived again after a restart'); } });
  assert.deepEqual(seeds.ask(askOf(core, rh)), { ready: true, seed: v.seed, k: v.k });
  // a kept seed of other candles is not this level's: derived again
  assert.equal(seeds.ask({ ...askOf(core, rh), candlesHash: 'bb'.repeat(32) }).ready, false);
});

test('#5363 2: levelSeedTry(candles, roundId, config, i), i = 0 .. 19, answers the same on every thread (fixed values: the same on every Node)', async () => {
  // integer work only (Math.imul, shifts): what a core may do to answer alike on every Node; the values below are pinned
  const src = one(`export const CORE = { name: "t", levelSeedTry(candles, roundId, config, i) {
    let h = 2166136261 | 0; const s = JSON.stringify(candles) + "|" + roundId + "|" + i;
    for (let j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 16777619); }
    return (h & 7) === 0 ? { seed: h || 1, k: i } : { seed: h || 1, k: i, none: true }; } };\n`);
  const tries = [];
  for (let i = 0; i < 20; i++) {
    const box = loadCore(src, { v40: true });
    try { tries.push(box.call('levelSeedTry', { candles: [[1, 2, 3, 4, 5]], roundId: 'ab'.repeat(32), config: {}, i })); } finally { try { box.end(); } catch { /* gone */ } }
  }
  const box = loadCore(src, { v40: true });
  let seed; try { seed = await deriveLevelSeed(box, { candles: [[1, 2, 3, 4, 5]], roundId: 'ab'.repeat(32), config: {} }); } finally { try { box.end(); } catch { /* gone */ } }
  console.log(`  FACTS 5363 node ${process.version}:`, JSON.stringify(tries.map((x) => x.seed)), JSON.stringify(seed));
  assert.deepEqual(tries.map((x) => x.k), Array.from({ length: 20 }, (_, i) => i));
  const first = tries.find((x) => !x.none) || tries[0];
  assert.deepEqual(seed, first, 'the first try that is not none');
  assert.deepEqual(tries.map((x) => x.seed), PINNED);
});
// FNV-1a of each try's inputs, worked out outside the sandbox (Node 22, 24) - the sandbox answers the same
const PINNED = [1351612604, 1368390223, 1385167842, 1401945461, 1284502128, 1301279747, 1318057366, 1334834985, 1485833556, 1502611175,
  -458795539, -475573158, -492350777, -509128396, -525906015, -542683634, -559461253, -576238872, -593016491, -609794110];
