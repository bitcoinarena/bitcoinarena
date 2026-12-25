// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5381: Orange Pill Run's day round 67066f0d of 2026-12-18 never got a level on any seat. The seat asks the round's core for the
// level seed in its sandbox (server.js dayLevelFor: the held certificate's candles in dollars, the round id in hex, the round's config) and
// the version-40 count held that ask to ONE TICK's bound (CORE_CALL_ALLOCS, 1 M): "the core allocated more than 1000000 objects ... in one
// tick". The seed's search builds the day's level and plays it with the core's scripted bots - for 67066f0d all three fail the first level,
// so it plays k = 0 and k = 1. A seed is a run's start (ruling #4483 Q1): it now gets the start's own bound, CORE_START_ALLOCS.
// The real inputs: the attested 12-18 level as the seats serve it, both round ids of that day, the Orange Pill Run core version 3 names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sandboxFor } from '../src/core-sandbox.js';
import { CORE_CALL_ALLOCS, CORE_START_ALLOCS } from '../src/core-depth.js';
import { coreCandles } from '../../arena-protocol/src/day-level.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { oprCores, OPR_CORE_HASH } from '../../orange-pill-run/plugin/opr.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';

const DAY = JSON.parse(readFileSync(new URL('./fixtures/opr-day-level-20261218.json', import.meta.url), 'utf8'));
const R712 = '712366b07ffb6de19807b2a8616c7c167e9133f9a4156c92aa4bdaa0d19bf6fd';
const R670 = '67066f0d33d89c5db33597ac987afa4f8165bb5491a1a404670070c6bd77ad96';
const candles = coreCandles(DAY.candles);   // what dayLevelFor hands the core: the held cents in dollars
// the core as a seat hosts version 3's rounds: its tree, by the hash the manifest names, under the version-40 count
const core = { ...oprCores().get(OPR_CORE_HASH), v40: true };
// version 3's signed manifest, as its plugin module holds it (read as text: that module resolves arena-sdk as a package)
const MANIFEST_V3 = decodeManifest(fromHex(/MANIFEST_V3_HEX = '([0-9a-f]+)'/.exec(readFileSync(new URL('../../orange-pill-run/plugin/orange-pill-run-v3.js', import.meta.url), 'utf8'))[1]));

test('#5381 the inputs are the live ones: the core version 3 names, the 12-18 level the seats signed', () => {
  assert.ok(MANIFEST_V3.cores.some((c) => toHex(c.hash) === OPR_CORE_HASH), 'version 3 (game be542560) names this core tree');
  // the seats' level hash of 712366b0 is H(candles hash || its seed): the fixture's candles hash and seed are the seats'
  const both = new Uint8Array(36); both.set(fromHex(DAY.candlesHash), 0); new DataView(both.buffer).setInt32(32, DAY.rounds[R712].seed);
  assert.equal(createHash('sha256').update(both).digest('hex'), DAY.rounds[R712].levelHash);
  assert.equal(CORE_START_ALLOCS, 4 * CORE_CALL_ALLOCS);
});

test('#5381 outside the sandbox: 712366b0 takes k = 0 (the seats\' seed), 67066f0d needs k = 1', () => {
  assert.deepEqual(CORE.levelSeed(candles, R712, {}), { seed: DAY.rounds[R712].seed, k: 0 });
  assert.deepEqual(CORE.levelSeed(candles, R670, {}), { seed: -694781295, k: 1 });
});

test('#5381 in the seat\'s sandbox under the version-40 count: both rounds get the seed a plain run of the core gives', { timeout: 120000 }, () => {
  const box = sandboxFor(core);
  const ask = (rid) => { const t0 = Date.now(); try { return { got: box.call('levelSeed', { candles, roundId: rid, config: {} }), ms: Date.now() - t0 }; } catch (e) { return { why: e.message, ms: Date.now() - t0 }; } };
  const a = ask(R712), b = ask(R670);
  console.log('  FACTS:', JSON.stringify({ [R712.slice(0, 8)]: a, [R670.slice(0, 8)]: b }));
  // unchanged: the round that had its level keeps the very same seed (and so the same level hash on every seat)
  assert.deepEqual(a.got, { seed: DAY.rounds[R712].seed, k: 0 }, a.why);
  // the round that had none: under one tick's bound "the core allocated more than 1000000 ... in one tick"; under the start's, its seed
  assert.deepEqual(b.got, CORE.levelSeed(candles, R670, {}), b.why);
  assert.deepEqual(b.got, { seed: -694781295, k: 1 });
});
