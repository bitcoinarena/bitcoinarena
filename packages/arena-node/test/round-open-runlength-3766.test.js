// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3766 (follow-up of #3754): round.open must reuse the run-length answer runLengthFitsAsync already obtained
// instead of re-asking the hosted core synchronously on the seat's own thread.
//
// Before this fix:
// 1. runLengthFitsAsync called s.callAsync('runTicksFits', ...), discarded the answer, and fell through to synchronous
//    runLengthFits(...).
// 2. server.js POST /round discarded the return value of runLengthFitsAsync and called round.open(contract), which
//    called synchronous runLengthFits(...) again.
// 3. plugins.js only memoized failed asks (FITS_FAILED / RUN_TICKS_FAILED), never passing/answered asks, relying solely
//    on core-sandbox's per-sandbox PURE memo (wiped on endIdleCores or PURE_MAX clear).
//
// When a hosted core's runTicksFits passes off-thread (or answers false + slow runTicks) and the sandbox memo is gone
// (e.g. endIdleCores sweep or PURE_MAX wipe), round.open synchronously re-asked the core on the seat's thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { serve } from '../src/server.js';
import { endIdleCores, sandboxFor } from '../src/core-sandbox.js';
import { trialRun } from '../src/plugin-trial.js';
import * as plugins from '../src/plugins.js';
import { testGame } from './plugins/sign.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { testNow } from './test-clock.js';

const DIR = mkdtempSync(join(tmpdir(), 'round-open-3766-'));
const b32 = (n) => new Uint8Array(32).fill(n);
const CFG_HASH = '22'.repeat(32);

// Passes trialRun (which asks 1, RUN_TICKS=600, runTicksMax=10800):
// - runTicksFits(500) burns ~750 ms (inside ASK_MS=2000 ms) and returns true
// - runTicksFits(700) returns false quickly, while runTicks(config) burns ~750 ms for config { slowRunTicks: true }
const SLOW_CORE_SRC = `function burn() { let s = 1; for (let i = 0; i < 1.8e8; i++) s = Math.imul(s ^ i, 0x9e3779b1) | 0; return s; }
export const CORE = {
  name: 'slow-second-ask',
  RUN_TICKS: 600,
  INPUT_WORDS: 5,
  runTicks(cfg) { if (cfg && cfg.slowRunTicks) burn(); return 600; },
  runTicksFits(t) {
    if (t >= 2000 && t < 3500) throw new Error('boom');
    if (t === 500) { burn(); return true; }
    if (t === 700) return false;
    return t >= 1 && t <= 600;
  },
  start: () => ({ t: 0 }),
  eventsOf: () => ({ count: {}, before() {} }),
  step(st) { st.t++; },
  stateHash: (st) => 'h' + st.t,
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
};`;

let seq = 0;
function makeHostedGame(src, config = {}) {
  const file = join(DIR, `core-${++seq}.mjs`);
  writeFileSync(file, src);
  const hash = createHash('sha256').update(src).digest('hex');
  const core = {
    name: `slow-core-${seq}`,
    hash,
    url: pathToFileURL(file).href,
    configs: new Map([[CFG_HASH, config]]),
  };
  const game = testGame({ name: `slow-game-${seq}`, cores: new Map([[hash, core]]), runTicksMax: 10800 });
  return { game, core, hash };
}

function freeContract(game, coreHash, blockTicks, nowMs = testNow()) {
  const ct = BigInt(nowMs);
  return {
    networkId: NETWORK_ID_REGTEST,
    configHash: fromHex(CFG_HASH),
    censusConfirmations: 6,
    gameVerifySlots: 2,
    settlementSlots: 2,
    gameId: game.gameId,
    simCoreHash: fromHex(coreHash),
    committeeTimeMs: ct,
    randomnessRule: 'bitcoin-block-hash',
    startTimeMs: ct + MIN_ENTRY_WINDOW_MS,
    entryCloseMs: ct + MIN_ENTRY_WINDOW_MS + 200000n,
    objectionWindowMs: 600000n,
    custody: 'FEDERATION',
    slashMinimumServed: 20,
    slashRemainder: 'SPLIT',
    federationId: new Uint8Array(32),
    stakeExpiryBlocks: 0,
    publicationRelays: [],
    donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000,
    censusRoot: b32(2),
    stakeMsat: 0n,
    bondMinSats: 0n,
    blockTicks,
    exposureReference: 1000,
    corridorHalfWidth: 40,
    spawnFreeRadius: 20,
    timeFloor: 30,
    timeCeil: 150,
    minScore: 1,
    rankNumerator: 3,
    rankDenominator: 4,
    nodes: [b32(8), b32(9)],
  };
}

/** Longest event-loop gap while `run()` executes (5 ms sampler). */
async function heldWhile(run) {
  let last = performance.now();
  let worst = 0;
  const tick = setInterval(() => {
    const t = performance.now();
    worst = Math.max(worst, t - last);
    last = t;
  }, 5);
  let value;
  let error = null;
  try { value = await run(); } catch (e) { error = e; }
  await new Promise((r) => setTimeout(r, 20));
  clearInterval(tick);
  worst = Math.max(worst, performance.now() - last);
  return { worst, value, error };
}

