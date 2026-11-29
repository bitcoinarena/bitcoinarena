// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run - THE GAME'S CORE (kanban #3987, step 2 of #3926; spec §25A.8): the simulation the page runs, as the core the nodes
// replay in their sandbox (arena-node/src/core-sandbox.js, driven by core-driver.js). The core is this directory as a tree (every .js
// under src/sim, hashed as a whole by core-hash.js): change one byte of any rule file and it is another core. It imports nothing outside it.
//
// THE INPUTS. One protocol tick is one game step (60 a second). Of a tick's five input words the first is the jump - 1 held, 0 not - and
// the other four are 0. A tick that carries anything else is an input the game does not have: the run is FORFEIT with score 0, so two
// transcripts of one run can never differ in words the game ignores (the copied run of §13D compares inputs).
//
// THE LEVEL. start(seedWord, config, { runTicks, level }): `level` is { candles, seed } - the day's candles (the round's attested value,
// kanban #3988) and the level seed - and config.version the game version the round plays (opr-6 when it names none). The level is built
// by the page's own buildLevel, so every seat and every player plays the same tiles.
//
// THE RUN. It is stepped until the world says it is over (the flag, or 180 s of game time with the death penalties) or runTicks ticks,
// whichever is first; ticks after that change nothing. result(): DELIVERED for a run that reached the flag, FAILED for one that ended
// without it, null while it is still running; the score is the page's own score (sim/score.js), the same total the old service ranked.
//
// THE BOT SCORE IS A RULE OF THE CORE (§25A.8). result().bot is { score 0-100, reasons } from the run's own presses replayed on its level
// (botscore.js: runFeatures, logSignals, scoreRun) - the part of the old service's likelihood that a replay can know. The presses are the
// ones the run played: each that went down before the run's end, released at the end at most (as the old service read them, #3613).
import { GAME_VERSION, VERSIONS, MAX_STEPS } from "./constants.js";
import { buildLevel } from "./level.js";
import { newWorld, stepWorld } from "./world.js";
import { botInput, BOT_CONFIGS } from "./bot.js";
import { resultOf, recordLog, runLog } from "./replay.js";
import { runFeatures, logSignals, scoreRun, HOLD_ABOVE } from "./botscore.js";

const RUN_TICKS = MAX_STEPS;
const LEVEL_TRIES = 20;                          // the level search's bound (ruling 12050 Q2: "20 tries of one scripted run each")                     // 10,800: 180 s at 60 a second, the longest a run can last
const SIM = Object.freeze({ newWorld, stepWorld, botInput, MAX_STEPS });

const versionOf = (config) => {
  const v = config && typeof config === "object" && config.version !== undefined ? config.version : GAME_VERSION;
  if (typeof v !== "string" || !Object.prototype.hasOwnProperty.call(VERSIONS, v)) throw new TypeError("that config names no game version this core plays");
  return v;
};

/* The level a run is played on, from the round's candles and level seed under the config's version. */
function levelOf(level, version) {
  if (!level || typeof level !== "object" || !Array.isArray(level.candles)) throw new TypeError("that run names no level (the day's candles)");
  if (!Number.isSafeInteger(level.seed)) throw new TypeError("that run names no level seed");
  for (const c of level.candles) if (!Array.isArray(c) || c.length !== 5 || !c.every((x) => typeof x === "number" && Number.isFinite(x))) throw new TypeError("a candle is not five numbers [t, o, h, l, c]");
  return buildLevel(level.candles, level.seed, version);
}

