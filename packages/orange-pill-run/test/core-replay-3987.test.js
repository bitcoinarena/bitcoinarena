// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3987 (step 2 of #3926, spec §25A.8): the simulation as the game's core, replayed in the nodes' sandbox, with the bot score a rule
// of the core. Every recorded run (the stage's real players of test-4 and test-5, the audit's searched run, the scripted player on every
// version) is replayed through arena-node's replay() in the real sandbox and must give, byte for byte, what the old service scored and the
// bot likelihood it read from the run itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as sim from '../src/sim/index.js';
import { CORE } from '../src/sim/core.js';
import { runSignals } from '../server/opr-service.mjs';
import { runFeatures, scoreRun } from '../server/opr-botscore.mjs';
import { replay } from '../../arena-node/src/replay.js';
import { coreTreeHashHex } from '../../arena-node/src/core-hash.js';
import { sandboxFor, CALL_MS } from '../../arena-node/src/core-sandbox.js';

const fx = (n) => JSON.parse(readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8'));
const ROOT = new URL('../src/sim/', import.meta.url);
const coreFor = (version) => ({ name: 'orange-pill-run', hash: coreTreeHashHex(fileURLToPath(ROOT)), url: new URL('core.js', ROOT).href, root: ROOT.href,
  config: { version }, runTicks: CORE.RUN_TICKS });

// the recorded runs: { name, version, candles, seed, log }
function recorded() {
  const out = [], live = fx('opr-live-runs-3332.json');
  for (const [round, r] of Object.entries(live.rounds)) for (const [i, run] of r.runs.entries()) out.push({ name: `${round} ${run.player} #${i}`, version: r.version, candles: r.candles, seed: r.seed, log: run.log });
  const s = live.searched, sr = live.rounds[s.round];
  out.push({ name: 'searched run of ' + s.round, version: sr.version, candles: sr.candles, seed: sr.seed, log: s.log });
  const day = fx('prototype-day.json');
  for (const v of ['', '-opr-2', '-opr-3', '-opr-4', '-opr-5', '-opr-6']) { const b = fx(`log-prototype-bot${v}.json`); out.push({ name: 'scripted player ' + b.log.v, version: b.log.v, candles: day.candles, seed: b.seed, log: b.log }); }
  // a script that presses every 4th step (a grid)
  const grid = { v: 'opr-6', presses: [] }; for (let d = 40; d < 3000; d += 24) grid.presses.push([d, d + 8]);
  out.push({ name: 'grid script opr-6', version: 'opr-6', candles: day.candles, seed: 1795216500, log: grid });
  return out;
}

// the old service's scoring of one submitted log (opr-service.mjs submit): the score of runLog, the flags of the played presses, the features
function serverScore(r) {
  const L = sim.buildLevel(r.candles, r.seed, r.version), res = sim.runLog(L, r.log, { maxSteps: sim.MAX_STEPS });
  const played = r.log.presses.filter(([d]) => d < res.steps).map(([d, u]) => [d, Math.min(u, res.steps)]);
  const flags = runSignals({ ...r.log, presses: played }, null), feat = runFeatures(sim, L, r.log);
  const bot = scoreRun({ feat, flags });
  return { res, bot: { score: bot.score, reasons: bot.reasons } };
}

// the run as a transcript: one tick per game step, the jump in the first word
function transcriptOf(log, steps, joinTick = 0, extra = 0) {
  const ticks = [];
  for (let s = 0; s < steps + extra; s++) ticks.push({ tick: joinTick + s, words: [log.presses.some(([d, u]) => d <= s && s < u) ? 1 : 0, 0, 0, 0, 0] });
  return { ticks, liquidations: [] };
}

// TODAY'S SERVER, RECORDED: fixtures/opr-scores-3987.json is the old service's scoring of these runs, made with worktree-health-199 before this
// card (opr-service.mjs runSignals of the played presses, opr-botscore.mjs runFeatures and scoreRun, Math.sqrt) - so the core is held to the
// service as it was, not to the code it now shares
const OLD = new Map(fx('opr-scores-3987.json').runs.map((r) => [r.name, r]));

test('#3987 every recorded run replays in the sandbox to the old service score and bot score, byte for byte', () => {
  const runs = recorded();
  assert.ok(runs.length >= 30, `${runs.length} recorded runs`);
  assert.equal(OLD.size, runs.length);
  let botSeen = 0;
  for (const r of runs) {
    const old = OLD.get(r.name), now = serverScore(r);
    assert.ok(old, r.name);
    const got = replay(transcriptOf(r.log, old.steps), { joinTick: 0 }, { core: coreFor(r.version), seedWord: 1, level: { candles: r.candles, seed: r.seed } });
    assert.equal(got.ok, true, `${r.name}: ${got.why}`);
    assert.equal(JSON.stringify([got.score, got.outcome, got.bot]), JSON.stringify([old.total, old.finished ? 'DELIVERED' : 'FAILED', old.bot]), r.name);
    assert.equal(JSON.stringify([now.res.total, now.bot]), JSON.stringify([old.total, old.bot]), r.name + ' (the service as it is now)');
    assert.equal(got.ticks, old.steps, r.name);
    if (old.bot.score > 0) botSeen++;
  }
  assert.ok(botSeen >= 2, 'recorded runs with a bot score above 0');
});

test('#3987 the scripted player is named by the core as the old service named it; a grid-pressing script is inhumanly precise', () => {
  const r = recorded().find((x) => x.name === 'scripted player opr-6');
  const want = serverScore(r), level = { candles: r.candles, seed: r.seed };
  const got = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core: coreFor(r.version), seedWord: 1, level });
  assert.ok(got.bot.score > 0 && got.bot.score === want.bot.score, `bot score ${got.bot.score}`);
  assert.ok(got.bot.reasons.some((x) => /held exactly as long/.test(x.why)), JSON.stringify(got.bot.reasons));
  // a script that presses every 4th step: 75 points and more, from the replay alone
  const g = recorded().find((x) => x.name === 'grid script opr-6'), old = OLD.get(g.name);
  const gg = replay(transcriptOf(g.log, old.steps), { joinTick: 0 }, { core: coreFor(g.version), seedWord: 1, level: { candles: g.candles, seed: g.seed } });
  assert.equal(JSON.stringify(gg.bot), JSON.stringify(old.bot));
  assert.ok(gg.bot.score >= 75 && gg.bot.reasons.some((x) => /inhumanly precise/.test(x.why)), JSON.stringify(gg.bot));
});

