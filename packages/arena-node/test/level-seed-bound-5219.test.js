// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5144, RULED #5219 (comment 15469): a version-40 core's levelSeed call ran under the per-tick bound (1 M allocations, #4481), so
// Orange Pill Run's level seed - a level built and played by the scripted players, 1.25-1.5 M allocations a try - was refused at every seat
// and no day round got a level. The ruling: the call is a run start, repeated - CORE_LEVEL_SEED_ALLOCS (20 x CORE_START_ALLOCS = 80 M) and
// CORE_START_STRING_BYTES for the whole call, the #4483 state walk at its end; a core exporting levelSeedTry gets CORE_START_ALLOCS per try,
// counters reset, up to LEVEL_SEED_TRIES tries. Below 40 nothing changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore, coreFiles } from '../src/core-sandbox.js';
import { deriveLevelSeed } from '../src/level-seed.js';
import * as depth from '../src/core-depth.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { checkLevel } from '../../orange-pill-run/src/level-check.mjs';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

// (read off the namespace, so the file also runs - red - on a tree without the ruling's numbers)
const { CORE_START_ALLOCS, CORE_LEVEL_SEED_ALLOCS, LEVEL_SEED_TRIES, CORE_STATE_BYTES } = depth;
const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));
const one = (src) => ({ files: new Map([['core.mjs', src]]), entry: 'core.mjs' });
// each seat asks on a fresh thread of its own (a levelSeed call has the local guard LEVEL_SEED_GUARD_MS, not ASK_MS: #5363)
const seed = (files, v40, args = { candles: [], roundId: '00', config: {} }) => {
  const box = loadCore(files, { v40 });
  try { return { ok: true, v: box.call('levelSeed', args) }; } catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};
const SEATS = 3;
// RULED #5363: the seat derives the seed off its thread (level-seed.js), a try of a levelSeedTry core a call of its own
const derive = async (files, v40, args = { candles: [], roundId: '00', config: {} }) => {
  const box = loadCore(files, { v40 });
  try { return { ok: true, v: await deriveLevelSeed(box, args) }; } catch (e) { return { ok: false, why: e.message }; } finally { try { box.end(); } catch { /* gone */ } }
};
const atEverySeat = (files, v40, args) => Array.from({ length: SEATS }, () => seed(files, v40, args));
// n x 1 M allocations, cheaply: Array(4 M) is charged 1 M (#4812: 4 elements to one allocation) and holds no elements
const millions = (n) => `for (let i = 0; i < ${n}; i++) Array(4000000);`;
const levelSeedCore = (body) => one(`export const CORE = { name: "t", levelSeed(candles, roundId, config) { ${body} return { seed: 7, k: 0 }; } };\n`);

test('#5219 the bounds are the ruled ones', () => {
  assert.equal(LEVEL_SEED_TRIES, 20);
  assert.equal(CORE_START_ALLOCS, 4000000);
  assert.equal(CORE_LEVEL_SEED_ALLOCS, 80000000);
  assert.equal(CORE_LEVEL_SEED_ALLOCS, LEVEL_SEED_TRIES * CORE_START_ALLOCS);
});

test('#5219 1: Orange Pill Run\'s level seed at version 40 is derived under the call\'s bound, the same seed at every seat', () => {
  const reg = oprRegistration(OPR_TEST_MANIFEST);
  const core = { ...[...reg.cores.values()][0], v40: true };
  const files = coreFiles(core);
  // the day round of day-round-3990, and round ids whose level seed took more than 1 M allocations (measured: refused before the ruling)
  const rids = [toHex(roundId(dayContract())), ...[0, 3, 4].map((i) => i.toString(16).padStart(64, '0'))];
  for (const rid of rids) {
    const runs = atEverySeat(files, true, { candles: day.candles, roundId: rid, config: {} });
    console.log(`  FACTS 5219 OPR ${rid.slice(0, 12)}:`, JSON.stringify(runs.map((r) => (r.ok ? r.v : r.why))));
    for (const r of runs) assert.equal(r.ok, true, r.why);
    assert.equal(new Set(runs.map((r) => JSON.stringify(r.v))).size, 1, 'every seat derives the same seed');
    assert.equal(runs[0].v.seed, checkLevel(day.candles, rid).seed, 'the old service\'s level check');
  }
});