test('#3766: POST /round reuses runLengthFitsAsync passing result and never re-asks the core synchronously in round.open', async () => {
  const t = trialRun(SLOW_CORE_SRC, { resultType: 1, runTicksMax: 10800 }, {});
  assert.equal(t.ok, true, `trial should pass: ${t.why}`);

  const { game, core, hash } = makeHostedGame(SLOW_CORE_SRC);
  // Pre-warm sandbox as a running seat has it before POST /round arrives
  sandboxFor(core);
  const d = await serve(openStore(':memory:'), {
    plugins: [game],
    port: 0,
    funded: () => true,
  });
  try {
    const c = freeContract(game, hash, 500);
    // Simulate idle sweep evicting the sandbox while runLengthFitsAsync is awaiting the worker
    const sweep = setTimeout(() => endIdleCores(0), 100);
    const r = await heldWhile(async () => {
      const res = await fetch(`http://127.0.0.1:${d.port}/round`, {
        method: 'POST',
        body: encodeRoundContract(c),
      });
      return { status: res.status, body: await res.text() };
    });
    clearTimeout(sweep);
    // If round.open re-asked the core synchronously after endIdleCores(0), it spawned a new sandbox and stalled ~750+ ms
    const reloaded = endIdleCores(0);
    console.log(`#3766 POST /round (pass): status=${r.value && r.value.status} worst=${r.worst.toFixed(0)} ms reloaded=${reloaded}`);
    assert.equal(r.error, null, r.error && r.error.message);
    assert.equal(r.value.status, 201, `expected 201, got ${r.value.status}: ${r.value.body}`);
    assert.ok(d.round.get(roundId(c)), 'round should be stored');
    assert.ok(r.worst < 350, `seat thread was held ${r.worst.toFixed(0)} ms during POST /round`);
    assert.equal(reloaded, 0, 'round.open must not reload/re-ask the sandbox synchronously after runLengthFitsAsync');
  } finally {
    await d.close();
  }
});

test('#3766: runLengthFitsAsync caches passing answer so direct round.open right after never re-asks the core', async () => {
  const { game, core, hash } = makeHostedGame(SLOW_CORE_SRC);
  sandboxFor(core);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });

  const asyncRes = await heldWhile(() => plugins.runLengthFitsAsync(core, {}, 500));
  assert.equal(asyncRes.error, null);
  assert.deepEqual(asyncRes.value, { ok: true });
  assert.ok(asyncRes.worst < 350, `runLengthFitsAsync held seat thread ${asyncRes.worst.toFixed(0)} ms`);

  // Evict sandbox before round.open (simulating idle sweep or core-sandbox memo wipe)
  endIdleCores(0);

  const c = freeContract(game, hash, 500);
  const t0 = performance.now();
  const id = round.open(c);
  const openMs = performance.now() - t0;
  const reloaded = endIdleCores(0);
  assert.ok(id, 'round.open should return round id');
  assert.equal(reloaded, 0, 'round.open should not touch the core sandbox when answer is cached');
  assert.ok(openMs < 150, `round.open held seat thread ${openMs.toFixed(0)} ms re-asking the core`);
});

test('#3766: POST /round with rejected length and slow runTicks does not re-ask synchronously in round.open', async () => {
  const { game, core, hash } = makeHostedGame(SLOW_CORE_SRC, { slowRunTicks: true });
  sandboxFor(core);
  const d = await serve(openStore(':memory:'), {
    plugins: [game],
    port: 0,
    funded: () => true,
  });
  try {
    const c = freeContract(game, hash, 700);
    const sweep = setTimeout(() => endIdleCores(0), 250);
    const r = await heldWhile(async () => {
      const res = await fetch(`http://127.0.0.1:${d.port}/round`, {
        method: 'POST',
        body: encodeRoundContract(c),
      });
      return { status: res.status, body: await res.text() };
    });
    clearTimeout(sweep);
    const reloaded = endIdleCores(0);
    assert.equal(r.error, null, r.error && r.error.message);
    assert.ok(r.value.status >= 400 && r.value.status < 500, `expected 4xx refusal, got ${r.value.status}: ${r.value.body}`);
    assert.match(r.value.body, /runs 1 to 600/);
    assert.equal(reloaded, 0, 'round.open must not reload/re-ask the core synchronously after runLengthFitsAsync refusal');
    assert.ok(r.worst < 350, `seat thread was held ${r.worst.toFixed(0)} ms during refused POST /round`);
  } finally {
    await d.close();
  }
});

test('#3766: direct round.open callers without prior runLengthFitsAsync still validate and reject bad lengths', () => {
  const { game, core, hash } = makeHostedGame(SLOW_CORE_SRC);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });
  const okId = round.open(freeContract(game, hash, 600));
  assert.ok(okId);
  assert.throws(() => round.open(freeContract(game, hash, 700)), /runs 1 to 600/);

  // A mismatched noteRunLength verdict (wrong blockTicks) must NOT bypass validation
  const bad = freeContract(game, hash, 700);
  plugins.noteRunLength(bad, core, {}, 600, { ok: true });
  assert.throws(() => round.open(bad), /runs 1 to 600/);
});

test('#3766: failing run lengths do not evict a cached passing length from FITS_ANSWERED', async () => {
  const { game, core, hash } = makeHostedGame(SLOW_CORE_SRC);
  sandboxFor(core);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });

  const first = await heldWhile(() => plugins.runLengthFitsAsync(core, {}, 500));
  assert.deepEqual(first.value, { ok: true });
  assert.ok(first.worst < 350);

  // Fill FITS_FAILED past MEMO_CAP (1024) with fast-throwing lengths (low concurrency for laptop thermals)
  for (let base = 2000; base < 3060; base += 4) {
    await Promise.all(Array.from({ length: 4 }, (_, i) => plugins.runLengthFitsAsync(core, {}, base + i)));
  }

  endIdleCores(0);
  const t0 = performance.now();
  const id = round.open(freeContract(game, hash, 500));
  const ms = performance.now() - t0;
  const reloaded = endIdleCores(0);
  assert.ok(id);
  assert.equal(reloaded, 0, 'passing answer should survive FITS_FAILED churn without reloading sandbox');
  assert.ok(ms < 150, `round.open took ${ms.toFixed(0)} ms after FITS_FAILED churn`);
});