test('#3987 the same transcript gives the same state hash every time; a late join and ticks after the end change nothing', () => {
  const r = recorded()[0], want = serverScore(r), core = coreFor(r.version), level = { candles: r.candles, seed: r.seed };
  const a = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 1, level });
  const b = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 7, level });
  const late = replay(transcriptOf(r.log, want.res.steps, 4321, 200), { joinTick: 4321 }, { core: { ...core, runTicks: 4321 + CORE.RUN_TICKS }, seedWord: 1, level });
  assert.equal(a.ok && b.ok && late.ok, true, late.why);
  assert.match(a.stateHash, /^[0-9a-f]{64}$/);
  assert.equal(b.stateHash, a.stateHash, 'the level is the round\'s, not the seed word\'s');
  assert.equal(JSON.stringify([late.score, late.outcome, late.bot, late.stateHash]), JSON.stringify([a.score, a.outcome, a.bot, a.stateHash]));
  // marks: a player's checkpoints taken from the same core agree; a wrong one is named
  const half = Math.floor(want.res.steps / 2), mid = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 1, level, hashTicks: [half] });
  const h = mid.hashes[0].stateHash;
  const ok = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 1, level, marks: [{ tick: half, stateHash: h }] });
  assert.equal(ok.agrees, true);
  const bad = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 1, level, marks: [{ tick: half, stateHash: '00'.repeat(32) }] });
  assert.equal(bad.divergedAt, half);
});

test('#3987 a tick with words the game does not have forfeits the run; no level is no replay', () => {
  const r = recorded()[0], want = serverScore(r), core = coreFor(r.version), level = { candles: r.candles, seed: r.seed };
  for (const w of [[2, 0, 0, 0, 0], [1, 1, 0, 0, 0], [0, 0, 0, 0, 9]]) {
    const t = transcriptOf(r.log, want.res.steps); t.ticks[50].words = w;
    const got = replay(t, { joinTick: 0 }, { core, seedWord: 1, level });
    assert.equal(JSON.stringify([got.outcome, got.score, got.bot]), JSON.stringify(['FORFEIT', 0, null]), JSON.stringify(w));
  }
  const none = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core, seedWord: 1 });
  assert.equal(none.ok, false);
  assert.match(none.why, /no level/);
  const v = replay(transcriptOf(r.log, want.res.steps), { joinTick: 0 }, { core: { ...core, config: { version: 'opr-99' } }, seedWord: 1, level });
  assert.equal(v.ok, false);
});

test('#3987 a run cut before the world ended is still running (no outcome); a run cut at its length has one', () => {
  const r = recorded()[0], want = serverScore(r), core = coreFor(r.version), level = { candles: r.candles, seed: r.seed };
  const cut = replay(transcriptOf(r.log, 600), { joinTick: 0 }, { core, seedWord: 1, level });
  assert.equal(cut.ok, true);
  assert.equal(cut.outcome, null);
  const short = replay(transcriptOf(r.log, 600), { joinTick: 0 }, { core: { ...core, runTicks: 600 }, seedWord: 1, level });
  assert.equal(short.outcome, 'FAILED');
  assert.ok(want.res.steps > 600);
});

test('#3987 sandbox limits hold: the core loads as a tree, nothing outside it, and a whole 180 s run replays well inside a call', () => {
  const core = coreFor('opr-6'), s = sandboxFor(core);
  assert.equal(s.meta.core, true);
  assert.equal(s.meta.name, 'orange-pill-run');
  assert.equal(s.meta.RUN_TICKS, 10800);
  // the longest run there is: every tick of 10,800, a press every 97 steps, until the clock runs out
  const day = fx('prototype-day.json'), level = { candles: day.candles, seed: 1795216500 };
  const ticks = []; for (let i = 0; i < 10800; i++) ticks.push({ tick: i, words: [i % 97 < 9 ? 1 : 0, 0, 0, 0, 0] });
  const t0 = Date.now(), got = replay({ ticks, liquidations: [] }, { joinTick: 0 }, { core, seedWord: 1, level });
  const ms = Date.now() - t0;
  assert.equal(got.ok, true, got.why);
  assert.ok(ms < CALL_MS / 10, `${ms} ms for ${got.ticks} ticks`);
  console.log(`#3987 a 10,800-tick replay in the sandbox: ${ms} ms, outcome ${got.outcome}, score ${got.score}, bot ${got.bot && got.bot.score}`);
  // the core is its tree: a core naming the tree under another hash is refused before a line runs
  const wrong = replay({ ticks: ticks.slice(0, 10), liquidations: [] }, { joinTick: 0 }, { core: { ...core, hash: 'ab'.repeat(32) }, seedWord: 1, level });
  assert.equal(wrong.ok, false);
});