test('#5219 1: the whole call is held to 80 M allocations, alike at every seat; below 40 nothing is counted', () => {
  const under = atEverySeat(levelSeedCore(millions(79)), true);
  for (const r of under) assert.deepEqual(r, { ok: true, v: { seed: 7, k: 0 } }, r.why);
  const over = atEverySeat(levelSeedCore(millions(81)), true);
  console.log('  FACTS 5219 81 M:', JSON.stringify(over.map((r) => (r.ok ? 'ok' : r.why))));
  for (const r of over) { assert.equal(r.ok, false); assert.match(r.why, /allocated more than 80000000 objects, arrays, functions and strings in its level seed/); }
  assert.equal(new Set(over.map((r) => r.why)).size, 1, 'the same refusal at every seat');
  // sticky: catching the RangeError changes nothing
  const caught = seed(levelSeedCore(`try { ${millions(81)} } catch (e) { }`), true);
  assert.equal(caught.ok, false); assert.match(caught.why, /in its level seed/);
  assert.equal(seed(levelSeedCore(millions(81)), false).ok, true, 'below 40 levelSeed is asked as before');
});

test('#5219 1: string growth is held to the start\'s 64 MiB for the whole call', () => {
  // 5 x 16 MiB of growth: each under the per-tick 32 MiB, together past 64 MiB
  const r = seed(levelSeedCore('for (let i = 0; i < 5; i++) { const s = "x".repeat(8 * 1024 * 1024); }'), true);
  assert.equal(r.ok, false); assert.match(r.why, /grew its strings by more than 67108864 bytes in its level seed/);
  assert.equal(seed(levelSeedCore('for (let i = 0; i < 3; i++) { const s = "x".repeat(8 * 1024 * 1024); }'), true).ok, true);
});

test('#5219 2: a levelSeed that keeps 9 MiB of state fails the walk at the end of the call, at every seat', () => {
  const src = (mib) => one(`const kept = [];\nexport const CORE = { name: "t", levelSeed() { kept.push("x".repeat(${mib} * 512 * 1024)); return { seed: 7, k: 0 }; } };\n`);
  const runs = atEverySeat(src(9), true);
  console.log('  FACTS 5219 9 MiB kept:', JSON.stringify(runs.map((r) => (r.ok ? r.v : r.why))));
  for (const r of runs) { assert.equal(r.ok, false); assert.match(r.why, new RegExp(`keeps more than ${CORE_STATE_BYTES} bytes of state`)); }
  assert.equal(seed(src(7), true).ok, true, '7 MiB kept is under the bound');
  assert.equal(seed(src(9), false).ok, true, 'below 40 nothing is walked');
});

test('#5219 4, #5363 2: a core exporting levelSeedTry(candles, roundId, config, i) gets 4 M per try, each try a call of its own, up to 20 tries', async () => {
  // each try 3.9 M (19 tries: 74 M in all, far past one start's 4 M): the counters start again at every try; try 18 answers
  const tryCore = (body) => one(`export const CORE = { name: "t", levelSeed() { throw new Error("levelSeed is not asked when levelSeedTry is there"); },
    levelSeedTry(candles, roundId, config, i) { ${body} } };\n`);
  const reset = await Promise.all(Array.from({ length: SEATS }, () => derive(tryCore(`for (let j = 0; j < 39; j++) Array(400000); return i === 18 ? { seed: 100 + i, k: i } : { seed: 1, k: i, none: true };`), true)));
  for (const r of reset) assert.deepEqual(r, { ok: true, v: { seed: 118, k: 18 } }, r.why);
  // one try past 4 M is refused, though the whole call is far under 80 M
  const over = await Promise.all(Array.from({ length: SEATS }, () => derive(tryCore(`${millions(4)} Array(8); return { seed: 5, k: i };`), true)));
  for (const r of over) { assert.equal(r.ok, false); assert.match(r.why, /allocated more than 4000000 objects, arrays, functions and strings in its run's start/); }
  // no try finds a level: try 0's answer; at most 20 tries (i = 0 .. 19); the inputs are levelSeed's plus i
  const none = await derive(tryCore(`if (i > 19) throw new Error("try " + i); return { seed: 1000 + i, k: i, none: true, r: roundId, n: candles.length, c: config.v };`), true, { candles: [[1, 2, 3, 4, 5]], roundId: 'ab', config: { v: 3 } });
  assert.deepEqual(none, { ok: true, v: { seed: 1000, k: 0, none: true, r: 'ab', n: 1, c: 3 } });
  assert.deepEqual(await derive(tryCore('return null;'), true), { ok: true, v: null });
  // below 40 levelSeedTry is not read: levelSeed is asked as before
  const old = await derive(tryCore('return { seed: 1, k: 0 };'), false);
  assert.equal(old.ok, false); assert.match(old.why, /levelSeed is not asked/);
  // the end-of-call walk holds for each try
  const kept = await derive(one(`const kept = [];\nexport const CORE = { name: "t", levelSeedTry(c, r, cfg, i) { kept.push("x".repeat(9 * 512 * 1024)); return { seed: 9, k: i }; } };\n`), true);
  assert.equal(kept.ok, false); assert.match(kept.why, /keeps more than/);
});
