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
import { askedAgain } from './asked-again.js';

// WHAT COSTS IS COUNTED, NOT TIMED: Atomics.wait is how this thread waits for a core it asks itself (core-sandbox.js blocking()); an
// ask made off the thread waits with Atomics.waitAsync and is not counted.
const realWait = Atomics.wait;
let waits = 0;
Atomics.wait = (...args) => { waits++; return realWait(...args); };

// POST /round with the sandbox dropped, as the idle sweep drops it, between the ask made off the thread and round.open
async function postRound(d, core, contract) {
  const open = d.round.open.bind(d.round);
  let opens = 0;
  d.round.open = (c) => { const w = waits; endIdleCores(0); waits = w; opens++; return open(c); };
  sandboxFor(core);   // as a running seat has it before POST /round arrives
  waits = 0;
  const res = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(contract) });
  const body = await res.text();
  return { status: res.status, body, opens, waits, reloaded: endIdleCores(0) };
}

const DIR = mkdtempSync(join(tmpdir(), 'round-open-3766-'));
const b32 = (n) => new Uint8Array(32).fill(n);
const CFG_HASH = '22'.repeat(32);

// runTicksFits says 500 fits and 700 does not, and throws from 2000 to 3499
const CORE_SRC = `export const CORE = {
  name: 'second-ask',
  RUN_TICKS: 600,
  INPUT_WORDS: 5,
  runTicks() { return 600; },
  runTicksFits(t) {
    if (t >= 2000 && t < 3500) throw new Error('boom');
    if (t === 500) return true;
    return t >= 1 && t <= 600;
  },
  start: () => ({ t: 0 }),
  eventsOf: () => ({ count: {}, before() {} }),
  step(st) { st.t++; },
  stateHash: (st) => 'h' + st.t,
  result: (st) => ({ outcome: 'DELIVERED', score: st.t, heat: 0 }),
};`;

let seq = 0;
function makeHostedGame(src) {
  const file = join(DIR, `core-${++seq}.mjs`);
  writeFileSync(file, src);
  const hash = createHash('sha256').update(src).digest('hex');
  const core = {
    name: `core-${seq}`,
    hash,
    url: pathToFileURL(file).href,
    configs: new Map([[CFG_HASH, {}]]),
  };
  const game = testGame({ name: `game-${seq}`, cores: new Map([[hash, core]]), runTicksMax: 10800 });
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

test('#3766: POST /round reuses runLengthFitsAsync passing result and never re-asks the core synchronously in round.open', async () => {
  const t = await askedAgain(() => trialRun(CORE_SRC, { resultType: 1, runTicksMax: 10800 }, {}));
  assert.equal(t.ok, true, `trial should pass: ${t.why}`);

  const { game, core, hash } = makeHostedGame(CORE_SRC);
  const d = await serve(openStore(':memory:'), {
    plugins: [game],
    port: 0,
    funded: () => true,
  });
  try {
    const c = freeContract(game, hash, 500);
    const r = await postRound(d, core, c);
    assert.equal(r.status, 201, `expected 201, got ${r.status}: ${r.body}`);
    assert.ok(d.round.get(roundId(c)), 'round should be stored');
    assert.equal(r.opens, 1);
    assert.equal(r.waits, 0, 'the seat thread waited for the core during POST /round');
    assert.equal(r.reloaded, 0, 'round.open must not reload/re-ask the sandbox synchronously after runLengthFitsAsync');
  } finally {
    await d.close();
  }
});

test('#3766: runLengthFitsAsync caches passing answer so direct round.open right after never re-asks the core', async () => {
  const { game, core, hash } = makeHostedGame(CORE_SRC);
  sandboxFor(core);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });

  waits = 0;
  assert.deepEqual(await plugins.runLengthFitsAsync(core, {}, 500), { ok: true });
  assert.equal(waits, 0, 'runLengthFitsAsync made the seat thread wait for the core');

  // Evict sandbox before round.open (simulating idle sweep or core-sandbox memo wipe)
  endIdleCores(0);

  const c = freeContract(game, hash, 500);
  waits = 0;
  const id = round.open(c);
  assert.ok(id, 'round.open should return round id');
  assert.equal(waits, 0, 'round.open made the seat thread wait re-asking the core');
  assert.equal(endIdleCores(0), 0, 'round.open should not touch the core sandbox when answer is cached');
});

test('#3766: POST /round with rejected length does not re-ask synchronously in round.open', async () => {
  const { game, core, hash } = makeHostedGame(CORE_SRC);
  const d = await serve(openStore(':memory:'), {
    plugins: [game],
    port: 0,
    funded: () => true,
  });
  try {
    const r = await postRound(d, core, freeContract(game, hash, 700));
    assert.ok(r.status >= 400 && r.status < 500, `expected 4xx refusal, got ${r.status}: ${r.body}`);
    assert.match(r.body, /runs 1 to 600/);
    assert.equal(r.opens, 1);
    assert.equal(r.waits, 0, 'the seat thread waited for the core during the refused POST /round');
    assert.equal(r.reloaded, 0, 'round.open must not reload/re-ask the core synchronously after runLengthFitsAsync refusal');
  } finally {
    await d.close();
  }
});

test('#3766: direct round.open callers without prior runLengthFitsAsync still validate and reject bad lengths', () => {
  const { game, core, hash } = makeHostedGame(CORE_SRC);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });
  waits = 0;
  const okId = round.open(freeContract(game, hash, 600));
  assert.ok(okId);
  assert.ok(waits > 0, 'an ask made on this thread is counted');
  assert.throws(() => round.open(freeContract(game, hash, 700)), /runs 1 to 600/);

  // A mismatched noteRunLength verdict (wrong blockTicks) must NOT bypass validation
  const bad = freeContract(game, hash, 700);
  plugins.noteRunLength(bad, core, {}, 600, { ok: true });
  assert.throws(() => round.open(bad), /runs 1 to 600/);
});

test('#3766: failing run lengths do not evict a cached passing length from FITS_ANSWERED', async () => {
  const { game, core, hash } = makeHostedGame(CORE_SRC);
  sandboxFor(core);
  const round = new Round(openStore(':memory:'), () => testNow(), { plugins: [game] });

  assert.deepEqual(await plugins.runLengthFitsAsync(core, {}, 500), { ok: true });

  // Fill FITS_FAILED past MEMO_CAP (1024) with fast-throwing lengths (low concurrency for laptop thermals)
  for (let base = 2000; base < 3060; base += 4) {
    await Promise.all(Array.from({ length: 4 }, (_, i) => plugins.runLengthFitsAsync(core, {}, base + i)));
  }

  endIdleCores(0);
  waits = 0;
  const id = round.open(freeContract(game, hash, 500));
  assert.ok(id);
  assert.equal(waits, 0, 'round.open made the seat thread wait after FITS_FAILED churn');
  assert.equal(endIdleCores(0), 0, 'passing answer should survive FITS_FAILED churn without reloading sandbox');
});