export const CORE = Object.freeze({
  name: "orange-pill-run",
  RUN_TICKS,
  runTicksFits: (t) => Number.isInteger(t) && t >= 1 && t <= RUN_TICKS,
  INPUT_WORDS: 5,
  /* THE BOT SCORE'S HOLD LINE (ruling 12050 on kanban #3987): a run scoring above it is ranked on the day's automated board, never forfeited. */
  BOT_HOLD_ABOVE: HOLD_ABOVE,
  /*
   * THE LEVEL SEED (ruling 12050 Q2, kanban #3990): derived, not attested - seedFor(candles, round_id, k) with k the lowest of 0..19 for which
   * one of the core's own scripted players reaches the flag (its log replaying to the same run), k = 0 if none does; seedFor = the first four
   * bytes of SHA-256(JSON(candles) | round_id | k) as a signed 32-bit number, 1 for 0 - the old service's level-check.mjs, here inside the
   * sandbox so every seat and every page builds the same level from the same two inputs. `candles` in dollars, `roundId` its hex.
   */
  levelSeed(candles, roundId, config) {
    const version = versionOf(config);
    const seedOf = (k) => { const h = sha256hex(utf8(JSON.stringify(candles) + "|" + String(roundId) + "|" + k)); const s = parseInt(h.slice(0, 8), 16) | 0; return s || 1; };
    for (let k = 0; k < LEVEL_TRIES; k++) {
      const seed = seedOf(k), L = buildLevel(candles, seed, version);
      for (const c of BOT_CONFIGS) {
        const cfg = { ...c }, { log, W } = recordLog(L, (w) => botInput(w, cfg));
        const rec = resultOf(W), rep = runLog(L, log);
        if (rec.finished && rep.total === rec.total && rep.steps === rec.steps && rep.deaths === rec.deaths && rep.finished === rec.finished) return { seed, k };
      }
    }
    return { seed: seedOf(0), k: 0, none: true };
  },
  start(seedWord, config, { runTicks, level } = {}) {
    const version = versionOf(config), L = levelOf(level, version);
    const length = runTicks === undefined ? RUN_TICKS : Math.min(RUN_TICKS, runTicks);
    if (!Number.isInteger(length) || length < 1) throw new TypeError("that run has no length");
    return { L, W: newWorld(L), length, ticks: 0, presses: [], down: -1, forfeit: false };
  },
  /* This game's transcript carries no events. */
  eventsOf: () => ({ count: { liquidations: 0, loads: 0, samples: 0, tapes: 0 }, before() {} }),
  step(st, words) {
    if (st.forfeit || over(st)) return;
    const w = words || [];
    const jump = w[0];
    if ((jump !== 0 && jump !== 1) || w[1] !== 0 || w[2] !== 0 || w[3] !== 0 || w[4] !== 0) { st.forfeit = true; return; }
    const s = st.W.f;
    if (jump === 1 && st.down < 0) st.down = s;
    else if (jump === 0 && st.down >= 0) { st.presses.push([st.down, s]); st.down = -1; }
    stepWorld(st.W, { jump: jump === 1 });
    st.ticks++;
  },
  stateHash: (st) => sha256hex(utf8(stateText(st))),
  result(st) {
    if (st.forfeit) return { outcome: "FORFEIT", score: 0, heat: 0, bot: null };
    const r = resultOf(st.W), presses = played(st);
    const feat = runFeatures(SIM, st.L, { presses });
    const bot = scoreRun({ feat, flags: logSignals(presses) });
    return { outcome: over(st) ? (r.finished ? "DELIVERED" : "FAILED") : null, score: r.total, heat: 0, bot: { score: bot.score, reasons: bot.reasons } };
  },
});

/* The run is over: the world ended it, or it ran its length. */
function over(st) { return st.W.done || st.W.f >= MAX_STEPS || st.ticks >= st.length; }

/* The presses the run played, the last one released at the run's end when it is still held. */
function played(st) { return st.down >= 0 ? [...st.presses, [st.down, st.W.f]] : st.presses.slice(); }

/*
 * THE STATE A MARK COMMITS TO, as text: everything a later step reads (the runner, the clock, the score so far, what is taken, dead or
 * gone, the bills, the rugs and the tiles), and not the floating texts and particles, which are drawing only. Numbers as JSON writes
 * them - the shortest text that reads back to the same double, the same in every engine - and the tiles as hex.
 */
function stateText(st) {
  const W = st.W, L = W.L;
  let tiles = "";
  for (let i = 0; i < L.t.length; i++) tiles += (L.t[i] < 16 ? "0" : "") + L.t[i].toString(16);
  return JSON.stringify([st.forfeit, st.ticks, st.length, st.down, st.presses.length, W.f, W.done, W.time, W.penalty, W.qHits, W.qN, W.p, W.stats,
    W.bills, [...W.rugs], W.rugGone, L.coins, L.enemies, L.items, L.dayHigh, L.checkpoints, tiles]);
}

/* UTF-8 bytes of a string (the state text is ASCII but for a name the level may carry). */
function utf8(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { const d = s.charCodeAt(i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

// ---- SHA-256 in integer-only JavaScript, the engine's own (arena-protocol/src/sha256.js, as the devnet template carries it) ----
const K = new Int32Array([
  0x428a2f98|0, 0x71374491|0, 0xb5c0fbcf|0, 0xe9b5dba5|0, 0x3956c25b|0, 0x59f111f1|0, 0x923f82a4|0, 0xab1c5ed5|0,
  0xd807aa98|0, 0x12835b01|0, 0x243185be|0, 0x550c7dc3|0, 0x72be5d74|0, 0x80deb1fe|0, 0x9bdc06a7|0, 0xc19bf174|0,
  0xe49b69c1|0, 0xefbe4786|0, 0x0fc19dc6|0, 0x240ca1cc|0, 0x2de92c6f|0, 0x4a7484aa|0, 0x5cb0a9dc|0, 0x76f988da|0,
  0x983e5152|0, 0xa831c66d|0, 0xb00327c8|0, 0xbf597fc7|0, 0xc6e00bf3|0, 0xd5a79147|0, 0x06ca6351|0, 0x14292967|0,
  0x27b70a85|0, 0x2e1b2138|0, 0x4d2c6dfc|0, 0x53380d13|0, 0x650a7354|0, 0x766a0abb|0, 0x81c2c92e|0, 0x92722c85|0,
  0xa2bfe8a1|0, 0xa81a664b|0, 0xc24b8b70|0, 0xc76c51a3|0, 0xd192e819|0, 0xd6990624|0, 0xf40e3585|0, 0x106aa070|0,
  0x19a4c116|0, 0x1e376c08|0, 0x2748774c|0, 0x34b0bcb5|0, 0x391c0cb3|0, 0x4ed8aa4a|0, 0x5b9cca4f|0, 0x682e6ff3|0,
  0x748f82ee|0, 0x78a5636f|0, 0x84c87814|0, 0x8cc70208|0, 0x90befffa|0, 0xa4506ceb|0, 0xbef9a3f7|0, 0xc67178f2|0,
]);
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) | 0;
export function sha256hex(bytes) {
  const len = bytes.length;
  const blocks = ((len + 9 + 63) / 64) | 0;
  const padded = new Uint8Array(blocks << 6);
  padded.set(bytes);
  padded[len] = 128;
  const bitLenHi = Math.floor(len / 536870912), bitLenLo = (len << 3) >>> 0, tail = (blocks << 6) - 8;
  for (let i = 0; i < 4; i++) { padded[tail + i] = (bitLenHi >>> (24 - 8 * i)) & 255; padded[tail + 4 + i] = (bitLenLo >>> (24 - 8 * i)) & 255; }
  const h = new Int32Array([0x6a09e667|0, 0xbb67ae85|0, 0x3c6ef372|0, 0xa54ff53a|0, 0x510e527f|0, 0x9b05688c|0, 0x1f83d9ab|0, 0x5be0cd19|0]);
  const w = new Int32Array(64);
  for (let b = 0; b < blocks; b++) {
    const off = b << 6;
    for (let i = 0; i < 16; i++) { const j = off + (i << 2); w[i] = ((padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]) | 0; }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) | 0, s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) | 0;
      w[i] = (((w[i - 16] + s0) | 0) + ((w[i - 7] + s1) | 0)) | 0;
    }
    let [a, bb, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) | 0, ch = ((e & f) ^ (~e & g)) | 0;
      const t1 = ((((hh + S1) | 0) + ((ch + K[i]) | 0)) + w[i]) | 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) | 0, maj = ((a & bb) ^ (a & c) ^ (bb & c)) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + ((S0 + maj) | 0)) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }
  let out = "";
  for (let i = 0; i < 8; i++) out += (h[i] >>> 0).toString(16).padStart(8, "0");
  return out;
}
