// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run, the hosted client's game script (kanban #3991). BUILT BY tools/hosted-games/opr-build.mjs - do not edit; build it again.
// Its modules (sha-256 of each source, first 16 hex):
//   56e817a72189fd94 packages/orange-pill-run/src/sim/constants.js
//   e11d7ab700305626 packages/orange-pill-run/src/sim/trig.js
//   2b709a534e215d46 packages/orange-pill-run/src/sim/world.js
//   d7ff76e9ebdb1713 packages/orange-pill-run/src/sim/level.js
//   54a55424f8a91053 packages/orange-pill-run/src/sim/bot.js
//   e602fbf43938197e packages/orange-pill-run/src/sim/score.js
//   4f008db0138cd55f packages/orange-pill-run/src/sim/replay.js
//   0c9501ca8316e6ea packages/orange-pill-run/src/sim/botscore.js
//   ae3ec2c199aad064 packages/orange-pill-run/src/sim/core.js
//   f76f67b1f725d6f8 packages/orange-pill-run/client/src/labels.js
//   09711c31d19ba48a packages/orange-pill-run/client/src/screens.js
//   7dd7643425afbff9 packages/orange-pill-run/client/src/render.js
//   70774724d4562e70 packages/orange-pill-run/client/src/audio.js
//   3d0b43dc702af6fb packages/orange-pill-run/client/src/frameloop.js
//   3803c9df28bef425 packages/orange-pill-run/client/src/rules.js
//   cf5c80411d0b814d packages/arena-protocol/src/threshold.js
//   c44b2ff17d4002d1 packages/arena-protocol/src/utf8.js
//   3ba39b03f462208b packages/arena-protocol/src/encode.js
//   03cf3f8efa98f133 packages/arena-protocol/src/sha256.js
//   3d9727361acb2f35 packages/arena-protocol/src/bytes.js
//   cb39718053970060 packages/arena-protocol/src/hash.js
//   43a6acec9cbbb306 packages/arena-protocol/src/old-series.js
//   6f4c793364d64821 packages/arena-protocol/src/genesis-ids.js
//   f01aadff0e75735c packages/arena-protocol/src/constants.js
//   8f3b7f294b4ad509 packages/arena-protocol/src/receipt.js
//   55c06392e9026ce8 packages/arena-protocol/src/checkpoint.js
//   a8eaddde8fbcfe27 packages/arena-client/src/reread.js
//   0af8a2faa1ba1fd7 packages/arena-protocol/src/network-manifests.js
//   410374e1c1d9ede1 packages/arena-protocol/src/network-manifest.js
//   9157420c51c72baa packages/arena-protocol/src/lock-expiry.js
//   e04022a6149a7989 packages/arena-protocol/src/point.js
//   6bd8bf1129ee7c74 packages/arena-protocol/src/contracts.js
//   85b2337cb70e172e packages/arena-protocol/src/payout.js
//   569208b5a74074fc packages/arena-protocol/src/tick.js
//   d8359b5128f28b1f packages/arena-protocol/src/first-mark.js
//   fe9e208208601567 packages/arena-protocol/src/batch.js
//   9e5aca65c0d4d6c8 packages/orange-pill-run/client/src/hosted-plan.js
//   297256b13ead6e0f packages/orange-pill-run/client/src/hosted-run.js
(() => {
"use strict";
const __m = Object.create(null);
__m["packages/orange-pill-run/src/sim/constants.js"] = (() => {
// Orange Pill Run - simulation constants (kanban #3246). Any change to a rule or to the tuning below changes
// scores, so it must bump GAME_VERSION; a round pins the version it was opened with.
// VERSIONS holds what differs between versions, so a round opened on an older version still builds, replays and
// scores as it did (kanban #3271): run/boost = the runner's top speeds, foe = factor on every enemy and hazard
// speed (patrol, bear, bills, printer rate, hops, clouds), hopP/hopUp = a hopper's cycle and air steps,
// timePerS = score per second under par.
const VERSIONS = {
  "opr-1": { run: 3.2, boost: 4.8, foe: 1, hopP: 80, hopUp: 40, timePerS: 2 },
  // owner 2026-11-22: "Die Zeit muss viel mehr gewichtet sein" and "Und 10% langsamer"
  "opr-2": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20 },
  // kanban #3275, owner 2026-11-22: "Die Checkpoints so gestalten, dass man nicht direkt danach sterben kann".
  // safeCp: each checkpoint stands where a respawn with no input lives SAFE_STEPS steps without the grace (level.js)
  "opr-3": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true },
  // kanban #3387, owner 2026-11-23: "Man muss am Ende immer ein paar Sekunden warten, das ist ungut" - after the last candle opr-3 ran 18 more
  // columns (a 3-step wall and the flag, 2.6 s); runOut = the columns from the chart's end to the flag (no wall), the rest as opr-3
  "opr-4": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2 },
  // kanban #3547, owner 2026-11-23 ~21:30Z: "Mach die nächste Runde 20 % schwerer" - opr-4 with 20 % more enemies and 20 % more
  // gaps (level.js, R.more); the same speeds, score and safe checkpoints
  "opr-5": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2, more: 0.2 },
  // kanban #3718 (feedback #473, owner 2026-11-25 "klingt wie ein echtes Problem"): desktop clicks of 60-120 ms never cleared the first
  // candle (a 3-tile step); minJ = every jump rises at least this many steps (world.js) before a let-go cuts it; the rest as opr-5
  "opr-6": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2, more: 0.2, minJ: 9 },
};
const GAME_VERSION = "opr-6";
// the columns from the end of the chart to the flag: 18 up to opr-3 (with the 3-step wall at 10..12), opr-4 2
const RUN_OUT = 18;
// the rules of a version; throws a TypeError for one this code does not know
function rulesOf(v) {
  const r = Object.prototype.hasOwnProperty.call(VERSIONS, v) ? VERSIONS[v] : null;
  if (!r) throw new TypeError("unknown game version " + JSON.stringify(v));
  return r;
}

const T = 24, ROWS = 14, VH = ROWS * T, STEP = 1 / 60;           // world units; 60 simulation steps per second
const GRAV = 0.5, JUMP_V = -10, CUT_V = -3.4, ACC = 0.45, MAXFALL = 9;
const PW = 16, PH = 22, TIME_LIMIT = 180;
const MAX_STEPS = TIME_LIMIT * 60;                                 // the run is over by then at the latest
const DEATH_PENALTY = 3;                                           // seconds per death
const RESPAWN_GRACE = 70;                                          // steps without damage after a respawn (hurtT)
const SAFE_STEPS = 90;                                             // opr-3: 1.5 s of run after a checkpoint are safe
const C0 = 14;                                                     // first candle column
const TILE = { EMPTY: 0, GROUND: 1, BRICK: 2, ONEWAY: 3, QBLOCK: 4, USED: 5, RUG: 6, CG: 7, CR: 8, FILL: 9, PLAT: 10, SPIKE: 11 };
const SOLID_TILES = new Uint8Array(16);
for (const v of [1, 2, 4, 5, 6, 7, 8, 9, 10]) SOLID_TILES[v] = 1;
const isSolid = (v) => SOLID_TILES[v] === 1;

// colours of the floating texts the simulation emits (drawing only; never read back by the rules)
const COL = { text: "#f6ece4", soft: "#c8bab2", dim: "#8c8086", btc: "#f7931a", gold: "#ffd166", blue: "#58a6ff", green: "#3fb950", red: "#f85149" };

const PW_INFO = {
  pill: { t: 1200, text: "ORANGE PILL · bigger, survives 1 hit", color: "#f7931a", icon: "💊" },
  diamond: { t: 480, text: "DIAMOND HANDS · 8 s invincible", color: "#7ee8ff", icon: "💎" },
  laser: { t: 720, text: "LASER EYES · 12 s, shoots foes", color: "#ff4a3a", icon: "👁" },
  magnet: { t: 720, text: "SATS MAGNET · 12 s, pulls coins", color: "#c08cff", icon: "🧲" },
  moon: { t: 600, text: "MOON BOOTS · 10 s, double jump", color: "#ffe9a8", icon: "🌙" },
};
const PW_ORDER = ["pill", "moon", "diamond", "laser", "magnet"];

// "$61,912" without toLocaleString (the same text in every engine)
function fmtUsd(v) {
  const s = String(Math.round(v)); let out = "";
  for (let i = 0; i < s.length; i++) { if (i > 0 && (s.length - i) % 3 === 0 && s[i - 1] !== "-") out += ","; out += s[i]; }
  return "$" + out;
}

return { ACC, C0, COL, CUT_V, DEATH_PENALTY, GAME_VERSION, GRAV, JUMP_V, MAXFALL, MAX_STEPS, PH, PW, PW_INFO, PW_ORDER, RESPAWN_GRACE, ROWS, RUN_OUT, SAFE_STEPS, STEP, T, TILE, TIME_LIMIT, VERSIONS, VH, fmtUsd, isSolid, rulesOf };
})();
__m["packages/orange-pill-run/src/sim/trig.js"] = (() => {
// Deterministic trigonometry for the simulation (kanban #3246). Math.sin / Math.hypot / Math.sqrt are
// "implementation-approximated" in ECMAScript and may differ in the last bits between engines, which over
// thousands of steps can change a score. Here everything is built from + - * / and Math.floor/round only,
// which IEEE-754 doubles make bit-identical in V8, SpiderMonkey and JavaScriptCore. Drawing may use Math.*.
const PI = 3.141592653589793;
const TWO_PI = 2 * PI;
const SIN_N = 4096;                       // table entries per full turn
const SIN_ONE = 65536;                           // table values are sin * 65536, rounded to integers
const SIN_TABLE = new Int32Array(SIN_N);

// Taylor series on [0, pi/2]; terms up to x^23 are below 1e-17 there
function sinSeries(a) {
  const a2 = a * a; let term = a, sum = a;
  for (let k = 1; k <= 11; k++) { term = -term * a2 / ((2 * k) * (2 * k + 1)); sum += term; }
  return sum;
}
for (let i = 0; i < SIN_N; i++) {
  let a = TWO_PI * i / SIN_N, sign = 1;
  if (a > PI) { a -= PI; sign = -1; }
  if (a > PI / 2) a = PI - a;
  SIN_TABLE[i] = Math.round(sign * sinSeries(a) * SIN_ONE);
}
const RAD_TO_IDX = SIN_N / TWO_PI;

// sin of an angle in table units (SIN_N per turn), any integer
function sinIdx(i) { return SIN_TABLE[((i % SIN_N) + SIN_N) % SIN_N] / SIN_ONE; }
// sin of an angle in radians, to the nearest table entry (error below 0.0008)
function sinRad(x) { return sinIdx(Math.floor(x * RAD_TO_IDX + 0.5)); }

// square root by Newton steps from a power-of-two start: deterministic, correct to ~1e-15 relative
function sqrtD(s) {
  if (!(s > 0)) return 0;
  let g = 1;
  if (s >= 1) { while (g * g < s) g *= 2; } else { while (g * g > s) g /= 2; g *= 2; }
  for (let k = 0; k < 8; k++) g = (g + s / g) / 2;
  return g;
}
function hypotD(dx, dy) { return sqrtD(dx * dx + dy * dy); }

return { SIN_N, hypotD, sinIdx, sinRad, sqrtD };
})();
__m["packages/orange-pill-run/src/sim/world.js"] = (() => {
// Orange Pill Run - the world and its fixed 60-steps-per-second simulation (kanban #3246), ported from the
// prototype's makeWorld/stepWorld. The run is automatic; the only input is { jump: bool } per step.
// No DOM, no Date, no Math.random/sin/cos/hypot/sqrt/atan2: the same level and the same jump presses give the
// same world on every engine (trig.js). W.fx holds floating texts and particles for the renderer only.
const { T, ROWS, VH, STEP, GRAV, JUMP_V, CUT_V, ACC, MAXFALL, PW, PH, TIME_LIMIT, DEATH_PENALTY, RESPAWN_GRACE, C0, TILE, isSolid, COL, PW_INFO, PW_ORDER, fmtUsd, rulesOf } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { sinRad, hypotD } = __m["packages/orange-pill-run/src/sim/trig.js"];

// a deep copy of a level: plain objects, arrays and typed arrays, which is all a level holds (kanban #3987: structuredClone is the host's,
// not the language's - the nodes' sandbox, where this file runs as the game's core, has none)
const copyOf = (v) => Array.isArray(v) ? v.map(copyOf) : ArrayBuffer.isView(v) ? v.slice()
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).map((k) => [k, copyOf(v[k])])) : v;

// a fresh world on its own copy of the level (the level object is never changed, so one L serves many runs)
function newWorld(L) {
  const Lw = copyOf(L);
  return { L: Lw, R: rulesOf(Lw.version || "opr-1"), f: 0, done: false, time: 0, penalty: 0, rugs: new Map(), rugGone: [], fx: [], bills: [], qHits: 0, qN: 0,
    p: { x: 3 * T, y: 12 * T - PH, vx: 0, vy: 0, ground: false, coyote: 0, buffer: 0, facing: 1, hurtT: 0, shield: false, boost: 0, pw: { pill: 0, diamond: 0, laser: 0, magnet: 0, moon: 0 }, cp: 0, anim: 0, prevJump: false, landT: 0, dying: 0, fell: false, why: "", cause: "", dj: false },
    stats: { coins: 0, blocks: 0, stomps: 0, hits: 0, high: false, finished: false, printers: 0, powers: 0 } };
}
const tileAt = (W, tx, ty) => (tx < 0 || tx >= W.L.w) ? TILE.GROUND : ty >= ROWS ? TILE.EMPTY : ty < 0 ? TILE.EMPTY : W.L.t[ty * W.L.w + tx];
function respawn(W) { const p = W.p; if (p.dying > 0) return; W.stats.hits++; p.dying = 55; p.fell = p.y > VH; p.why = p.fell || p.cause === "fell" ? "you fell" : ""; p.cause = ""; p.vx = 0; p.vy = p.fell ? 0 : -6; p.boost = 0; p.shield = false; p.pw = { pill: 0, diamond: 0, laser: 0, magnet: 0, moon: 0 }; }
function respawnNow(W) { const p = W.p, c = W.L.checkpoints[p.cp]; W.rugGone.forEach((k) => { W.L.t[k] = TILE.RUG; W.rugs.delete(k); }); W.rugGone = []; p.x = c.x * T; p.y = c.row * T - PH; p.vx = 0; p.vy = 0; p.hurtT = RESPAWN_GRACE;
  // opr-3 (kanban #3275): no jump pressed before the death carries over, the bills in flight are gone and every bear
  // stands at its place again, so the stretch after the checkpoint holds only what the level puts there (level.js)
  if (W.R.safeCp) { p.buffer = 0; p.coyote = 0; p.dj = false; W.bills = []; W.L.enemies.forEach((e) => { if (e.kind === "bear" && !(e.dead === 0 || e.dead)) { e.x = e.x0; e.charging = false; } }); }
  W.penalty += DEATH_PENALTY; W.time = W.f * STEP + W.penalty; W.fx.push({ kind: "text", text: "+3 s penalty", x: p.x + 8, y: p.y - 6, t: 60, color: COL.red }); }
function givePower(W, kind, x, y) { const p = W.p, info = PW_INFO[kind]; p.pw[kind] = info.t; W.stats.powers++;
  W.fx.push({ kind: "text", text: info.text.split(" · ")[0] + "!", x, y: y - 14, t: 80, color: info.color }); W.fx.push({ kind: "ring", x: p.x + 8, y: p.y + 11, t: 24, color: info.color }); }
function killFoe(W, e, text) { e.dead = 34; W.stats.stomps++; W.fx.push({ kind: "text", text, x: e.x + 10, y: (e.y || e.row * T - 20) - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "puff", x: e.x + 10, y: (e.y || e.row * T - 20) + 14, t: 18 }); }
function hurt(W) { const p = W.p; if (p.hurtT > 0 || p.pw.diamond > 0) return;
  if (p.pw.pill > 0) { p.pw.pill = 0; p.hurtT = 70; W.fx.push({ kind: "text", text: "orange pill used up", x: p.x + 8, y: p.y - 6, t: 60, color: COL.btc }); return; } if (p.shield) { p.shield = false; p.hurtT = 60; W.fx.push({ kind: "text", text: "wallet saved you", x: p.x + 8, y: p.y - 6, t: 60, color: COL.blue }); return; } respawn(W); }
const camXHint = (W) => W.p.x - 300;
// enemies get up to 50 % faster toward the goal; R.foe scales every enemy and hazard speed (kanban #3271)
// #3387: toward the place of the opr-3 flag (rampEnd) on every version, so opr-4's short run-out leaves the enemies as they were
const ramp = (W) => (1 + .5 * Math.min(1, Math.max(0, W.p.x / ((W.L.rampEnd || W.L.goal) * T)))) * W.R.foe;
const ageFx = (W) => { W.fx.forEach((e) => { e.t -= e.kind === "text" ? .4 : 1; }); W.fx = W.fx.filter((e) => e.t > 0); };

function stepWorld(W, inp) {
  if (W.done) return;
  const jump = !!(inp && inp.jump);
  const p = W.p, L = W.L; W.f++; W.time = W.f * STEP + W.penalty;
  if (p.dying > 0) { p.dying--; if (!p.fell) { p.vy = Math.min(MAXFALL, p.vy + GRAV * .7); p.y += p.vy; } ageFx(W); if (p.dying === 0) respawnNow(W); if (W.time >= TIME_LIMIT) W.done = true; return; }
  const R = W.R, max = p.boost > 0 ? R.boost : R.run; if (p.boost > 0) p.boost--;
  for (const k of PW_ORDER) if (p.pw[k] > 0 && --p.pw[k] === 0 && k !== "pill") W.fx.push({ kind: "text", text: PW_INFO[k].text.split(" · ")[0].toLowerCase() + " over", x: p.x + 8, y: p.y - 10, t: 50, color: COL.text });
  p.vx = Math.min(max, p.vx + ACC); p.facing = 1;                                           // the run is automatic
  if (jump && !p.prevJump) p.buffer = 9; else if (p.buffer > 0) p.buffer--;
  p.coyote = p.ground ? 8 : Math.max(0, p.coyote - 1);
  if (p.ground) p.dj = false;
  if (p.buffer > 0 && p.coyote > 0) { p.vy = JUMP_V * (p.pw.moon > 0 ? 1.18 : 1); p.buffer = 0; p.coyote = 0; p.ground = false; if (R.minJ) p.jt = R.minJ; W.fx.push({ kind: "dust", x: p.x + 8, y: p.y + PH, t: 14 }); }
  else if (p.buffer > 0 && p.pw.moon > 0 && !p.dj && !p.ground) { p.vy = JUMP_V * 1.05; p.buffer = 0; p.dj = true; if (R.minJ) p.jt = R.minJ; W.fx.push({ kind: "ring", x: p.x + 8, y: p.y + PH, t: 18, color: "#ffe9a8" }); }
  // opr-6 (kanban #3718): a jump rises at least R.minJ steps before a let-go cuts it, so a short click (60-120 ms) clears the
  // first candle as a finger's tap does; a longer hold jumps higher as before
  if (p.jt > 0) p.jt--; else if (!jump && p.vy < CUT_V) p.vy = CUT_V;
  p.prevJump = jump; p.vy = Math.min(MAXFALL, p.vy + GRAV);
  p.x += p.vx; if (p.x < 0) { p.x = 0; p.vx = 0; }
  for (let ty = Math.floor(p.y / T); ty <= Math.floor((p.y + PH - 1) / T); ty++) {
    if (p.vx > 0) { const tx = Math.floor((p.x + PW) / T); if (isSolid(tileAt(W, tx, ty))) {
        if (!isSolid(tileAt(W, tx, ty - 1)) && p.y + PH - ty * T <= 8) { p.y = ty * T - PH; continue; }
        p.x = tx * T - PW; p.vx = 0; } }
    else if (p.vx < 0) { const tx = Math.floor(p.x / T); if (isSolid(tileAt(W, tx, ty))) { p.x = (tx + 1) * T; p.vx = 0; } }
  }
  const prevBottom = p.y + PH, wasGround = p.ground; p.y += p.vy; p.ground = false;
  const x0 = Math.floor((p.x + 1) / T), x1 = Math.floor((p.x + PW - 2) / T);
  if (p.vy > 0) {
    const ty = Math.floor((p.y + PH) / T);
    for (let tx = x0; tx <= x1; tx++) { const v = tileAt(W, tx, ty);
      if (isSolid(v) || (v === TILE.ONEWAY && prevBottom <= ty * T + 1)) { p.y = ty * T - PH; p.vy = 0; p.ground = true; if (v === TILE.RUG && !W.rugs.has(ty * L.w + tx)) W.rugs.set(ty * L.w + tx, 26); } }
    if (p.ground && !wasGround) W.fx.push({ kind: "dust", x: p.x + 8, y: p.y + PH, t: 12 });
    if (p.ground) { const ty2 = Math.floor((p.y + PH + 1) / T), mid = Math.floor((p.x + PW / 2) / T), under = tileAt(W, mid, ty2), inChart = mid >= C0 && mid < (L.chartEnd != null ? L.chartEnd : L.goal - 18);
      if (under === TILE.FILL || (under === TILE.GROUND && inChart)) { p.cause = "fell"; respawn(W); return; } }
  } else if (p.vy < 0) {
    const ty = Math.floor(p.y / T);
    for (let tx = x0; tx <= x1; tx++) { const v = tileAt(W, tx, ty);
      if (isSolid(v)) { p.y = (ty + 1) * T; p.vy = 0;
        if (v === TILE.QBLOCK) { L.t[ty * L.w + tx] = TILE.USED; W.stats.blocks++; W.qHits++; if (W.qHits % 2 === 1) { const kind = PW_ORDER[(++W.qN) % PW_ORDER.length]; L.items.push({ kind, x: tx * T + 12, y: ty * T - 6, got: false, rise: 22 }); } W.fx.push({ kind: "text", text: "+5 sats", x: tx * T + 12, y: ty * T - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "pop", x: tx * T + 12, y: ty * T - 6, t: 30 }); W.fx.push({ kind: "bump", tx, ty, t: 8 }); }
        break; } }
  }
  W.rugs.forEach((t, k) => { if (t > 0) { W.rugs.set(k, t - 1); if (t === 1) { L.t[k] = TILE.EMPTY; W.rugGone.push(k); W.fx.push({ kind: "text", text: "rug pulled", x: (k % L.w) * T + 12, y: Math.floor(k / L.w) * T, t: 50, color: COL.red }); } } });
  if (p.y > VH + 40) respawn(W);
  for (let ty = Math.floor(p.y / T); ty <= Math.floor((p.y + PH - 1) / T); ty++) for (let tx = Math.floor((p.x + 3) / T); tx <= Math.floor((p.x + PW - 3) / T); tx++) if (tileAt(W, tx, ty) === TILE.SPIKE && p.y + PH > ty * T + 14 && p.x + PW > tx * T + 5 && p.x < tx * T + T - 5) hurt(W);
  L.checkpoints.forEach((c, i) => { if (i > p.cp && p.x >= c.x * T) { p.cp = i; W.fx.push({ kind: "text", text: "checkpoint", x: c.x * T + 12, y: c.row * T - 40, t: 60, color: COL.green }); } });
  const cx = p.x + PW / 2, cy = p.y + PH / 2;
  L.coins.forEach((c) => { if (!c.got && Math.abs(c.x - cx) < 14 && Math.abs(c.y - cy) < 18) { c.got = true; W.stats.coins++; W.fx.push({ kind: "spark", x: c.x, y: c.y, t: 16 }); } });
  L.items.forEach((it) => { if (it.got) return;
    if (it.rise !== undefined) { if (it.rise > 0) { it.rise--; it.y -= 1.4; } else { const dx = cx - it.x, dy = cy - 10 - it.y, d = hypotD(dx, dy) || 1, sp = Math.min(d, 6 + Math.abs(p.vx)); it.x += dx / d * sp; it.y += dy / d * sp; } }
    if (Math.abs(it.x - cx) > 16 || Math.abs(it.y + 10 - cy) > 22) return; it.got = true;
    if (PW_INFO[it.kind]) givePower(W, it.kind, it.x, it.y);
    else if (it.kind === "bolt") { p.boost = 300; W.fx.push({ kind: "text", text: "Lightning! 5 s sprint", x: it.x, y: it.y - 14, t: 70, color: COL.gold }); }
    else { p.shield = true; W.fx.push({ kind: "text", text: "Hardware wallet: 1 free hit", x: it.x, y: it.y - 14, t: 70, color: COL.blue }); } });
  const hd = L.dayHigh; if (hd && !hd.got && Math.abs(hd.x - cx) < 16 && Math.abs(hd.y - cy) < 22) { hd.got = true; W.stats.high = true; W.fx.push({ kind: "text", text: "DAY HIGH " + fmtUsd(hd.price) + "  +50", x: hd.x, y: hd.y - 16, t: 100, color: COL.gold }); W.fx.push({ kind: "pop", x: hd.x, y: hd.y, t: 30 }); }
  if (p.pw.magnet > 0) L.coins.forEach((c) => { if (c.got) return; const dx = cx - c.x, dy = cy - c.y, d = hypotD(dx, dy); if (d < 150 && d > 0) { const sp = Math.min(d, 7); c.x += dx / d * sp; c.y += dy / d * sp; } });
  if (p.pw.diamond > 0) { L.enemies.forEach((e) => { if (e.dead === 0 || e.dead || e.y === undefined) return; if (p.x + PW > e.x - 2 && p.x < e.x + 24 && p.y + PH > e.y - 2 && p.y < e.y + 24) killFoe(W, e, "+10 diamond hands"); });
    W.bills.forEach((bl) => { if (Math.abs(bl.x - p.x) < 22 && Math.abs(bl.y - p.y - 8) < 22) bl.gone = true; }); }
  if (p.pw.laser > 0 && W.f % 26 === 0) { const ey = p.y + 4; let hit = null, hx = p.x + 16 + 300;
    L.enemies.forEach((e) => { if (e.dead === 0 || e.dead || e.y === undefined) return; if (e.x > p.x + 4 && e.x < hx && Math.abs(e.y + 10 - ey) < 30) { hit = e; hx = e.x; } });
    for (let x = p.x + 20; x < hx; x += 12) if (isSolid(tileAt(W, Math.floor(x / T), Math.floor(ey / T)))) { hx = x; hit = null; break; }
    W.bills.forEach((bl) => { if (bl.x > p.x && bl.x < hx && Math.abs(bl.y - ey) < 24) bl.gone = true; });
    if (hit) killFoe(W, hit, "+10 laser eyes");
    W.fx.push({ kind: "laser", x1: p.x + 12, y1: ey, x2: hx + (hit ? 10 : 0), y2: hit ? hit.y + 10 : ey, t: 10 }); }
  L.enemies.forEach((e) => {
    if (e.dead === 0) return; if (e.dead) { e.dead--; return; }
    if (e.kind === "bear") {
      const ey = e.row * T - 22; e.y = ey;
      if (!e.charging && e.x - p.x < 210 && e.x > p.x) { e.charging = true; W.fx.push({ kind: "text", text: "ROAR", x: e.x + 12, y: ey - 10, t: 40, color: COL.red }); }
      if (e.charging) { const nx = e.x - 1.6 * ramp(W), tx = Math.floor(nx / T); if (isSolid(tileAt(W, tx, e.row)) && !isSolid(tileAt(W, tx, e.row - 1))) e.x = nx; else e.charging = false; if (W.f % 6 === 0) W.fx.push({ kind: "dust", x: e.x + 20, y: e.row * T, t: 14 }); }
      if (p.x + PW > e.x + 6 && p.x < e.x + 20 && p.y + PH > ey + 5 && p.y < ey + 22) {
        if (p.vy > 0.5 && prevBottom <= ey + 12) { e.dead = 34; p.vy = -7; W.stats.stomps += 2; W.fx.push({ kind: "text", text: "+20 bear stomped", x: e.x + 12, y: ey - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "puff", x: e.x + 12, y: ey + 14, t: 18 }); }
        else hurt(W);
      }
      return;
    }
    if (e.kind === "printer") {
      const ey = e.row * T - 20; e.y = ey; e.cd--;
      if (e.cd <= 0 && e.x > p.x && e.x - p.x < 420) { e.cd = Math.round(150 / ramp(W)); e.flash = 16; W.bills.push({ x: e.x - 4, y: ey + 4, vx: -1.9 * ramp(W), t: 0 }); }
      if (e.flash > 0) e.flash--;
      if (p.x + PW > e.x + 1 && p.x < e.x + 23 && p.y + PH > ey + 2 && p.y < ey + 20) {
        if (p.vy > 0.5 && prevBottom <= ey + 11) { e.dead = 34; p.vy = -6.5; W.stats.stomps += 1; W.stats.printers++; W.fx.push({ kind: "text", text: "+15 printer off", x: e.x + 12, y: ey - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "puff", x: e.x + 12, y: ey + 14, t: 18 }); }
        else hurt(W);
      }
      return;
    }
    let ey = e.row * T - 20;
    if (e.hop) { const ph = (W.f + e.x0 * 3) % R.hopP; ey -= ph < R.hopUp ? sinRad(ph / R.hopUp * Math.PI) * 46 : 0; }
    else { const nx = e.x + e.dir * 0.65 * ramp(W), tx = Math.floor((e.dir > 0 ? nx + 20 : nx) / T);
      if (!isSolid(tileAt(W, tx, e.row)) || isSolid(tileAt(W, tx, e.row - 1)) || Math.abs(nx - e.x0) > e.span) e.dir *= -1; else e.x = nx; }
    e.y = ey;
    if (p.x + PW > e.x + 4 && p.x < e.x + 16 && p.y + PH > ey + 3 && p.y < ey + 20) {
      if (p.vy > 0.5 && prevBottom <= ey + 11) { e.dead = 34; p.vy = -6.5; W.stats.stomps++; W.fx.push({ kind: "text", text: "+10 stomp", x: e.x + 10, y: ey - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "puff", x: e.x + 10, y: ey + 14, t: 18 }); }
      else hurt(W);
    }
  });
  W.bills.forEach((bl) => { bl.x += bl.vx; bl.t++; const by = bl.y + sinRad(bl.t * R.foe / 6) * 3; bl.by = by;
    if (isSolid(tileAt(W, Math.floor(bl.x / T), Math.floor((by + 4) / T))) || bl.x < camXHint(W) - 60) bl.gone = true;
    else if (p.x + PW > bl.x + 1 && p.x < bl.x + 15 && p.y + PH > by && p.y < by + 8) { bl.gone = true; hurt(W); } });
  W.bills = W.bills.filter((bl) => !bl.gone);
  L.clouds.forEach((c) => { c.x = c.x0 + sinRad(W.f * R.foe / 65) * 30; c.y = c.y0 + sinRad(W.f * R.foe / 42) * 12;
    if (p.x + PW > c.x + 10 && p.x < c.x + 42 && p.y + PH > c.y + 10 && p.y < c.y + 24) hurt(W); });
  if (p.hurtT > 0) p.hurtT--;
  p.anim += Math.abs(p.vx) * 0.09;
  ageFx(W);
  if (p.x >= L.goal * T) { W.done = true; W.stats.finished = true; } else if (W.time >= TIME_LIMIT) W.done = true;
}

return { newWorld, stepWorld, tileAt };
})();
__m["packages/orange-pill-run/src/sim/level.js"] = (() => {
// Orange Pill Run - the level from the chart (kanban #3246/#3247), ported from the prototype's buildLevel.
// Small moves do not change the height: those candles merge into one flat plateau, shown as faint candles on its
// face. Only a real move up or down makes a step, and that candle is a full pillar. The flat stretches get their
// own challenges, picked from a list seeded by `seed`, so one chart and one seed always build the same level.
// Pure: candles = [[t, o, h, l, c], ...] (48 x 30 min, t in unix seconds), seed = 32-bit integer, version = the
// round's game version (L.version; the world and the score follow it; opr-1 and opr-2 share one layout; opr-3 moves
// the checkpoints to safe spots, kanban #3275).
const { T, ROWS, PW, PH, C0, TILE, GAME_VERSION, SAFE_STEPS, RUN_OUT, isSolid, rulesOf } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { newWorld, stepWorld } = __m["packages/orange-pill-run/src/sim/world.js"];
const { sinRad } = __m["packages/orange-pill-run/src/sim/trig.js"];

// kanban #3275: what an enemy or hazard of the level can do to a runner after a respawn. Walkers, hoppers and FUD clouds
// as the box they can ever reach [x0, y0, x1, y1] in world units: a walker anywhere on its patrol span, a hopper at
// the top of its hop, a cloud over its whole drift; a printer's own body as a box. A bear and a printer's bills are
// played out step by step along the runner's path (dyn): a respawn on opr-3 puts every bear back and clears the bills
// in flight (world.js respawnNow), so the bear starts from its place and the bills from the printer - with the
// printer's cooldown at every value it can have then.
function hazardList(L) {
  const out = [];
  for (const e of L.enemies) out.push(...hazardsOf(e));
  for (const c of L.clouds) out.push(...hazardsOf(c, true));
  return out;
}
function hazardsOf(e, cloud = false) {
  if (cloud) return [{ src: e, box: [e.x0 - 30 + 10, e.y0 - 12 + 10, e.x0 + 30 + 42, e.y0 + 12 + 24] }];
  const top = e.row * T;
  if (e.kind === "bear") return [{ src: e, dyn: "bear" }];
  if (e.kind === "printer") return [{ src: e, box: [e.x0, top - 20, e.x0 + 24, top] }, { src: e, dyn: "bills" }];
  if (e.hop) return [{ src: e, box: [e.x0, top - 20 - 46, e.x0 + 20, top] }];
  return [{ src: e, box: [e.x0 - e.span, top - 20, e.x0 + e.span + 20, top] }];
}

// the runner's boxes over SAFE_STEPS steps after a respawn at column cx on row `row` with no input and no grace, on
// the tiles alone - twice: with the level's pickups still there (the lightning makes it run faster) and with them gone
// (taken before the death); null when it is not a place to stand (a spike or a wall over it, off the plateaus) or when
// the tiles hurt or end the run in that time: a gap or notch to fall into, a rug tile under it, a spike
function respawnPaths(L, cx, row) {
  if (cx < 0 || cx >= L.w || row < 2 || row >= ROWS) return null;
  const at = (x, y) => L.t[y * L.w + x], v = at(cx, row);
  if (!(L.colMeta[cx] >= 0 ? [TILE.CG, TILE.CR, TILE.PLAT].includes(v) : cx < C0 && v === TILE.GROUND) || at(cx, row - 1) !== TILE.EMPTY || isSolid(at(cx, row - 2))) return null;
  const paths = [];
  for (const items of [L.items, []]) {
    const W = newWorld({ w: L.w, t: L.t, coins: [], enemies: [], clouds: [], items, checkpoints: [{ x: cx, row }], goal: L.goal, chartEnd: L.chartEnd, rampEnd: L.rampEnd, dayHigh: null, version: L.version, parTime: 0 });
    const p = W.p, path = []; p.x = cx * T; p.y = row * T - PH; p.hurtT = 0;
    for (let s = 0; s < SAFE_STEPS && !W.done; s++) {
      stepWorld(W, { jump: false });
      if (p.dying > 0 || W.stats.hits > 0 || p.hurtT > 0 || W.rugs.size > 0) return null;
      path.push([p.x, p.y, p.x + PW, p.y + PH]);
    }
    paths.push(path);
  }
  return paths;
}
const M = 3, MY = 1;                                                      // clearance around the runner (across, up and down), world units
const hits = (q, x0, y0, x1, y1) => q[2] + M > x0 && q[0] - M < x1 && q[3] + MY > y0 && q[1] - MY < y1;
// the same rules as world.js stepWorld for a bear and for bills, along the runner's boxes after each step
function dynTouches(L, path, h) {
  const e = h.src, R = rulesOf(L.version), solid = (cx, y) => cx < 0 || cx >= L.w ? true : y < 0 || y >= ROWS ? false : isSolid(L.t[y * L.w + cx]);
  const ramp = (px) => (1 + .5 * Math.min(1, Math.max(0, px / ((L.rampEnd || L.goal) * T)))) * R.foe;
  if (h.dyn === "bear") { let x = e.x0, charging = false; const ey = e.row * T - 22;
    for (const q of path) { const px = q[0];
      if (!charging && x - px < 210 + M && x > px - M) charging = true;
      if (charging) { const nx = x - 1.6 * ramp(px), tx = Math.floor(nx / T); if (solid(tx, e.row) && !solid(tx, e.row - 1)) x = nx; else charging = false; }
      if (hits(q, x + 6, ey + 5, x + 20, ey + 22)) return true; }
    return false; }
  if (!path.some((q) => e.x0 > q[0] && e.x0 - q[0] < 420 + M)) return false;
  const ey = e.row * T - 20;
  for (let cd0 = 0; cd0 <= Math.round(150 / R.foe) + 1; cd0++) { let cd = cd0, bills = [];
    for (const q of path) { const px = q[0]; cd--;
      if (cd <= 0 && e.x0 > px && e.x0 - px < 420) { cd = Math.round(150 / ramp(px)); bills.push({ x: e.x0 - 4, y: ey + 4, vx: -1.9 * ramp(px), t: 0 }); }
      for (const bl of bills) { bl.x += bl.vx; bl.t++; const by = bl.y + sinRad(bl.t * R.foe / 6) * 3;
        if (solid(Math.floor(bl.x / T), Math.floor((by + 4) / T)) || bl.x < px - 360) bl.gone = true;
        else if (hits(q, bl.x + 1, by, bl.x + 15, by + 8)) return true; }
      bills = bills.filter((bl) => !bl.gone); } }
  return false;
}
const touches = (L, paths, h) => paths.some((path) => (h.dyn ? dynTouches(L, path, h) : path.some((q) => hits(q, ...h.box))));

// kanban #3275: a checkpoint at column cx on row `row` is safe when the runner stands there (on a plateau or a candle,
// no spike, no wall over it), a respawn with no input and no grace lives SAFE_STEPS steps on the tiles alone (no gap,
// no notch, no rug, no spike), and its box at every one of those steps stays M units clear of every hazard (hazardList).
function checkpointSafe(L, cx, row, hz = hazardList(L)) {
  const paths = respawnPaths(L, cx, row);
  return !!paths && !hz.some((h) => touches(L, paths, h));
}

// the surface row of a chart column (its plateau or candle top), -1 off the chart
const surfaceOf = (L, cx) => (cx >= 0 && cx < L.w && L.colMeta[cx] >= 0 ? L.meta[L.colMeta[cx]].top : -1);

// kanban #3547: the gaps of a built level - each rug pit (a run of columns with a rug tile: a dump or the rugs
// challenge) and each spike - counted the same for every version
function gapCount(L) { let n = 0; const has = (cx, v) => { for (let y = 0; y < ROWS; y++) if (L.t[y * L.w + cx] === v) return true; return false; };
  for (let cx = C0; cx < L.chartEnd; cx++) { if (has(cx, TILE.RUG) && !has(cx - 1, TILE.RUG)) n++;
    for (let y = 0; y < ROWS; y++) if (L.t[y * L.w + cx] === TILE.SPIKE) n++; }
  return n; }

function buildLevel(candles, seed, version = GAME_VERSION) {
  const R = rulesOf(version);
  if (!Array.isArray(candles) || candles.length < 8) throw new TypeError("buildLevel: candles must be an array of [t,o,h,l,c]");
  const cs = candles, n = cs.length;
  let hi = -Infinity, lo = Infinity;
  for (const c of cs) { if (c[2] > hi) hi = c[2]; if (c[3] < lo) lo = c[3]; }
  const span = hi - lo || 1;
  const rowOf = (p) => 10.4 - (p - lo) / span * 5.4;
  let s32 = (seed | 0) || 1;
  const rnd = () => { s32 = (s32 + 0x6D2B79F5) | 0; let t = Math.imul(s32 ^ (s32 >>> 15), 1 | s32); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  // heights per candle, then segments of equal height
  const meta = []; let prevTop = 12;
  cs.forEach(([t, o, h, l, c], i) => { let top = Math.round(rowOf(Math.max(o, c))); top = Math.min(11, Math.max(top, prevTop - 3, 5));
    meta.push({ i, t, o, h, l, c, green: c >= o, move: (c - o) / o, top, bottom: Math.max(top, Math.round(rowOf(Math.min(o, c)))), wick: Math.max(1, top - 4, Math.round(rowOf(h))) }); prevTop = top; });
  const segs = []; meta.forEach((m) => { const s = segs[segs.length - 1]; if (s && s.top === m.top) s.items.push(m); else segs.push({ top: m.top, items: [m] }); });
  // columns: a step candle is a 3-wide pillar; the rest of a segment is 3 columns of plateau per candle; a notch between segments
  let x = C0; segs.forEach((s, si) => { s.x0 = x; s.items.forEach((m, k) => { m.x0 = x; m.real = k === 0; m.seg = si; x += 3; }); s.x1 = x - 1; x += 1; });
  const endX = x;
  const L = { w: endX + 24, t: new Uint8Array((endX + 24) * ROWS), meta, segs, colMeta: new Int16Array(endX + 24).fill(-1), coins: [], enemies: [], clouds: [], items: [], checkpoints: [{ x: 3, row: 12 }], goal: endX + (R.runOut || RUN_OUT), chartEnd: endX, rampEnd: endX + RUN_OUT, dayHigh: null, seed: seed | 0, version, from: cs[0][0], to: cs[n - 1][0] };
  const set = (cx, y, v) => { if (cx >= 0 && cx < L.w && y >= 0 && y < ROWS) L.t[y * L.w + cx] = v; };
  const get = (cx, y) => L.t[y * L.w + cx];
  const coin = (cx, y) => L.coins.push({ x: cx * T + T / 2, y: y * T + T / 2, got: false });
  const foe = (cx, row, half) => L.enemies.push({ x: cx * T, row, x0: cx * T, dir: -1, span: half * T });
  // start
  for (let cx = 0; cx < C0; cx++) { set(cx, 12, 1); set(cx, 13, 1); }
  for (let cx = 5; cx <= 7; cx++) set(cx, 8, cx === 6 ? 4 : 2);
  coin(9, 10); coin(10, 10); coin(11, 10); L.items.push({ kind: "wallet", x: 2 * T + 12, y: 10 * T, got: false });
  // terrain
  meta.forEach((m) => { for (let cx = m.x0; cx < m.x0 + 3; cx++) { L.colMeta[cx] = m.i; for (let y = m.top; y <= 11; y++) set(cx, y, m.real ? (m.green ? 7 : 8) : 10); set(cx, 12, 1); set(cx, 13, 1); } });
  segs.forEach((s, si) => { const nx = s.x1 + 1, nxt = segs[si + 1]; if (!nxt) return;
    const dump = nxt.top > s.top + 1 && si > 0;
    if (dump) { set(nx, Math.max(s.top, nxt.top), 6); s.pit = true; return; }
    for (let y = Math.max(s.top, nxt.top) + 1; y <= 13; y++) set(nx, y, 9); });
  // pickups on real candles
  meta.forEach((m) => { if (!m.real) return; if (m.green) { coin(m.x0, m.top - 2); coin(m.x0 + 2, m.top - 2); } if (m.wick < m.top - 1) coin(m.x0 + 1, m.wick); });
  meta.forEach((m) => { if (!m.real || m.i < 2) return; if (!m.green) L.enemies.push({ x: (m.x0 + 1) * T, row: m.top, x0: (m.x0 + 1) * T, dir: -1, span: 1.1 * T });
    else if (m.i % 2 === 0) L.enemies.push({ x: (m.x0 + 1) * T, row: m.top, x0: (m.x0 + 1) * T, dir: 0, span: 0, hop: true }); });
  // challenges on the flat plateaus (columns after the step candle)
  const kinds = ["parade", "blocks", "rugs", "fud", "spikes", "wall", "stairs", "bear", "printer"]; let last = "", bag = [], firstBag = true;
  const chunks = []; segs.forEach((s) => { const a0 = s.x0 + 3; for (let ca = a0; ca <= s.x1; ca += 14) { const cb = Math.min(s.x1, ca + 13); if (s.x1 - cb < 4) { chunks.push([ca, s.x1, s.top, s]); break; } chunks.push([ca, cb, s.top, s]); } });
  chunks.forEach(([a, b, r, s]) => {
    const len = b - a + 1; if (len < 3) return;
    if (len < 9) { const k = rnd(); if (k < .4) foe(Math.floor((a + b) / 2), r, len / 2 - .8); else if (k < .7 && r >= 6) { set(a + Math.floor(len / 2), r - 1, 11); } else { for (let cx = a; cx <= b; cx += 2) coin(cx, r - 2); } return; }
    if (!bag.length) { bag = kinds.slice(); for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; } if (bag[bag.length - 1] === last) bag.reverse(); if (firstBag) { bag = bag.filter((k) => k !== "bear" && k !== "printer").concat(["printer", "bear"]); firstBag = false; } } let kind = bag.pop(); last = kind;
    if (kind === "fud" && r < 7) kind = "parade"; if (kind === "stairs" && r < 8) kind = "blocks"; if (kind === "blocks" && r < 6) kind = "spikes";
    (s.challenges = s.challenges || []).push(kind); const mid = Math.floor((a + b) / 2);
    if (kind === "parade") { const nE = len >= 15 ? 3 : 2; for (let e = 0; e < nE; e++) foe(a + 2 + Math.floor((len - 4) * (e + .5) / nE), r, Math.max(1, (len - 4) / nE / 2 - .5)); for (let cx = a + 1; cx <= b - 1; cx += 3) coin(cx, r - 3); }
    else if (kind === "blocks") { for (let cx = mid - 3; cx <= mid + 3; cx++) set(cx, r - 4, (cx - mid) % 2 === 0 ? 4 : 2); for (let cx = mid - 3; cx <= mid + 3; cx++) coin(cx, r - 5); foe(mid, r, 2.5); }
    else if (kind === "rugs") { for (let cx = mid - 2; cx <= mid + 2; cx++) { for (let y = r; y <= 13; y++) set(cx, y, 0); set(cx, r, 6); L.colMeta[cx] = -1; } coin(mid, r - 3); coin(mid - 1, r - 2); coin(mid + 1, r - 2); }
    else if (kind === "fud") { L.clouds.push({ x0: (mid - 1) * T, y0: (r - 4) * T + 2, x: 0, y: 0, low: true }); for (let cx = a; cx <= b; cx += 2) coin(cx, r - 1); }
    else if (kind === "spikes") { const cnt = Math.max(1, Math.min(3, Math.floor((len - 2) / 5))); for (let k = 0; k < cnt; k++) { const cx = a + 2 + k * 5; set(cx, r - 1, 11); coin(cx, r - 3); } }
    else if (kind === "wall") { for (let y = r - 2; y < r; y++) { set(mid, y, 2); set(mid + 1, y, 2); } set(mid + 1, r - 3, 4); coin(mid - 2, r - 2); coin(mid + 3, r - 2); foe(Math.min(b - 1, mid + 4), r, 1.2); }
    else if (kind === "bear") { L.enemies.push({ kind: "bear", x: (b - 1) * T, row: r, x0: (b - 1) * T, dir: -1, span: 0, minX: a * T }); for (let cx = a + 1; cx <= b - 3; cx += 3) coin(cx, r - 2); }
    else if (kind === "printer") { L.enemies.push({ kind: "printer", x: (b - 1) * T, row: r, x0: (b - 1) * T, dir: -1, span: 0, cd: 40 }); for (let cx = a + 1; cx <= b - 3; cx += 2) coin(cx, r - 3); }
    else if (kind === "stairs") { for (let k = 0; k < 3; k++) { const cx = a + 1 + k * 3, y = r - 2 - k * 2; if (cx + 1 > b || y < 1) break; set(cx, y, 3); set(cx + 1, y, 3); coin(cx, y - 1); coin(cx + 1, y - 1); } }
  });
  // opr-5 (kanban #3547, owner 2026-11-23: "Mach die nächste Runde 20 % schwerer"): R.more more enemies and more gaps by the
  // same rules - after the challenges, round(more x the enemies) walkers (the short-plateau rule: one foe on 5 columns)
  // and round(more x the gaps: notches, rug pits, spikes) gaps, a rug pit (the rugs rule, 5 columns) and a spike (the
  // short-plateau rule, row 6 and lower) by turns, each on a free flat window (plain plateau, nothing over it, no
  // enemy, rug or spike within 2 columns), windows drawn from their own seeded stream so the rest of the level is
  // opr-4's. The safe checkpoints below (opr-3's rules) then move or take out what reaches a respawn.
  if (R.more) { let s2 = ((seed | 0) ^ 0x5bd1e995) || 1;
    const rnd2 = () => { s2 = (s2 + 0x6D2B79F5) | 0; let t = Math.imul(s2 ^ (s2 >>> 15), 1 | s2); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const gaps = gapCount(L);
    const foes = Math.round(R.more * L.enemies.length), holes = Math.ceil(R.more * gaps), enemyCol = (cx) => L.enemies.some((e) => Math.abs(Math.floor(e.x0 / T) - cx) <= 1 + Math.ceil((e.span || 0) / T));
    const clear = (cx) => { const r = surfaceOf(L, cx); if (r < 0 || get(cx, r) !== TILE.PLAT) return false;
      for (let y = Math.max(0, r - 3); y < r; y++) if (get(cx, y) !== TILE.EMPTY) return false; return true; };
    const windowAt = (a, w) => { const r = surfaceOf(L, a); if (r < 0 || a - 1 < C0 || a + w + 1 > endX) return false;
      for (let cx = a - 1; cx < a + w + 1; cx++) { if (surfaceOf(L, cx) !== r || !clear(cx) || enemyCol(cx)) return false; } return true; };
    const pick = (w, ok) => { const c = []; for (let a = C0 + 3; a + w < endX; a++) if (windowAt(a, w) && ok(surfaceOf(L, a))) c.push(a); return c.length ? c[Math.floor(rnd2() * c.length)] : -1; };
    L.more = { foes: 0, rugs: 0, spikes: 0 };
    for (let k = 0; k < foes; k++) { const a = pick(3, () => true); if (a < 0) break; foe(a + 1, surfaceOf(L, a), 3 / 2 - .8); L.more.foes++; }
    for (let k = 0; k < holes; k++) { let a = k % 2 === 0 ? pick(5, () => true) : -1, rug = a >= 0;
      if (!rug) a = pick(3, (r) => r >= 6);
      if (a < 0) { a = pick(5, () => true); rug = a >= 0; } if (a < 0) break;
      const r = surfaceOf(L, a);
      if (rug) { const mid = a + 2; for (let cx = mid - 2; cx <= mid + 2; cx++) { for (let y = r; y <= 13; y++) set(cx, y, 0); set(cx, r, 6); L.colMeta[cx] = -1; } coin(mid, r - 3); L.more.rugs++; }
      else { set(a + 1, r - 1, 11); coin(a + 1, r - 3); L.more.spikes++; } } }
  // FUD storms over the worst real dumps, the lightning on the best pump, ₿ blocks over the next best pumps
  const real = meta.filter((m) => m.real), byMove = [...real].sort((p, q) => p.move - q.move || p.i - q.i);
  byMove.filter((m) => !m.green && m.i > 1 && m.top >= 7).slice(0, 5).forEach((m) => L.clouds.push({ x0: m.x0 * T - 6, y0: (m.top - 7) * T + 4, x: 0, y: 0 }));
  { const cyc = ["pill", "moon", "diamond", "laser", "magnet"]; let k = 0; const best4 = byMove.slice(-4);
    meta.filter((m) => m.real && m.i > 2 && m.top >= 4 && !best4.includes(m)).forEach((m, j) => { if (j % 2 !== 1) return; L.items.push({ kind: cyc[k++ % cyc.length], x: (m.x0 + 1) * T + 12, y: (m.top - 2) * T, got: false }); }); }
  byMove.slice(-4).reverse().forEach((m, k) => { if (k === 0) L.items.push({ kind: "bolt", x: (m.x0 + 1) * T + 12, y: (m.top - 1) * T, got: false }); else if (m.top - 4 >= 1 && get(m.x0 + 1, m.top - 4) === 0) set(m.x0 + 1, m.top - 4, 4); });
  const topC = meta.reduce((p, q) => (q.h > p.h ? q : p));
  L.dayHigh = { x: (topC.x0 + 1) * T + 12, y: Math.max(1, topC.top - 3) * T + 12, got: false, price: topC.h, t: topC.t };
  if (!R.safeCp) for (let k = 6; k < n; k += 6) { const m = meta[k]; let cx = m.x0 + 1; while ((![7, 8, 10].includes(get(cx, m.top)) || get(cx, m.top - 1) === 11) && cx < m.x0 + 3) cx++; L.checkpoints.push({ x: cx, row: m.top }); }
  for (let cx = endX; cx < L.w; cx++) { set(cx, 12, 1); set(cx, 13, 1); }
  if (!R.runOut) for (let k = 0; k < 3; k++) for (let y = 11 - k; y <= 11; y++) set(endX + 10 + k, y, 2);   // opr-4 (#3387): no wall, the flag right after the chart
  // opr-3 (kanban #3275; owner: keep the enemies): the planned column (every 6th candle, as before) moves to the nearest
  // safe column (behind it first at equal distance), at least GAP columns after the previous checkpoint and before the
  // next planned one. With no safe column in that window: the column whose tiles are safe and whose blocking hazards
  // (only those that reach its 90-step stretch, never another) can all be moved takes it, fewest such hazards first,
  // then the nearest; those hazards move. Only when no column allows that, the column with the fewest hazards that
  // cannot move takes it, the others move and those are taken out. With no column in the window whose tiles are safe,
  // the checkpoint is left out. L.moved / L.taken count the hazards moved and taken out.
  if (R.safeCp) { const plan = []; for (let k = 6; k < n; k += 6) plan.push(meta[k].x0 + 1);
    const GAP = 3, SHIFT = 18, row = (cx) => surfaceOf(L, cx), cpPaths = [respawnPaths(L, 3, 12)];
    const SHIFTS = []; for (let k = 1; k <= SHIFT; k++) SHIFTS.push(k);
    L.moved = 0; L.taken = 0;
    const standOk = (cx, r) => cx >= 0 && cx < L.w && L.colMeta[cx] >= 0 && [TILE.CG, TILE.CR, TILE.PLAT].includes(get(cx, r)) && get(cx, r - 1) === TILE.EMPTY && !isSolid(get(cx, r - 2));
    // the hazard src moved whole columns from where the level put it - forward first, 1 to SHIFT; a walker or a hopper
    // then also back - or null when no such place clears `paths` and every earlier checkpoint's stretch. An enemy
    // stands on the plateau or candle top it lands on (that row), on both its columns; it never overlaps another
    // hazard's body; a cloud stays before the flag.
    const home = new Map(), bodyOf = (e, cloud) => { const h = hazardsOf(e, cloud)[0]; return h.box || [e.x0, e.row * T - 22, e.x0 + 24, e.row * T]; };
    const shifted = (src, paths) => { const cloud = L.clouds.includes(src), h0 = home.has(src) ? home.get(src) : src.x0;
      for (const k of !cloud && !src.kind ? SHIFTS.concat(SHIFTS.map((v) => -v)) : SHIFTS) { const x0 = h0 + k * T; if (x0 === src.x0) continue;
        const e = { ...src, x0, x: cloud ? src.x : x0 }; if (e.minX !== undefined) e.minX = src.minX + (x0 - src.x0);
        if (cloud) { if (x0 > L.chartEnd * T) continue; }
        else { let ok = surfaceOf(L, Math.floor(x0 / T)) > 0; if (ok) e.row = surfaceOf(L, Math.floor(x0 / T));
          ok = ok && standOk(Math.floor(x0 / T), e.row) && standOk(Math.floor((x0 + 20) / T), e.row);
          if (!ok) continue; }
        const b = bodyOf(e, cloud);
        if ([...L.enemies, ...L.clouds].some((o) => o !== src && (() => { const c = bodyOf(o, L.clouds.includes(o)); return b[2] > c[0] && b[0] < c[2] && b[3] > c[1] && b[1] < c[3]; })())) continue;
        const hs = hazardsOf(e, cloud);
        if (hs.some((h) => touches(L, paths, h)) || cpPaths.some((ps) => ps && hs.some((h) => touches(L, ps, h)))) continue;
        if (!home.has(src)) home.set(src, src.x0);
        return e; }
      return null; };
    plan.forEach((want, j) => { const lo = L.checkpoints[L.checkpoints.length - 1].x + GAP, hi = j + 1 < plan.length ? plan[j + 1] - 1 : endX - 1;
      const hz = hazardList(L), cands = [];
      for (let d = 0; want - d >= lo || want + d <= hi; d++) for (const cx of d ? [want - d, want + d] : [want]) { if (cx < lo || cx > hi) continue;
        const paths = respawnPaths(L, cx, row(cx)); if (!paths) continue;
        cands.push({ cx, paths, hit: [...new Set(hz.filter((h) => touches(L, paths, h)).map((h) => h.src))] }); }
      if (!cands.length) return;
      const place = (c) => { L.checkpoints.push({ x: c.cx, row: row(c.cx) }); cpPaths.push(c.paths); };
      const free = cands.find((c) => !c.hit.length); if (free) return place(free);
      const byHits = [...cands].sort((a, b) => a.hit.length - b.hit.length);
      // one move changes where the next may go, so a failed set of moves is undone before the next column is tried
      const tryMove = (c, takeRest) => { const done = [], out = [];
        for (const src of c.hit) { const e = shifted(src, c.paths);
          if (e) { done.push([src, { ...src }]); Object.assign(src, e); }
          else if (takeRest) out.push(src);
          else { done.forEach(([s0, was]) => Object.assign(s0, was)); return false; } }
        L.moved += done.length; L.taken += out.length;
        L.enemies = L.enemies.filter((e) => !out.includes(e)); L.clouds = L.clouds.filter((e) => !out.includes(e)); return true; };
      for (const c of byHits) if (tryMove(c, false)) return place(c);
      // none can be cleared by moves alone: the column with the fewest hazards that cannot move, then the fewest hazards
      const stuck = (c) => { const done = []; let n = 0;
        for (const src of c.hit) { const e = shifted(src, c.paths); if (e) { done.push([src, { ...src }]); Object.assign(src, e); } else n++; }
        done.forEach(([s0, was]) => Object.assign(s0, was)); return n; };
      let best = null; for (const c of byHits) { const k = stuck(c); if (!best || k < best.k) best = { c, k }; }
      tryMove(best.c, true); place(best.c); }); }
  L.parTime = Math.round(L.goal * T / R.run / 60 * 1.6);
  return L;
}

return { buildLevel, checkpointSafe, gapCount, hazardList };
})();
__m["packages/orange-pill-run/src/sim/bot.js"] = (() => {
// Orange Pill Run - the scripted player (kanban #3246/#3247): the prototype's ghost bot without the
// stop-and-wait (the run is automatic). It jumps for cfg.jumpFrames steps when it sees a gap, a wall,
// spikes or a foe ahead. cfg is changed (cfg.hold), so give each run its own copy.
const { T, ROWS, PW, PH, TILE, isSolid } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { tileAt } = __m["packages/orange-pill-run/src/sim/world.js"];

const BOT_CONFIGS = [
  { name: "hodl_hanna", react: -12, jumpFrames: 12, billDist: 40 },
  { name: "satoshi_n", react: 6, jumpFrames: 18, billDist: 60 },
  { name: "stacker", react: 0, jumpFrames: 15, billDist: 30 },
];

function botInput(W, cfg) {
  const p = W.p, ahead = p.x + PW + 10 + Math.max(0, p.vx) * 4;
  const feetRow = Math.floor((p.y + PH + 2) / T), tx = Math.floor(ahead / T);
  let gap = true; for (let ty = feetRow; ty < ROWS; ty++) { const v = tileAt(W, tx, ty); if (isSolid(v) || v === TILE.ONEWAY) { gap = v === TILE.RUG && ty === feetRow; break; } }
  const spike = p.ground && [0, 1].some((d) => tileAt(W, Math.floor((p.x + PW + 4) / T) + d, feetRow - 1) === TILE.SPIKE);
  let wall = spike; for (let ty = Math.floor(p.y / T) - 1; ty <= Math.floor((p.y + PH - 1) / T); ty++) if ([8, 20, 32].some((d) => isSolid(tileAt(W, Math.floor((p.x + PW + d + p.vx * 2) / T), ty)))) wall = true;
  const react = cfg.react || 0;
  const foe = W.L.enemies.some((e) => e.dead !== 0 && !e.dead && e.x - p.x > -4 && e.x - p.x < 50 + react && Math.abs((e.row * T - 20) - p.y) < 34);
  // money-printer bills flying at the runner (the prototype's bots did not see them)
  const bd = cfg.billDist || 0;
  const bill = bd > 0 && p.ground && W.bills.some((bl) => bl.x - (p.x + PW) > -6 && bl.x - (p.x + PW) < bd && (bl.by === undefined ? bl.y : bl.by) + 8 > p.y && (bl.by === undefined ? bl.y : bl.by) < p.y + PH + 2);
  if ((gap || wall || foe || bill) && !cfg.hold) cfg.hold = cfg.jumpFrames;
  if (cfg.hold > 0) cfg.hold--;
  return { jump: cfg.hold > 0 };
}

return { BOT_CONFIGS, botInput };
})();
__m["packages/orange-pill-run/src/sim/score.js"] = (() => {
// Orange Pill Run - the score of a world (kanban #3246), as in the prototype: sats (coins + 5 per ₿ block),
// 10 per stomp (+5 per printer), 100 for the flag, timePerS per second under par (opr-1: 2, opr-2: 20, kanban #3271),
// 50 for the day high; x1.5 for a finished run without a death. An unfinished run gets no time and no flag.
const { rulesOf } = __m["packages/orange-pill-run/src/sim/constants.js"];

function scoreOf(W) {
  const s = W.stats, par = W.L.parTime, rate = rulesOf(W.L.version || "opr-1").timePerS;
  const timeBonus = s.finished ? Math.max(0, Math.round((par - W.time) * rate)) : 0;
  const parts = { sats: s.coins + s.blocks * 5, stomps: s.stomps * 10 + (s.printers || 0) * 5, goal: s.finished ? 100 : 0, time: timeBonus, high: s.high ? 50 : 0 };
  const base = parts.sats + parts.stomps + parts.goal + parts.time + parts.high, clean = s.finished && s.hits === 0;
  return { parts, base, clean, par, total: Math.round(base * (clean ? 1.5 : 1)) };
}

return { scoreOf };
})();
__m["packages/orange-pill-run/src/sim/replay.js"] = (() => {
// Orange Pill Run - replay of an input log (kanban #3246). The log is the whole input of a run:
//   { v: the level's game version (L.version), presses: [[downStep, upStep], ...] }
// Jump is held at step s (s = W.f before the step, from 0) iff downStep <= s < upStep for some press.
// Presses are sorted, non-overlapping integers (down < up, next down > previous up). Presses that start after the
// run ended (flag or 180 s) are cut: they do not count. The browser records the same structure (client/src/main.js).
const { GAME_VERSION, VERSIONS, MAX_STEPS } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { newWorld, stepWorld } = __m["packages/orange-pill-run/src/sim/world.js"];
const { scoreOf } = __m["packages/orange-pill-run/src/sim/score.js"];

const MAX_PRESSES = MAX_STEPS;                 // more presses than steps cannot be real
const MAX_STEP_VALUE = 10_000_000;

// null when the log is well formed, else the reason; version = the level's (a log replays only on its own version)
function validateLog(log, version = GAME_VERSION) {
  if (!log || typeof log !== "object") return "log is not an object";
  if (log.v !== version || !Object.prototype.hasOwnProperty.call(VERSIONS, log.v)) return "wrong game version";
  const ps = log.presses;
  if (!Array.isArray(ps)) return "presses is not an array";
  if (ps.length > MAX_PRESSES) return "too many presses";
  let prevUp = -1;
  for (const pr of ps) {
    if (!Array.isArray(pr) || pr.length !== 2) return "a press is not [down, up]";
    const [d, u] = pr;
    if (!Number.isSafeInteger(d) || !Number.isSafeInteger(u) || d < 0 || u > MAX_STEP_VALUE) return "a press is not two step numbers";
    if (u <= d) return "a press ends before it starts";
    if (d <= prevUp) return "presses overlap or are not sorted";
    prevUp = u;
  }
  return null;
}

// a press list from a per-step jump function (the bot, a test script)
function recordLog(L, inputAt, { maxSteps = MAX_STEPS } = {}) {
  const W = newWorld(L), presses = []; let down = -1;
  while (!W.done && W.f < maxSteps) {
    const s = W.f, j = !!inputAt(W, s).jump;
    if (j && down < 0) down = s; else if (!j && down >= 0) { presses.push([down, s]); down = -1; }
    stepWorld(W, { jump: j });
  }
  if (down >= 0) presses.push([down, W.f]);
  return { log: { v: L.version || GAME_VERSION, presses }, W };
}

function resultOf(W) {
  const sc = scoreOf(W);
  return { total: sc.total, parts: sc.parts, clean: sc.clean, finished: W.stats.finished, steps: W.f, deaths: W.stats.hits, timeS: Math.round(W.time * 1000) / 1000 };
}

// runs a log on a fresh world of L; throws a TypeError for a malformed log or another game version
function runLog(L, log, { maxSteps = MAX_STEPS, onStep } = {}) {
  const bad = validateLog(log, L.version || GAME_VERSION); if (bad) throw new TypeError("runLog: " + bad);
  const ps = log.presses, W = newWorld(L); let i = 0;
  const cap = Math.min(maxSteps, MAX_STEPS);
  while (!W.done && W.f < cap) {
    const s = W.f;
    while (i < ps.length && ps[i][1] <= s) i++;
    const jump = i < ps.length && ps[i][0] <= s;
    stepWorld(W, { jump });
    if (onStep) onStep(W);
  }
  const r = resultOf(W);
  let cut = 0; for (const pr of ps) if (pr[0] >= W.f) cut++;
  r.cutPresses = cut;                                   // presses that start after the end of the run
  return r;
}

return { MAX_PRESSES, recordLog, resultOf, runLog, validateLog };
})();
__m["packages/orange-pill-run/src/sim/botscore.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run - THE BOT SCORE READ FROM A RUN'S OWN INPUTS (kanban #3274, #3332; moved here from server/opr-botscore.mjs by kanban #3987,
// spec §25A.8 "the bot score is a rule of the core, replayed, or it is not a rule"). Pure: no import outside src/sim, no clock, no crypto, so
// the game's core (core.js) runs it in the nodes' sandbox and every seat gets the same number from the same transcript. What is not read from
// the run itself (the page's telemetry, addresses, X accounts, other players' runs) is not here: server/opr-botscore.mjs adds it for the old
// service, and on the network it is not a rule.
//
//   runFeatures(sim, L, log)                  press timing, and the reactions to hazards measured on the replayed world
//   gridOf(presses)                           the step grid the presses sit on most
//   logSignals(presses)                       the #3249 signals of the log alone: regular, sameHold
//   scoreRun({ feat, flags, client, cross })  -> { score, reasons: [{ points, why }] }, reasons strongest first

// kanban #3987: no Math.sqrt and no ** here (test/sim.test.js): the square root is trig.js's, the same bits in every engine, as the world's
const { sqrtD } = __m["packages/orange-pill-run/src/sim/trig.js"];

// a run above this is held for review by the old service (never banned automatically)
const HOLD_ABOVE = 70;
// INHUMANLY PRECISE (kanban #3332): presses that go down and up on a fixed step grid (every k-th step, k 3-8) - a search or a script that acts
// every k steps. The real players' runs on test-1..5: at most 45 % of their press steps on one grid (k 3-8); the beam search's raw output: 100 %
const GRID_SHARE = 0.8;
const REACT_BEFORE = 30, REACT_AFTER = 40;   // a press belongs to a hazard when it goes down from 30 steps before to 40 after it showed

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => { if (xs.length < 2) return 0; const m = mean(xs); return sqrtD(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length); };
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const r3 = (x) => Math.round(x * 1000) / 1000;

/*
 * The run's own features. Hazard onsets: the steps where the world first puts a gap, a wall, spikes, a foe or a bill in the runner's way
 * (the scripted player's own look-ahead, sim.botInput, asked fresh each step), replayed with the run's presses.
 */
function runFeatures(sim, L, log) {
  const ps = (log && log.presses) || [];
  const holds = ps.map(([d, u]) => u - d), downs = ps.map(([d]) => d);
  const ipi = downs.slice(1).map((d, i) => d - downs[i]);
  const counts = new Map(); for (const h of holds) counts.set(h, (counts.get(h) || 0) + 1);
  const f = { n: ps.length, holdSd: r3(sd(holds)), holdKinds: counts.size, holdMode: holds.length ? r3(Math.max(...counts.values()) / holds.length) : null, ipiCv: ipi.length && mean(ipi) > 0 ? r3(sd(ipi) / mean(ipi)) : null, firstDown: ps.length ? ps[0][0] : null, ...gridOf(ps) };
  if (!sim || typeof sim.newWorld !== 'function' || typeof sim.stepWorld !== 'function' || typeof sim.botInput !== 'function' || !L) return f;
  const W = sim.newWorld(L), onsets = [];
  const cap = Math.min(sim.MAX_STEPS || 10800, 10800);
  let i = 0, before = false;
  while (!W.done && W.f < cap) {
    const s = W.f;
    let seen = false;
    if (!(W.p.dying > 0)) { try { seen = !!sim.botInput(W, { react: 0, jumpFrames: 2, billDist: 40 }).jump; } catch { seen = false; } }
    if (seen && !before) onsets.push(s);
    before = seen;
    while (i < ps.length && ps[i][1] <= s) i++;
    sim.stepWorld(W, { jump: i < ps.length && ps[i][0] <= s });
  }
  // each hazard: the press nearest to it in the window, its delay in steps (negative: pressed before it showed)
  const deltas = [];
  let j = 0;
  for (const o of onsets) {
    while (j < downs.length && downs[j] < o - REACT_BEFORE) j++;
    let best = null;
    for (let k = j; k < downs.length && downs[k] <= o + REACT_AFTER; k++) { const d = downs[k] - o; if (best === null || Math.abs(d) < Math.abs(best)) best = d; }
    if (best !== null) deltas.push(best);
  }
  f.hazards = onsets.length; f.reacted = deltas.length;
  f.exact = deltas.length ? r3(deltas.filter((d) => d === 0 || d === 1).length / deltas.length) : null;
  f.reactMedian = median(deltas); f.reactSd = r3(sd(deltas));
  return f;
}

/* The step grid the presses sit on most (kanban #3332): of every down and up step, the largest share in one residue class mod k (k 3-8), by
 *  its excess over chance (1/k). { gridK, gridShare } - gridK null for fewer than 12 presses. */
function gridOf(ps) {
  if (!Array.isArray(ps) || ps.length < 12) return { gridK: null, gridShare: null };
  const xs = ps.flat();
  let best = { gridK: null, gridShare: 0 }, bestEx = -1;
  for (let k = 3; k <= 8; k++) {
    const c = new Array(k).fill(0);
    for (const x of xs) c[((x % k) + k) % k]++;
    const share = Math.max(...c) / xs.length;
    if (share - 1 / k > bestEx + 1e-12) { bestEx = share - 1 / k; best = { gridK: k, gridShare: r3(share) }; }
  }
  return best;
}

/* The #3249 signals of a log's own presses (server/opr-service.mjs runSignals without the page's report): too regular, one hold length. */
function logSignals(ps) {
  const f = {};
  if (Array.isArray(ps) && ps.length >= 12) {
    const gaps = ps.slice(1).map((p, i) => p[0] - ps[i][0]);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = sqrtD(gaps.reduce((a, b) => a + (b - mean) * (b - mean), 0) / gaps.length);
    if (mean > 0 && sd / mean < 0.03) f.regular = true;
    if (new Set(ps.map(([d, u]) => u - d)).size === 1) f.sameHold = true;
  }
  return f;
}

/*
 * The likelihood of one run. feat: runFeatures; flags: the #3249 signals (regular, sameHold, hidden, sameLog, ipCrowd, tooFast); client: the page's
 * telemetry ({ t: { src: { touch, mouse, pen, key }, jit, taps, blur, hidden, hiddenMs, first, wd, auto, dc } }); cross: what the service knows across
 * runs { nearOther, repeatOwn, ipPlayers, devicePlayers, ageMs, botX }.
 */
function scoreRun({ feat = {}, flags = {}, client = {}, cross = {} } = {}) {
  const out = [];
  const add = (points, why) => out.push({ points, why });
  const t = client && client.t && typeof client.t === 'object' ? client.t : null;
  if (cross.botX) add(80, 'a known bot X account');
  if (t && t.wd) add(60, 'the browser says it is automated');
  else if (t && Array.isArray(t.auto) && t.auto.length) add(35, `automation hints in the browser (${t.auto.slice(0, 3).join(', ')})`);
  const src = t && t.src && typeof t.src === 'object' ? t.src : null;
  const events = src ? ['touch', 'mouse', 'pen', 'key'].reduce((a, k) => a + (Number(src[k]) || 0), 0) : null;
  if (t && events === 0 && (feat.n || 0) >= 3) add(50, `${feat.n} presses with no touch, mouse or key event`);
  if (t && Number(t.taps) >= 8 && t.jit != null && Number(t.jit) < 1) add(35, `${t.taps} taps on the same pixel`);
  if (feat.reacted >= 8 && feat.exact != null) {
    if (feat.exact >= 0.5) add(55, `inhumanly precise: ${Math.round(feat.exact * 100)} % of ${feat.reacted} hazards answered on the exact step`);
    else if (feat.exact >= 0.3) add(30, `${Math.round(feat.exact * 100)} % of ${feat.reacted} hazards answered on the exact step`);
    else if (feat.reactSd != null && feat.reactSd < 1.5 && feat.reactMedian != null && Math.abs(feat.reactMedian) <= 4) add(25, 'the same reaction time to every hazard');
  }
  if ((feat.n || 0) >= 12 && feat.gridK && feat.gridShare >= GRID_SHARE) add(75, `inhumanly precise: ${Math.round(feat.gridShare * 100)} % of the press steps on a ${feat.gridK}-step grid`);
  if (flags.sameHold || ((feat.n || 0) >= 12 && (feat.holdKinds <= 1 || feat.holdSd < 0.5))) add(35, `every press held exactly as long (${feat.n} presses)`);
  else if ((feat.n || 0) >= 12 && feat.holdMode >= 0.9) add(35, `${Math.round(feat.holdMode * 100)} % of ${feat.n} presses held exactly as long`);
  else if ((feat.n || 0) >= 20 && feat.holdKinds <= 2) add(15, 'press lengths of only two kinds');
  if (flags.regular || ((feat.n || 0) >= 12 && feat.ipiCv != null && feat.ipiCv < 0.03)) add(25, 'presses at machine-regular intervals');
  if (flags.sameLog) add(45, "the same inputs as another player's run");
  else if (cross.nearOther) add(40, `nearly the same inputs as ${cross.nearOther} other player${cross.nearOther > 1 ? "s'" : "'s"} run${cross.nearOther > 1 ? 's' : ''}`);
  if (cross.repeatOwn) add(35, 'repeats one of its own runs step for step');
  if (flags.tooFast) add(40, "sent faster than the run's game time");
  if (cross.ipPlayers >= 3 || flags.ipCrowd >= 3) add(15, `${Math.max(cross.ipPlayers || 0, flags.ipCrowd || 0)} players from one address`);
  // one phone model looks like every other of its kind (browser line, viewport): many players on one device class is a weak hint only
  if (cross.devicePlayers >= 5) add(5, `${cross.devicePlayers} players on one device type`);
  if (flags.hidden || (t && (Number(t.hidden) > 0 || Number(t.hiddenMs) > 0 || Number(t.blur) > 0))) add(10, 'the game tab was hidden or lost focus during the run');
  if (t && t.first != null && Number(t.first) >= 0 && Number(t.first) < 120 && (feat.n || 0) > 0) add(10, `first press ${Math.round(t.first)} ms after the level showed`);
  if (cross.ageMs != null && cross.ageMs < 10 * 60000 && cross.newNearby >= 3) add(15, `one of ${cross.newNearby} new players within minutes`);
  out.sort((a, b) => b.points - a.points);
  return { score: Math.min(100, out.reduce((a, r) => a + r.points, 0)), reasons: out };
}

/* The top three reasons as text. */
const topReasons = (s, n = 3) => (s && s.reasons ? s.reasons.slice(0, n).map((r) => r.why) : []);

return { GRID_SHARE, HOLD_ABOVE, gridOf, logSignals, runFeatures, scoreRun, topReasons };
})();
__m["packages/orange-pill-run/src/sim/core.js"] = (() => {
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
const { GAME_VERSION, VERSIONS, MAX_STEPS } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { buildLevel } = __m["packages/orange-pill-run/src/sim/level.js"];
const { newWorld, stepWorld } = __m["packages/orange-pill-run/src/sim/world.js"];
const { botInput, BOT_CONFIGS } = __m["packages/orange-pill-run/src/sim/bot.js"];
const { resultOf, recordLog, runLog } = __m["packages/orange-pill-run/src/sim/replay.js"];
const { runFeatures, logSignals, scoreRun, HOLD_ABOVE } = __m["packages/orange-pill-run/src/sim/botscore.js"];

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

const CORE = Object.freeze({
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
function sha256hex(bytes) {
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

return { CORE, sha256hex };
})();
__m["packages/orange-pill-run/client/src/labels.js"] = (() => {
// Orange Pill Run - where the floating texts go (kanban #3251, owner 2026-11-22: "Die Labels kommen oft vor der Figur und man sieht dann
// nicht, was vor einem ist"). Pure layout in canvas CSS pixels, no drawing and no world state: the renderer measures the texts, asks here
// for their boxes and draws them; the tests ask the same functions. The rule every box keeps: nothing in the AHEAD zone - the 6 columns
// in front of the runner, at his height.

const AHEAD_COLS = 6;
const POP_LIFE = 48;              // a popup lives 48 steps = 0.8 s (60 steps a second), whatever the simulation's own fx timer says
const POP_RISE = 0.6;             // px per step it drifts up
const HINT_LIFE = 300, HINT_GAP = 320;

// the runner as drawn: { x: left, w: width, top, bottom } in CSS px; col: one column in CSS px
function aheadZone(runner, col) {
  const x0 = runner.x + runner.w;
  return { x0, x1: x0 + AHEAD_COLS * col, y0: runner.top, y1: runner.bottom };
}
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const popSize = (small) => (small ? 12 : 16);

// pops: [{ text, w (measured at popSize), age (steps since it appeared) }], oldest first. Each one sits above the runner's head and
// BEHIND him (its right edge at his middle), the newest lowest, the older ones stacked above it, drifting up and fading out by POP_LIFE.
// A text too wide for the room behind him is pushed right to the canvas edge and lifted a whole column above his head.
function layoutPops(pops, runner, col, small) {
  const size = popSize(small), h = Math.round(size * 1.35), zone = aheadZone(runner, col), out = [];
  const live = pops.filter((p) => p.age >= 0 && p.age < POP_LIFE);
  let stack = 0;
  for (let i = live.length - 1; i >= 0; i--) {
    const p = live[i], w = p.w + 6;
    let x1 = runner.x + runner.w / 2 - 2, x0 = x1 - w, lift = 6;
    if (x0 < 4) { x0 = 4; x1 = x0 + w; lift = col + 6; }
    const y1 = runner.top - lift - p.age * POP_RISE - stack, y0 = y1 - h;
    stack += h + 2;
    const r = { text: p.text, size, x0, x1, y0, y1, alpha: Math.min(1, (p.age + 1) / 5, (POP_LIFE - p.age) / 18), ref: p.ref };
    if (!overlaps(r, zone)) out.push(r);
  }
  return out;
}

// the one first-sight hint: a box in the HUD band's lower edge, centred. If the runner is up there himself (a high jump with the whole
// world on screen), it waits instead of covering what is in front of him.
function layoutHint(w, cssW, hudTop, runner, col) {
  const bw = w + 20, x0 = Math.max(8, cssW / 2 - bw / 2), r = { x0, x1: Math.min(cssW - 8, x0 + bw), y0: hudTop + 4, y1: hudTop + 32 };
  return overlaps(r, aheadZone(runner, col)) ? null : r;
}

// the first-sight schedule (renderer-owned, never on the world): a kind is shown once a run, one at a time, HINT_GAP steps apart.
// seen: an object the renderer keeps per run; returns the age of `key`'s hint, or -1 if it is not on now.
function hintAge(seen, key, f, onScreen) {
  const s = seen[key];
  if (s === undefined) { if (onScreen && f >= (seen.next || 0)) { seen[key] = f; seen.next = f + HINT_GAP; } return -1; }
  const age = f - s; return age >= 0 && age < HINT_LIFE ? age : -1;
}

// the HUD's free room for the power-up timers (#3251: "MOON BOOTS 10 s" in the pill row, no more text over the play band)
// slots: [{ x, y, end }], items: [{ full, short, wFull, wShort }] at the pill font; returns [{ text, x, y, w }] or null where none fit
function layoutTimers(slots, items, padX, gap) {
  const room = slots.map((s) => ({ ...s }));
  return items.map((it) => {
    for (const [text, tw] of [[it.full, it.wFull], [it.short, it.wShort]]) {
      const w = tw + padX, s = room.find((r) => r.end - r.x >= w);
      if (s) { const out = { text, x: s.x, y: s.y, w }; s.x += w + gap; return out; }
    }
    return null;
  });
}

return { AHEAD_COLS, POP_LIFE, POP_RISE, HINT_LIFE, aheadZone, overlaps, popSize, layoutPops, layoutHint, hintAge, layoutTimers };
})();
__m["packages/orange-pill-run/client/src/screens.js"] = (() => {
// Orange Pill Run - what the intro and result screens say (kanban #3251, #3265). Pure: the models are made from the service's answers and the
// wallet's state, so node tests check every line and every reason the Play button is off; main.js only puts them on the page.

const fmtSats = (n) => Math.max(0, Math.floor(Number(n) || 0)).toLocaleString("en-US");
function fmtLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? h + " h " + m + " min" : m ? m + " min " + x + " s" : x + " s";
}
const fmtTime = (t) => (Number.isFinite(Number(t)) ? Number(t).toFixed(1) + " s" : "-");

/**
 * THE PLAYER'S OWN ROW (kanban #3277, #3280): names are not proof of anything - matched by the row's key (GET /board's `key`, GET /me's `rowKey`),
 * or its pubkey where a row carries one; never by name.
 */
const isMine = (r, me) => !!(r && me && ((r.player && me.pubkey) ? r.player === me.pubkey : (r.key && me.rowKey) ? r.key === me.rowKey : false));

/** The player's own best run of the round and its rank on the board (rows of GET /board, the player's own row by its key from GET /me). */
function myBest(me, board) {
  const runs = ((me && me.attempts) || []).filter((a) => a && a.state === "scored" && a.score && Number.isFinite(a.score.total));
  if (!runs.length) return null;
  runs.sort((a, b) => (b.score.total - a.score.total) || (a.score.timeS - b.score.timeS));
  const best = runs[0];
  const row = (board || []).find((r) => isMine(r, me));
  return { total: best.score.total, timeS: best.score.timeS, attempt: best.attempt, rank: row ? row.rank : null };
}

/**
 * The intro: { line, best, pot, attempts, mine, left, button: { label, disabled, why }, practice }.
 * wallet: { pubkey, balance: { sats } | null, welcomeComing } or null (no Arena page around the game: practice only).
 */
/**
 * THE RUNS THIS PLAYER OPENED IN THE ROUND (#3251): GET /me's count, and never fewer than the runs it lists plus the ones this tab opened since
 * (opened: attempt ids from POST /attempt) - a /me read before the run, or one that did not answer, must not show the run as not made.
 */
function usedOf(me, opened = []) {
  const ids = new Set(((me && me.attempts) || []).map((a) => a && a.attempt).filter(Boolean));
  for (const a of opened || []) if (a) ids.add(a);
  return Math.max(me ? Number(me.used || 0) : 0, ids.size);
}

/**
 * THE INTRO'S LEADERBOARD (#3251, owner 2026-11-22): the top 10 as { rank, name, score, time, me }, the player's own row marked; a player
 * placed below the 10 gets their row after them (own), behind a divider. me: GET /me (its name); board: GET /board's rows.
 */
const INTRO_TOP = 10;
function introBoard(board, me, n = INTRO_TOP) {
  const rows = (board || []).map((r) => ({ rank: String(r.rank), name: String(r.name || ""), score: fmtSats(r.score), time: fmtTime(r.timeS), me: isMine(r, me) }));
  const top = rows.slice(0, n), own = rows.slice(n).find((r) => r.me) || null;
  return { rows: top, own, empty: top.length ? null : "No run yet - be the first" };
}

/** A FREE ROUND (kanban #3273, owner 2026-11-22): entry 0 - no wallet, no balance, no faucet. Nothing paid since kanban #3927 (owner 2026-11-28). */
const isFree = (round) => !!round && !(Number(round.entrySats) > 0);
const FREE_LABEL = "Play · free";
function introModel({ round, me, board, wallet, nowMs = Date.now(), loading = false, opened = [], top = INTRO_TOP }) {
  const m = { line: "Run yesterday's Bitcoin chart. Tap to jump. Don't fall.", practice: false };
  if (!wallet) {
    m.practice = true;
    m.button = { label: "Practice run (free)", disabled: false, why: "Open the game in the Arena to play the daily round." };
    return m;
  }
  // #3251: until the first GET /round has answered, the intro does not say "no round" (it showed for a second before the round loaded)
  // the game is free (#3273): until a round says otherwise the button says so
  if (!round && loading) {
    m.button = { label: FREE_LABEL, disabled: true, why: "Loading the round …" };
    return m;
  }
  if (!round) {
    m.button = { label: FREE_LABEL, disabled: true, why: "No round is open right now." };
    return m;
  }
  const free = isFree(round), entry = free ? 0 : Number(round.entrySats), max = Number(round.maxAttempts || 5);
  m.free = free;
  // kanban #3927 (owner 2026-11-28): the game pays nothing any more - the intro names no reward
  m.tag = (round.test ? "TEST " : "DAY ") + (round.number || "");
  m.best = round.best ? fmtSats(round.best.score) + " in " + fmtTime(round.best.timeS) + " by " + round.best.name : "No run yet - be the first";
  const used = usedOf(me, opened);
  m.attempts = "Your attempts: " + used + " of " + max;
  const mine = me ? myBest(me, board) : null;
  m.mine = mine ? "Your best: " + fmtSats(mine.total) + (mine.rank ? " · rank " + mine.rank : "") : "Your best: no run yet";
  m.left = round.phase === "soon" ? "Opens in " + fmtLeft(round.startMs - nowMs) : "Time left: " + fmtLeft(round.endMs - nowMs);
  // the same lines as label and value, for the intro's grid; the owner 2026-11-22: no pot line on the intro, the top 10 instead of "Current best"
  m.facts = [[round.phase === "soon" ? "Opens in" : "Time left", m.left.replace(/^(Opens in|Time left:) /, ""), "f3"],
    ["Your attempts", used + " of " + max, "f3"], ["Your best", mine ? fmtSats(mine.total) + (mine.rank ? " · #" + mine.rank : "") : "no run yet", "f3"]];
  m.board = introBoard(board, me, top);
  const label = FREE_LABEL;   // kanban #4061: free only - no fee is named
  const off = (why) => (m.button = { label, disabled: true, why });
  const pay = free ? { state: "ok", need: 0 } : payableOf(wallet, entry);
  if (!free) off("This round is not served: the game is free.");   // kanban #4061: a round naming a fee is not played
  else if (round.phase === "ended") off("This round has ended.");
  else if (round.phase === "last-call") off("No new attempts in the last 5 minutes of a round.");
  else if (round.phase === "soon") off("The round opens in " + fmtLeft(round.startMs - nowMs) + ".");
  else if (round.phase !== "open") off("The round is being prepared - it opens once its level is posted on chain.");
  else if (used >= max) off("All " + max + " attempts of this round are used.");
  else if (!wallet.pubkey) off(free ? "Signing you in …" : "Your Arena wallet is opening …");
  // A NEW, EMPTY WALLET PLAYS AT ONCE (kanban #3265): its welcome sats are on their way and pay the entry in the background; so do sats
  // merging in from another wallet and a faucet top-up (#3251)
  else if (pay.state === "short") {
    off(wallet.canTopUp ? "You need about " + fmtSats(pay.need) + " sats - get 300 free sats" : "Your balance is too low: you need about " + fmtSats(pay.need) + " testnet sats (the entry and the payment's fee).");
    if (wallet.canTopUp) m.topUp = { label: "Get 300 free sats" };
  }
  else m.button = { label, disabled: false, why: pay.state === "coming" ? (wallet.welcomeComing ? "Your welcome sats are on their way" : "Your sats are on their way") + " - they pay the entry while you play." : "" };
  return m;
}

/**
 * CAN THE WALLET PAY AN ENTRY (kanban #3251): { state: 'ok' | 'coming' | 'short' | 'unknown', need }. A Lightning payment leaves from one
 * federation and costs the gateway's fee on top: balance.payable (what the best federation can send after the fees) when the page has read
 * it, else balance.best (or sats) less a guessed fee. Sats on their way (the welcome, a top-up, sats merging in) let the run start - the entry
 * is paid in the background once they land (#3265).
 */
const FEE_GUESS_SATS = 3;
function payableOf(wallet, entry = 100) {
  const b = wallet && wallet.balance;
  if (!b) return { state: wallet && (wallet.welcomeComing || wallet.topUpComing) ? "coming" : "unknown", need: entry + FEE_GUESS_SATS };
  const best = Number.isFinite(Number(b.best)) && b.best != null ? Number(b.best) : Number(b.sats) || 0;
  const payable = b.payable == null || !Number.isFinite(Number(b.payable)) ? null : Number(b.payable);
  // the wallet's withdrawableMsat leaves the gateway's fee out when no gateway is named (measured on stage: 3,000 held, 3,000 "payable"),
  // so the guessed fee is the least taken
  const fee = Math.max(FEE_GUESS_SATS, payable !== null && best > 0 ? best - payable : 0);
  const need = entry + fee;
  if (best >= need) return { state: "ok", need };
  const coming = Number(b.coming) || 0;
  if (wallet.welcomeComing || wallet.topUpComing || (coming > 0 && best + coming >= need)) return { state: "coming", need };
  return { state: "short", need };
}

/** What the result screen says about the entry (kanban #3265). */
function entryLine(entry, why) {
  if (entry === "paid") return { kind: "ok", text: "Entry paid - this run counts." };
  if (entry === "not-paid") return { kind: "bad", text: "Entry not paid - this run does not count." + (why ? " (" + why + ")" : "") };
  if (entry === "practice") return { kind: "", text: "Practice run - not sent." };
  if (entry === "free") return { kind: "", text: "" };   // a free round has no entry to speak of (#3273)
  return { kind: "wait", text: "Waiting for your entry - the run counts once the 100 sats are paid." };
}

/**
 * The result: { title, entry, rows: [[label, value]], total, rank, beat, left, facts }.
 * res: the run (resultOf); before/after: myBest() before and after the run; me: GET /me after it.
 */
function resultModel({ res, parTime, timePerS = 20, entry, entryWhy, before, after, me, max = 5, mode = "play", submitWhy = null, opened = [], round = null, nowMs = Date.now() }) {
  const out = {};
  out.title = mode === "replay" ? "Replay: " + (res.finished ? "flag in " + fmtTime(res.timeS) : "time is up") : res.finished ? "Flag reached in " + fmtTime(res.timeS) : "Time is up";
  out.entry = entryLine(entry, entryWhy);
  const p = res.parts || {};
  out.rows = [["Sats (coins and ₿ blocks)", p.sats], ["Shitcoins stomped × 10", p.stomps], ["Flag reached", p.goal], ["Time bonus (" + timePerS + " per second under " + parTime + " s)", p.time], ["Day high", p.high]];
  if (res.clean) out.rows.push(["No hits", "×1.5"]);
  out.total = res.total;
  if (mode !== "play") return out;
  if (submitWhy) out.refused = "The service did not take this run: " + submitWhy;
  out.rank = after && after.rank ? "Rank " + after.rank + " after this run" : entry === "paid" || entry === "free" ? "Not on the board yet" : null;
  out.beat = !before ? (after ? "Your first score of the round" : null) : res.total > before.total ? "New best - you beat your " + fmtSats(before.total) : "Your best stays " + fmtSats(before.total);
  if (me) out.left = "Attempts left: " + Math.max(0, max - usedOf(me, opened)) + " of " + max;   // #3251: this run counts, whatever /me said before it
  // the three facts in one row: "Rank 2 · best 218 · 95 of 99 left"
  if (me) { const best = Math.max(after ? after.total : 0, before ? before.total : 0);
    out.facts = [after && after.rank ? "Rank " + after.rank : "Not ranked yet", best > 0 ? "best " + fmtSats(best) : null, Math.max(0, max - usedOf(me, opened)) + " of " + max + " left"].filter(Boolean).join(" · "); }
  return out;
}

/** The leaderboard rows: [[rank, name, score, time]] */
const boardRows = (board, me = null) => (board || []).map((r) => ({ rank: String(r.rank), name: String(r.name || ""), score: fmtSats(r.score), time: fmtTime(r.timeS), replay: r.replay || null, me: isMine(r, me) }));

/**
 * THE CHART'S PRICE, ONE LINE FOR THE INTRO AND THE RUN (kanban #3793, feedback #518: the intro said "BTC $59,014 ▼ 4.7% in 24 h" and the run
 * a few seconds later "BTC $59,741 24 h -2.4%"). The intro read the practice chart built into the page (an older day), the run the round's
 * own day - both said "24 h", as if it were today's live price. Both now read the chart they show the same way: its last close, its move
 * from the first candle's open to the last close, and the UTC day it is from, so two different charts are told apart by their day.
 * `candles`: [[t, o, h, l, c], ...] (t in s) or the level's meta [{ t, o, c }, ...]. Null when there is no chart.
 */
function chartPrice(candles) {
  const cs = Array.isArray(candles) ? candles : [];
  if (!cs.length) return null;
  const pick = (x) => (Array.isArray(x) ? { t: x[0], o: x[1], c: x[4] } : { t: x.t, o: x.o, c: x.c });
  const first = pick(cs[0]), last = pick(cs[cs.length - 1]);
  const open = Number(first.o), close = Number(last.c);
  if (!(open > 0) || !(close > 0)) return null;
  const change = (close - open) / open * 100;
  const d = new Date(Number(first.t) * 1000);
  const day = Number.isFinite(d.getTime()) ? d.getUTCDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()] : "";
  const usd = "$" + Math.round(close).toLocaleString("en-US");
  const move = (change >= 0 ? "▲ " : "▼ ") + Math.abs(change).toFixed(1) + "%";
  return { close, change, day, usd, move, up: change >= 0, text: "BTC " + usd + "  " + (day ? day + " " : "") + move };
}

return { fmtSats, fmtLeft, fmtTime, isMine, myBest, usedOf, INTRO_TOP, introBoard, isFree, FREE_LABEL, introModel, FEE_GUESS_SATS, payableOf, entryLine, resultModel, boardRows, chartPrice };
})();
__m["packages/orange-pill-run/client/src/render.js"] = (() => {
// Orange Pill Run - the renderer (kanban #3246), moved unchanged from the prototype
// (marketing/print/game-mockups/orange-pill-run.html). It only reads the world; drawing may use Math.sin etc.
const { T, ROWS, VH, PW, PH, TILE, isSolid, PW_INFO, PW_ORDER } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { tileAt } = __m["packages/orange-pill-run/src/sim/world.js"];
const { scoreOf } = __m["packages/orange-pill-run/src/sim/score.js"];
const { layoutPops, layoutHint, hintAge, layoutTimers, aheadZone, popSize, HINT_LIFE } = __m["packages/orange-pill-run/client/src/labels.js"];
const { chartPrice } = __m["packages/orange-pill-run/client/src/screens.js"];

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const COL = { text: css("--text") || "#f6ece4", soft: css("--soft") || "#c8bab2", dim: css("--dim") || "#8c8086", btc: css("--btc") || "#f7931a", gold: css("--gold") || "#ffd166", blue: css("--blue") || "#58a6ff", green: css("--green") || "#3fb950", red: css("--red") || "#f85149" };
const FONT = css("--display") || "system-ui, sans-serif";
const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");
const hhmm = (t) => new Date(t * 1000).toISOString().slice(11, 16);

// ---------- rendering: smooth, lit, high resolution ----------
// Everything is drawn in world units through one transform, at the screen's full resolution. Light comes from
// the moon (upper right) and from glowing objects; gradients give volume, soft shadows and glows give depth.
const cv = document.getElementById("cv"), ctx = cv.getContext("2d");
let cssW = 800, cssH = 450, dpr = 1, zoom = 1, viewW = 600, viewH = 336, camX = 0, camY = 0, R = 1;
// kanban #3270: the HUD (stat pills, price line, mini chart) and the entry pill sit over the top of the canvas. The play band is
// the canvas below them; zoom and the vertical camera are taken from that band, never from the whole canvas height.
let hudTop = 0, hudTopPill = 0, camW = null;
const PAD = 10, PILL_H = 26;
const OUT = "rgba(20,10,8,.55)";
const mk = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const hash = (a, c) => { let h = (a * 374761393 + c * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
let ASSET = {};
function fit() {
  const st = document.getElementById("stage"); cssW = Math.max(240, st.clientWidth); cssH = Math.max(180, st.clientHeight);
  dpr = window.devicePixelRatio || 1; cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr); cv.style.width = cssW + "px"; cv.style.height = cssH + "px";
  // the HUD's rows as drawHud lays them out: narrow = three rows (stats, price, mini chart), wide = one row beside the mini chart
  // between 600 and 900 px (a phone held sideways) the stats and the price fill the first row; the mini chart goes on the second, lower
  const small = cssW < 600, mid = !small && cssW < 900, h = (small ? 15 : 18) + 14, mh = mid ? 40 : 58;
  const hudBottom = small ? PAD + h + 6 + h + 6 + mh : mid ? PAD + h + 6 + mh : PAD + Math.max(h, mh);
  const pillY = small ? hudBottom + 6 : PAD + h + 6;     // the entry pill: under the mini chart (narrow), under the stat pills (wide)
  hudTop = hudBottom + 6; hudTopPill = Math.max(hudTop, pillY + PILL_H + 6);
  const pl = document.getElementById("pill");
  if (pl) Object.assign(pl.style, small ? { top: pillY + "px", left: "50%", transform: "translateX(-50%)", maxWidth: (cssW - 2 * PAD) + "px" }
    : { top: pillY + "px", left: PAD + "px", transform: "none", maxWidth: (mid ? cssW - Math.min(360, cssW * .5) - 4 * PAD : Math.max(160, cssW - 440 - 2 * PAD)) + "px" });
  // zoom from the play band: about 62 % of the world's height in the band, and at most 15 columns across a phone (25 on a wide screen)
  const band = Math.max(120, cssH - hudTop);
  zoom = Math.max(.85, Math.min(band / (VH * 0.62), cssW / ((small ? 15 : 25) * T)));
  viewW = cssW / zoom; viewH = cssH / zoom; R = dpr * zoom; camW = null;
  buildAssets();
}
// ---- pre-rendered textures and backdrops, rebuilt on resize at the screen's resolution ----
function buildAssets() {
  ASSET = {};
  // dirt pattern
  const dirt = mk(96 * R, 96 * R), g = dirt.getContext("2d"); g.scale(R, R);
  const dg = g.createLinearGradient(0, 0, 0, 96); dg.addColorStop(0, "#4a2c22"); dg.addColorStop(1, "#2e1913"); g.fillStyle = dg; g.fillRect(0, 0, 96, 96);
  for (let i = 0; i < 140; i++) { const x = hash(i, 1) * 96, y = hash(i, 2) * 96, r = .6 + hash(i, 3) * 2.2; g.fillStyle = hash(i, 4) > .5 ? "rgba(120,80,56,.55)" : "rgba(10,4,2,.35)"; g.beginPath(); g.ellipse(x, y, r * 1.4, r, hash(i, 5) * 3, 0, 7); g.fill(); }
  for (let i = 0; i < 8; i++) { const x = hash(i, 9) * 96, y = hash(i, 8) * 96; const sg = g.createRadialGradient(x - 1, y - 1, 0, x, y, 4); sg.addColorStop(0, "#9a7a62"); sg.addColorStop(1, "#4a3024"); g.fillStyle = sg; g.beginPath(); g.ellipse(x, y, 4, 3, 0, 0, 7); g.fill(); }
  ASSET.dirt = ctx.createPattern(dirt, "repeat");
  // bricks pattern (48 x 48)
  const br = mk(48 * R, 48 * R), b = br.getContext("2d"); b.scale(R, R); b.fillStyle = "#2a1612"; b.fillRect(0, 0, 48, 48);
  for (let r = 0; r < 4; r++) for (let c = -1; c < 3; c++) { const x = c * 24 + (r % 2 ? 12 : 0) + 1, y = r * 12 + 1, w = 22, h = 10;
    const bg2 = b.createLinearGradient(0, y, 0, y + h); const base = hash(r * 7 + c, 3) * 20; bg2.addColorStop(0, `rgb(${190 + base},${100 + base / 2},${62})`); bg2.addColorStop(1, `rgb(${120 + base},${54},${34})`);
    b.fillStyle = bg2; b.beginPath(); b.roundRect ? b.roundRect(x, y, w, h, 1.5) : b.rect(x, y, w, h); b.fill(); b.fillStyle = "rgba(255,230,200,.18)"; b.fillRect(x + 1, y + 1, w - 2, 1.2); }
  ASSET.brick = ctx.createPattern(br, "repeat");
  // soft clouds
  ASSET.clouds = [0, 1, 2].map((k) => { const w = 260, h = 90, c = mk(w * R, h * R), cg = c.getContext("2d"); cg.scale(R, R); cg.filter = "blur(" + 7 + "px)";
    for (let i = 0; i < 9; i++) { const x = 30 + hash(k, i) * 200, y = 40 + (hash(i, k) - .5) * 26, r = 18 + hash(k + 3, i) * 26; const gg = cg.createRadialGradient(x, y - r * .3, 2, x, y, r); gg.addColorStop(0, "rgba(255,200,170,.22)"); gg.addColorStop(1, "rgba(120,70,110,0)"); cg.fillStyle = gg; cg.beginPath(); cg.arc(x, y, r, 0, 7); cg.fill(); }
    return c; });
  // skyline strip (repeats)
  const SW = 1400, SH = 260, sk = mk(SW * R, SH * R), s = sk.getContext("2d"); s.scale(R, R);
  for (let i = 0; i < 46; i++) { const w = 22 + hash(i, 1) * 34, x = (i * 31 + hash(i, 2) * 12) % SW, h = 60 + hash(i, 3) * 150, y = SH - h;
    const bgr = s.createLinearGradient(x, 0, x + w, 0); bgr.addColorStop(0, "#1d1026"); bgr.addColorStop(1, "#140a1b"); s.fillStyle = bgr; s.fillRect(x, y, w, h);
    s.fillStyle = "rgba(255,190,120,.07)"; s.fillRect(x, y, 2, h);
    for (let r = y + 6; r < SH - 6; r += 8) for (let c = x + 4; c < x + w - 4; c += 6) { const v = hash(i * 131 + r, c); if (v > .78) { s.fillStyle = v > .95 ? "rgba(247,147,26,.85)" : "rgba(255,214,160,.38)"; s.fillRect(c, r, 3, 4); } }
    if (i % 13 === 4) { s.save(); s.shadowColor = "#f7931a"; s.shadowBlur = 14; s.fillStyle = "#f7931a"; s.beginPath(); s.arc(x + w / 2, y - 16, 9, 0, 7); s.fill(); s.restore(); s.fillStyle = "#2a1408"; s.font = "700 12px " + FONT; s.textAlign = "center"; s.textBaseline = "middle"; s.fillText("₿", x + w / 2, y - 15); s.fillStyle = "#2a1a30"; s.fillRect(x + w / 2 - 1, y - 8, 2, 8); } }
  ASSET.skyline = sk; ASSET.skylineW = SW; ASSET.skylineH = SH;
}
const W2S = () => ctx.setTransform(R, 0, 0, R, -camX * R, -camY * R);
const SCR = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
function rr(x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); }
function glow(color, blur, fn) { ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = blur * R; fn(); ctx.restore(); }

// ---- backdrop ----
const STARS = Array.from({ length: 160 }, (_, i) => [hash(i, 1), hash(i, 2), hash(i, 3)]);
let L0 = null;
function drawBackdrop(f) {
  SCR(); const sky = ctx.createLinearGradient(0, 0, 0, cssH);
  sky.addColorStop(0, "#0a0716"); sky.addColorStop(.45, "#1d1032"); sky.addColorStop(.75, "#4a1d3a"); sky.addColorStop(.92, "#8a3a26"); sky.addColorStop(1, "#b5561a");
  ctx.fillStyle = sky; ctx.fillRect(0, 0, cssW, cssH);
  STARS.forEach(([a, b2, k]) => { const x = ((a * cssW * 1.6 - camX * zoom * .02) % cssW + cssW) % cssW, y = b2 * cssH * .55; ctx.globalAlpha = .25 + .6 * Math.abs(Math.sin(f / 50 + k * 30)); ctx.fillStyle = "#fff6e0"; ctx.fillRect(x, y, k > .85 ? 2 : 1.2, k > .85 ? 2 : 1.2); });
  ctx.globalAlpha = 1;
  // moon
  const mx = cssW * .8 - camX * zoom * .01, my = cssH * .16, mr = Math.min(cssW, cssH) * .07;
  const halo = ctx.createRadialGradient(mx, my, mr * .8, mx, my, mr * 4); halo.addColorStop(0, "rgba(255,215,150,.35)"); halo.addColorStop(1, "rgba(255,215,150,0)"); ctx.fillStyle = halo; ctx.fillRect(mx - mr * 4, my - mr * 4, mr * 8, mr * 8);
  const mg = ctx.createRadialGradient(mx - mr * .35, my - mr * .35, mr * .1, mx, my, mr); mg.addColorStop(0, "#fff8e6"); mg.addColorStop(.7, "#f4dca8"); mg.addColorStop(1, "#d8b478"); ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(mx, my, mr, 0, 7); ctx.fill();
  [[-.3, .2, .18], [.35, -.25, .12], [.15, .4, .1]].forEach(([dx, dy, r]) => { ctx.fillStyle = "rgba(180,140,90,.25)"; ctx.beginPath(); ctx.arc(mx + dx * mr, my + dy * mr, r * mr, 0, 7); ctx.fill(); });
  ctx.globalAlpha = .18; ctx.fillStyle = "#a06a2a"; ctx.font = "700 " + Math.round(mr * 1.1) + "px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("₿", mx + mr * .05, my + mr * .05); ctx.globalAlpha = 1;
  // drifting clouds
  ASSET.clouds.forEach((c, i) => { const w = c.width / dpr, h = c.height / dpr, x = ((i * 420 - camX * zoom * .08 - f * .15 * (i + 1)) % (cssW + w) + cssW + w) % (cssW + w) - w, y = cssH * (.12 + i * .1); ctx.drawImage(c, x, y, w, h); });
  // the day's chart across the sky: faint glowing candles
  if (L0) { const m = L0.meta, hi = Math.max(...m.map((c) => c.h)), lo = Math.min(...m.map((c) => c.l)), span = cssW * 1.5, x0 = cssW * .04 - camX * zoom * .05, top = cssH * .2, h = cssH * .24, cw = span / m.length;
    const py = (pp) => top + (hi - pp) / (hi - lo || 1) * h;
    ctx.save(); m.forEach((c, i) => { const x = x0 + i * cw; if (x < -10 || x > cssW + 10) return; const col = c.green ? "rgba(86,211,100," : "rgba(255,123,114,";
      ctx.fillStyle = col + ".16)"; ctx.fillRect(x + cw * .45, py(c.h), Math.max(1, cw * .1), Math.max(1, py(c.l) - py(c.h)));
      ctx.shadowColor = c.green ? "#3fb950" : "#f85149"; ctx.shadowBlur = 5; ctx.fillStyle = col + ".22)"; ctx.fillRect(x + cw * .2, py(Math.max(c.o, c.c)), cw * .6, Math.max(1.5, py(Math.min(c.o, c.c)) - py(Math.max(c.o, c.c)))); ctx.shadowBlur = 0; }); ctx.restore(); }
  // mountains with haze
  const base = (VH - camY) * zoom;
  [[.12, "#2a1734", 110, 46], [.22, "#21122a", 80, 34]].forEach(([par, col, hgt, amp]) => { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, cssH);
    for (let x = 0; x <= cssW + 20; x += 16) { const wx = (x / zoom + camX * par); ctx.lineTo(x, base - (hgt + amp * Math.sin(wx / 140) + amp * .5 * Math.sin(wx / 53)) * zoom); } ctx.lineTo(cssW, cssH); ctx.fill(); });
  // skyline
  const sw = ASSET.skylineW * zoom, sh = ASSET.skylineH * zoom, off = ((camX * zoom * .35) % sw + sw) % sw;
  for (let x = -off; x < cssW; x += sw) ctx.drawImage(ASSET.skyline, x, base - sh - 44 * zoom, sw, sh);
  // near hills and haze
  ctx.fillStyle = "#150a10"; ctx.beginPath(); ctx.moveTo(0, cssH); for (let x = 0; x <= cssW + 20; x += 12) { const wx = x / zoom + camX * .6; ctx.lineTo(x, base - (28 + 10 * Math.sin(wx / 70) + 5 * Math.sin(wx / 23)) * zoom); } ctx.lineTo(cssW, cssH); ctx.fill();
  const hz = ctx.createLinearGradient(0, base - 140 * zoom, 0, base); hz.addColorStop(0, "rgba(181,86,26,0)"); hz.addColorStop(1, "rgba(181,86,26,.18)"); ctx.fillStyle = hz; ctx.fillRect(0, base - 140 * zoom, cssW, 140 * zoom);
}

// ---- terrain ----
function drawCandle(m, f) {
  const x = m.x0 * T, w = 3 * T, top = m.top * T, bodyB = (m.bottom + 1) * T, bot = 12 * T, g = m.green;
  const c1 = g ? ["#0f4a22", "#2ea043", "#5fe07a", "#1a7f37", "#0b3518"] : ["#5a1214", "#c8302e", "#ff7f78", "#a12a28", "#3e0c0e"];
  // stem below the body
  let sg = ctx.createLinearGradient(x, 0, x + w, 0); sg.addColorStop(0, g ? "#0c2814" : "#2a0c0d"); sg.addColorStop(.35, g ? "#1d4a2a" : "#4d1a1c"); sg.addColorStop(1, g ? "#081a0d" : "#1c0809");
  ctx.fillStyle = sg; ctx.fillRect(x + 2, bodyB, w - 4, bot - bodyB);
  ctx.fillStyle = "rgba(255,255,255,.04)"; for (let y = bodyB + 8; y < bot; y += 16) ctx.fillRect(x + 2, y, w - 4, 1);
  // glossy body
  const bg = ctx.createLinearGradient(x, 0, x + w, 0); bg.addColorStop(0, c1[0]); bg.addColorStop(.18, c1[1]); bg.addColorStop(.34, c1[2]); bg.addColorStop(.55, c1[1]); bg.addColorStop(.85, c1[3]); bg.addColorStop(1, c1[4]);
  glow(g ? "rgba(63,185,80,.45)" : "rgba(248,81,73,.45)", 16, () => { rr(x + 1, top, w - 2, bodyB - top, 5); ctx.fillStyle = bg; ctx.fill(); });
  const vg = ctx.createLinearGradient(0, top, 0, bodyB); vg.addColorStop(0, "rgba(255,255,255,.25)"); vg.addColorStop(.25, "rgba(255,255,255,0)"); vg.addColorStop(1, "rgba(0,0,0,.25)");
  rr(x + 1, top, w - 2, bodyB - top, 5); ctx.fillStyle = vg; ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.35)"; rr(x + w * .22, top + 4, 4, Math.max(4, bodyB - top - 10), 2); ctx.fill();
  ctx.fillStyle = g ? "#a8ffb8" : "#ffc2bd"; rr(x + 3, top, w - 6, 3, 1.5); ctx.fill();
  // wick: a glowing filament
  if (m.wick < m.top) glow(g ? "#56d364" : "#ff7b72", 10, () => { ctx.strokeStyle = g ? "#b6ffc4" : "#ffd0cc"; ctx.lineWidth = 2.4; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(x + w / 2, m.wick * T + 6); ctx.lineTo(x + w / 2, top); ctx.stroke(); });
}
function drawPlateau(x0, x1, top, L) {     // columns x0..x1 inclusive, a polished stone shelf with faint candles on its face
  const x = x0 * T, w = (x1 - x0 + 1) * T, y = top * T, bot = 12 * T;
  const fg = ctx.createLinearGradient(0, y, 0, bot); fg.addColorStop(0, "#3a2c4a"); fg.addColorStop(.15, "#2a2036"); fg.addColorStop(1, "#160f1e"); ctx.fillStyle = fg; ctx.fillRect(x, y, w, bot - y);
  ctx.fillStyle = "rgba(255,255,255,.035)"; for (let yy = y + 20; yy < bot; yy += 22) ctx.fillRect(x, yy, w, 1);
  for (let cx = x0; cx <= x1; cx++) { const mi = L.colMeta[cx]; if (mi < 0) continue; const m = L.meta[mi]; if (cx - m.x0 !== 1) continue;
    const c = m.green ? "#3fb950" : "#f85149", hgt = Math.max(4, Math.min(16, Math.abs(m.move) * 5200)), mx = cx * T + T / 2;
    ctx.globalAlpha = .45; glow(c, 8, () => { ctx.fillStyle = c; rr(mx - 6, y + 10, 12, hgt, 2); ctx.fill(); ctx.fillRect(mx - 1, y + 6, 2, hgt + 8); }); ctx.globalAlpha = 1; }
  const tg = ctx.createLinearGradient(0, y - 2, 0, y + 8); tg.addColorStop(0, "#efe4ff"); tg.addColorStop(.35, "#b9a6d0"); tg.addColorStop(1, "#5e4c74"); ctx.fillStyle = tg; ctx.fillRect(x, y, w, 7);
  ctx.fillStyle = "rgba(255,255,255,.55)"; ctx.fillRect(x, y, w, 1.2);
}
function drawGround(x0, x1, y, L) {
  const x = x0 * T, w = (x1 - x0 + 1) * T, top = y * T;
  ctx.save(); ctx.translate(0, 0); ctx.fillStyle = ASSET.dirt; ctx.fillRect(x, top, w, ROWS * T - top); ctx.restore();
  const lg = ctx.createLinearGradient(0, top - 2, 0, top + 10); lg.addColorStop(0, "#ffd58a"); lg.addColorStop(.35, "#f7931a"); lg.addColorStop(1, "rgba(150,70,10,0)");
  glow("rgba(247,147,26,.6)", 10, () => { ctx.fillStyle = lg; ctx.fillRect(x, top, w, 10); });
}
function drawTerrain(W, f) {
  const L = W.L, a = Math.max(0, Math.floor(camX / T) - 2), e = Math.min(L.w - 1, Math.ceil((camX + viewW) / T) + 2);
  // notches and pits first (recessed)
  for (let tx = a; tx <= e; tx++) for (let ty = 0; ty < ROWS; ty++) if (L.t[ty * L.w + tx] === TILE.FILL) { const yy = ty * T; const ng = ctx.createLinearGradient(tx * T, 0, tx * T + T, 0); ng.addColorStop(0, "#0d0812"); ng.addColorStop(.5, "#1c1426"); ng.addColorStop(1, "#0d0812"); ctx.fillStyle = ng; ctx.fillRect(tx * T, yy, T, T); }
  // ground runs on rows 12-13 where the surface is exposed
  let run = -1; for (let tx = a; tx <= e + 1; tx++) { const exposed = tx <= e && L.t[12 * L.w + tx] === TILE.GROUND && !isSolid(tileAt(W, tx, 11)); if (exposed && run < 0) run = tx; if (!exposed && run >= 0) { drawGround(run, tx - 1, 12, L); run = -1; } }
  for (let tx = a; tx <= e; tx++) if (L.t[12 * L.w + tx] === TILE.GROUND && isSolid(tileAt(W, tx, 11))) { ctx.fillStyle = ASSET.dirt; ctx.fillRect(tx * T, 12 * T, T, 2 * T); }
  // plateaus as continuous shelves
  for (let tx = a; tx <= e; tx++) { const mi = L.colMeta[tx]; if (mi < 0) continue; const m = L.meta[mi]; if (L.t[m.top * L.w + tx] !== TILE.PLAT) continue; if (tx > a && L.colMeta[tx - 1] >= 0 && L.meta[L.colMeta[tx - 1]].top === m.top && L.t[m.top * L.w + tx - 1] === TILE.PLAT) continue;
    let tx2 = tx; while (tx2 + 1 <= L.w - 1 && L.colMeta[tx2 + 1] >= 0 && L.meta[L.colMeta[tx2 + 1]].top === m.top && L.t[m.top * L.w + tx2 + 1] === TILE.PLAT) tx2++; drawPlateau(tx, tx2, m.top, L); }
  // real candles
  L.meta.forEach((m) => { if (m.real && m.x0 * T < camX + viewW + 80 && (m.x0 + 3) * T > camX - 80) drawCandle(m, f); });
  // blocks, bricks, planks, rugs, spikes
  const bumped = new Map(); W.fx.forEach((x) => { if (x.kind === "bump") bumped.set(x.ty * L.w + x.tx, x.t); });
  for (let ty = 0; ty < ROWS; ty++) for (let tx = a; tx <= e; tx++) { const v = L.t[ty * L.w + tx]; if (!v) continue; const x = tx * T, y = ty * T - (bumped.get(ty * L.w + tx) ? 4 : 0);
    if (v === TILE.BRICK) { ctx.save(); ctx.translate(x, y); ctx.fillStyle = ASSET.brick; ctx.fillRect(0, 0, T, T); ctx.restore(); ctx.fillStyle = "rgba(0,0,0,.25)"; ctx.fillRect(x, y + T - 3, T, 3); }
    else if (v === TILE.QBLOCK || v === TILE.USED) drawQ(x, y, f, v === TILE.USED);
    else if (v === TILE.ONEWAY) drawPlank(x, y);
    else if (v === TILE.RUG) drawRug(x, y, W.rugs.get(ty * L.w + tx) > 0, f);
    else if (v === TILE.SPIKE) drawSpikes(x, y, f); }
}
function drawQ(x, y, f, used) {
  const g1 = ctx.createLinearGradient(x, y, x + T, y + T);
  if (used) { g1.addColorStop(0, "#a88a66"); g1.addColorStop(1, "#5a4028"); } else { g1.addColorStop(0, "#ffe9a0"); g1.addColorStop(.45, "#f7a92a"); g1.addColorStop(1, "#b8620a"); }
  const bob = used ? 0 : Math.sin(f / 12) * .8;
  (used ? (fn) => fn() : (fn) => glow("rgba(255,190,60,.55)", 12, fn))(() => { rr(x + .5, y + .5 + bob, T - 1, T - 1, 3); ctx.fillStyle = g1; ctx.fill(); });
  ctx.strokeStyle = used ? "rgba(40,24,12,.6)" : "rgba(120,60,6,.7)"; ctx.lineWidth = 1; rr(x + 2.5, y + 2.5 + bob, T - 5, T - 5, 2); ctx.stroke();
  [[4, 4], [T - 4, 4], [4, T - 4], [T - 4, T - 4]].forEach(([a, b2]) => { ctx.fillStyle = used ? "#3a2614" : "#8a4a0a"; ctx.beginPath(); ctx.arc(x + a, y + b2 + bob, 1.1, 0, 7); ctx.fill(); });
  if (!used) { ctx.font = "700 15px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "rgba(110,50,0,.6)"; ctx.fillText("₿", x + 12.6, y + 13.6 + bob); ctx.fillStyle = "#fff7de"; ctx.fillText("₿", x + 12, y + 13 + bob);
    const s = (f % 150) / 150 * 60 - 18; ctx.save(); rr(x + .5, y + .5 + bob, T - 1, T - 1, 3); ctx.clip(); const sh = ctx.createLinearGradient(x + s, y, x + s + 10, y + T); sh.addColorStop(0, "rgba(255,255,255,0)"); sh.addColorStop(.5, "rgba(255,255,255,.45)"); sh.addColorStop(1, "rgba(255,255,255,0)"); ctx.fillStyle = sh; ctx.fillRect(x, y, T, T); ctx.restore(); }
}
function drawPlank(x, y) {
  const g1 = ctx.createLinearGradient(0, y, 0, y + 9); g1.addColorStop(0, "#d9a066"); g1.addColorStop(.5, "#a8703e"); g1.addColorStop(1, "#6e4424");
  ctx.fillStyle = "rgba(0,0,0,.3)"; ctx.fillRect(x + 2, y + 9, T - 4, 3); rr(x, y, T, 9, 2); ctx.fillStyle = g1; ctx.fill();
  ctx.strokeStyle = "rgba(90,50,20,.5)"; ctx.lineWidth = .6; ctx.beginPath(); ctx.moveTo(x + 2, y + 3.5); ctx.bezierCurveTo(x + 8, y + 2.5, x + 14, y + 5, x + 22, y + 4); ctx.moveTo(x + 3, y + 6.5); ctx.bezierCurveTo(x + 9, y + 7.5, x + 15, y + 5.5, x + 21, y + 6.5); ctx.stroke();
  ctx.fillStyle = "#c9c6cc"; ctx.beginPath(); ctx.arc(x + 4, y + 4.5, .9, 0, 7); ctx.arc(x + T - 4, y + 4.5, .9, 0, 7); ctx.fill();
}
function drawRug(x, y, shaking, f) {
  if (shaking) x += Math.sin(f * 1.7) * 1.2;
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.fillRect(x + 1, y + 10, T - 2, 3);
  const g1 = ctx.createLinearGradient(0, y, 0, y + 10); g1.addColorStop(0, "#c8323a"); g1.addColorStop(1, "#7a141c"); ctx.fillStyle = g1; ctx.fillRect(x, y, T, 10);
  ctx.strokeStyle = "#ffd166"; ctx.lineWidth = 1; ctx.strokeRect(x + 1.5, y + 1.5, T - 3, 7);
  ctx.fillStyle = "#ffd166"; ctx.beginPath(); ctx.moveTo(x + 12, y + 2.5); ctx.lineTo(x + 16, y + 5); ctx.lineTo(x + 12, y + 7.5); ctx.lineTo(x + 8, y + 5); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = "#efe2c2"; ctx.lineWidth = .7; for (let i = 1.5; i < T; i += 2.2) { ctx.beginPath(); ctx.moveTo(x + i, y + 10); ctx.lineTo(x + i + Math.sin(f / 9 + i) * .6, y + 13.5); ctx.stroke(); }
}
function drawSpikes(x, y, f) {
  for (let i = 0; i < 3; i++) { const cx = x + 4 + i * 8, base = y + T, tip = y + 7;
    const g1 = ctx.createLinearGradient(cx - 4, 0, cx + 4, 0); g1.addColorStop(0, "#ffb3ad"); g1.addColorStop(.45, "#e5534b"); g1.addColorStop(1, "#7a1a16");
    glow("rgba(248,81,73,.6)", 6, () => { ctx.fillStyle = g1; ctx.beginPath(); ctx.moveTo(cx - 4, base); ctx.lineTo(cx, tip); ctx.lineTo(cx + 4, base); ctx.closePath(); ctx.fill(); }); }
  ctx.fillStyle = "#3a1414"; ctx.fillRect(x, y + T - 2, T, 2);
}

// ---- characters and pickups ----
function drawHero(x, y, facing, anim, run, air, tint, alpha, f) {
  ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x + 8, y + 22); ctx.scale(1.3, 1.3); ctx.translate(0, -22); if (facing < 0) ctx.scale(-1, 1);
  const s = run ? Math.sin(anim) : air ? .6 : 0, bob = run ? Math.abs(Math.cos(anim)) * 1.2 : 0;
  if (alpha === 1) { ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(0, 22.5, 8, 2, 0, 0, 7); ctx.fill(); }
  const limb = (x0, y0, ang, len, wdt, col) => { ctx.save(); ctx.translate(x0, y0); ctx.rotate(ang); rr(-wdt / 2, 0, wdt, len, wdt / 2); ctx.fillStyle = col; ctx.fill(); ctx.restore(); };
  // back leg, back arm
  limb(-2, 14 - bob, -s * .7, 8.5, 4.2, "#1c2236"); limb(-1, 8 - bob, s * .8, 7, 3.4, "#24365e");
  // body: hoodie with shading and a glowing ₿
  const bg = ctx.createLinearGradient(-7, 0, 7, 0); bg.addColorStop(0, "#2a3f6e"); bg.addColorStop(.5, "#3c5a9a"); bg.addColorStop(1, "#1a2746"); rr(-6.5, 6.5 - bob, 13, 10, 4); ctx.fillStyle = bg; ctx.fill();
  glow(tint, 6, () => { ctx.fillStyle = tint; ctx.beginPath(); ctx.arc(0.5, 11.5 - bob, 3.2, 0, 7); ctx.fill(); }); ctx.font = "700 5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#2a1408"; ctx.fillText("₿", .5, 11.8 - bob);
  // front leg with boot
  limb(2, 14 - bob, s * .7, 8.5, 4.2, "#262e48"); ctx.save(); ctx.translate(2, 14 - bob); ctx.rotate(s * .7); rr(-2.6, 7, 6.2, 2.6, 1.2); ctx.fillStyle = "#5a321a"; ctx.fill(); ctx.restore();
  ctx.save(); ctx.translate(-2, 14 - bob); ctx.rotate(-s * .7); rr(-2.6, 7, 6.2, 2.6, 1.2); ctx.fillStyle = "#4a2814"; ctx.fill(); ctx.restore();
  // head
  const hg = ctx.createRadialGradient(1, 0 - bob, 1, 0, 2 - bob, 7); hg.addColorStop(0, "#ffd9b8"); hg.addColorStop(1, "#c98a62"); ctx.fillStyle = hg; ctx.beginPath(); ctx.ellipse(.5, 2.5 - bob, 5, 5.2, 0, 0, 7); ctx.fill();
  ctx.fillStyle = "#5a321c"; ctx.beginPath(); ctx.ellipse(-.5, 5.5 - bob, 4.2, 2.4, 0, 0, Math.PI); ctx.fill();
  ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.ellipse(3, 2 - bob, .8, 1, 0, 0, 7); ctx.fill();
  // helmet
  const hm = ctx.createRadialGradient(-1, -4 - bob, 1, 0, -1 - bob, 8); hm.addColorStop(0, "#ffd27a"); hm.addColorStop(.5, tint); hm.addColorStop(1, "#8a3a06");
  ctx.fillStyle = hm; ctx.beginPath(); ctx.ellipse(0, -.5 - bob, 6.6, 4.6, 0, Math.PI, 0); ctx.fill(); rr(-7.5, -1 - bob, 15, 2, 1); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.55)"; ctx.beginPath(); ctx.ellipse(-2.5, -3 - bob, 2, 1, -.3, 0, 7); ctx.fill();
  if (alpha === 1) glow("#fff3b0", 10, () => { ctx.fillStyle = "#fffbe0"; ctx.beginPath(); ctx.arc(6.4, -2 - bob, 1.8, 0, 7); ctx.fill(); });
  // front arm
  limb(1, 8 - bob, -s * .8, 7, 3.4, "#33508a"); ctx.save(); ctx.translate(1, 8 - bob); ctx.rotate(-s * .8); ctx.fillStyle = "#f0b890"; ctx.beginPath(); ctx.arc(0, 7.2, 1.7, 0, 7); ctx.fill(); ctx.restore();
  ctx.restore();
}
function drawLamp(p) {
  const lx = p.x + 8 + p.facing * 9, ly = p.y - 5, g1 = ctx.createRadialGradient(lx, ly, 2, lx + p.facing * 40, ly + 8, 70);
  g1.addColorStop(0, "rgba(255,240,190,.35)"); g1.addColorStop(1, "rgba(255,240,190,0)");
  ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = g1; ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + p.facing * 80, ly - 22); ctx.lineTo(lx + p.facing * 80, ly + 34); ctx.closePath(); ctx.fill(); ctx.restore();
}
function drawShitcoin(e, f) {
  ctx.save(); const fx0 = e.x + 10, fy0 = (e.y || e.row * T - 20) + 20; ctx.translate(fx0, fy0); ctx.scale(1.25, 1.25); ctx.translate(-fx0, -fy0); drawShitcoinBody(e, f); ctx.restore();
}
function drawShitcoinBody(e, f) {
  const x = e.x + 10, y = (e.y || e.row * T - 20) + 10, d = e.dir;
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(x, y + 10.5, 10, 2.2, 0, 0, 7); ctx.fill();
  if (e.dead) { const g1 = ctx.createLinearGradient(0, y + 4, 0, y + 10); g1.addColorStop(0, "#a8743e"); g1.addColorStop(1, "#5a3414"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(x, y + 7.5, 11, 3.5, 0, 0, 7); ctx.fill(); return; }
  const hop = Math.abs(Math.sin(f / 5)) * 1.6, yy = y - hop;
  // feet
  [[-4, f % 20 < 10 ? 0 : 1], [4, f % 20 < 10 ? 1 : 0]].forEach(([dx, k]) => { ctx.fillStyle = "#3a2010"; ctx.beginPath(); ctx.ellipse(x + dx, y + 9 - k, 3, 1.6, 0, 0, 7); ctx.fill(); });
  // three glossy swirls
  [[0, 5, 10, 5], [0, 0, 8, 4.2], [0, -4.6, 5.5, 3.4]].forEach(([dx, dy, rx, ry], i) => { const g1 = ctx.createRadialGradient(x - 3, yy + dy - 2, 1, x, yy + dy, rx + 2); g1.addColorStop(0, "#d79a5a"); g1.addColorStop(.5, "#8a5524"); g1.addColorStop(1, "#4a2a10"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(x + dx, yy + dy, rx, ry, 0, 0, 7); ctx.fill(); });
  ctx.fillStyle = "#6a3e18"; ctx.beginPath(); ctx.moveTo(x - 1, yy - 7); ctx.quadraticCurveTo(x + 3, yy - 12, x + 1.5, yy - 9); ctx.fill();
  ctx.fillStyle = "rgba(255,240,220,.5)"; ctx.beginPath(); ctx.ellipse(x - 3.5, yy - 5.5, 1.6, .8, -.4, 0, 7); ctx.fill();
  // angry face
  [[-3, 0], [3, 0]].forEach(([dx]) => { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.ellipse(x + dx, yy + 1, 2.2, 2.5, 0, 0, 7); ctx.fill(); ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.arc(x + dx + d * .9, yy + 1.5, 1.1, 0, 7); ctx.fill(); });
  ctx.strokeStyle = "#1b0f0c"; ctx.lineWidth = 1.2; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(x - 5.5, yy - 2.6); ctx.lineTo(x - 1.2, yy - 1.2); ctx.moveTo(x + 5.5, yy - 2.6); ctx.lineTo(x + 1.2, yy - 1.2); ctx.stroke();
  ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.ellipse(x, yy + 5.2, 3, 1.4, 0, 0, Math.PI); ctx.fill(); ctx.fillStyle = "#fff"; ctx.fillRect(x - 1.6, yy + 5.1, 1.1, .9); ctx.fillRect(x + .4, yy + 5.1, 1.1, .9);
  ctx.fillStyle = "#3fb950"; ctx.font = "700 5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("$", x + 6.5, yy + 6);
}
// BEAR: a bear-market bear that charges at you along a plateau
function drawBear(e, f) {
  const x = e.x + 12, base = e.row * T, run = e.charging, k = run ? Math.sin(f / 3) : 0;
  ctx.save(); ctx.translate(x, base); ctx.scale(1.35, 1.35); ctx.translate(-x, -base);
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(x, base - .5, 13, 2.4, 0, 0, 7); ctx.fill();
  if (e.dead) { const g1 = ctx.createLinearGradient(0, base - 8, 0, base); g1.addColorStop(0, "#7a5034"); g1.addColorStop(1, "#3a2414"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(x, base - 3.5, 14, 4, 0, 0, 7); ctx.fill(); ctx.restore(); return; }
  const leg = (dx, ph) => { ctx.fillStyle = "#3e2616"; ctx.beginPath(); ctx.ellipse(x + dx + Math.sin(ph) * 2.2, base - 3, 2.6, 3.4, 0, 0, 7); ctx.fill(); };
  leg(-7, f / 3); leg(5, f / 3 + 2);
  const bg = ctx.createRadialGradient(x + 2, base - 15, 2, x, base - 10, 14); bg.addColorStop(0, "#a8734a"); bg.addColorStop(.6, "#6e4428"); bg.addColorStop(1, "#3a2212"); ctx.fillStyle = bg; ctx.beginPath(); ctx.ellipse(x + 1, base - 11 + k * .6, 12, 8.5, 0, 0, 7); ctx.fill();
  leg(-4, f / 3 + 1); leg(8, f / 3 + 3);
  // head facing left (towards the player)
  const hx = x - 10, hy = base - 15 + k * .8; const hg = ctx.createRadialGradient(hx + 1, hy - 2, 1, hx, hy, 8); hg.addColorStop(0, "#b07c52"); hg.addColorStop(1, "#5a3620"); ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(hx, hy, 6.5, 0, 7); ctx.fill();
  [[-3, -5.5], [3.5, -5]].forEach(([dx, dy]) => { ctx.fillStyle = "#5a3620"; ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 2.4, 0, 7); ctx.fill(); ctx.fillStyle = "#c99a74"; ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 1.1, 0, 7); ctx.fill(); });
  ctx.fillStyle = "#d8b08a"; ctx.beginPath(); ctx.ellipse(hx - 3.5, hy + 2, 3.4, 2.4, 0, 0, 7); ctx.fill(); ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.arc(hx - 5.6, hy + 1.2, 1, 0, 7); ctx.fill();
  glow("#ff3b30", 8, () => { ctx.fillStyle = "#ff4a3a"; ctx.beginPath(); ctx.arc(hx - 2, hy - 1.5, 1.2, 0, 7); ctx.arc(hx + 2.2, hy - 1.5, 1.2, 0, 7); ctx.fill(); });
  ctx.strokeStyle = "#1b0f0c"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(hx - 3.6, hy - 3.6); ctx.lineTo(hx - .6, hy - 2.4); ctx.moveTo(hx + 4, hy - 3.6); ctx.lineTo(hx + 1, hy - 2.4); ctx.stroke();
  // red falling chart on the flank
  ctx.strokeStyle = "#f85149"; ctx.lineWidth = 1.4; ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(x - 1, base - 16); ctx.lineTo(x + 3, base - 12); ctx.lineTo(x + 5, base - 14); ctx.lineTo(x + 9, base - 8); ctx.stroke();
  ctx.restore();
}
// MONEY PRINTER: goes brrr and fires dollar bills at head height
function drawPrinter(e, f) {
  const x = e.x, base = e.row * T, y = base - 20;
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(x + 12, base - .5, 13, 2.2, 0, 0, 7); ctx.fill();
  if (e.dead) { ctx.fillStyle = "#4a4a52"; rr(x + 1, base - 7, 22, 7, 2); ctx.fill(); ctx.fillStyle = "#2a2a30"; ctx.fillRect(x + 4, base - 5, 16, 1.5); return; }
  const shake = e.flash > 0 ? Math.sin(f * 2) * .8 : 0;
  const g1 = ctx.createLinearGradient(x, y, x, base); g1.addColorStop(0, "#c9ccd6"); g1.addColorStop(.5, "#8a8e9c"); g1.addColorStop(1, "#4a4d58"); rr(x + 1 + shake, y + 4, 22, 16, 3); ctx.fillStyle = g1; ctx.fill();
  ctx.fillStyle = "#2a2c34"; rr(x + 3 + shake, y + 7, 18, 3, 1); ctx.fill();
  ctx.fillStyle = "#e8eaf0"; rr(x + 5 + shake, y, 14, 6, 1); ctx.fill(); ctx.fillStyle = "#3fb950"; ctx.fillRect(x + 7 + shake, y + 1.5, 10, 2.5);
  glow(e.flash > 0 ? "#3fb950" : "#f85149", 8, () => { ctx.fillStyle = e.flash > 0 ? "#56d364" : "#f85149"; ctx.beginPath(); ctx.arc(x + 19 + shake, y + 15, 1.4, 0, 7); ctx.fill(); });
  ctx.font = "700 5.5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#1b1c22"; ctx.fillText(e.flash > 0 ? "BRRR" : "FIAT", x + 10 + shake, y + 15.5);
}
function drawBill(bl) {
  const y = bl.y + Math.sin(bl.t / 6) * 3; ctx.save(); ctx.translate(bl.x + 7, y + 4); ctx.rotate(Math.sin(bl.t / 5) * .15);
  glow("rgba(86,211,100,.6)", 6, () => { const g1 = ctx.createLinearGradient(-7, -4, 7, 4); g1.addColorStop(0, "#a8e6a0"); g1.addColorStop(1, "#3f8a3a"); rr(-7, -3.6, 14, 7.2, 1); ctx.fillStyle = g1; ctx.fill(); });
  ctx.strokeStyle = "#2a5a26"; ctx.lineWidth = .6; rr(-5.8, -2.4, 11.6, 4.8, .8); ctx.stroke();
  ctx.font = "700 5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#1e4a1a"; ctx.fillText("$", 0, .3); ctx.restore();
}
function drawFud(c, f) {
  const x = c.x, y = c.y;
  const puffs = [[10, 15, 10], [22, 10, 12.5], [35, 14, 10.5], [16, 20, 9], [30, 21, 9]];
  puffs.forEach(([dx, dy, r], i) => { const g1 = ctx.createRadialGradient(x + dx - 3, y + dy - r * .5, 2, x + dx, y + dy, r + 1); g1.addColorStop(0, "#8d87a6"); g1.addColorStop(.6, "#4f4864"); g1.addColorStop(1, "#2c2738"); ctx.fillStyle = g1; ctx.beginPath(); ctx.arc(x + dx, y + dy, r, 0, 7); ctx.fill(); });
  glow("#ffd166", 8, () => { [[17, 16], [29, 16]].forEach(([dx, dy]) => { ctx.fillStyle = "#ffd166"; ctx.beginPath(); ctx.ellipse(x + dx, y + dy, 2.6, 2, 0, 0, 7); ctx.fill(); }); });
  ctx.strokeStyle = "#16121e"; ctx.lineWidth = 1.6; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(x + 13, y + 11.5); ctx.lineTo(x + 19, y + 14); ctx.moveTo(x + 33, y + 11.5); ctx.lineTo(x + 27, y + 14); ctx.stroke();
  ctx.fillStyle = "#16121e"; ctx.beginPath(); ctx.ellipse(x + 23, y + 23, 4, 2.4, 0, 0, 7); ctx.fill();
  ctx.font = "700 8px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#e8e2f4"; ctx.fillText("FUD", x + 23, y + 4.5);
  ctx.strokeStyle = "rgba(140,180,230,.55)"; ctx.lineWidth = .8; for (let i = 0; i < 7; i++) { const ry = (f * 1.4 + i * 9) % 26; ctx.beginPath(); ctx.moveTo(x + 10 + i * 4.4, y + 28 + ry); ctx.lineTo(x + 9 + i * 4.4, y + 32 + ry); ctx.stroke(); }
  if (f % 60 < 6) glow("#ffe066", 14, () => { ctx.strokeStyle = "#fff2a0"; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(x + 20, y + 28); ctx.lineTo(x + 15, y + 38); ctx.lineTo(x + 20, y + 38); ctx.lineTo(x + 14, y + 50); ctx.stroke(); });
}
function drawCoin(cx, cy, f, k) {
  const sp = Math.cos(f / 14 + k), w = Math.max(.12, Math.abs(sp)) * 7.5;
  glow("rgba(255,200,80,.7)", 8, () => { const g1 = ctx.createLinearGradient(cx - w, cy - 8, cx + w, cy + 8); g1.addColorStop(0, "#fff0b0"); g1.addColorStop(.5, sp > 0 ? "#ffc23a" : "#e89a1a"); g1.addColorStop(1, "#b8620a"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(cx, cy, w, 8, 0, 0, 7); ctx.fill(); });
  ctx.strokeStyle = "rgba(140,70,0,.6)"; ctx.lineWidth = .8; ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(.1, w - 1.6), 6.2, 0, 0, 7); ctx.stroke();
  if (w > 4) { ctx.save(); ctx.translate(cx, cy); ctx.scale(w / 7.5, 1); ctx.font = "700 9px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#9a5206"; ctx.fillText("₿", .4, .9); ctx.restore(); }
  if ((f + k * 37 | 0) % 80 < 6) { ctx.fillStyle = "#fff"; ctx.save(); ctx.translate(cx + 4, cy - 6); ctx.rotate(Math.PI / 4); ctx.fillRect(-.5, -3, 1, 6); ctx.fillRect(-3, -.5, 6, 1); ctx.restore(); }
}
function drawPowerIcon(kind, x, y, f) {
  const info = PW_INFO[kind];
  ctx.save(); ctx.globalCompositeOperation = "lighter"; const hg = ctx.createRadialGradient(x, y, 2, x, y, 22); hg.addColorStop(0, info.color + "66"); hg.addColorStop(1, info.color + "00"); ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(x, y, 22, 0, 7); ctx.fill(); ctx.restore();
  if (kind === "pill") { ctx.save(); ctx.translate(x, y); ctx.rotate(-.6 + Math.sin(f / 20) * .15);
    ctx.fillStyle = "#f7931a"; rr(-11, -5, 11, 10, 5); ctx.fill(); ctx.fillRect(-5, -5, 5, 10); ctx.fillStyle = "#f4f1ea"; rr(0, -5, 11, 10, 5); ctx.fill(); ctx.fillRect(0, -5, 5, 10);
    ctx.fillStyle = "rgba(255,255,255,.55)"; rr(-8, -3.5, 14, 2.2, 1); ctx.fill(); ctx.font = "700 6px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff"; ctx.fillText("₿", -5.5, .5); ctx.restore(); }
  else if (kind === "diamond") { ctx.save(); ctx.translate(x, y); const g1 = ctx.createLinearGradient(-10, -9, 10, 10); g1.addColorStop(0, "#e8fdff"); g1.addColorStop(.5, "#7ee8ff"); g1.addColorStop(1, "#2a8cc8");
    ctx.fillStyle = g1; ctx.beginPath(); ctx.moveTo(-10, -3); ctx.lineTo(-5, -9); ctx.lineTo(5, -9); ctx.lineTo(10, -3); ctx.lineTo(0, 11); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.lineWidth = .8; ctx.beginPath(); ctx.moveTo(-10, -3); ctx.lineTo(10, -3); ctx.moveTo(-5, -9); ctx.lineTo(-3, -3); ctx.lineTo(0, 11); ctx.lineTo(3, -3); ctx.lineTo(5, -9); ctx.stroke();
    const tw = (Math.sin(f / 6) + 1) / 2; ctx.fillStyle = `rgba(255,255,255,${tw})`; ctx.beginPath(); ctx.moveTo(7, -12); ctx.lineTo(8, -9); ctx.lineTo(11, -8); ctx.lineTo(8, -7); ctx.lineTo(7, -4); ctx.lineTo(6, -7); ctx.lineTo(3, -8); ctx.lineTo(6, -9); ctx.closePath(); ctx.fill(); ctx.restore(); }
  else if (kind === "laser") { ctx.save(); ctx.translate(x, y);
    [-5.5, 5.5].forEach((dx) => { ctx.fillStyle = "#f4f1ea"; ctx.beginPath(); ctx.ellipse(dx, 0, 5, 3.6, 0, 0, 7); ctx.fill(); glow("#ff3b30", 10, () => { ctx.fillStyle = "#ff2a1a"; ctx.beginPath(); ctx.arc(dx, 0, 2.4, 0, 7); ctx.fill(); }); });
    ctx.globalCompositeOperation = "lighter"; ctx.strokeStyle = "rgba(255,70,50,.7)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(5.5, 0); ctx.lineTo(14 + Math.sin(f / 4) * 2, 0); ctx.stroke(); ctx.restore(); }
  else if (kind === "magnet") { ctx.save(); ctx.translate(x, y); ctx.lineCap = "butt"; ctx.lineWidth = 6; ctx.strokeStyle = "#d8383a"; ctx.beginPath(); ctx.arc(0, -1, 7, Math.PI, 0); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-7, -1); ctx.lineTo(-7, 6); ctx.moveTo(7, -1); ctx.lineTo(7, 6); ctx.stroke(); ctx.fillStyle = "#d9dde6"; ctx.fillRect(-10, 6, 6, 4); ctx.fillRect(4, 6, 6, 4);
    ctx.fillStyle = "rgba(192,140,255,.9)"; for (let i = 0; i < 3; i++) { const a = f / 10 + i * 2.1; ctx.beginPath(); ctx.arc(Math.cos(a) * 15, 4 + Math.sin(a) * 6, 1.4, 0, 7); ctx.fill(); } ctx.restore(); }
  else if (kind === "moon") { ctx.save(); ctx.translate(x, y); glow("#fff2c0", 12, () => { ctx.fillStyle = "#ffe9a8"; ctx.beginPath(); ctx.arc(0, 0, 9, 0, 7); ctx.fill(); });
    ctx.globalCompositeOperation = "destination-out"; ctx.beginPath(); ctx.arc(4.5, -3, 7.5, 0, 7); ctx.fill(); ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#e6e9f2"; rr(-2, 4, 9, 6, 2); ctx.fill(); ctx.fillStyle = "#f7931a"; ctx.fillRect(-2, 8, 10, 2); ctx.restore(); }
}
function drawBolt(x, y) {
  glow("#ffe066", 16, () => { ctx.fillStyle = "#ffe066"; ctx.beginPath(); ctx.moveTo(x + 3, y - 12); ctx.lineTo(x - 7, y + 3); ctx.lineTo(x, y + 3); ctx.lineTo(x - 3, y + 16); ctx.lineTo(x + 9, y - 1); ctx.lineTo(x + 2, y - 1); ctx.lineTo(x + 5, y - 12); ctx.closePath(); ctx.fill(); });
  ctx.fillStyle = "rgba(255,255,255,.7)"; ctx.beginPath(); ctx.moveTo(x + 3, y - 10); ctx.lineTo(x - 3, y + 1); ctx.lineTo(x - 1, y + 1); ctx.closePath(); ctx.fill();
}
function drawWallet(x, y) {
  const g1 = ctx.createLinearGradient(x - 8, y - 11, x + 8, y + 13); g1.addColorStop(0, "#6a7c96"); g1.addColorStop(1, "#283244");
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(x, y + 15, 8, 2, 0, 0, 7); ctx.fill();
  rr(x - 8, y - 11, 16, 24, 3); ctx.fillStyle = g1; ctx.fill();
  glow("#f7931a", 8, () => { rr(x - 5.5, y - 8, 11, 8, 1.5); ctx.fillStyle = "#1a0e04"; ctx.fill(); ctx.font = "700 6px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#f7931a"; ctx.fillText("₿", x, y - 3.8); });
  [[-3, 5], [3, 5]].forEach(([dx, dy]) => { const bg = ctx.createRadialGradient(x + dx - .5, y + dy - .5, .2, x + dx, y + dy, 2.2); bg.addColorStop(0, "#d8e4f4"); bg.addColorStop(1, "#7a8aa4"); ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(x + dx, y + dy, 2, 0, 7); ctx.fill(); });
}
function drawFlag(L, f) {
  const x = L.goal * T + 4, top = 2 * T, bot = 12 * T;
  const pg = ctx.createLinearGradient(x, 0, x + 4, 0); pg.addColorStop(0, "#f0ece6"); pg.addColorStop(1, "#8a8078"); ctx.fillStyle = pg; ctx.fillRect(x, top, 4, bot - top);
  glow("#ffd166", 10, () => { ctx.fillStyle = "#ffd166"; ctx.beginPath(); ctx.arc(x + 2, top - 3, 4, 0, 7); ctx.fill(); });
  ctx.beginPath(); ctx.moveTo(x + 4, top + 4); for (let i = 0; i <= 12; i++) ctx.lineTo(x + 4 + i * 4, top + 4 + Math.sin(f / 8 + i * .55) * 2.6 + i * .15); for (let i = 12; i >= 0; i--) ctx.lineTo(x + 4 + i * 4, top + 32 + Math.sin(f / 8 + i * .55) * 2.6 - i * .15); ctx.closePath();
  const fg = ctx.createLinearGradient(x, top, x + 52, top + 30); fg.addColorStop(0, "#ffb040"); fg.addColorStop(.5, "#f7931a"); fg.addColorStop(1, "#b8580a"); ctx.fillStyle = fg; ctx.fill();
  ctx.font = "700 16px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff6dc"; ctx.fillText("₿", x + 28, top + 19 + Math.sin(f / 8 + 3.3) * 2.6);
  const bg = ctx.createLinearGradient(0, bot - 8, 0, bot); bg.addColorStop(0, "#7a5a48"); bg.addColorStop(1, "#3a2620"); ctx.fillStyle = bg; rr(x - 10, bot - 8, 24, 8, 2); ctx.fill();
}
function drawCheckpoint(c, on, f) {
  const x = c.x * T + 8, y = c.row * T;
  ctx.fillStyle = "#5a5260"; ctx.fillRect(x + 2, y - 30, 3, 30);
  const g1 = ctx.createLinearGradient(x - 6, y - 42, x + 12, y - 30); g1.addColorStop(0, "#4a4456"); g1.addColorStop(1, "#1e1a26"); rr(x - 6, y - 42, 19, 13, 2.5); ctx.fillStyle = g1; ctx.fill();
  const led = on ? "#56d364" : "#a83232"; glow(led, on ? 12 : 4, () => { ctx.fillStyle = led; ctx.beginPath(); ctx.arc(x + 3.5, y - 35.5, 2.4, 0, 7); ctx.fill(); });
  ctx.fillStyle = "rgba(255,255,255,.12)"; ctx.fillRect(x - 5, y - 41, 17, 2);
}
function drawWorld(W, ghosts, frame) {      // frame (#3335): the step count the screen shows, between two steps; W.f without it
  const L = W.L, p = W.p, f = frame === undefined ? W.f : frame; L0 = L;
  camX = Math.max(0, Math.min(L.w * T - viewW, p.x - viewW * .2));
  // vertical camera (#3270): the world's rows live in the band under the HUD. If the whole world fits, its ground sits on the
  // canvas bottom; otherwise the camera holds the runner between 30 % and 70 % of the band and moves only when he leaves it.
  const top = (pillShown() ? hudTopPill : hudTop) / zoom, band = viewH - top, lowest = VH - viewH;
  if (band >= VH) camY = lowest;
  else {
    if (camW !== W) { camW = W; camY = lowest; }
    camY = Math.max(p.y + PH - top - band * .7, Math.min(p.y - top - band * .3, camY));
    camY = Math.max(-top, Math.min(lowest, camY));
  }
  drawBackdrop(f); W2S();
  L.checkpoints.slice(1).forEach((c, i) => drawCheckpoint(c, p.cp > i, f));
  drawFlag(L, f);
  drawTerrain(W, f);
  L.coins.forEach((c, i) => { if (!c.got && c.x > camX - 20 && c.x < camX + viewW + 20) drawCoin(c.x, c.y, f, i); });
  L.items.forEach((it) => { if (it.got) return; const yy = it.y + (it.rise === undefined ? Math.sin(f / 15) * 3 : 0); if (PW_INFO[it.kind]) drawPowerIcon(it.kind, it.x, yy, f); else if (it.kind === "bolt") drawBolt(it.x, yy); else drawWallet(it.x, yy); });
  const hd = L.dayHigh; if (hd && !hd.got) { const yy = hd.y + Math.sin(f / 10) * 2; ctx.save(); ctx.translate(hd.x, yy); ctx.rotate(f / 80); for (let i = 0; i < 10; i++) { ctx.rotate(Math.PI / 5); const rg = ctx.createLinearGradient(0, 0, 0, 34); rg.addColorStop(0, "rgba(255,209,102,.4)"); rg.addColorStop(1, "rgba(255,209,102,0)"); ctx.fillStyle = rg; ctx.beginPath(); ctx.moveTo(-2, 0); ctx.lineTo(-6, 34); ctx.lineTo(6, 34); ctx.lineTo(2, 0); ctx.fill(); } ctx.restore(); drawQ(hd.x - 12, yy - 12, f, false); }
  L.enemies.forEach((e) => { if (e.dead === 0 || e.x < camX - 40 || e.x > camX + viewW + 40) return; if (e.kind === "bear") drawBear(e, f); else if (e.kind === "printer") drawPrinter(e, f); else drawShitcoin(e, f); });
  W.bills.forEach((bl) => drawBill(bl));
  L.clouds.forEach((c) => { if (c.x > camX - 60 && c.x < camX + viewW + 60) drawFud(c, f); });
  ghosts.forEach((gh) => { const i = Math.min(gh.path.length / 2 - 1, Math.floor(f / 2)) * 2; if (i < 0) return; const gx = gh.path[i], gy = gh.path[i + 1], px = gh.path[Math.max(0, i - 2)], py = gh.path[Math.max(1, i - 1)];
    drawHero(gx, gy, 1, f * .32, gx !== px && gy === py, gy !== py, gh.color, .45); });
  if (p.boost > 0) { ctx.save(); ctx.globalCompositeOperation = "lighter"; for (let i = 1; i < 6; i++) { ctx.fillStyle = `rgba(255,220,110,${.22 - i * .035})`; ctx.beginPath(); ctx.ellipse(p.x + 8 - i * 7, p.y + 11, 7, 10, 0, 0, 7); ctx.fill(); } ctx.restore(); }
  if (p.pw.magnet > 0) { ctx.strokeStyle = `rgba(192,140,255,${.25 + .15 * Math.sin(f / 5)})`; ctx.lineWidth = 1.2; ctx.setLineDash([4, 6]); ctx.beginPath(); ctx.arc(p.x + 8, p.y + 11, 46 + (f % 30), 0, 7); ctx.stroke(); ctx.setLineDash([]); }
  if (p.pw.diamond > 0) { ctx.save(); ctx.globalCompositeOperation = "lighter"; for (let i = 0; i < 8; i++) { const a = f / 7 + i * Math.PI / 4, hue = (f * 6 + i * 45) % 360; ctx.fillStyle = `hsla(${hue},100%,70%,.85)`; ctx.beginPath(); ctx.arc(p.x + 8 + Math.cos(a) * 20, p.y + 9 + Math.sin(a) * 24, 2.4, 0, 7); ctx.fill(); }
    const ag = ctx.createRadialGradient(p.x + 8, p.y + 10, 4, p.x + 8, p.y + 10, 30); ag.addColorStop(0, `hsla(${(f * 6) % 360},100%,70%,.35)`); ag.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = ag; ctx.beginPath(); ctx.arc(p.x + 8, p.y + 10, 30, 0, 7); ctx.fill(); ctx.restore(); }
  if (p.pw.moon > 0 && !p.ground) { ctx.save(); ctx.globalCompositeOperation = "lighter"; for (let i = 0; i < 4; i++) { ctx.fillStyle = `rgba(255,233,168,${.5 - i * .1})`; ctx.beginPath(); ctx.arc(p.x + 8 - i * 6 + Math.sin(f / 3 + i) * 2, p.y + PH + 4 + i * 4, 2.2 - i * .3, 0, 7); ctx.fill(); } ctx.restore(); }
  if (p.shield) glow("#58a6ff", 12, () => { ctx.strokeStyle = "rgba(120,180,255,.8)"; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(p.x + 8, p.y + 11, 17 + Math.sin(f / 6), 0, 7); ctx.stroke(); });
  const blink = p.hurtT > 0 && (p.hurtT >> 2) % 2 === 0;
  if (p.dying > 0) { if (!p.fell) { ctx.save(); ctx.translate(p.x + 8, p.y + 11); ctx.rotate((55 - p.dying) * .18); ctx.translate(-p.x - 8, -p.y - 11); drawHero(p.x, p.y, 1, 0, false, true, "#f7931a", Math.max(0, p.dying / 55), f); ctx.restore(); } }
  else if (!blink) { drawLamp(p); const big = p.pw.pill > 0 ? 1.35 : 1; ctx.save(); ctx.translate(p.x + 8, p.y + PH); ctx.scale(big, big); ctx.translate(-p.x - 8, -p.y - PH);
    drawHero(p.x, p.y, 1, p.anim * 1.4, Math.abs(p.vx) > .3 && p.ground, !p.ground, "#f7931a", 1, f); ctx.restore();
    if (p.pw.laser > 0) glow("#ff3b30", 10, () => { ctx.fillStyle = "#ff2a1a"; const hy = p.y + PH - 22 * 1.3 * big + 7 * big; ctx.beginPath(); ctx.arc(p.x + 10 + 2 * big, hy, 1.8 * big, 0, 7); ctx.arc(p.x + 10 + 6 * big, hy, 1.8 * big, 0, 7); ctx.fill(); }); }
  W.fx.forEach((e) => {
    if (e.kind === "dust") { const k = 1 - e.t / 14; ctx.fillStyle = `rgba(230,205,180,${.45 * (1 - k)})`; [-1, 1].forEach((s) => { ctx.beginPath(); ctx.arc(e.x + s * (4 + k * 10), e.y - 2 - k * 3, 2 + k * 3, 0, 7); ctx.fill(); }); }
    else if (e.kind === "spark") { const k = 16 - e.t; ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = "rgba(255,230,150,.9)"; for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; ctx.beginPath(); ctx.arc(e.x + Math.cos(a) * k * 1.4, e.y + Math.sin(a) * k * 1.4, 1.4, 0, 7); ctx.fill(); } ctx.restore(); }
    else if (e.kind === "puff") { const k = 18 - e.t; for (let i = 0; i < 7; i++) { ctx.fillStyle = `rgba(160,110,60,${.6 - k / 30})`; ctx.beginPath(); ctx.arc(e.x + Math.cos(i) * k, e.y - k * .4 + Math.sin(i * 2) * k * .3, 3 + k * .2, 0, 7); ctx.fill(); } }
    else if (e.kind === "pop") drawCoin(e.x, e.y - (30 - e.t) * 1.2, f * 4, 0);
    else if (e.kind === "laser") { ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.lineCap = "round"; [[7, .25], [3.5, .55], [1.4, 1]].forEach(([w, a]) => { ctx.strokeStyle = `rgba(255,${a === 1 ? 220 : 60},${a === 1 ? 200 : 40},${a * e.t / 10})`; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(e.x1, e.y1); ctx.lineTo(e.x2, e.y2); ctx.stroke(); }); ctx.restore(); }
    else if (e.kind === "ring") { const k = 1 - e.t / 24; ctx.strokeStyle = e.color; ctx.globalAlpha = 1 - k; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(e.x, e.y, 10 + k * 40, 0, 7); ctx.stroke(); ctx.globalAlpha = 1; }
  });
  // screen space: vignette, names, tags, text, HUD
  SCR();
  const vg = ctx.createRadialGradient(cssW / 2, cssH * .55, Math.min(cssW, cssH) * .3, cssW / 2, cssH / 2, Math.max(cssW, cssH) * .75); vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(5,0,10,.5)"); ctx.fillStyle = vg; ctx.fillRect(0, 0, cssW, cssH);
  const sx = (wx) => (wx - camX) * zoom, sy = (wy) => (wy - camY) * zoom;
  ghosts.forEach((gh) => { const i = Math.min(gh.path.length / 2 - 1, Math.floor(f / 2)) * 2; if (i >= 0) label(gh.name, sx(gh.path[i] + 8), sy(gh.path[i + 1]) - 14, 13, gh.color, .85); });
  // #3251: the floating texts never cover what is in front of the runner - popups above and behind him, the hint in the HUD band
  drawn = []; const big = p.pw.pill > 0 ? 1.35 : 1, col = T * zoom;
  runnerBox = { x: (p.x - camX) * zoom, w: PW * zoom, top: (p.y + PH - PH * big - camY) * zoom, bottom: (p.y + PH - camY) * zoom };
  introduce(W, sx, sy);
  drawPops(W);
  if (p.dying > 0) { const k = p.dying / 55; ctx.fillStyle = `rgba(60,0,0,${.35 * k})`; ctx.fillRect(0, 0, cssW, cssH); label(p.why ? "REKT · " + p.why : "REKT", cssW / 2, cssH * .42, Math.min(72, cssW / 8), "#ff6b62", Math.min(1, k * 2)); label("+3 s · back to the last checkpoint", cssW / 2, cssH * .42 + Math.min(60, cssW / 10), 18, COL.text, Math.min(1, k * 2)); }
  drawHud(W, ghosts);
}
function pillShown() { const pl = document.getElementById("pill"); return !!pl && !pl.hidden; }
// for tests and measurement (#3270): where the camera is and where the runner is drawn, in CSS pixels of the canvas
function view(W) {
  const p = W && W.p;
  return { cssW, cssH, zoom, camX, camY, viewW, viewH, hudTop: pillShown() ? hudTopPill : hudTop,
    runner: p ? { x: (p.x - camX) * zoom, top: (p.y - camY) * zoom, bottom: (p.y + PH - camY) * zoom } : null,
    texts: drawn.slice(), ahead: runnerBox ? aheadZone(runnerBox, T * zoom) : null };
}
function label(text, x, y, size, color, alpha) {
  ctx.globalAlpha = alpha == null ? 1 : alpha; ctx.font = "700 " + size + "px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = Math.max(3, size / 4); ctx.strokeStyle = "rgba(12,6,8,.9)"; ctx.lineJoin = "round"; ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y); ctx.globalAlpha = 1;
}

// THE FIRST-SIGHT HINTS (#3251): once a kind a run, one at a time, in a box at the HUD band's lower edge - never at the hazard, where it
// stood between the runner and what he has to jump. A ring marks the hazard it names while it is shown.
const HINTS = new WeakMap(), POPS = new WeakMap();
let drawn = [], runnerBox = null;
function introduce(W, sx, sy) {
  let seen = HINTS.get(W); if (!seen) { seen = { next: 250 }; HINTS.set(W, seen); }
  let on = null;
  const show = (key, wx, wy, text, color) => { if (on) return; const age = hintAge(seen, key, W.f, wx > camX + 30 && wx < camX + viewW - 30); if (age >= 0) on = { wx, wy, text, color, age }; };
  const e = W.L.enemies.find((x) => !x.kind && x.dead !== 0 && !x.dead && x.x > camX && x.x < camX + viewW); if (e) show("shit", e.x + 10, e.row * T - 10, "SHITCOIN · jump on it", "#d8a25a");
  const br = W.L.enemies.find((x) => x.kind === "bear" && !x.dead && x.dead !== 0 && x.x > camX && x.x < camX + viewW); if (br) show("bear", br.x + 12, br.row * T - 16, "BEAR · it charges, jump on it", "#ff7b72");
  const pr = W.L.enemies.find((x) => x.kind === "printer" && !x.dead && x.dead !== 0 && x.x > camX && x.x < camX + viewW); if (pr) show("printer", pr.x + 12, pr.row * T - 14, "MONEY PRINTER · dodge the bills", "#56d364");
  const c = W.L.clouds.find((x) => x.x > camX && x.x < camX + viewW); if (c) show("fud", c.x + 27, c.y + 10, "FUD STORM · don't touch", "#c8c0dc");
  W.L.items.forEach((it) => { if (it.got || it.rise !== undefined) return; const info = PW_INFO[it.kind]; if (info) show(it.kind, it.x, it.y, info.text, info.color); else show(it.kind, it.x, it.y, it.kind === "bolt" ? "LIGHTNING · 5 s sprint" : "HARDWARE WALLET · shield", it.kind === "bolt" ? COL.gold : COL.blue); });
  const sp = W.L.t.findIndex((v, kk) => v === TILE.SPIKE && (kk % W.L.w) * T > camX && (kk % W.L.w) * T < camX + viewW); if (sp >= 0) show("spike", (sp % W.L.w) * T + 12, Math.floor(sp / W.L.w) * T + 12, "LIQUIDATION · jump over", "#ff7b72");
  const hd = W.L.dayHigh; if (hd && !hd.got) show("high", hd.x, hd.y, "DAY HIGH " + usd(hd.price) + " · +50", COL.gold);
  const r = W.L.t.findIndex((v, kk) => v === TILE.RUG && (kk % W.L.w) * T > camX && (kk % W.L.w) * T < camX + viewW); if (r >= 0) show("rug", (r % W.L.w) * T + 12, Math.floor(r / W.L.w) * T + 12, "RUG PULL · don't stand still", "#ff7b72");
  if (!on) return;
  const a = Math.min(1, (HINT_LIFE - on.age) / 30, (on.age + 1) / 10), small = cssW < 600, fs = small ? 13 : 14;
  ctx.globalAlpha = a * (.55 + .25 * Math.sin(W.f / 6)); ctx.strokeStyle = on.color; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx(on.wx), sy(on.wy), 16 * zoom, 0, 7); ctx.stroke(); ctx.globalAlpha = 1;
  ctx.font = "700 " + fs + "px " + FONT; const box = layoutHint(ctx.measureText(on.text).width, cssW, pillShown() ? hudTopPill : hudTop, runnerBox, T * zoom);
  if (!box) return;
  ctx.globalAlpha = a; ctx.fillStyle = "rgba(14,9,16,.92)"; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, 8); else ctx.rect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0); ctx.fill(); ctx.strokeStyle = on.color; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = on.color; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(on.text, (box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2 + 1); ctx.globalAlpha = 1;
  drawn.push({ kind: "hint", text: on.text, x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1 });
}
// THE POPUPS (#3251): "+10 stomp", "MOON BOOTS!", "checkpoint" ... above the runner and behind him, 0.8 s, smaller on a phone.
// Their age is counted here from the step the renderer first saw them; the simulation's fx timer is not read for it and not changed.
function drawPops(W) {
  const small = cssW < 600, size = popSize(small); ctx.font = "700 " + size + "px " + FONT;
  const pops = [];
  W.fx.forEach((e) => { if (e.kind !== "text") return; let f0 = POPS.get(e); if (f0 === undefined) { f0 = W.f; POPS.set(e, f0); } pops.push({ text: e.text, w: ctx.measureText(e.text).width, age: W.f - f0, ref: e }); });
  layoutPops(pops, runnerBox, T * zoom, small).forEach((r) => { label(r.text, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, r.size, r.ref.color, Math.max(0, r.alpha)); drawn.push({ kind: "pop", text: r.text, x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 }); });
}
let hudKey = "";
function placeHud(x, y, h, small) {
  const snd = document.getElementById("sndBtn"), tag = document.getElementById("modeTag");
  if (!snd || !tag || snd.parentNode.id !== "hudctl") return x;
  const sw = h + 4, tw = Math.max(h, tag.offsetWidth || h);
  const sx = x, tx = small ? cssW - PAD - tw : x + sw + 6, ty = small ? y + h + 6 : y;
  const k = [sx, y, h, tx, ty].map(Math.round).join(",");
  if (k !== hudKey) { hudKey = k;
    Object.assign(snd.style, { left: Math.round(sx) + "px", top: Math.round(y) + "px", height: h + "px", width: sw + "px" });
    Object.assign(tag.style, { left: Math.round(tx) + "px", top: Math.round(ty) + "px", height: h + "px", minWidth: h + "px" }); }
  return small ? x + sw + 6 : x + sw + 6 + tw + 6;
}
function pill(x, y, w, h) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, h / 2); else ctx.rect(x, y, w, h); ctx.fillStyle = "rgba(14,9,16,.82)"; ctx.fill(); ctx.strokeStyle = "rgba(255,255,255,.14)"; ctx.lineWidth = 1.5; ctx.stroke(); }

function drawHud(W, ghosts) {
  const sc = scoreOf(W), L = W.L, small = cssW < 600, fs = small ? 15 : 18, pad = 10, h = fs + 14;
  const cmi = L.colMeta[Math.floor((W.p.x + 8) / T)], m = L.meta[cmi >= 0 ? cmi : 0], onChart = cmi >= 0;
  const pills = [["⏱ " + W.time.toFixed(1) + "s", COL.text], ["₿ " + (W.stats.coins + W.stats.blocks * 5) + " sats", COL.gold], ["★ " + sc.base + (W.stats.hits === 0 ? " ×1.5" : ""), COL.btc]];
  // a phone: tighter pills, so the speaker fits right after the ★ pill (#3251, owner 2026-11-22: "tu das Sound-Icon neben die Sterne")
  const pp = small ? 18 : 24, gap = small ? 5 : 6;
  let x = pad; ctx.font = "700 " + fs + "px " + FONT;
  pills.forEach(([t, c]) => { const w = ctx.measureText(t).width + pp; pill(x, pad, w, h); label(t, x + w / 2, pad + h / 2 + 1, fs, c); x += w + gap; });
  // THE SPEAKER AND THE ROUND'S NUMBER IN THE HUD (#3251): DOM buttons placed on the pill row - the speaker after ★, the round's badge at the
  // right end of the price row on a phone, after the speaker on a wide screen; the stats row leaves them their room
  x = placeHud(x, pad, h, small);
  // price of the candle you stand on
  const ptxt = onChart ? hhmm(m.t) + " UTC  " + usd(m.c) + "  " + (m.move >= 0 ? "▲ " : "▼ ") + Math.abs(m.move * 100).toFixed(2) + "%" : (chartPrice(L.meta) || { text: "BTC" }).text;   // kanban #3793: the intro's words for the same chart
  const pc = onChart ? (m.green ? COL.green : COL.red) : COL.text;
  ctx.font = "700 " + fs + "px " + FONT; let pw = ctx.measureText(ptxt).width + 24, px = small ? pad : x, py = small ? pad + h + 6 : pad;
  pill(px, py, pw, h); label(ptxt, px + pw / 2, py + h / 2 + 1, fs, pc);
  // mini chart of the whole day: every candle, the part you see, you and the ghosts
  const mid = !small && cssW < 900;     // #3270: a phone held sideways - the mini chart on the second row, beside the entry pill
  const mw = small ? cssW - pad * 2 : mid ? Math.min(360, cssW * .5) : Math.min(420, Math.max(220, cssW - (px + pw) - pad * 3)), mh = mid ? 40 : 58, mx = small ? pad : cssW - mw - pad, my = small ? py + h + 6 : mid ? pad + h + 6 : pad;
  ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(mx, my, mw, mh, 12); else ctx.rect(mx, my, mw, mh); ctx.fillStyle = "rgba(14,9,16,.84)"; ctx.fill(); ctx.strokeStyle = "rgba(255,255,255,.14)"; ctx.lineWidth = 1.5; ctx.stroke();
  const ix = mx + 10, iw = mw - 20, iy = my + 8, ih = mh - 16, lvl = L.goal * T, toX = (wx) => ix + Math.max(0, Math.min(1, wx / lvl)) * iw;
  const hiP = Math.max(...L.meta.map((c) => c.h)), loP = Math.min(...L.meta.map((c) => c.l)), toY = (pp) => iy + (hiP - pp) / (hiP - loP || 1) * ih;
  const vx0 = toX(camX), vx1 = toX(camX + viewW); ctx.fillStyle = "rgba(255,255,255,.08)"; ctx.fillRect(vx0, iy - 3, vx1 - vx0, ih + 6); ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1; ctx.strokeRect(vx0 + .5, iy - 2.5, vx1 - vx0 - 1, ih + 5);
  L.meta.forEach((c) => { const cx = toX((c.x0 + 1.5) * T), w = Math.max(2, iw / L.meta.length * .6); ctx.fillStyle = c.green ? "#3fb950" : "#f85149"; ctx.fillRect(cx - .5, toY(c.h), 1, Math.max(1, toY(c.l) - toY(c.h))); ctx.fillRect(cx - w / 2, toY(Math.max(c.o, c.c)), w, Math.max(1.5, toY(Math.min(c.o, c.c)) - toY(Math.max(c.o, c.c)))); });
  const fxm = toX(L.goal * T); ctx.fillStyle = COL.btc; ctx.fillRect(fxm - 1, iy - 2, 2, ih + 4);
  const dot = (wx, c, r) => { ctx.beginPath(); ctx.arc(toX(wx), my + mh - 6, r, 0, 7); ctx.fillStyle = c; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#0c0608"; ctx.stroke(); };
  ghosts.forEach((gh) => { const i = Math.min(gh.path.length / 2 - 1, Math.floor(W.f / 2)) * 2; if (i >= 0) dot(gh.path[i], gh.color, 4.5); }); dot(W.p.x, COL.btc, 6);
  // THE POWER-UP TIMERS IN THE PILL ROW (#3251): "🌙 MOON BOOTS 10 s" as a pill where the HUD rows have room ("🌙 10 s" where they are
  // tight), else on the mini chart's top edge - no more text across the play band
  const act = []; if (W.p.boost > 0) act.push({ full: "⚡ LIGHTNING " + Math.ceil(W.p.boost / 60) + " s", short: "⚡ " + Math.ceil(W.p.boost / 60) + " s", c: COL.gold });
  PW_ORDER.forEach((k) => { const t = W.p.pw[k]; if (t > 0) { const s = k === "pill" ? "" : " " + Math.ceil(t / 60) + " s"; act.push({ full: PW_INFO[k].icon + " " + PW_INFO[k].text.split(" · ")[0] + s, short: PW_INFO[k].icon + (s || " 1 hit"), c: PW_INFO[k].color }); } });
  if (!act.length) return;
  const tagEl = document.getElementById("modeTag"), tagW = tagEl && tagEl.parentNode && tagEl.parentNode.id === "hudctl" ? Math.max(h, tagEl.offsetWidth || h) : 0;
  const slots = small ? [{ x: x, y: pad, end: cssW - pad }, { x: px + pw + gap, y: py, end: cssW - pad - (tagW ? tagW + gap : 0) }]
    : [{ x: px + pw + gap, y: pad, end: mid ? cssW - pad : mx - gap }];
  ctx.font = "700 " + fs + "px " + FONT;
  const items = act.map((a) => ({ ...a, wFull: ctx.measureText(a.full).width, wShort: ctx.measureText(a.short).width }));
  let ox = mx + mw - 6;
  layoutTimers(slots, items, pp, gap).forEach((r, i) => {
    if (r) { pill(r.x, r.y, r.w, h); label(r.text, r.x + r.w / 2, r.y + h / 2 + 1, fs, items[i].c); return; }
    const sf = small ? 11 : 13; ctx.font = "700 " + sf + "px " + FONT; const w = ctx.measureText(items[i].short).width + 12; ox -= w; pill(ox, my + 3, w, sf + 6); label(items[i].short, ox + w / 2, my + 3 + (sf + 6) / 2 + 1, sf, items[i].c); ox -= 4;
  });
}




return { fit, drawWorld, view, COL, usd };
})();
__m["packages/orange-pill-run/client/src/audio.js"] = (() => {
// Orange Pill Run - sound (kanban #3251, owner 2026-11-22): an ORIGINAL 8-bit loop and synthesized effects, all WebAudio, no files.
// Drawing/audio only: nothing here touches the simulation. worldEvents() reads two snapshots of the world the renderer already sees and names
// what happened between them; main.js plays them. The AudioContext is made on the first user gesture (the Play button: the iOS rule), the
// music ducks under effects, everything pauses while the tab is hidden, and the speaker setting (on / effects only / off) is remembered.

/** What one step did, from the world's counters (pure; node tests check it). */
function snapWorld(W) {
  const p = W.p, s = W.stats;
  return { coins: s.coins, blocks: s.blocks, stomps: s.stomps, hits: s.hits, powers: s.powers, high: s.high, cp: p.cp, hurtT: p.hurtT, shield: p.shield, boost: p.boost,
    vy: p.vy, dying: p.dying, done: W.done, finished: s.finished };
}
function worldEvents(a, b) {
  if (!a || !b) return [];
  const ev = [];
  if (b.stomps > a.stomps) ev.push("stomp");
  else if (b.vy < a.vy - 3 && b.vy < 0 && !b.dying) ev.push("jump");
  if (b.coins > a.coins) ev.push("coin");
  if (b.blocks > a.blocks) ev.push("coin");
  if (b.powers > a.powers || (b.shield && !a.shield) || b.boost > a.boost + 100 || (b.high && !a.high)) ev.push("power");
  if (b.hits > a.hits) ev.push("death");
  else if (b.hurtT > a.hurtT + 30 && !b.dying) ev.push("hurt");
  if (b.cp > a.cp) ev.push("checkpoint");
  if (b.done && !a.done) ev.push(b.finished ? "flag" : "timeup");
  return ev;
}

// ---------- the music: an original loop, C major, 140 bpm, 16 bars of eighth notes ----------
// Notes as MIDI numbers, 0 = rest; each array entry is one eighth. Written for this game; chords I-vi-IV-V and I-iii-IV-V-ish turns.
const BPM = 140;
const LEAD = [
  72, 0, 76, 79, 0, 79, 77, 76,   74, 0, 74, 77, 76, 74, 72, 0,
  69, 0, 72, 76, 0, 74, 72, 69,   71, 72, 74, 0, 67, 0, 0, 0,
  65, 0, 69, 72, 0, 72, 74, 72,   71, 0, 67, 71, 74, 0, 79, 77,
  76, 0, 72, 0, 74, 76, 77, 79,   81, 0, 79, 0, 77, 76, 74, 0,
  72, 0, 76, 79, 0, 79, 77, 76,   74, 0, 74, 77, 76, 74, 72, 0,
  76, 0, 77, 79, 0, 81, 79, 76,   77, 0, 76, 74, 72, 0, 74, 76,
  77, 0, 76, 74, 0, 72, 74, 76,   74, 0, 71, 0, 67, 69, 71, 74,
  72, 0, 67, 0, 64, 67, 72, 0,    84, 0, 0, 0, 0, 0, 0, 0,
];
const ROOTS = [48, 45, 41, 43, 48, 45, 41, 43, 48, 52, 53, 55, 53, 43, 48, 48];   // one per bar: C Am F G C Am F G C E F G F G C C
const BASS = [];
for (const r of ROOTS) BASS.push(r, 0, r + 12, 0, r + 7, 0, r + 12, r + 7);
const HATS = [];
for (let i = 0; i < 16; i++) HATS.push(2, 1, 1, 1, 2, 1, 1, 0);   // 2 = snare-ish, 1 = hat
const LOOP = { lead: LEAD, bass: BASS, hats: HATS, eighths: LEAD.length };
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

const SKEY = "orange-pill-run-sound";
const SOUND_MODES = ["on", "fx", "off"];   // music + effects, effects only, nothing
function makeAudio({ store = null, doc = typeof document !== "undefined" ? document : null } = {}) {
  let mode = "on";
  try { const v = store && store.getItem(SKEY); if (SOUND_MODES.includes(v)) mode = v; } catch (_) { /* no storage */ }
  let ctx = null, master = null, musicBus = null, fxBus = null, noiseBuf = null, timer = null, nextT = 0, idx = 0, playing = false;
  const AC = typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null;

  function unlock() {   // call from a user gesture
    if (!AC) return false;
    try {
      if (ctx && ctx.state === "closed") ctx = null;   // a closed one never plays again: a new one, in this gesture
      if (!ctx) {
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = mode === "off" ? 0 : 0.5; master.connect(ctx.destination);
        musicBus = ctx.createGain(); musicBus.gain.value = 0.32; musicBus.connect(master);
        fxBus = ctx.createGain(); fxBus.gain.value = 0.55; fxBus.connect(master);
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0); let x = 1;
        for (let i = 0; i < d.length; i++) { x = (x * 16807) % 2147483647; d[i] = (x / 2147483647) * 2 - 1; }   // its own noise, not Math.random
      }
      // not only "suspended": iOS also leaves a context "interrupted" (a call, the phone locked, another app's audio); every state but
      // running is resumed from the gesture (#3251)
      if (ctx.state !== "running" && !(doc && doc.hidden)) { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); }
      return true;
    } catch (_) { return false; }
  }
  function tone(bus, type, f, t, dur, vol, slide = null) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g); g.connect(bus); o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(bus, t, dur, vol, hp = 6000) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = "highpass"; f.frequency.value = hp;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    s.connect(f); f.connect(g); g.connect(bus); s.start(t); s.stop(t + dur + 0.02);
  }
  const E8 = 60 / BPM / 2;
  function schedule() {
    if (!ctx || !playing) return;
    while (nextT < ctx.currentTime + 0.12) {
      const i = idx % LOOP.eighths, l = LOOP.lead[i], b = LOOP.bass[i], h = LOOP.hats[i];
      if (l) tone(musicBus, "square", hz(l), nextT, E8 * 0.9, 0.16);
      if (b) tone(musicBus, "triangle", hz(b), nextT, E8 * 0.95, 0.42);
      if (h === 2) noise(musicBus, nextT, 0.09, 0.22, 1800); else if (h === 1) noise(musicBus, nextT, 0.03, 0.09, 7000);
      nextT += E8; idx++;
    }
  }
  function startMusic() {
    if (!ctx || mode !== "on") return;
    if (playing) return;
    playing = true; idx = 0; nextT = ctx.currentTime + 0.05;
    schedule(); timer = setInterval(schedule, 25);
  }
  function stopMusic() { playing = false; if (timer) clearInterval(timer); timer = null; }
  function duck() {
    if (!musicBus) return;
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t); musicBus.gain.setValueAtTime(0.2, t); musicBus.gain.linearRampToValueAtTime(0.32, t + 0.25);
  }
  const FX = {
    jump: (t) => tone(fxBus, "square", 330, t, 0.16, 0.18, 660),
    coin: (t) => { tone(fxBus, "square", 1318, t, 0.06, 0.15); tone(fxBus, "square", 1976, t + 0.06, 0.16, 0.15); },
    stomp: (t) => { tone(fxBus, "square", 220, t, 0.1, 0.25, 70); noise(fxBus, t, 0.08, 0.2, 900); },
    power: (t) => [523, 659, 784, 1047, 1319].forEach((f, i) => tone(fxBus, "square", f, t + i * 0.055, 0.1, 0.16)),
    hurt: (t) => tone(fxBus, "sawtooth", 440, t, 0.25, 0.18, 110),
    death: (t) => { [494, 466, 440, 392].forEach((f, i) => tone(fxBus, "square", f, t + i * 0.12, 0.13, 0.17)); noise(fxBus, t, 0.3, 0.12, 400); },
    checkpoint: (t) => [784, 988, 1175].forEach((f, i) => tone(fxBus, "triangle", f, t + i * 0.07, 0.14, 0.4)),
    flag: (t) => [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(fxBus, "square", f, t + i * 0.1, i === 5 ? 0.5 : 0.12, 0.17)),
    timeup: (t) => [659, 587, 523, 392].forEach((f, i) => tone(fxBus, "triangle", f, t + i * 0.16, 0.2, 0.45)),
  };
  function play(name) {
    if (!ctx || mode === "off" || ctx.state !== "running" || !FX[name]) return;
    try { if (playing) duck(); FX[name](ctx.currentTime + 0.005); } catch (_) { /* never break the game over a sound */ }
  }
  function setMode(m) {
    if (!SOUND_MODES.includes(m)) return mode;
    mode = m;
    try { store && store.setItem(SKEY, m); } catch (_) { /* no storage */ }
    if (mode !== "on") stopMusic();
    if (master) master.gain.value = mode === "off" ? 0 : 0.5;
    return mode;
  }
  const next = () => setMode(SOUND_MODES[(SOUND_MODES.indexOf(mode) + 1) % SOUND_MODES.length]);
  if (doc) doc.addEventListener("visibilitychange", () => { if (!ctx) return; try { if (doc.hidden) ctx.suspend(); else ctx.resume(); } catch (_) {} });
  return { unlock, startMusic, stopMusic, play, setMode, next, get mode() { return mode; }, get state() { return ctx ? ctx.state : "none"; }, get musicOn() { return playing; }, get gain() { return master ? master.gain.value : null; } };
}

return { snapWorld, worldEvents, BPM, LOOP, SOUND_MODES, makeAudio };
})();
__m["packages/orange-pill-run/client/src/frameloop.js"] = (() => {
// Orange Pill Run - the frame clock and the drawn-between-steps positions (kanban #3335, owner 2026-11-22: "Das Spiel ruckelt auf dem
// laptop"). The simulation stays at a fixed 60 steps per second (src/sim, deterministic, the log and the score never change);
// the screen runs at its own rate (120 Hz on a ProMotion display). Drawing the state of the last whole step showed the same picture on
// every other frame at 120 Hz (measured: 50 % of the frames without camera movement) and 0/2-step pairs at 60 Hz (10 %).
// Now every frame draws the moving things between the step before and the last step, at alpha = the unspent time / STEP.
// The positions are set for the draw only and put back exactly (the same numbers) before anything steps again.

// clock.advance(now, speed, paused, can, step): adds the time since the last frame (at most maxDt, nothing while paused), runs step() while
// a whole step is due and can() holds, returns the steps taken. clock.alpha(): how far the screen is between the last two steps (0..1).
function makeClock(STEP, maxDt = .1) {
  let acc = 0, last = 0;
  return {
    reset(now) { acc = 0; last = now; },
    advance(now, speed, paused, can, step) {
      const dt = Math.max(0, Math.min(maxDt, (now - last) / 1000)); last = now;
      if (!paused) acc += dt * speed;
      let n = 0; while (acc >= STEP && can()) { step(); acc -= STEP; n++; }
      return n;
    },
    alpha: () => Math.max(0, Math.min(1, acc / STEP)),
  };
}

// what moves between steps: the runner, the enemies, the printers' bills, the FUD clouds, the rising and magnet-pulled items and coins
const KEYS = ["x", "y", "by"];
const movers = (W) => [W.p, ...W.L.enemies, ...W.bills, ...W.L.clouds, ...W.L.items, ...W.L.coins];
// a jump longer than this between two steps is a teleport (a respawn at the checkpoint, a bear put back), never drawn in between
const TELEPORT = 48;

// the positions before a step, by object
function snapMovers(W) {
  const m = new Map();
  for (const o of movers(W)) m.set(o, [o.x, o.y, o.by]);
  return m;
}

// draw(frame) with every mover at prev + (now - prev) * alpha; frame = the step count between the two steps, for the animations.
// Each changed number is put back afterwards, also if draw throws.
function drawBetween(W, prev, alpha, draw) {
  const back = [];
  if (prev && alpha < 1) {
    for (const o of movers(W)) {
      const s = prev.get(o); if (!s) continue;
      for (let k = 0; k < 3; k++) {
        const key = KEYS[k], was = s[k], cur = o[key];
        if (typeof was !== "number" || typeof cur !== "number" || was === cur || !Number.isFinite(was) || !Number.isFinite(cur) || Math.abs(cur - was) > TELEPORT) continue;
        back.push(o, key, cur); o[key] = was + (cur - was) * alpha;
      }
    }
  }
  const frame = prev ? Math.max(0, W.f - 1 + alpha) : W.f;
  try { return draw(frame); }
  finally { for (let i = 0; i < back.length; i += 3) back[i][back[i + 1]] = back[i + 2]; }
}

return { makeClock, TELEPORT, snapMovers, drawBetween };
})();
__m["packages/orange-pill-run/client/src/rules.js"] = (() => {
// Orange Pill Run - the public rules (kanban #3251). One source: the game's Rules sheet and the rules page (client/dist/rules.html) both read it.
// #3550 (owner 2026-11-23 "Wenn er nicht ins Ziel kommt, gibt es keinen Bonus, das ist die Regel"): x1.5 only for a run that reaches the flag; +3 s per death; the jump.
// kanban #3927 (owner 2026-11-28): the game pays nothing any more - a free round and its leaderboard.
// The last lines are the card's own words; #3273 (owner 2026-11-22): free to play, no entry, no pot. Waiting for the owner's approval of the whole text (#3251 "Done when").
const RULES_TITLE = "Orange Pill Run: the rules";
const RULES = [
  ["Round", "One round each UTC day, from 00:00 to 24:00 UTC. No new attempt starts in the last 5 minutes of a round."],
  ["Level", "The level is the previous UTC day's Bitcoin chart: 48 candles of 30 minutes, BTC-USD from Coinbase. Everyone plays the same level."],
  ["Free to play", "Free to play. 5 attempts a day, your best counts on the daily leaderboard."],
  ["Attempts", "At most 5 attempts per player and round. A run is sent within 10 minutes of its start."],
  ["Score", "The server replays your inputs and scores the run itself. Your best score of the round counts."],
  ["Speed", "Faster finishes score much more: 20 points for every second under the level's par time. Sats, stomps, the flag (100) and the day high (50) count too; a run that reaches the flag without a hit scores ×1.5. A run that misses the flag gets no time bonus and no ×1.5. Each death adds 3 s to your run time; a run ends at 3 minutes of run time, deaths included."],
  ["Tie-break", "On equal scores the shorter run time ranks higher, then the earlier submission."],
  ["Jump", "A short tap or click is a small hop; hold longer to jump higher. On a computer: click, Space or the Up arrow."],
  ["Humans only", "Humans only. Bots, scripts, automated or assisted play are excluded."],
  ["Fair play", "Any exploit or cheat disqualifies: changing the game or its data, more than one account, playing for someone else, abusing a bug instead of reporting it. Found a bug? Report it in the Arena's feedback."],
  ["Review", "We review the top runs and may remove a run or a player from the leaderboard. Our decision is final."],
];

// #3550: the hint for the first seconds of a run - a short press hops, a long one jumps high; a mouse or keyboard player reads click, Space or Up
const hintText = (fine) => (fine ? "Click, Space or ↑: short = small hop, hold = high jump" : "Tap: small hop · hold: high jump");

return { RULES_TITLE, RULES, hintText };
})();
__m["packages/arena-protocol/src/threshold.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE COMMITTEE THRESHOLD, the one rule the door, the settle, the verdict and
 * the page all read: 2 slots -> 2-of-2 (this build), 7 slots -> 5-of-7.
 *
 * Its own module so the client bundle can carry it without genesis.js, which
 * reaches into the engine. `genesis.js` re-exports it for the node.
 */
function receiptsNeeded(slots) {
  if (slots === 2) return 2;
  if (slots === 7) return 5;
  // A CONTRACT THAT NAMES ITS DRAW (§5A.7 reserve seats): 9 drawn for 7 seats, 3 for 2 - the threshold is the
  // seats', never more of the drawn than the seats need
  if (slots === 9) return 5;
  if (slots === 3) return 2;
  throw new Error(`no committee threshold for ${slots} slots`);
}

/**
 * A FEDERATION'S OWN THRESHOLD over its guardian seats (§23A: "2f + 1 ... 7 of 10, 5 of 7, 3 of 4"; fedimint's own n - floor((n - 1) / 3)):
 * what its reserve key needs (§27A.9.2, "the 5-of-7 key of its guardian seats"). Not a game committee's threshold (receiptsNeeded) -
 * that one knows the committee sizes only, and a federation of the founding's ten got no reserve key from it (kanban #397, 2026-10-23).
 */
function guardianThreshold(n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`no guardian threshold for ${n} seats`);
  return n - Math.floor((n - 1) / 3);
}

return { guardianThreshold, receiptsNeeded };
})();
__m["packages/arena-protocol/src/utf8.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UTF-8 in plain JavaScript.
//
// TextEncoder and TextDecoder are Web APIs, not ECMAScript. Node and browsers
// have them; the engine shells do not, and neither does every embedding a node
// operator might use. For a package whose output pins money, depending on a
// host API for the byte-level meaning of a string is the wrong trade - the
// encoding is part of the protocol, so it belongs in the protocol.
//
// Surrogate handling is strict on purpose. TextEncoder silently writes U+FFFD
// for an unpaired surrogate, and two implementations disagreeing about whether
// that substitution happened is a fork.

function utf8Encode(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);

    if (c >= 0xd800 && c <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('unpaired high surrogate');
      c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new Error('unpaired low surrogate');
    }

    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63),
                  0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

/**
 * Strict decode: overlong forms, truncated sequences and out-of-range code
 * points are errors rather than replacement characters. A decoder that repairs
 * bad input accepts messages a stricter peer rejects.
 */
function utf8Decode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length;) {
    const b0 = bytes[i];
    let c, need;

    if (b0 < 0x80) { c = b0; need = 0; }
    else if ((b0 & 0xe0) === 0xc0) { c = b0 & 31; need = 1; }
    else if ((b0 & 0xf0) === 0xe0) { c = b0 & 15; need = 2; }
    else if ((b0 & 0xf8) === 0xf0) { c = b0 & 7; need = 3; }
    else throw new Error('bad UTF-8 lead byte at ' + i);

    if (i + need >= bytes.length + (need === 0 ? 1 : 0) && need > 0
        && i + need > bytes.length - 1) throw new Error('truncated UTF-8 at ' + i);

    for (let k = 1; k <= need; k++) {
      const b = bytes[i + k];
      if ((b & 0xc0) !== 0x80) throw new Error('bad UTF-8 continuation at ' + (i + k));
      c = (c << 6) | (b & 63);
    }

    const min = [0, 0x80, 0x800, 0x10000][need];
    if (need > 0 && c < min) throw new Error('overlong UTF-8 at ' + i);
    if (c > 0x10ffff) throw new Error('code point out of range at ' + i);
    if (c >= 0xd800 && c <= 0xdfff) throw new Error('surrogate encoded in UTF-8 at ' + i);

    if (c < 0x10000) s += String.fromCharCode(c);
    else {
      c -= 0x10000;
      s += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
    }
    i += need + 1;
  }
  return s;
}

return { utf8Decode, utf8Encode };
})();
__m["packages/arena-protocol/src/encode.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Hand-written fixed-layout binary encoding.
//
// Not JSON: key order, number formatting, -0 and unicode escaping are
// unspecified enough that JSON.stringify is not a specification. Not canonical
// CBOR: defensible in principle, but every library has its own reading of
// "canonical", and a library upgrade must never change a round_id.
//
// Big-endian throughout, which is a choice and not an accident - it is what
// every wire format and every hash construction already uses, so a reader can
// check the bytes by eye against a hexdump.

const { utf8Encode, utf8Decode } = __m["packages/arena-protocol/src/utf8.js"];

/** Growable output buffer. */
class Writer {
  constructor() { this.buf = new Uint8Array(256); this.len = 0; }

  _need(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length;
    while (size < this.len + n) size <<= 1;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v) {
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error('u8 out of range: ' + v);
    this._need(1); this.buf[this.len++] = v; return this;
  }

  u16(v) {
    if (!Number.isInteger(v) || v < 0 || v > 65535) throw new Error('u16 out of range: ' + v);
    this._need(2);
    this.buf[this.len++] = (v >>> 8) & 255;
    this.buf[this.len++] = v & 255;
    return this;
  }

  u32(v) {
    if (!Number.isInteger(v) || v < 0 || v > 4294967295) throw new Error('u32 out of range: ' + v);
    this._need(4);
    this.buf[this.len++] = (v >>> 24) & 255;
    this.buf[this.len++] = (v >>> 16) & 255;
    this.buf[this.len++] = (v >>> 8) & 255;
    this.buf[this.len++] = v & 255;
    return this;
  }

  /**
   * 64-bit unsigned, BigInt only.
   *
   * Refusing a Number here is the point: amounts, timestamps and heights all
   * exceed 2^53 eventually, and a silent Number path is how a payout table
   * ends up off by a millisatoshi in a way no test with small numbers finds.
   */
  u64(v) {
    if (typeof v !== 'bigint') throw new Error('u64 needs a BigInt, got ' + typeof v);
    if (v < 0n || v > 0xffffffffffffffffn) throw new Error('u64 out of range: ' + v);
    this._need(8);
    for (let s = 56n; s >= 0n; s -= 8n) this.buf[this.len++] = Number((v >> s) & 0xffn);
    return this;
  }

  i32(v) {
    if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647)
      throw new Error('i32 out of range: ' + v);
    return this.u32(v >>> 0);
  }

  /**
   * 64-bit SIGNED, BigInt only, two's complement (feature 8: a scalar market's bounds and an attested value may be
   * below zero - a temperature, a price change). Written as the u64 with the same bits, so a reader that knows the field is
   * signed reads it back exactly; nothing written before uses it.
   */
  i64(v) {
    if (typeof v !== 'bigint') throw new Error('i64 needs a BigInt, got ' + typeof v);
    if (v < -0x8000000000000000n || v > 0x7fffffffffffffffn) throw new Error('i64 out of range: ' + v);
    return this.u64(v < 0n ? v + 0x10000000000000000n : v);
  }

  bytes(b, expected) {
    // SAID BY NAME, not crashed. A missing field used to read `undefined.length`
    // and hand the caller "Cannot read properties of undefined" - which names
    // neither the field nor the length it wanted, and every other refusal in
    // this encoder does both.
    if (!(b instanceof Uint8Array))
      throw new Error(`expected ${expected === undefined ? '' : expected + ' '}bytes, got ${b === undefined ? 'nothing' : typeof b}`);
    if (expected !== undefined && b.length !== expected)
      throw new Error('expected ' + expected + ' bytes, got ' + b.length);
    this._need(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
    return this;
  }

  bytes32(b) { return this.bytes(b, 32); }

  /**
   * UTF-8 with a u16 length. Unpaired surrogates are rejected rather than
   * replaced: TextEncoder would quietly write U+FFFD, and two implementations
   * disagreeing about whether that happened is a fork.
   */
  str(s) {
    if (typeof s !== 'string') throw new Error('str needs a string');
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const n = s.charCodeAt(i + 1);
        if (!(n >= 0xdc00 && n <= 0xdfff)) throw new Error('unpaired high surrogate');
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error('unpaired low surrogate');
    }
    const b = utf8Encode(s);
    return this.u16(b.length).bytes(b);
  }

  /**
   * u16 count, then each item.
   *
   * When the protocol says an array is sorted, the encoder ASSERTS it rather
   * than sorting silently - a caller that forgot must not be able to produce a
   * valid-looking artifact, because the sort order is part of what the hash
   * commits to.
   */
  vec(items, write, { sortedBy } = {}) {
    if (items.length > 65535) throw new Error('vec longer than u16');
    if (sortedBy) {
      for (let i = 1; i < items.length; i++)
        if (sortedBy(items[i - 1], items[i]) > 0)
          throw new Error('vec is not sorted at index ' + i);
    }
    this.u16(items.length);
    for (const it of items) write(it, this);
    return this;
  }

  finish() { return this.buf.slice(0, this.len); }
}

/** The mirror of Writer, for anything that has to read what it wrote. */
class Reader {
  constructor(bytes) { this.b = bytes; this.at = 0; }

  _take(n) {
    if (this.at + n > this.b.length) throw new Error('reader ran off the end');
    const v = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return v;
  }

  u8() { return this._take(1)[0]; }
  u16() { const b = this._take(2); return (b[0] << 8) | b[1]; }
  u32() { const b = this._take(4); return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; }
  i32() { return this.u32() | 0; }
  i64() { const v = this.u64(); return v >= 0x8000000000000000n ? v - 0x10000000000000000n : v; }

  u64() {
    const b = this._take(8);
    let v = 0n;
    for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[i]);
    return v;
  }

  bytes(n) { return this._take(n).slice(); }
  bytes32() { return this.bytes(32); }
  str() { return utf8Decode(this._take(this.u16())); }
  vec(read) { const n = this.u16(), out = []; for (let i = 0; i < n; i++) out.push(read(this)); return out; }

  /** Nothing may be left over: trailing bytes are a different message. */
  end() {
    if (this.at !== this.b.length)
      throw new Error('trailing bytes: ' + (this.b.length - this.at));
  }
}

return { Reader, Writer };
})();
__m["packages/arena-protocol/src/sha256.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SHA-256 in integer-only JavaScript - THE ENGINE'S OWN (the engine imports no game). The same code as
// nextblock/src/sha256.js, which stays inside the core's hash; nextblock/test/engine-shared.test.js holds the two to the
// same digests.
//
// The core cannot use node:crypto (it runs in the browser) or SubtleCrypto (it
// is async, and hashing sits inside a synchronous tick). Everything here is
// 32-bit integer work, which the specification defines exactly.

const K = new Int32Array([
  0x428a2f98|0, 0x71374491|0, 0xb5c0fbcf|0, 0xe9b5dba5|0, 0x3956c25b|0, 0x59f111f1|0,
  0x923f82a4|0, 0xab1c5ed5|0, 0xd807aa98|0, 0x12835b01|0, 0x243185be|0, 0x550c7dc3|0,
  0x72be5d74|0, 0x80deb1fe|0, 0x9bdc06a7|0, 0xc19bf174|0, 0xe49b69c1|0, 0xefbe4786|0,
  0x0fc19dc6|0, 0x240ca1cc|0, 0x2de92c6f|0, 0x4a7484aa|0, 0x5cb0a9dc|0, 0x76f988da|0,
  0x983e5152|0, 0xa831c66d|0, 0xb00327c8|0, 0xbf597fc7|0, 0xc6e00bf3|0, 0xd5a79147|0,
  0x06ca6351|0, 0x14292967|0, 0x27b70a85|0, 0x2e1b2138|0, 0x4d2c6dfc|0, 0x53380d13|0,
  0x650a7354|0, 0x766a0abb|0, 0x81c2c92e|0, 0x92722c85|0, 0xa2bfe8a1|0, 0xa81a664b|0,
  0xc24b8b70|0, 0xc76c51a3|0, 0xd192e819|0, 0xd6990624|0, 0xf40e3585|0, 0x106aa070|0,
  0x19a4c116|0, 0x1e376c08|0, 0x2748774c|0, 0x34b0bcb5|0, 0x391c0cb3|0, 0x4ed8aa4a|0,
  0x5b9cca4f|0, 0x682e6ff3|0, 0x748f82ee|0, 0x78a5636f|0, 0x84c87814|0, 0x8cc70208|0,
  0x90befffa|0, 0xa4506ceb|0, 0xbef9a3f7|0, 0xc67178f2|0,
]);

const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) | 0;

/** Returns the 32 raw digest bytes. */
function sha256bytes(bytes) {
  return words(bytes);
}

/** Returns a 64-character lower-case hex digest of the bytes given. */
function sha256hex(bytes) {
  const w = words(bytes);
  const digits = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) out += digits[(w[i] >>> 4) & 15] + digits[w[i] & 15];
  return out;
}

function words(bytes) {
  const len = bytes.length;
  const bitLenHi = Math.floor(len / 536870912);
  const bitLenLo = (len << 3) >>> 0;

  const blocks = ((len + 9 + 63) / 64) | 0;
  const padded = new Uint8Array(blocks << 6);
  padded.set(bytes);
  padded[len] = 128;
  const tail = (blocks << 6) - 8;
  padded[tail] = (bitLenHi >>> 24) & 255;
  padded[tail + 1] = (bitLenHi >>> 16) & 255;
  padded[tail + 2] = (bitLenHi >>> 8) & 255;
  padded[tail + 3] = bitLenHi & 255;
  padded[tail + 4] = (bitLenLo >>> 24) & 255;
  padded[tail + 5] = (bitLenLo >>> 16) & 255;
  padded[tail + 6] = (bitLenLo >>> 8) & 255;
  padded[tail + 7] = bitLenLo & 255;

  let h0 = 0x6a09e667|0, h1 = 0xbb67ae85|0, h2 = 0x3c6ef372|0, h3 = 0xa54ff53a|0;
  let h4 = 0x510e527f|0, h5 = 0x9b05688c|0, h6 = 0x1f83d9ab|0, h7 = 0x5be0cd19|0;
  const w = new Int32Array(64);

  for (let b = 0; b < blocks; b++) {
    const off = b << 6;
    for (let i = 0; i < 16; i++) {
      const j = off + (i << 2);
      w[i] = ((padded[j] << 24) | (padded[j+1] << 16) | (padded[j+2] << 8) | padded[j+3]) | 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i-15], y = w[i-2];
      const s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) | 0;
      const s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) | 0;
      w[i] = (((w[i-16] + s0) | 0) + ((w[i-7] + s1) | 0)) | 0;
    }
    let a = h0, bb = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) | 0;
      const ch = ((e & f) ^ (~e & g)) | 0;
      const t1 = ((((h + S1) | 0) + ((ch + K[i]) | 0)) + w[i]) | 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) | 0;
      const maj = ((a & bb) ^ (a & c) ^ (bb & c)) | 0;
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + bb) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    const v = hs[i], o = i << 2;
    out[o] = (v >>> 24) & 255;
    out[o + 1] = (v >>> 16) & 255;
    out[o + 2] = (v >>> 8) & 255;
    out[o + 3] = v & 255;
  }
  return out;
}

return { sha256bytes, sha256hex };
})();
__m["packages/arena-protocol/src/bytes.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Canonical byte utilities shared across arena-protocol (kanban #5003, #5011).
// Strictest behaviour everywhere: exact Uint8Array checks, exact lengths, strict hex.

// ONE FLAT STRING, NOT A ROPE (2026-10-15: "Do everything you can to lower the load"). `s +=` two characters a byte
// built a V8 cons string - a tree of up to 79 string objects for a 32-byte id - and every id kept as a Map key, a Set entry or
// in a list kept the whole tree. The pieces joined once make one sequential string of the same characters.
const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

const HEX_NIBBLE = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_NIBBLE[48 + i] = i;
for (let i = 0; i < 6; i++) { HEX_NIBBLE[65 + i] = 10 + i; HEX_NIBBLE[97 + i] = 10 + i; }

/** Lowercase hex string for `bytes` (Uint8Array). */
function toHex(bytes) {
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX_PAIRS[bytes[i]];
  return out.join('');
}

/** Strict hex decoder: even-length [0-9a-fA-F]* string -> Uint8Array; throws on any non-hex or non-string input. */
function fromHex(hex) {
  if (typeof hex !== 'string') throw new Error('hex must be a string');
  const len = hex.length;
  if (len & 1) throw new Error('odd-length hex');
  const out = new Uint8Array(len >> 1);
  for (let i = 0, j = 0; i < len; i += 2, j++) {
    const c1 = hex.charCodeAt(i);
    const c2 = hex.charCodeAt(i + 1);
    const hi = c1 < 128 ? HEX_NIBBLE[c1] : -1;
    const lo = c2 < 128 ? HEX_NIBBLE[c2] : -1;
    if ((hi | lo) < 0) throw new Error('invalid hex');
    out[j] = (hi << 4) | lo;
  }
  return out;
}

/** Whether `v` is a Uint8Array (and, if `len` is given, of exact length `len`). */
const isBytes = (v, len) => v instanceof Uint8Array && (len === undefined || v.length === len);

/** Whether `v` is a 32-byte Uint8Array. */
const isBytes32 = (v) => v instanceof Uint8Array && v.length === 32;

/** Strict byte equality: both must be Uint8Array of identical length and content. */
function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Lexicographical unsigned byte comparison over two Uint8Arrays, with length tie-break. */
function compareBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) throw new TypeError('compareBytes expects Uint8Array');
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** Concatenate zero or more Uint8Arrays into a single new Uint8Array. */
function joinBytes(...parts) {
  let len = 0;
  for (const p of parts) {
    if (!(p instanceof Uint8Array)) throw new TypeError('joinBytes expects Uint8Array');
    len += p.length;
  }
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

return { bytesEqual, compareBytes, fromHex, isBytes, isBytes32, joinBytes, toHex };
})();
__m["packages/arena-protocol/src/hash.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Tagged hashing, BIP-340 style.
//
//   H_tag(x) = sha256( sha256(tag) || sha256(tag) || x )
//
// The doubled tag digest is what makes the prefix impossible to collide into
// by choosing a message: an attacker would have to find a message beginning
// with 64 bytes they do not control.
//
// sha256 comes from nextblock rather than a library. It is integer-only and
// already carried through the determinism harness, and a hash that pins money
// should not gain a dependency whose version could change its output.

const { sha256bytes } = __m["packages/arena-protocol/src/sha256.js"];
const { utf8Encode } = __m["packages/arena-protocol/src/utf8.js"];

const tagCache = new Map();

function tagPrefix(tag) {
  let p = tagCache.get(tag);
  if (p === undefined) {
    const d = sha256bytes(utf8Encode(tag));
    p = new Uint8Array(64);
    p.set(d, 0);
    p.set(d, 32);
    tagCache.set(tag, p);
  }
  return p;
}

/** Tagged hash of some bytes. Returns 32 bytes. */
/**
 * PLAIN SHA-256, named here so that nothing outside this package has to reach
 * into the core for it.
 *
 * `arena-node` may touch the simulator through exactly one door - `replay.js` -
 * and an `import` of `core/src/sha256.js` for a stake commitment is that rule
 * being weakened for a good reason, which is how it would always go. The hash
 * is not a simulation; it belongs to the protocol, and it lives here.
 */
const sha256 = (bytes) => sha256bytes(bytes);

function taggedHash(tag, bytes) {
  const prefix = tagPrefix(tag);
  const buf = new Uint8Array(prefix.length + bytes.length);
  buf.set(prefix, 0);
  buf.set(bytes, prefix.length);
  return sha256bytes(buf);
}

const { toHex, fromHex } = __m["packages/arena-protocol/src/bytes.js"];


/** Big-endian bytes to BigInt. Used for sortition tickets. */
function bytesToBigInt(bytes) {
  let v = 0n;
  for (let i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]);
  return v;
}

return { bytesToBigInt, fromHex, sha256, taggedHash, toHex };
})();
__m["packages/arena-protocol/src/old-series.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PICK B (RULED 2026-09-30 08:55, OLD-BEACON-0850): ONE NAMED EXCEPTION TO THE NETWORK IDENTITY AND TO THE SERIES
// LEAD AND GRID RULES, FOR ONE SERIES.
//
// Series 3cfbe516d93ddf4b was published on testnet4 (3029fc6f, block 154237; beacon 154268; committee_time 2026-09-28
// 19:52:05Z; start 2026-09-29 19:52:05Z) under the testnet4 network id as it stood then, 26b9162e... . 04c5ecec made
// genesis_series_start a genesis parameter the next day, which moved testnet4's id to bf876cb1... and put its series
// grid at 2026-10-01 - so every node refused this series as another network's, off the grid, and held to the 72 h lead a
// network nobody knows gets (a node loading it exited). Ruled: the current code accepts THIS series from the old id,
// beside bf876cb1; 24 h before its start (testnet4's own lead) is enough; beacon 154268 still counts. Nothing else of the
// old id is taken: a round naming it that is not a round of this series is refused (server.js POST /round).
const { fromHex } = __m["packages/arena-protocol/src/hash.js"];

/** testnet4's network id before genesis_series_start (04c5ecec): the id series 3cfbe516 names. */
const NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS = fromHex('26b9162e72a397a4433f3cae8ea213a9a3fc2094bc04c1789a91b691edc9f62f');

/** The one series of that id the current code takes. */
const OLD_TESTNET4_SERIES_ID = fromHex('3cfbe516d93ddf4bd2ca31c4fff6bd1dbe2dc4154e05fb7f184f1a5fd5a16d93');

const sameId = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);
const isOldTestnet4Id = (networkId) => sameId(networkId, NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS);
const isOldTestnet4Series = (seriesIdBytes) => sameId(seriesIdBytes, OLD_TESTNET4_SERIES_ID);

/**
 * ITS CENSUS AS ITS PUBLISHER READ IT (the same ruling, measured 2026-09-30): the series names census root 726a0b87...,
 * which the 2026-09-28 runner derived from a view starting at its bonds' floor - 20 = 154152: the seven bonds at 154172.
 * A node's 2016-block lookback also sees each key's earlier bond at 154120 - fourteen entries, root a86ea4e0... - and
 * refused every round of the series. For this series alone the census is read from 154152, as published. The committee
 * is the same seven keys either way (one key, one seat).
 */
const OLD_TESTNET4_SERIES_CENSUS_FROM = 154152;

/**
 * ITS FEDERATION'S BONDING, READ WHERE THE GUARDIANS ARE NAMED (the same ruling, measured 2026-09-30): §23.6 takes a paying
 * round only on a federation whose guardians are bonded - guardian_of[] in the census's advertisements. The series'
 * census (154206) predates the advertisement updates that name each node's guardian (154282), so every node refused its
 * rounds "on an unbonded federation" while the guardians are bonded on the chain. For this series alone the bonding is
 * read from the census at this fixed height, after those updates; its committee stays its own census's.
 */
const OLD_TESTNET4_SERIES_BOND_HEIGHT = 154300;

return { NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS, OLD_TESTNET4_SERIES_BOND_HEIGHT, OLD_TESTNET4_SERIES_CENSUS_FROM, OLD_TESTNET4_SERIES_ID, isOldTestnet4Id, isOldTestnet4Series };
})();
__m["packages/arena-protocol/src/genesis-ids.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Protected by LICENSE section 2: no copy or fork may change the network id or the protocol developers' donation set here.
// Generated by tools/make-genesis.mjs. Public hashes and pubkeys only.
//
// RE-PINNED 2026-10-08 (spec 0A.9 "every wire tag is renamed"): the tags moved from BLWP/v1/... to
// ARENA/v1/..., and the network id is a tagged hash (ARENA/v1/NetworkId), so both ids moved; the public keys and the
// genesis config hash did not (bbae68dc...).
//   regtest   30927357... -> 9855e679...     testnet4  bf876cb1... -> 1060078b...
// The regtest donation sets are re-signed under the new id here; testnet4's are re-signed on (the cutover).
// THE TEST ARBITRATION SECRETS KEEP THEIR DERIVATION (BLWP/v1/TestArbitration, below): the keys are a genesis fact a
// confirmed testnet4 bond's slash leaf commits to, and 0A.9 keeps those bonds by re-affirmation, never by a new bond.
//
// RE-PINNED 2026-09-26 (the owner 22:54, spec e7f71f5f): the testnet federation is 3 of 4, so testnet4's
// federation_nominal - hashed into the id since v4.6.5 - moved 2 -> 4. Nothing else moved; regtest was already 4.
//   testnet4  55307fd7... -> 26b9162e...     regtest  unchanged
// The test donation sets are re-signed under the new id (tools/sign-donation-set.mjs).
//
// RE-PINNED 2026-09-23, the same gate as 2026-09-21 below: 087b707f (2026-09-23, "Raise fight
// difficulty about 10% and tighten the paying front") moved rules the game config hashes - FIRE_DAMAGE 11/13
// -> 12/14, RIFLE_DAMAGE 10 -> 11, FRONT_SCORE_SPAN 40 -> 36 m - and pinned nothing, so genesis.test was red
// and every round would have named an id describing the old game. The rules were not touched; the pins move
// to the rules played. Recomputed with the same public keys (the donation and recovery keys are unchanged):
//   genesisConfigHash  b0f1c338... -> bbae68dc...
//   testnet4           9715f0c6... -> 55307fd7...     regtest  66f5caba... -> 83cea98f...
// The test donation sets are re-signed under the new ids (tools/sign-donation-set.mjs).
//
// RE-PINNED AGAIN 2026-09-21 (v4.6.5): §27A.6's FEDERATION parameters are genesis parameters and were
// not hashed. Without them two networks could share an id while one drains a federation in 24 h and the
// other in 28 d, and a contract naming that id would not say how long its holder's money can be frozen
// or how long he has to claim it. federation_nominal, abandon_blocks, departure_notice, founding_window,
// drain_blocks and claim_blocks are in `encodeGenesisParameters` now, so both ids moved again:
//   testnet4  e9171215... -> 9715f0c6...     regtest  06ad7746... -> 66f5caba...
//
// RE-PINNED 2026-09-21 (the owner: "the network id is a gate, not a waiver"). `encodeGameConfig()` writes
// BLOCK_TICKS into the bytes the genesis config hash is taken over, and a network id is taken over that.
// The ids below were pinned at 94d9b1c5; c01cc655 - "a round is three minutes, and the constant is the
// default a contract overrides" - moved BLOCK_TICKS from 9000 to 10800 afterwards, and nothing re-pinned
// them, so protocol/genesis.test.js had been red and the Daily had been holding stakes under an id that
// described a game with a different round length. Measured before the change:
//
//   genesisConfigHash  computed b0f1c338...  pinned 04580b8f...
//   testnet4           computed e9171215...  pinned a677bbae...
//   regtest            computed 06ad7746...  pinned b07c4a09...
//
// The RULES were not touched to match the old pin; the pin was moved to the id of the rules actually
// played. Every contract, bond and donation set signed under the old ids stops matching, which is the
// point: no real stake under an id that does not describe the round.
//
// The two network ids were recomputed by hand when `arbitration_k`,
// `arbitration_m` and then the arbitration KEYS joined the genesis parameters: adding a field to a hashed
// object moves the hash, and a network id that did not move would mean the new
// field was not in it. The DONATION KEYS below are unchanged and were not
// regenerated - `make-genesis.mjs` makes new ones every run, and the ids are a
// function of these same public keys, so recomputing beat rerunning.
const { fromHex } = __m["packages/arena-protocol/src/hash.js"];

const GENESIS_CONFIG_HASH = fromHex('bbae68dc11e6e25f3dbb4d225cd52f2d4b32095a61a3bd1d8ced655eed82a5f1');
const NETWORK_ID_REGTEST = fromHex('9855e6790b51f0a6ec3ee1a4d83f4de9ad4be7bffb169f0525ad00a59ced5b38');
const NETWORK_ID_TESTNET4 = fromHex('1060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15');
const AUTHORITY_PUBKEY_REGTEST = fromHex('6a0bbf5d24255489cdd44d0c33ac1e3ff4006491ec7d76bc1ea5723e5c59b700');
const RECOVERY_PUBKEY_REGTEST = fromHex('981ca74b57d303c6053b9c1335d111817a74bd82ced80f87491d1d9a4fb9d7ae');
const AUTHORITY_PUBKEY_TESTNET4 = fromHex('ea65169edd6387d681a3c6b14c5a17243d49fcdcdbf60816b0e2cb2771a8c9bc');
const RECOVERY_PUBKEY_TESTNET4 = fromHex('6aa9f9a67f0dba65360fadaff996b3bc0223283b3a88d527df6970625ecec453');

/**
 * THE ARBITRATION SET, 5A.3B's script path B, as a GENESIS FACT.
 *
 * The bond's slash leaf hashes these keys, so they decide what a bond's output
 * key even is. A poster who could name their own set could name themselves and
 * hold a bond nobody else can ever slash - so the set is the network's, like
 * BOND_MARKER, and not a field on the advertisement.
 *
 * ON THESE TWO TEST NETWORKS THE SECRETS ARE DERIVABLE BY ANYONE, and that is
 * deliberate rather than careless:
 *
 *     secret_i = taggedHash('BLWP/v1/TestArbitration', `${chain}:${i}`)
 *     pubkey_i = x-only public key of secret_i
 *
 * Regtest and testnet4 distribute no money (M2 asks for none), and an
 * arbitration set whose keys nobody holds could never slash anything - so a
 * test network with an unusable set would be testing a slash that cannot
 * happen. Anyone can reproduce these and exercise path B.
 *
 * MAINNET HAS NO SET HERE, exactly as it has no BOND_MARKER: real keys held by
 * real people are a decision, not a derivation, and this file will not invent
 * one.
 */
const ARBITRATION_KEYS_REGTEST = [
  fromHex('bce7ea41825607a1395c04e781119be7c717f210944c583ab30360d50cc9bc58'),
  fromHex('681a1c0d3547640227d02a8123385cdf96db01f408470ca0aa8c61548ed5ab32'),
  fromHex('283ca2a4b6a34d2ccbb7983f3bb32b2d4db6d14d9edc63e5c2ee202af5d04bbf'),
  fromHex('6e31ebe3c5494c6a9d0cbf5166e11257e09e4837cda1377909f915c8d1de33d8'),
  fromHex('fb47557fdc1bfae8eb62c7e71dfbadb2a2a619ca6c92099537a447f4cfc8330e'),
  fromHex('be6f79ff050e446b1f651c6d74773c123098c60f7e7738039fb12330cdeb8738'),
  fromHex('d16b924867c18859c183d7470910d332e2c10f6ace8b80584683a784e65d7507'),
];

const ARBITRATION_KEYS_TESTNET4 = [
  fromHex('a6abd9b9ed4b9dff9a84ef74d77a624f8c8e08acf36f2ff1ab5a14a2c58f3474'),
  fromHex('74c51b29aafc02052203154259d52b928e3770f58afafc107fb43108ec1d77da'),
  fromHex('6e6415f839bf274c68361fcbb92206b930534979ebdd18af1e84d8fe97a0f194'),
  fromHex('a459f34295995e2ecff92d051ffd7fd94d472e9afc41422fb2c6d3ca8141dd8f'),
  fromHex('786fe152040d0f8776d48470b98e7e29fe4cd7c304a2e2ce779361584c736a21'),
  fromHex('7a5d73303e1fcf3f672c7a61d377b75d2a1536a41134fa84e1c31b2006dbbb34'),
  fromHex('f33dd46fbe8c20ee090d591a8039b07eb7889802afca53be54d48cb0caef487a'),
];

return { ARBITRATION_KEYS_REGTEST, ARBITRATION_KEYS_TESTNET4, AUTHORITY_PUBKEY_REGTEST, AUTHORITY_PUBKEY_TESTNET4, GENESIS_CONFIG_HASH, NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4, RECOVERY_PUBKEY_REGTEST, RECOVERY_PUBKEY_TESTNET4 };
})();
__m["packages/arena-protocol/src/constants.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Everything a second implementation has to agree on before anything else can
// be compared: the version, the type bytes, and the hash tags.
//
// Tags are BIP-340 style and every hash in the protocol carries one, so a
// RoundContract digest can never collide with an Advert digest even if their
// bodies happen to encode identically. Adding a type means adding a tag, not
// reusing a neighbour's.

const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { bytesEqual, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];
const { isOldTestnet4Id } = __m["packages/arena-protocol/src/old-series.js"];
const { utf8Encode } = __m["packages/arena-protocol/src/utf8.js"];
const { GENESIS_CONFIG_HASH, NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } = __m["packages/arena-protocol/src/genesis-ids.js"];

const PROTOCOL_VERSION = 1;

/**
 * THE VERSIONS THIS BUILD READS (2026-10-12: "Spiele und Protokolle müssen bestimmte Protokoll
 * Versionen required können. Alte nodes die da nicht updaten fliegen raus."). It writes PROTOCOL_VERSION and reads every
 * version listed here, so a cut-over can run old and new rounds side by side: a build of version N+1 lists N and N+1
 * until the last round of N has settled and refunded, then N leaves the list. A version joins the list only together
 * with its decoding - the layout read is still this build's. Every decoder asks `speaksVersion`, none compares itself.
 */
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([PROTOCOL_VERSION, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);   // 40: TWO_ZERO_VERSION (kanban #3921); 41: HOSTING_VERSION (kanban #3982); 42: HELD_FIXES_VERSION (kanban #5109, #4895); 43: PAID_DAY_VERSION (kanban #5125)
// 39 (kanban #3680 ruling #3704, kanban #3612 rulings #3615/#3663): 1.9's number, the same rules here - the round clock from the join tick and the
// copied run (§13D); 40 runs them too (cumulative, #3921). Written only once the page and every seat list it.
// 38 (kanban #3948): 1.9's number, the same rule here - the kind of a market is fixed by its first certified order batch (KIND_BY_CERTIFICATE_VERSION);
// 40 runs it too (cumulative), until market_kind (#1425) fixes the kind in the round contract. Written only once every seat lists it.

/**
 * THE VERSIONS A NODE LISTS IN ITS ADVERTISEMENT (kanban #3929, spec §27A.10 point 1): a release only makes a node ABLE to run a version; the
 * operator can hold that back with arena.conf advertise_up_to=<version> (default: all the software speaks). Running new software is not a yes
 * to its rules: a round is drawn only among nodes listing its version, and 40 is written only on 80 % of the capital listing it (#3921).
 * `upTo` empty, missing or not a whole number: every supported version. Below every version: the lowest one, so the node still serves.
 */
function advertisedVersions(upTo, supported = SUPPORTED_PROTOCOL_VERSIONS) {
  const raw = upTo === undefined || upTo === null ? '' : String(upTo).trim();
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 1) return [...supported];
  const out = supported.filter((v) => v <= n);
  return out.length ? out : [Math.min(...supported)];
}
// 37 (kanban #3824 and the other rulings of 2026-11-28): the entry proof at the door (entry-proof.js ENTRY_PROOF_VERSION). Gated on the round's own
// version; round creators write 37 only once the page and every seat list it.
// 34, 35, 36 (kanban #3897, the 2.0 release): 34 the signed draw (#3743), the genesis run (#3762) and the bound identity proof (#3800); 35 pool first
// (#3854); 36 the census minimum at the role floor (#3855 - 2.0 counts it there for every round already, PR #33). Each gates on the round's own
// version, so no older round changes; round creators write 34+ only once the page and every seat list them.
/**
 * ONE NUMBER, ONE RULE SET, ON EVERY BUILD (kanban #3921, RULED 2026-11-28, spec comment 11941). 27..36 are 1.9's numbers and mean on 2.0
 * exactly what they mean on 1.9; 37..39 stay the 1.9 line's (a rule 1.9 ships at one of them has the same number and meaning here). Every
 * 2.0-only rule - those 2.0 gated at 22 (presence and the signed seating, auditors, settlement ack, re-run settles, no-quorum re-run, custody
 * gateway), 23 (source hosts), 24 (founding pressure), 25 (census key), 26 (stall), the entry proof (#3824) and the Arena lock - is version
 * 40: 1.9's highest number plus all of them. 22..26 are read as they were (2.0 devnet and test rounds already written there); a round of
 * 27..39 runs none of them, so a 1.9 seat and a 2.0 seat sign one message and a 1.9 page reads a 2.0 seat's certificate. 41+ include 40.
 */
const TWO_ZERO_VERSION = 40;
/** Whether a round of version `v` runs a 2.0 rule 2.0 first gated at `since` (22..26): v in since..26, or v >= TWO_ZERO_VERSION. */
const runsTwoZeroRule = (v, since) => { const n = Number(v); return Number.isInteger(n) && ((n >= since && n <= 26) || n >= TWO_ZERO_VERSION); };
/**
 * WHEN 40 IS WRITTEN (kanban #3921): a creator or the duty poster writes TWO_ZERO_VERSION or above only when the nodes listing it, at the
 * round's census height, meet the census minimum for every role AND hold at least this share (basis points) of the census's bonded capital;
 * otherwise the highest version that does. Nothing switches on a date, and one operator updating early cuts no seat off.
 */
const TWO_ZERO_CAPITAL_BPS = 8000n;
/**
 * HOSTING STANDING IS AN ELIGIBILITY RULE OF THE DRAW (§25B.6, kanban #3982, #3925 steps 8 + 9 - one version): from 41 a round's census holds only the
 * nodes the governing hosting root proves standing for (hosting-standing.js), and a signed answer of /play or /asset whose body is not the manifest's
 * is a slash proof (#3983). 41 includes 40 (runsTwoZeroRule); a creator writes it only where the nodes listing it meet TWO_ZERO_CAPITAL_BPS of the
 * census's capital (the rule 40 is written by, duty-poster.js gridProtocolOf).
 */
const HOSTING_VERSION = 41;
/**
 * THREE 1.9 FIXES IN ONE 2.0 VERSION (kanban #5109, RULED 2026-12-14 comment 14897): 40 and 41 are live on the 2.0 line, so a rule added to
 * them would change rounds already made under them. 42 carries, together (one version, one activation):
 *   - #3864 one committee-certified price sample per tick (certifiesPrices: a round rule - the round's own version, 42+; 1.9's 39 as on 1.9);
 *   - #3739 the gateway claim's Lightning-key proof (gateway-claim.js gatewayLnProofRequiredAt: a gateway-seating rule, required from the
 *     census height at which 42 is in force - version-in-force.js - and accepted, not required, before);
 *   - #3801 the federation record body lists only node-signed guardian entries (federation-record.js listsSignedGuardiansAt: from the census
 *     height at which 42 is in force).
 * 42 includes 40 and 41 (runsTwoZeroRule, runsHostingRule). It is activated as every 2.0 version: a creator writes it only where the nodes
 * listing it meet the census minimum and TWO_ZERO_CAPITAL_BPS of the census's capital (duty-poster.js gridProtocolOf), and a round is made
 * at it only when its game version speaks it (#4502/#4911). No height, no date (§27A.10 point 4). The 1.9 line's gates for the same fixes
 * (its protocol 39 and 34, GATEWAY_LN_PROOF_FROM) are 1.9 history here, read only for rounds below 40 (no-compiled-switch-3929).
 */
const HELD_FIXES_VERSION = 42;
/** Whether version `v` (a round's, or the version in force at a census height) runs the rules of 42 (kanban #5109). */
const runsHeldFixes = (v) => { const n = Number(v); return Number.isInteger(n) && n >= HELD_FIXES_VERSION; };
/**
 * A BAD NODE NEVER TAKES MORE THAN ITS BOND (kanban #4895 + #4894; owner 2026-12-16 "als Protokoll mit consensus", and later the same evening: #5109 and
 * #4895 ship together as ONE protocol 42, one activation - the paid Orange Pill Run day round (#5125) comes later as 43; spec rulings 14792, 14810, 14836, 14838). 42 carries, besides HELD_FIXES_VERSION's:
 *   - the POCKET TICKET (pocket.js): a seat signs a ticket for one paid entry's pocket only for a round of 42+ it sits on, only while the
 *     unexpired tickets it signed for that hoster plus this one stay within the hoster's bond; the ticket names the player's CLAIM KEY.
 *     A round rule: the round's own version (runsPocketRule(contract.protocolVersion)).
 *   - the SERVED_FOREIGN_FILE SLASH (served-file.js servedFileSlashes): a proven offence slashes the whole bond only where 42 is in force
 *     at the judging seat; below it the offence is recorded and named, as today.
 *   - the CHAIN SLASH BAR (census.js): a census of a 42+ round leaves out a key a confirmed SLASH marker bars (6 deep).
 *   - the STAKES BACK (served-file.js slashClaimStands): a claim is a pocket ticket of a 42+ round, signed by the ticket's claim key.
 * Activated as 42 is (duty-poster.js gridProtocolOf: the census minimum and TWO_ZERO_CAPITAL_BPS of the capital listing it; a round is made at it
 * only when its game version speaks it). No height, no date. Below 42 every one of these is today's behaviour: no ticket, no slash, no bar.
 */
const POCKET_VERSION = HELD_FIXES_VERSION;
/** Whether version `v` (a round's, or the version in force at a census height) runs the pocket rules (kanban #4895): 42 and on. */
const runsPocketRule = (v) => { const n = Number(v); return Number.isInteger(n) && n >= POCKET_VERSION; };
/**
 * THE PAID DAY ROUND (kanban #5125, spec ruling 14997; owner decision 2026-12-16 ~18:40Z: not in 42's activation, its own version 43): a day
 * round may stake (Orange Pill Run: 100 sat a player a day), its pot split by the day's ranking (day-pot.js). Activated as every 2.0 version
 * (written only where the nodes listing it meet the census minimum and capital); a round below it is a free day round as before.
 */
const PAID_DAY_VERSION = 43;
/** Whether a round of version `v` may be a paid day round (kanban #5125). */
const runsPaidDay = (v) => { const n = Number(v); return Number.isInteger(n) && n >= PAID_DAY_VERSION; };
/**
 * THE VERSION THAT RUNS THE CENSUS KEY'S DAEMON (5A.3B, RULED 2026-11-02, kanban #1048 answer 2). A node that does not speak it cannot deal or sign, so a share given to it counts against
 * the threshold and nobody can use it: a node whose advertisement does not list this version is out of the key's census, in T and the shares alike. It is above BOND_SUM_VERSION, so
 * bonds sum. No round runs it, and a build that lists it changes no round.
 */
const CENSUS_KEY_VERSION = 25;
/**
 * STALLED NODES LEAVE THE DRAW (§5A.3 "Stalled in its rounds", RULED 2026-11-02, kanban #1044 option 2, #1052). 3 of a round's 7 seats can stop an entry or a settlement, which is
 * silence and leaves nothing to slash, so a set of nodes could do it all day. After a failed round each seat signs which seats gave it nothing (stall.js StallNote); a node named
 * by 4 of a round's seats in 3 duty rounds at least 1 h apart in 72 h leaves the census, by proof, as absence does (presence.js). It costs it fees for as long as 3 proofs lie in
 * the window and nothing else. It moves the draw only: not pay, not absence, not the bond, not the census key. Rounds below this version are untouched.
 */
const STALL_VERSION = 26;
/** A round names a node when this many of its seats signed notes listing it, none of them itself. 4 silent seats leave 3 honest, so no note stands: accepted (#1052). */
const STALL_NOTE_QUORUM = 4;
/** A node is out on this many rounds that named it, closes at least ABSENCE_PROOF_SPACING_MS apart, each a fresh draw and a duty posting's. */
const STALL_PROOF_ROUNDS = 3;
/** The proofs must lie in the 72 h before the census block's median time. There is no timer: a node is back once fewer than 3 do. */
const STALL_WINDOW_MS = 72n * 3600n * 1000n;
/** Nodes out by this rule hold at most this share of the census's weight, in basis points, over and above absence: past it those named longest ago are out and the rest stay in. */
const STALL_CAP_BPS = 1000n;
/**
 * THE ABSENCE CAP (§5A.3, RULED 2026-11-07 kanban #1291): the census a duty node posts leaves out as absent at most this share of the chain
 * census's bonded weight, in basis points - oldest-missed first, the rest stay in. A claim over it is refused by every seat and the client.
 */
const ABSENCE_CAP_BPS = 2000n;
/** THE CLIENT'S FLOOR (§5A.3, kanban #1291): a client refuses a committed census weighing under this share, in basis points, of the chain census it can see itself. */
const CLIENT_CENSUS_FLOOR_BPS = 7500n;
/** A settlement that has not landed this long after the round's final_after is a stalled one. */
const STALL_SETTLEMENT_WAIT_MS = 7200000n;
/** EVERY BONDED NODE HOSTS A MARKET WITH A SOURCE (kanban #920): its rounds say so in their question (`event.allBonded`), so no node's advertisement has to name each new market. */
const SOURCE_HOSTS_VERSION = 23;
/** THE FOUNDING DRAW UNDER PRESSURE (kanban #993, §23A.3a): no round's layout changes; from FOUNDING_PRESSURE_HEIGHT only a node that advertises this version is a candidate. */
const FOUNDING_PRESSURE_VERSION = 24;
/** The last BLWP/v1 tags become ARENA/v1 at one point per network (tag-switch.js, kanban #525). */
const TAG_SWITCH_VERSION = 18;
/** A node's bond outputs count as their sum: the round's floor is applied to it (census.js nodeBonds, kanban #544). */
const BOND_SUM_VERSION = 19;
/** Under capacity pressure the guardians' custody share is weighted by bond up to B*, squared (§23A.3a part 1, kanban #559/#543). */
const PRESSURE_WEIGHT_VERSION = 20;
/** About three auditors, drawn in secret by a VRF, replay every paid round and object to a false result (§13A.1, kanban #725). */
const AUDITOR_VERSION = 22;
/**
 * A seat joins the FROST signing of a settlement only with acks from at least the threshold (settlement-ack.js, §5A.3, kanban #1040).
 * Folded into 22 with the auditors: 2.0 is unreleased and no series of 22 is posted on any network, so one number keeps 2.0's rules one
 * set, and a round of an older version settles as it always did with seats that have no ack door.
 */
const SETTLEMENT_ACK_VERSION = 22;
const acksSettlement = (c) => !!c && runsTwoZeroRule(c.protocolVersion, SETTLEMENT_ACK_VERSION);
/**
 * AFTER A RE-RUN ENDS FINAL THE MONEY READS THE RE-RUN'S RESULT, NOT THE SEAT'S OWN (§13A "the replay outcome is authoritative", kanban #1049). It changes
 * what a seat that signed the contradicted run puts in a table, so it is gated, and folded into 22 as the acks are: no series of 22 is posted on any network.
 * A round of an older version reads each seat's own PlayerResult, as it always did.
 */
const RERUN_SETTLES_VERSION = 22;
const settlesOnRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, RERUN_SETTLES_VERSION);
/**
 * NO QUORUM GOES TO THE RE-RUN WINDOW BEFORE VOID, AND THE ROUND WAITS FOR IT (§13A, §13C, RULED 2026-11-02, kanban #1038, #1045, #1047). A signed result held at final_after and
 * no in-time quorum, or an in-time quorum short of its postings, is decided inside the re-run window, at most end + 1205 s, and a quorum there gets its one objection
 * window, to end + 1805 s. The round's settlement waits for it, because F depends on every result: left out, a rescued winner is paid nothing. Folded into 22 as the
 * acks are: no series of 22 is posted on any network. A round of an older version decides at final_after, as it always did.
 */
const NO_QUORUM_RERUN_VERSION = 22;
const noQuorumGoesToRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, NO_QUORUM_RERUN_VERSION);
/** How long past end + 1805 s the FINAL signatures on a no-quorum entry's agreed re-run may still come in with the round waiting: then it is left out, as §13A says. */
const NO_QUORUM_FINAL_GRACE_MS = 60000n;
/**
 * A node that seating certificates prove drawn and not present at 3 seatings of the 24 h before the census, and present at none,
 * leaves the census (§5A.3, presence.js, kanban #727); from the same version the certificate names who was present (seating.js SEEN).
 * Folded into 22 with the auditors: 2.0 is unreleased and no series of 22 is posted on any network, so one number keeps 2.0's rules one set.
 */
const PRESENCE_VERSION = 22;
/**
 * ABSENCE ONLY WITH PROOF, AND NOT FOR A FEW MISSED SEATINGS (§5A.3, kanban #727, the owner 2026-10-27): a node leaves a 22 census only
 * when threshold-signed seating certificates of at least this many window seatings show it drawn (or left out already) and not present,
 * and it is present at none. One or two missed seatings - a restart, a network blip, an attacker flooding it while it is drawn - keep it in.
 */
const ABSENCE_PROOF_SEATINGS = 3;
/**
 * THE HEARTBEAT (§5A.3, protocol 22, kanban #727, the owner 2026-10-27). On 10-27 20 of 28 bonded nodes were stopped, almost no round
 * reached 5 present, so almost no seating certificate existed and the stopped nodes took 3 days to be proven out. So from 22 every
 * node also signs a HEARTBEAT for each heartbeat slot of a round and hands it to that slot's heartbeat committee; the committee's live
 * members sign who they heard (HEARD), and a certificate of at least HEARTBEAT_THRESHOLD of them proves every census node it does not
 * list missed at that slot - not only the drawn. A round that seats itself has HEARTBEAT_SLOTS_PER_ROUND slots, closing
 * HEARTBEAT_SPACING_MS apart up to its seating close (heartbeat.js).
 *
 * ONE SLOT PER ROUND (the owner 2026-10-27, ruling the trade-off): any rule that lets a few live nodes prove many stopped ones out in a
 * day lets as many colluding nodes make the same proofs against honest ones. On 28 nodes over 100 simulated days: with 1 slot per
 * round a stopped node is out within a day on 83 % of days (3 slots: 100 %), and a colluding group of 7 has the proofs on 36 % of days
 * (3 slots: 90 %), 6 on 2 %, 5 never. A 15-min grid gives a slot every 15 min, 96 a day, closing with the round's seating.
 * HEARTBEAT_DRAWN members per slot, drawn on the round's own census and beacon (one key one seat, by bond, on their own seed).
 * The threshold is 5 of 9, as a seating's: 2 x 5 > 9, so two certificates of one slot share a signer, and no group of fewer than 5
 * nodes can make one at all.
 */
const HEARTBEAT_SLOTS_PER_ROUND = 1;
/**
 * THE 3 MISSED CLOSES LIE AT LEAST 1 H APART (kanban #727, the owner 2026-10-27: not out for a short outage). With a heartbeat slot every
 * 5 min, a 10-min restart misses three of them; so the closes a proof counts are each at least this far from the next, and one outage
 * shorter than 2 h - a restart, an upgrade, a blackout - is never proof. Seatings and heartbeat slots alike.
 */
const ABSENCE_PROOF_SPACING_MS = 3600000n;
const HEARTBEAT_SPACING_MS = 300000n;
const HEARTBEAT_DRAWN = 9;
const HEARTBEAT_THRESHOLD = 5;
/**
 * 2026.0.27 - NO DEVELOPER OR RESERVE MONEY FOR AN ENTRY THAT IS NOT ACCEPTED (kanban #1486, ruled 2026-11-11: "Er sollte keine fees
 * entgegen nehmen wenn die order nicht angenommen wird"; FEDERATION.md "Amended 2026-11-11"). A paid game round of this version takes the
 * developers' 4 % and the reserves' 2 % in the entry's FEE LOCK, beside the nodes' 4 % (fee 10 %, donation 0, no donation or reserve
 * output), and pays them at settlement for counted entries only - a refused, void or refunded entry gets them back with its stake. 21 is the
 * drawn attestors' label (#630) and 22-26 are taken on the 2.0 branches, so this is 27; versions are cumulative, keep them in step.
 * The Arena lock is not 27's: it is 2.0's version 40 (arena-lock.js NAMED_CLAIM_VERSION, kanban #3921) - a 27 round locks stock LNv2 as on 1.9.
 */
const GIFTS_IN_FEE_LOCK_VERSION = 27;
/**
 * 2026.0.28 - THE CERTIFIED LOCK SET (kanban #2561, spec ruling #2116 (b), 2026-11-12; multiplayer_p2p.md §17A). A paying head-to-head round of
 * this version plays only the entries its committee certified at the entry close: a threshold of the round's seats (5 of 7, 2 of 2) sign
 * LockSet { round_id, entries[] } (lock-set.js), the entries whose stake lock each signer verified before the close. No seat takes or serves a
 * reveal before it holds that certificate; no certificate by the close + LOCK_SET_WINDOW_MS and the round is VOID, every stake back. It
 * replaces the per-seat timing rules of #1598 for these rounds; every round below 28, and every free round, keeps them byte for byte.
 * 22-26 are the 2.0 branches' and 27 the gifts', so this is 28.
 */
const LOCK_SET_VERSION = 28;
/**
 * 2026.0.29 - A SCORE TIE IS BROKEN BY H(round_id || pubkey) (kanban #1614, decided 2026-11-14 "Ja alle 15": "tie-break H(round_id ||
 * pubkey), from the next protocol"). Below this version computePayoutTable orders equal scores by the bare player key, which the player
 * mints - a key ground to start 0x00 won every tie at a paid boundary in every round. From 29 the tie goes by the remainder rule's own
 * hash (TAG.remainder over round_id || pubkey), which no key can win in advance for every round. Rounds below 29 keep the old order
 * byte for byte, so the seats agree on every round already played. 22-26 are the 2.0 branches', 27 the gifts', 28 the lock set's.
 */
const TIE_SALT_VERSION = 29;
/** Whether a round of protocol version `v` breaks score ties by H(round_id || pubkey) (kanban #1614). */
const saltsTies = (v) => Number.isInteger(v) && v >= TIE_SALT_VERSION;
/**
 * 2026.0.30 - EVERY BOND COUNTS IN THE BOND_MIN MEDIAN (kanban #2686, audit #1489 r3-census-1; the owner 2026-11-14 "ja"). Below this version
 * census-median.js leaves out every node that declares nothing (the installer's adverts declare nothing), so one declaring seat was the
 * whole median and, after notice_period, every seat refused every new round naming less. From 30 a node that declares no bond_min counts
 * at its network's BOND_MIN_DEFAULT_SATS with its whole bond. Rounds below 30 keep the old median byte for byte.
 */
const BOND_MEDIAN_ALL_VERSION = 30;
/** Whether a round of protocol version `v` counts every census bond in the bond_min median (kanban #2686). */
const mediansAllBonds = (v) => Number.isInteger(v) && v >= BOND_MEDIAN_ALL_VERSION;
/**
 * 2026.0.31 - A TIE AT A PAID PLACE IS SPLIT EVENLY (kanban #2687, audit #1489 r3-settle-11; spec ruling #2776, 2026-11-15). From 29 a tie
 * went by H(round_id || pubkey), but the round id is public before a player's key is fixed: a client that ground 32 keys per round won the
 * tie - the whole loser pool with one paying rank - in 24 rounds of 24. From 31 entries tied at a paid place share the sum of the places
 * they occupy, equally; no order among them is computed, and the odd msat of that division goes to the protocol reserves. Rounds below
 * 31 keep #1614's order byte for byte.
 */
const TIE_SPLIT_VERSION = 31;
/** THE CERTIFIED REVEAL SET (kanban #2832, ruling 2026-11-16 (a)): a paying head-to-head round of this version decides its verdict from the
 * reveal set its committee certified after a gather, never from what each seat happened to fetch. PREPARED: not in SUPPORTED_PROTOCOL_VERSIONS
 * until the seats that serve it roll; its own protocol height, older rounds keep today's rule. */
const REVEAL_SET_VERSION = 32;
/** Whether a round of protocol version `v` splits a tie at a paid place evenly (kanban #2687). */
const splitsTies = (v) => Number.isInteger(v) && v >= TIE_SPLIT_VERSION;
/**
 * 2026.0.33 - THREE RULES EVERY SEAT OF A ROUND MUST COMPUTE ALIKE (owner decision 2026-11-22 "Ja", kanban #3257, #3260, #2983). Rounds below 33
 * keep every rule byte for byte; a round written at 33 is served only by a build that speaks it (speaksVersion), so a rolling restart never has
 * two seats of one round compute two rules: a seat on the old build refuses the round by its version, and the round creators (the duty days,
 * round-2of2, ARENA_PROTOCOL_VERSION) write 33 only once every seat of the network runs a build that lists it.
 *   - #3257 THE LOCK-SET VIEW HOLDS EVERY ENTRY WHOSE STAKE WAS SEEN BEFORE THE CLOSE (lock-set.js lockSetViewsAllSeen): not round.js
 *     seatedEntriesOf, already cut to the game's `players` lowest entry ids - a low-id third lock handed to only some seats moved the cut, the
 *     views split and the honest pair fell out of the certified set (VOID). The set is certified as before; the game's `players` lowest entry
 *     ids of the certified set are the seats (certifiedSeats), the rest VOID and returned as now.
 *   - #3260 A SCALAR MARKET'S DISPUTE ONLY BETWEEN DISJOINT SIGNER SETS (attested.js marketTransition): an attestor key that signed two different
 *     values is an equivocator - flagged, its signatures dropped - and a value attestation counts only with the threshold left without it.
 *   - #2983 A FEDERATION'S FEE LOCKS THAT PAY NO SIGNER NODE ARE NOT CLAIMED (federation-settlement.js splitByFederation): a federation's fee part
 *     that pays no payout leaves its fee locks out of its transaction (they expire back to their players), as the one-federation feeSettlement does.
 * 32 is the certified reveal set's (prepared, not spoken): versions are cumulative, so a round at 33 is at or above 32 - the build that wires the
 * reveal set must gate it on a version of its own above every version spoken by then, never on `>= 32` alone.
 */
const DISJOINT_RULES_VERSION = 33;
/** Whether a round of protocol version `v` runs the 2026.0.33 rules (kanban #3257, #3260, #2983). */
const runsDisjointRules = (v) => Number.isInteger(v) && v >= DISJOINT_RULES_VERSION;
/**
 * 2026.0.35 - POOL FIRST (kanban #3854, audit #1489 r41-entry-1; spec ruling 2026-11-27, comment 11620). Below this version a market round is
 * an order book as soon as a certified batch holds an order (#1417 option B), so a losing plain-pick holder's one minimum order seconds before
 * the close refunded every plain pick of the pool. From 35 a market is a BOOK only if a certified batch holds an order AND the round has no
 * backed plain pick (one whose stake the seat saw, the set its settlement counts); with any backed plain pick it is a POOL - its orders are no
 * entries of it (never filled, their locks back as an unfilled order's), its picks settle as if no order was posted. Inputs: the backed-entry
 * and certified-batch sets only; the doors and what a seat signs stay as they are. Rounds below 35 keep option B byte for byte. 34 is the
 * bound identity proof's on 1.9. ON 2.0 (kanban #1489 port) 34 is also the signed draw (#3743, sortition.js SIGNED_DRAW_VERSION) and the
 * genesis run (#3762); versions are cumulative, so a round at 35 runs all of them. 2.0 speaks 34, 35 and 36 together (kanban #3897) - the
 * census of a 35 round assigned no keys in the lock fixture only because its bond bodies were unsigned (a 34+ draw takes node-signed entries
 * only, #3743); signed, the 35 cases pass. Round creators write 35 only once every seat of the network lists it.
 */
const POOL_FIRST_VERSION = 35;
/**
 * A LATE SETTLEMENT NEVER PAYS THE SERIES PUBLISHER (kanban #3882, RULED 2026-11-28; §5A.5 reimburses the first confirmed publication once): the fee back is
 * paid by round 0's own settlement and by nothing else - a settlement that replaces it (another txid for the same table, a fallback claim of it) still
 * names the publisher, a late loser's second settlement beside it does not: its fee lock's nodes' part goes whole to the sitting seats' pools. By the
 * round's version; a late settlement of an earlier round is built and co-signed as before, so a fixed and an unfixed seat derive the same bytes.
 */
const LATE_NO_PUBLISHER_VERSION = 37;
const latePaysNoPublisher = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= LATE_NO_PUBLISHER_VERSION;
/**
 * 2026.0.38 - THE KIND IS FIXED BY THE FIRST CERTIFIED ORDER BATCH (kanban #3948, spec 0A.7b.4c, ruling comment 11997; amends pool first, #3854).
 * At 35..37 a backed plain pick made a round a pool, read live at settlement: a plain pick entered with no lock before the book formed and backed
 * seconds before the close turned a traded book into a pool at every seat (every filled order 'no entry', the book's winners never paid). From 38:
 *   1. a round is a BOOK iff a certified batch holding an order exists - for good once it does; without one at close it is a pool;
 *   2. a seat does not sign or countersign a batch holding an order while it holds a plain pick of the round whose stake lock it verified and no
 *      certified order batch ("pool: plain pick <entry id>"), so such a batch reaches its threshold only at seats that held no backed pick;
 *   3. a plain pick backed after the first certified order batch is wrongType in the book: no entry of it, its stake and fee locks back whole.
 * standing(), the forfeit path and the settlement read the kind from 1 only. Rounds of 35..37 keep pool first, below 35 #1417 option B. 1.9's
 * number with 1.9's meaning (kanban #3921); 40 is above it and runs it, until market_kind (#1425) fixes the kind in the contract.
 */
const KIND_BY_CERTIFICATE_VERSION = 38;
/** Whether a market round of protocol version `v` takes its kind from the certified order batches only (kanban #3948). */
const kindByCertificate = (v) => Number.isInteger(v) && v >= KIND_BY_CERTIFICATE_VERSION;
/** Whether a market round of protocol version `v` is a pool once it holds a backed plain pick, orders or not (kanban #3854). */
const poolsFirst = (v) => Number.isInteger(v) && v >= POOL_FIRST_VERSION;
/**
 * 2026.0.39 - A RUN IS TIMED BY THE ROUND CLOCK FROM ITS JOIN TICK (RULED 2026-11-25, kanban #3704 (b), audit #3680). Tick t of an entry is due
 * at start_time + t x tick_ms (t >= join_tick); the start window's origin and the door's walk-away are start_time + join_tick x tick_ms, never
 * the moment a seat saw the stake held (#2826 / #3568 timed it from there: a late-join entry locking 44 s after the start played ~49 s behind
 * the round and was receipted). A mark more than MARK_LAG_TICKS plus the start deadline behind that clock is not receipted, in free rounds
 * too; a stake a seat sees held only after join_tick + start_deadline on the round clock makes the entry ENTRY_VOID there. It changes which
 * marks seats receipt, so rounds below 39 keep today's rules byte for byte; the round creators write 39 only once every seat (and the page)
 * runs a build that lists it.
 */
const ROUND_CLOCK_VERSION = 39;
/** Whether a round of protocol version `v` times its runs by the round clock from the join tick (kanban #3704). */
const timesByRoundClock = (v) => Number.isInteger(v) && v >= ROUND_CLOCK_VERSION;
/**
 * 2026.0.39 - §13D COPIED RUN (spec ruling kanban #3615, 2026-11-24; #3612): in a shared-world round an entry that joined later and replays an
 * earlier joiner's inputs (relative to each join tick, its first 32 input changes the same: #3663) is signed FORFEIT, score 0
 * (copied-run.js). Only a round written at 39 or later with a shared-world config; every round below closes byte for byte as before. An entry
 * into such a round names the rule's hash (contracts.js `copiedRunRule`). The round creators write 39 only once every seat of the network
 * runs a build that lists it, as for 38.
 */
const COPIED_RUN_VERSION = 39;
/**
 * THE CERTIFIED PRICE SAMPLE (kanban #3864, audit #1489 r30-attest-1; spec §11, ruling comment 11911; on 2.0 kanban #5109, ruling 14897).
 * In protocol 5..38 any threshold-sized subset of committee readings stood, letting a modified player client pick
 * the five lowest or five highest readings per tick and steer the median within the honest spread. Under the rule:
 *   1. each tick has ONE committee-certified sample (leader rank (t / interval) mod n at SERVE_AFTER_MS builds from
 *      all readings it holds >= threshold, sorted by key, and signs H(round_id, tick, readings' ids));
 *   2. another seat countersigns only if every reading verifies under a distinct committee key, the set contains
 *      every reading of that tick this seat itself holds, and it has signed no other sample for that tick;
 *   3. leader + countersignatures >= threshold certifies the sample; price is the lower-middle median of that set;
 *   4. a silent leader is passed over after the wait window and the next rank builds and leads it;
 *   5. signing two different samples for the same (round_id, tick) is slashable equivocation;
 *   6. batches carry kind 4 (certified sample) and kind 5 (certified tape); kind 2/3 player-assembled samples are refused.
 * WHICH ROUNDS (ruling 14897): 1.9 ships it at 39, so a round of 39 - a 1.9 round, served by a 2.0 seat - runs it exactly as a 1.9 seat does;
 * rounds of 40 and 41 (activated and live on the 2.0 line before it) keep today's rule; on 2.0 it is version 42 (HELD_FIXES_VERSION) and on.
 * CERTIFIED_SAMPLE_VERSION (39) is also the version field of the certified sample's and tape's signed bytes, the same at 39 and at 42+, so one
 * certified body has one id on both lines.
 */
const CERTIFIED_SAMPLE_VERSION = 39;
/** Whether a price round of protocol version `v` (or contract `c`) requires committee-certified price samples (kanban #3864, #5109): 39, or 42+. */
const certifiesPrices = (c) => {
  const v = typeof c === 'number' ? c : (c && c.protocolVersion);
  return Number.isInteger(v) && (v === CERTIFIED_SAMPLE_VERSION || v >= HELD_FIXES_VERSION);
};
/**
 * 2026.0.2 - A ROUND CONTRACT THAT DOES NOT NAME ITS DRAW (RULED 2026-10-13, path 1: "The contract stops
 * naming the draw. The node list leaves the hashed contract bytes. Seats and the page work out who serves from the census
 * and the beacon ... Thresholds count the 7 seated nodes"). Measured 2026-10-13 00:28Z: with federation B's 7 bonds the
 * testnet4 census held 14 nodes, and no round could name its draw - the draw is seeded by the round id, which hashed the
 * very `nodes` it had to name (a fixed point only while the census is no larger than the draw). From this version:
 *   - the round id (and a series id) hash the contract with `nodes` emptied, so the list is no input to its own draw;
 *   - both roles take ONE draw, the settlement pool's (sortition.js drawRoleOf), so the seated nodes are one set of 7;
 *   - a seat fills `nodes` with that seated set itself, and every threshold counts those seats (5 of 7).
 * Other message types are written at PROTOCOL_VERSION as before: the version names the round's rules.
 */
const DRAW_FREE_VERSION = 2;
const namesNoDraw = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= DRAW_FREE_VERSION;
// EVERY GAME THROUGH EVERY FEDERATION (2026.0.32026-10-13 ~11:45Z: "Es muss möglich sein für alle Spiele über
// alle Federation zu zahlen"): from version 3 a paying round need not name one federation - a zero federation_id takes a stake
// lock in any federation its seats hold OPEN, each entry naming its own (contracts.js FEDERATION_MARKER) - and it settles one
// balanced federation transaction per federation by one payout table.
const MULTI_FEDERATION_VERSION = 3;
const takesAnyFederation = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= MULTI_FEDERATION_VERSION
  && c.federationId instanceof Uint8Array && c.federationId.length === 32 && c.federationId.every((b) => b === 0);
// TOP-N PRIZE SPLITS (2026.0.4, feature 3): from version 4 a replayed game's manifest may pay its rounds by fixed
// shares of the pot over its top places (manifest.js PAYOUT_RULE.TOP_SPLIT, payout.js computePayoutTable) instead of §18A's rank
// curve. Nothing of a round's bytes changes with it - the rule is the manifest's - and a TOP_SPLIT manifest REQUIRES this
// version, so its rounds name 4 or later and the census seats only nodes whose advert lists such a version: a node
// that cannot pay the split is never drawn for it.
const TOP_SPLIT_VERSION = 4;
// THE MEDIAN OF SIGNED READINGS (2026.0.5RULED 2026-10-14 ~21:50Z: "Build A as protocol 5 ... each seat
// signs the price it read, and the sample is the median of five signed readings. Nobody proposes a price, so nobody chooses
// BULLS, BEARS, or FLAT. That signature change is protocol 5."). A price round of version 5 or later plays prices no seat
// proposed: each committee seat signs ITS OWN reading of each moment (price-sample.js priceReadingId), and a sample is the
// median of at least `threshold` of them (priceSampleStands5); its tape and its RoundResult are made the same way. A round
// below 5 keeps the proposed-and-countersigned sample (priceAttestationStands) exactly as before. The round's own version
// picks the scheme, never the seat's.
const PRICE_MEDIAN_VERSION = 5;
const mediansPrices = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= PRICE_MEDIAN_VERSION;
// MARKETS ON GAMES (2026.0.6, feature 6, docs/PLATFORM-RESEARCH.md item 6: "an attested market whose outcome is a
// game round's signed result ... no external oracle: the committee's 5-of-7 RoundResult resolves it"). From version 6 an ATTESTED
// manifest may name a source game instead of attestors (manifest.js `gameSource`, marker 0x05), and each round of it names the one
// round of that game it is a market on (contracts.js `sourceRoundId`, marker 0xc4). Its outcome is that source round's own
// signed result, verified against the source round's committee and threshold (game-market.js) - no attestor signs anything.
// Both fields are new bytes only a version-6 manifest and round may carry, so nothing below 6 moves; and a game market REQUIRES
// this version, so the census seats its rounds only on nodes whose advert lists 6.
const GAME_MARKET_VERSION = 6;
// SCALAR MARKETS (2026.0.7, feature 8, docs/PLATFORM-RESEARCH.md item 8: "a numeric outcome (a price, a count) paid
// linearly between bounds. Richer questions than buckets; one market instead of many"). From version 7 an ATTESTED manifest may
// name a scalar (manifest.js `scalar`, marker 0x06): integer bounds low < high in a named unit and the two sides LONG and SHORT.
// Its attestors sign the observed VALUE, not an outcome index - a message of its own type and tag (scalar.js
// ValueAttestation), so neither kind of attestation can ever stand for the other - and the pool is split linearly between the
// sides by where the clamped value lies (scalar.js scalarPayoutTable). No round byte changes: a round of a scalar market is an
// attested round whose picks are 0 (LONG) and 1 (SHORT); the manifest REQUIRES this version, so its rounds name 7 and the
// census seats them only on nodes whose advert lists 7. Nothing below 7 reads or writes any of it.
const SCALAR_VERSION = 7;
// SCALAR TEMPLATES (2026.0.8docs/PLATFORM-RESEARCH.md items 5 + 8: "Left: scalar templates"). From version 8 a scalar
// market may be a template (manifest.js `template` beside `scalar`): anyone opens a numeric question by publishing one round of it,
// and the round names - inside its own question's tail (contracts.js `event.scalar`) - the bounds it is paid between, low < high,
// within the manifest's bounds, in the manifest's unit. The bounds are in the round's hashed bytes, so they are its id. Only a
// version-8 round may carry them and only a version-8 manifest may be a scalar template: nothing below 8 moves.
const SCALAR_TEMPLATE_VERSION = 8;
// THE WEBSITE THAT BROUGHT THE ENTRY (2026.0.9, roadmap item 7, RULED 2026-10-15: path (a) - "Take it out of the
// nodes' 5% fee, 20% of that fee, so nodes earn less ... The player's stake is not increased by this fee"). An entry may name the
// payout key of the page that brought it (contracts.js `frontendPk`, marker 0xac); at settlement that key is paid 20% of the nodes'
// fee on the stakes it brought, off the top of the nodes' part (fee.js frontendShares, lock-settlement.js). Only on a round of
// version 9 or later, so its seats are only nodes that pay it; every entry without it keeps its bytes.
const FRONTEND_FEE_VERSION = 9;
// IN-GAME ITEMS (2026-10-15: "ein Spiel kann ingame items haben zb ein neuer Trick. Der kostet X Satoshi, wobei 25%
// an die protocol devs gehen, 25% an den a game dev und 50% an die nodes die in den letzten 24h an einer Runde beteiligt waren"): a
// manifest's item catalogue (items.js, marker 0x07), a purchase (purchase.js) and an entry's items (contracts.js, marker 0xad) require
// version 10; spoken since the purchase, its money path (paySubmit) and the seats' check of an entry's items were built.
const ITEMS_VERSION = 10;
/**
 * THE PROTOCOL RESERVES' VERSION (§27A.9): a paid round's 10 % split mandatory as nodes 4 %, developers 4 % (2 + 2),
 * reserves 2 %; items 40 % nodes, 20 % reserves, the developers' share 40/30/20/10/0 %. Spoken since slice 3: an entry locks the
 * reserves' part to its federation's reserve key (reserves.js reservesEntryExpected), and the seats check it.
 */
const RESERVES_VERSION = 11;
/** 2026.0.12: the leaderboard payout - a proposal that pays the top N of a season from the protocol reserves. */
const LEADERBOARD_VERSION = 12;
// 2026.0.13 - THE GUARDIAN POOL IS THE FEDERATION'S SEATED GUARDIANS (§22A v4.6.4, gap 1; measured on Tick Tock round 32cfad1c,
// 10-16: test host 7, seated in federation A - no absence, no departure - was out of that day's census and got no guardian share, while
// the six in the census were paid). From this version a round's guardian third goes to the guardians its federation's record seats (not
// gone, §23A.1), whether or not each is in the round's census; below it, the census nodes naming the federation, as before.
const SEATED_GUARDIAN_VERSION = 13;
/** 2026.0.14 (ruling 3, §23A.2 event 4): the cohort - ten guardian-capable operators guarding no OPEN federation found one. */
const COHORT_VERSION = 14;
/** 2026.0.15 (§23A.9): a third of the guardian pool goes to the federation's two gateway seats (the record names them). */
const GATEWAY_SEAT_VERSION = 15;
/** 2026.0.16 (§23A.10): the node fee in four pools of a quarter each - game/verify, settlement, custody, liquidity (the
 * federation's liquidity providers, who open incoming channels to new nodes). */
const LIQUIDITY_VERSION = 16;
/**
 * A ROUND WITH NO ELIGIBLE GUARDIAN (§23A.9, kanban #559): the custody pool's guardian part goes to the eligible gateway seats, evenly;
 * the gateway seats' own third and the liquidity quarter are paid as with guardians; only with no eligible gateway either does the
 * custody pool fall to the two committees. Below it such a round kept the two-pool table, which zeroed the gateways and the providers.
 * 2.0's number, as PRESENCE_VERSION: 2.0 is unreleased and no series of 22 is posted on any network.
 */
const CUSTODY_GATEWAY_VERSION = 22;
/**
 * THE GATEWAY SEATING RULES OF 2.0 (§23A.9, kanban #559, the owner's rulings 1 and 2): a guardian floors each paid seat's proved peg-in to
 * whole PEG_IN_FLOOR_SATS before it signs (guardians reading the federation's coins minutes apart sign one body), and a seating of epoch
 * E is judged against the federation record in force at E's last block. A seating belongs to an epoch, not a round, so both apply by the
 * SEATING'S epoch - from this gateway epoch (144 blocks) on - never by a build's version or the clock: 1.9.x and 2.0 guardians signing
 * the same epoch apply the same rules. null: never - every guardian signs and judges as 1.9.x (exact peg-ins, the record held now).
 * ONE CONSTANT PER NETWORK (the owner's ruling, 2026-10-28), keyed by the network's name as networkOf() answers it; nobody switches it by
 * hand. regtest/devnet 0: the rules on from the first epoch, so tests run with them. A network not named here: null.
 * testnet4/mainnet: set at the 2.0 tag to N = floor(tag height / 144) + 14; deploy gate: every guardian of every live federation on 2.0
 * by epoch N-2.
 */
const SEATING_RULES_EPOCH = Object.freeze({ regtest: 0, devnet: 0, testnet4: null, mainnet: null });
/**
 * HOW OLD A PEG-IN MAY BE AND STILL COUNT (§23A.3a, kanban #999/#1026), in blocks at the first height of the epoch being seated. A genesis
 * parameter; the test networks' genesis bytes cannot take it, so it stands here beside genesis. It applies from SEATING_RULES_EPOCH.
 * testnet4 is a week, not a day, because a peg-in there needs 100 confirmations.
 */
const PEG_IN_MAX_AGE = Object.freeze({ mainnet: 4320, testnet4: 1008, regtest: 100, devnet: 100 });
const pegInMaxAgeOf = (network) => { const n = network === 'testnet' ? 'testnet4' : network; return Object.prototype.hasOwnProperty.call(PEG_IN_MAX_AGE, n) ? PEG_IN_MAX_AGE[n] : null; };
/** The activation epoch of the 2.0 seating rules on `network` (SEATING_RULES_EPOCH; 'testnet' is testnet4, as networkAnchor reads it). */
const seatingRulesEpochOf = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SEATING_RULES_EPOCH, n) ? SEATING_RULES_EPOCH[n] : null;
};
/**
 * THE FIRST since_height AN ABANDONED ROW MOVES MONEY FROM (§23A.5, RULED 2026-11-02, kanban #1062). A rule does not reach back: an older row stays in its records and keeps its meaning for the
 * cap and the seat, and nothing lists it, slashes on it or holds a node's release for it. ONE CONSTANT PER NETWORK, as above; a network not named here: never. Mainnet from genesis.
 * testnet4 157492: read on every seat store of the three machines, the newest ABANDONED row of any signed record has since_height 157091 (b18947f0), and T2's rehearsals 14 and 17 wrote none,
 * their guardians' last block being 157491. So nothing of ours is slashed by accident.
 */
const ABANDONED_SLASH_HEIGHT = Object.freeze({ mainnet: 0, testnet4: 157492, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
const abandonedSlashPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(ABANDONED_SLASH_HEIGHT, n) ? ABANDONED_SLASH_HEIGHT[n] : null;
};
/**
 * THE FIRST HEIGHT THE CHAIN'S OWN CENSUS SUMS A NODE'S BONDS (RULED 2026-11-02, kanban #1063, #1064). A census decides money and seats, and a reader who differs signs different bytes, so what a
 * census reads at a height changes for everyone at one height: the height read decides, not the clock. Below the point a census reads as before, the floor on each output, at the point and above
 * it summed, so a record, a ballot or a founding checked later against an old height gets the old answer on any release. ONE CONSTANT PER NETWORK, as above; a network not named here, or null: never.
 * Mainnet from genesis. testnet4: null until every seat and installer node runs a release that has this, then a height above the tip at that time.
 */
const CHAIN_CENSUS_SUM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
const chainCensusSumPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(CHAIN_CENSUS_SUM_HEIGHT, n) ? CHAIN_CENSUS_SUM_HEIGHT[n] : null;
};
/**
 * THE FIRST CENSUS HEIGHT A SETTLEMENT StallNote COUNTS AT (§5A.3 "Stalled in its rounds", RULED 2026-11-03, kanban #1069). RESULT and FINAL go on with the stall rule at STALL_HEIGHT (stall.js).
 * The settlement stage stayed off until a replay of at least 8 days of logs since #1068 benched nobody: the replay of 11-03 to 11-11 over all 15 testnet4 seats, read under the rulings of
 * 2026-11-11 (#1339, #1448), benches nobody, and the owner named it "ab sofort" (the owner 2026-11-11): the stage goes on with the stall rule itself, at the same height - mainnet from genesis,
 * testnet4 at STALL_HEIGHT's point, null until every seat runs the stall rule and that height is named. ONE CONSTANT PER NETWORK, as above; a network not named here, or null: never.
 */
const STALL_SETTLEMENT_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
const stallSettlementPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(STALL_SETTLEMENT_HEIGHT, n) ? STALL_SETTLEMENT_HEIGHT[n] : null;
};
/**
 * THE FIRST CENSUS HEIGHT AT WHICH ONLY A ROUND'S OWN SEATS MAY ASK FOR A SETTLEMENT'S COMMIT OR SHARE (§5A.3, RULED 2026-11-03, kanban #1075). A share request spends the asked
 * seat's nonce pair for that pass, so anyone who reached the door could spoil pass after pass with a made-up list (#1070). From this height a commit or share request carries a
 * SettlementAsk signed by the asking seat's node key (settlement-ack.js), and the asked seat answers only a seat of that round's seating. The ack door stays open: acks are public
 * evidence. A seat of an older release would refuse signed asks or send unsigned ones, so ONE CONSTANT PER NETWORK, as above, named after every seat of the network runs it; a
 * network not named here, or null: never. Mainnet from genesis; testnet4 null; 0 on a regtest and a devnet so the code stays run. The 1.9 line has none of this.
 */
const SETTLEMENT_ASK_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
const settlementAskPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SETTLEMENT_ASK_HEIGHT, n) ? SETTLEMENT_ASK_HEIGHT[n] : null;
};
/** The owner's emergency key (§23A.5a): the advert names it, a request it signs takes an offline node out without losing its bond. */
const EMERGENCY_VERSION = 17;
const speaksVersion = (v) => SUPPORTED_PROTOCOL_VERSIONS.includes(v);

/**
 * THE FEWEST PLAYERS A ROUND OPENS FOR. The preflight sizes a signer node's Lightning
 * for it, and the fee-lock gate (lock-settlement.js `feeLockPays`) takes it as
 * the worst case: more players only raise each signer node's fee share.
 */
const MIN_PLAYERS_PER_ROUND = 2;

/**
 * THE ENTRY WINDOW, from 5A.5's own line:
 *
 *   committee_time  >= published_at + min_publication_lead   (reference: 5 min)
 *   entry_open_time == committee_time
 *   start_time      >= committee_time + min_entry_window     (reference: 60 s)
 *
 * Entry opens when the committee exists, because the preimage shares are
 * encrypted TO the settlement committee (23.1) - an entry cannot be built
 * before there is one. So the window between them is the whole time anybody
 * has to enter, and a round that leaves none is a round nobody can join.
 *
 * The number is the spec's reference, not a taste: sixty seconds.
 */
const MIN_ENTRY_WINDOW_MS = 60000n;

/** min_publication_lead, 5A.5's other number: how long before a round's committee forms its publication must already be in a block (kanban #1015). */
const MIN_PUBLICATION_LEAD_MS = 300000n;

/**
 * THE START DEADLINE A ROUND GETS WHEN IT NAMES NONE (§16), in ticks after a
 * player's join tick. A first mark signed at a tick after join_tick + this is
 * the player's own late start: the entry is FORFEIT, not ENTRY_VOID
 * (first-mark.js; §13C). §16 names no number; this is the page's own window.
 *
 * MEASURED, not chosen: the core runs 65536/1092 = 60.015 ticks a second; the
 * page marks once a second (MarkEvery 60), so its first mark names tick 60 -
 * 60 for both players on the built page (lobby-regtest.sh). A mark waits up to
 * 10 s for its inputs (MARK_INPUT_WAIT_MS) and every mark due meanwhile is
 * skipped, so one timed-out wait puts an honest first mark at tick 720. 900 is
 * that plus three more missed marks: 15 s. The previous default, 120 (2 s),
 * an honest page under load could miss. A round may still name 120, or any line
 * from 1 to below its run, explicitly. It is not the active-play grace period.
 */
const START_DEADLINE_TICKS = 900;

const TYPE_ROUND_CONTRACT = 0x01;
const TYPE_ENTRY_CONTRACT = 0x02;
const TYPE_ADVERT = 0x03;
const TYPE_CENSUS_LEAF = 0x04;
const TYPE_CHECKPOINT = 0x05;
const TYPE_RESULT = 0x06;
const TYPE_PAYOUT_TABLE = 0x07;

/**
 * THE WORD A NODE PUTS ON "I HAVE NOT SEEN THIS STAKE HELD YET" (23.1 step 5).
 *
 * A node takes no play for a paying round's entry until its own Lightning shows
 * the stake held, and a wallet takes seconds to pay. That answer is a WAIT, not a
 * disagreement: the client holds the ticks and asks again, where a refusal would
 * resync and end the run. One word, here, so neither side matches on the other's
 * prose.
 */
const STAKE_NOT_SEEN = 'stake not seen: ';

/**
 * What a player sends while a round is running.
 *
 * The only message a node takes in M2.1 that was not already here, and the
 * next free byte rather than a reuse: a batch digest must not be able to
 * collide with a contract's.
 */
const TYPE_INPUT_BATCH = 0x08;

/** A whole round's inputs as one object - what a node hands over. */
const TYPE_TRANSCRIPT = 0x09;

// The receipt a node returns for a checkpoint (section 10). The spec names
// the object but reserves no type for it, so this is the next free number.
const TYPE_CHECKPOINT_RECEIPT = 0x0a;

/**
 * 13A's objection. The spec reserves neither a type nor a tag for it - it
 * gives the field list and nothing else - so both are new here, the way
 * `CheckpointReceipt` needed both, and both follow the numbering already in
 * use rather than starting a second one.
 */
const TYPE_OBJECTION = 0x0b;

/**
 * 5A.3B's fraud proof. Same story as the objection: the spec names the
 * artifact - "the two contradicting signatures, or the transcript + receipts
 * + replay, or the payout table + its inputs" - and reserves neither a type
 * nor a tag, so both are the next free number here.
 *
 * It needs its own tag for a reason step 4 makes concrete: the slashing
 * transaction carries `H(fraud_proof)` in an OP_RETURN, so that hash is what
 * a stranger re-derives years later to check a spend was justified. A digest
 * that could collide with some other object's is a slash nobody can audit.
 */
const TYPE_SLASH_PROOF = 0x0c;

/**
 * A SEAT'S SIGNED WORD ON A SETTLEMENT AND THE TABLE IT NAMES (§5A.3, RULED 2026-11-02, kanban #1035): settlement-ack.js.
 * 0x0d and 0x0f held the settlement record and the service record, gone with rows 4 and 5, and stay unused.
 */
const TYPE_SETTLEMENT_ACK = 0x3e;
const TYPE_SETTLEMENT_TABLE = 0x3f;
/** A seat's signed settlement commit (§5A.3, kanban #1052): settlement-ack.js. A seat's word on who was silent in a failed round: stall.js. */
const TYPE_SETTLEMENT_COMMIT = 0x40;
const TYPE_STALL_NOTE = 0x41;
/** A seat's signed request for another seat's settlement commit or share (§5A.3, kanban #1075): settlement-ack.js. */
const TYPE_SETTLEMENT_ASK = 0x45;
/** The proof an abandonment's slash commits to (§23A.5, kanban #1062): the signed record holding the row, the node, the row's proof_ref and the output. */
const TYPE_ABANDONED_PROOF = 0x42;
/**
 * The proof a theft's slash commits to (kanban #1093 part 2, ruling #1106): a federation's mark of theft (inflation or an unbacked spend), the guardian the
 * signed record lists, and that guardian's output: theft-slash.js. 0x46, the first free byte past 0x45 (0x0d, 0x0f stay unused, see above).
 */
const TYPE_THEFT_PROOF = 0x46;
/**
 * The byte after the proof body in a record of offence row (a) or (b) of the named claim (§5A.3, protocol 27, kanban #1044 B1, ruling #1131 4):
 * named-claim-proof.js. 0x47, the first free byte past 0x46.
 */
const TYPE_NAMED_CLAIM_EVIDENCE = 0x47;

/** The byte `feeTableId` opens with (fee.js). It named a fee claim once; no node claims anything (kanban #1035), and the byte stays so no table id moves. */
const TYPE_FEE_TABLE = 0x0e;

/**
 * 22A's donation set: the recipients and their shares, as bytes.
 *
 * The spec gives the set as JSON and names no type, so this is the next free
 * number like the fee claim's and the record's. It needs one for the reason
 * every other money object here does: without an encoding a set is a local
 * array, two nodes cannot agree WHICH set was published, and a committee has
 * nothing to check. 22A eventually hashes it into the Round Contract; the hash
 * has to exist before anything can carry it.
 */
const TYPE_DONATION_SET = 0x10;

/**
 * A PICTURE OF SOMEBODY ELSE'S TRUCK, AND NOTHING ELSE.
 *
 * 0.9: "Other trucks are visible ghosts with no collision... Another player
 * must not be able to change my financial odds by ramming me, blocking a road,
 * pushing me, damaging me, drawing my enemies away, pulling enemies toward me,
 * sacrificing themselves for me, or colluding physically."
 *
 * 0.10: "Ghost snapshots are never inputs to this calculation." It has its own
 * type byte because it must never be mistakable for a message that IS an
 * input - an InputBatch and a Ghost differ in their first byte, before a
 * decoder has read anything else.
 */
const TYPE_GHOST = 0x11;

/**
 * THE SHARES A PLAYER PUBLISHED FOR THEIR STAKE PREIMAGE, and the polynomial
 * they were cut from. 23.1's `vss_shares_ref` points at one of these.
 *
 * IT DECIDES SOMETHING, which is why it is a type of its own rather than a
 * blob beside an entry: a signer node refuses an entry whose handout it cannot check,
 * so this object gates play. A Ghost is the only frame in this protocol that
 * decides nothing, and this is not a Ghost.
 */
const TYPE_VSS_HANDOUT = 0x12;

/**
 * ONE SIGNER NODE'S CONTRIBUTION TO THE COMMITTEE'S OWN KEY (M3.3 item 14).
 *
 * Its own type byte and its own tag, and NOT a VssHandout with the fields read
 * differently. A handout is a PLAYER splitting their stake preimage to the
 * committee; this is a SIGNER NODE splitting a secret nobody is meant to know to its
 * peers, and the two are only shaped alike. Sharing an encoding would let one
 * be presented as the other under an id somebody had already signed.
 */
const TYPE_DKG_CONTRIBUTION = 0x13;

/**
 * 27A.4'S DONATION SET, WHICH IS NOT THE RECIPIENT LIST.
 *
 * `TYPE_DONATION_SET` above is 22A's list of payees and shares - the thing a
 * Round Contract's `donationSetId` names. 27A.4 specifies the object that
 * PUBLISHES one:
 *
 *     DonationSet { network_id, serial, entries[], valid_from, signature }
 *
 * and the difference decides money. A list stands or fails on its own shares;
 * this says WHICH list is the network's, FROM WHEN, and WHO SAID SO. Two type
 * bytes and not one, because a signed publication that could be read as a bare
 * list - or the reverse - is a set with two encodings, and the authority's
 * signature over one would carry to the other.
 *
 * `TYPE_AUTHORITY_ROTATION` is the recovery key's only sentence: it names a
 * new authority and can do nothing else. Its own byte for the same reason -
 * a rotation read as a donation set would be the cold key publishing payees.
 */
const TYPE_SIGNED_DONATION_SET = 0x14;
/**
 * A DONATION SET OF KEYS (2026-10-03, FEDERATION.md "Donations in the federation"): each recipient is a 33-byte
 * secp256k1 key the player's lock transaction pays a payout contract to, in the round's federation - no LNURL. Its own
 * byte, so a set of keys and a set of LNURLs are never the same bytes, and every set already published keeps its id.
 */
const TYPE_DONATION_SET_KEYS = 0x1b;
const TYPE_AUTHORITY_ROTATION = 0x15;
// ONE SETTLEMENT SIGNER NODE SAYING "this is the round's claim key" (§23.1 step 0,
// v4.6.2): a client locks a stake to a claim_pk only with the round's
// threshold of these, so no single signer node can serve a key of its own (F3).
const TYPE_CLAIM_KEY_ATTESTATION = 0x16;
// ONE SIGNER NODE SAYING WHICH DKG CONTRIBUTIONS IT COMBINED, signed. A signer node keeps its
// share only when every signer node of the committee has said the same set - so a
// dealer who sent different contributions to different signer nodes splits nobody.
const TYPE_DKG_AGREEMENT = 0x17;
// ONE SETTLEMENT SIGNER NODE SAYING IT POSTED A RUN'S CANONICAL TRANSCRIPT to the
// round's publication relays, signed. A result is FINAL only once the round's
// threshold of signer nodes have said so (§13A, v4.6.2 P2).
const TYPE_TRANSCRIPT_POSTING = 0x18;
// ONE COMMITTEE SIGNER NODE'S RE-RUN OF A SUSPENDED RESULT (§13A), signed: the result
// its replay of the canonical transcript produces, tied to the contradicted run.
// The spec names no wire object for it; this is that object.
const TYPE_RERUN_RESULT = 0x19;
// A SEAT'S FINAL SIGNATURE (§13A, WINDOW-10-SPEC, 2026-10-01): one settlement seat's word that a run is FINAL,
// signed once its own clock read the window's close + the tolerance and it held no valid objection in time. Five of
// seven (the round's threshold) make the run FINAL.
const TYPE_FINAL_SIGNATURE = 0x1a;
// A GAME'S MANIFEST (§0A.3): a game is a plugin the engine reads through this, never through its code.
/** EVERY SERIES RUNS ON ONE 90 s GRID (series.js; §5A.5): a round of a series starts every ROUND_PERIOD_MS. */
const ROUND_PERIOD_MS = 90000n;
const TYPE_GAME_MANIFEST = 0x1c;
// AN ATTESTED OUTCOME (§0A.7a): the attestors' word on a non-replay round's result - which outcome, when seen.
const TYPE_OUTCOME_ATTESTATION = 0x1d;
// AN ATTESTED PRICE SAMPLE (§11): the committee's word on the price a run plays against at one tick - and the
// 64 prices before the start, as one tape - so the player never chooses the price.
const TYPE_PRICE_SAMPLE = 0x1e;
const TYPE_PRICE_TAPE = 0x1f;
// A FEDERATION'S RECORD (§23A.4): signed by its guardians, it decides whether a client may deposit into it,
// and whether a seat names it in a new round - OPEN, DRAINING, CRITICAL, CLOSED, HALTED.
const TYPE_FEDERATION_RECORD = 0x20;
// RESERVE SEATS (§5A.7): a drawn node's word that it is present for a round and role, and the seating its
// seated nodes all sign - which nodes serve the round. Two seatings for one round and role are equivocation.
const TYPE_PRESENT = 0x21;
const TYPE_SEATING = 0x22;
// A CONFIG PROPOSAL (§27A.7.2): the full named configuration a ballot decides
const TYPE_CONFIG_PROPOSAL = 0x23;
// A GUARDIAN'S ABSENCE ATTESTATION AND A DEPARTURE NOTICE (§23A.4 / §23A.5); 0x23 is the ballot's
const TYPE_ABSENCE_ATTESTATION = 0x24;
const TYPE_DEPARTURE_NOTICE = 0x25;
/** A leave request signed by a node's emergency key, for a node that is offline (§23A.5a). */
const TYPE_EMERGENCY_DEPARTURE = 0x35;
/** An auditor's AUDIT of a round (§13A.1, protocol 22, kanban #725). */
const TYPE_AUDIT = 0x36;
/**
 * A slash proof against a contradicted AUDIT (§13A.1, kanban #724, #725): its own type byte, so neither the proof nor its id can be
 * read as the player-result kind's (TYPE_SLASH_PROOF) - the two share the slash-proof tag and differ from their first byte on.
 */
const TYPE_AUDIT_SLASH_PROOF = 0x37;
/** A complete fraud proof (5A.3B, kanban #1065): the evidence and what a checker needs beside it. H(fraud_proof) is of these bytes. */
const TYPE_FRAUD_PROOF = 0x43;
/** The byte after the proof body in a record against a release (5A.3B, kanban #1065). */
const TYPE_RELEASE_EVIDENCE = 0x44;
/** A seated node's word on who was present at a 22 seating (§5A.7, protocol 22, kanban #727): carried in the seating certificate. */
const TYPE_SEATING_SEEN = 0x38;
/** A node's HEARTBEAT for one heartbeat slot of a 22 round (§5A.3, protocol 22, kanban #727): its word that it is up, to that slot's committee. */
const TYPE_HEARTBEAT = 0x39;
/** A heartbeat committee member's HEARD: who it held a HEARTBEAT of at the slot's close; a heartbeat certificate carries them (kanban #727). */
const TYPE_HEARTBEAT_HEARD = 0x3a;
/** A prober's signed result of one node's daily hosting test (§25B.6, protocol 41, kanban #3982). 0x54-0x57 are arena-client's sync records. */
const TYPE_HOSTING_ATTEST = 0x58;
/** A false-client slash proof (§25B.7, protocol 41, kanban #3983): a node's signed serving header over a body its manifest does not name - its own type byte. */
const TYPE_CLIENT_SLASH_PROOF = 0x59;
/** SERVED_FOREIGN_FILE (§5A.3, kanban #4894, spec ruling 14786): a node's signed page-file tuple its claimed release does not list - served-file.js. */
const TYPE_SERVED_FILE_PROOF = 0x5a;
// MAKING THE CENSUS KEY (5A.3B, census-dkg.js): never read as the claim key's messages, or the other way round.
const TYPE_CENSUS_DEAL = 0x3b;
const TYPE_CENSUS_COMPLAINT = 0x3d;
/**
 * AN INPUT BATCH SIGNED BY ITS ENTRY'S SESSION KEY (kanban #1503, feedback #012): the batch's own bytes, then 64 bytes of
 * ed25519 over its id under the session key the Entry Contract names. The only form a player's batch is taken in on
 * /play - an unsigned batch let anybody who knew a public entry id write ticks and loads into that entry. What a seat
 * stores, hands to another seat and serves in a transcript stays the bare batch (TYPE_INPUT_BATCH): there the signed
 * mark's input chain hash endorses it. 0x4e on 2.0, the first free byte past 0x4d (1.9 put it at 0x36, which is 2.0's
 * TYPE_AUDIT).
 */
const TYPE_SIGNED_INPUT_BATCH = 0x4e;
/**
 * AND ON THE WIRE OF /play, 1.9'S BYTE (kanban #3923, found by the #3918 mixed devnet): a 1.9 seat answered every batch of a 2.0 client "no frame
 * of this protocol begins with 0x4e", so the run had no inputs and closed FORFEIT 0 - a 2.0 page could not play on a 1.9 seat, and a 1.9 page's
 * 0x36 batches read as TYPE_AUDIT on a 2.0 seat. So a client sends a signed batch with 0x36 (joinSignedBatch), and a 2.0 seat's /play takes
 * 0x36 and 0x4e alike: /play takes inputs only, never an AUDIT, and a frame's first byte is read there as a batch's. The signature signs the
 * batch's id, never the type byte, so both frames carry the same signed batch. Inside a 2.0 seat the frame stays 0x4e (signedBatchFrame).
 */
// Not a TYPE_: the byte is TYPE_AUDIT's in 2.0's registry (frames.js), read as a batch only on /play.
const SIGNED_INPUT_BATCH_WIRE_BYTE = 0x36;
/** THE CERTIFIED LOCK SET OF A HEAD-TO-HEAD ROUND (protocol 28, kanban #2561, lock-set.js): the set, and the set with its seats' signatures.
 * 0x50 and 0x51 are used on neither line (1.9 ends at 0x36, 2.0 at 0x4e). */
const TYPE_LOCK_SET = 0x50;
const TYPE_LOCK_SET_CERTIFICATE = 0x51;
/** THE CERTIFIED REVEAL SET OF A HEAD-TO-HEAD ROUND (kanban #2832, ruling 2026-11-16 (a); reveal-set.js): the twin of the lock set. 0x52, 0x53 are
 * used on neither line. Written at REVEAL_SET_VERSION, which no build speaks yet (it is not in SUPPORTED_PROTOCOL_VERSIONS): prepared, not rolled. */
const TYPE_REVEAL_SET = 0x52;
const TYPE_REVEAL_SET_CERTIFICATE = 0x53;
/** THE CERTIFIED PRICE SAMPLE AND TAPE OF A TICK (1.9's protocol 39 and 2.0's 42, kanban #3864/#5109, price-sample.js). 1.9's bytes, kept so one
 * certified body reads the same on both lines. On 2.0 arena-client's sync records (sync-crypto.js) also start 0x54/0x55; the two never meet -
 * a certified body is only ever read by decodeCertifiedPriceSample/Tape and signed under its own tag (TAG.certifiedPriceSample/Tape). */
const TYPE_CERTIFIED_PRICE_SAMPLE = 0x54;
const TYPE_CERTIFIED_PRICE_TAPE = 0x55;
// A GUARDIAN'S COPY OF A HALTED FEDERATION'S SPENT-NOTE SET (§23A.5 liquidation step 1); 0x23 is the
// ballot's, 0x24 and 0x25 absence and departure
const TYPE_SPENT_SET = 0x26;
// WHO WON A PRICE ROUND (§13 RoundResult): open and close of the attested tape and the front, signed by the
// settlement committee
const TYPE_ROUND_RESULT = 0x27;
// A PLAYER RESULT OF A PRICE ROUND, WITH ITS FRONT (§13 front_*): the result's own type, so a stream of results cuts by
// each record's first byte - 168 bytes without the front, 178 with it
const TYPE_RESULT_FRONT = 0x28;
// A SEAT'S OBSERVATION THAT A FEDERATION HALTED (§23A.5 "How a halt is proven"): no guardian past session S
const TYPE_HALT_OBSERVATION = 0x29;
// A GUARDIAN'S OWN SIGNED VIEW IN A HALT (§23A.5, RULED 2026-11-07 kanban #1289): the guardians it sees in P2P consensus
const TYPE_GUARDIAN_HALT_OBSERVATION = 0x48;
/** §27A.4.2 (kanban #1346): a contribution agreement (an entry of a donation set), its contributor's leave, its termination by the cold admin key. */
const TYPE_CONTRIBUTION_AGREEMENT = 0x49;
const TYPE_CONTRIBUTION_LEAVE = 0x4a;
const TYPE_CONTRIBUTION_TERMINATION = 0x4b;
// A GUARDIAN THAT SIGNED A SPENT-SET COPY ABOVE THE HALT'S BOUND (kanban #1269, §5A.3 offence row, RULED #1262): the copy and the halt proof (bound-slash.js)
const TYPE_BOUND_PROOF = 0x4c;
// A GUARDIAN THE HALT PROOF NAMES ABANDONED (§23A.5 step 3, RULED 2026-11-28 on kanban #3901 Q2): the halt proof and the newest record (halt-abandoned-slash.js)
const TYPE_HALT_ABANDONED_PROOF = 0x4f;
// AN ATTESTED VALUE (feature 8, protocol 2026.0.7): a scalar market's attestors' word on the number it asked for - its
// own type, so an outcome attestation's bytes (0x1d) never decode as one, nor the other way round
const TYPE_VALUE_ATTESTATION = 0x2a;
// THE DEVELOPERS' OWN BALLOT (§27A.4.1): a proposed donation set and a recipient's approval of it
const TYPE_DONATION_PROPOSAL = 0x2b;
const TYPE_DONATION_APPROVAL = 0x2c;
// A SET OF KEYS WHOSE ENTRIES MAY VEST (§27A.4.1): a set without vesting keeps TYPE_DONATION_SET_KEYS and its id
const TYPE_DONATION_SET_KEYS_VESTING = 0x2d;
/** PROJECT FUNDING PROPOSALS (§27A.9.3): a proposal signed by a bonded node, a comment signed by anyone, a node's signal. */
const TYPE_FUNDING_PROPOSAL = 0x2e;
const TYPE_FUNDING_COMMENT = 0x2f;
const TYPE_FUNDING_SIGNAL = 0x30;
// A PLAYER'S NAME, NETWORK-WIDE (PIP, 2026-10-17: "Have custom names in the protocol"): player-name.js
const TYPE_PLAYER_NAME = 0x31;
// A FEE PROPOSAL AND A PROTOCOL DEVELOPER'S ANSWER TO IT (2026-10-17): fee-proposal.js
const TYPE_FEE_PROPOSAL = 0x32;
const TYPE_FEE_APPROVAL = 0x33;
// A LEADERBOARD PAYOUT REQUEST: leaderboard-payout.js
const TYPE_LEADERBOARD_PAYOUT = 0x34;

// A SEALED SHARE IS A FIXED SIZE, and it is not a choice: 32 bytes of scalar
// under AES-GCM plus the 16-byte tag that makes a wrong key a REFUSAL rather
// than a garbage scalar. The nonce is derived rather than carried, so it is
// not on the wire.
const VSS_SEALED_BYTES = 48;
const VSS_NONCE_BYTES = 12;

const TAG = Object.freeze({
  roundContract: 'ARENA/v1/RoundContract',
  // round_id(i) = H(series_id || i) (multiplayer_p2p.md "Round i of a series is derived, never authored"; ALL-BUT-MIN-1727)
  seriesRound: 'ARENA/v1/SeriesRound',
  // WHAT A ROUND'S CREATOR SIGNS (§6 creator_signature): the round's id, under this tag
  roundCreator: 'ARENA/v1/RoundCreator',
  // a series that names its creator: one signature over the series id for all its rounds
  seriesCreator: 'ARENA/v1/SeriesCreator',
  // A RULE A CONTRACT NAMES (§6 *_rule_hash): the rule's text under this tag
  contractRule: 'ARENA/v1/ContractRule',
  // (A GUARDIAN FOUNDING'S TICKET and WHO IS ON DUTY: their tags switch from BLWP/v1 to ARENA/v1 at one point - tag-switch.js, kanban #525)
  // A SEAT'S SIGNED OBSERVATION OF A HALT (§23A.5)
  haltObservation: 'ARENA/v1/HaltObservation',
  guardianHaltObservation: 'ARENA/v1/GuardianHaltObservation',
  contributionAgreement: 'ARENA/v1/ContributionAgreement',
  contributionLeave: 'ARENA/v1/ContributionLeave',
  contributionTermination: 'ARENA/v1/ContributionTermination',
  // THE HALT A PROOF NAMES (kanban #3339): federation, session, halt height and abandoned guardians - the same on every seat
  haltProof: 'ARENA/v1/HaltProof',
  entryContract: 'ARENA/v1/EntryContract',
  advert: 'ARENA/v1/Advert',
  censusLeaf: 'ARENA/v1/CensusLeaf',
  censusBranch: 'ARENA/v1/CensusBranch',
  ticket: 'ARENA/v1/Ticket',
  // 5A.5's committee seed. Its own tag because this repo's H is a tagged hash
  // everywhere else, and a seed that shared a tag with anything could be
  // produced by hashing that other thing.
  committeeSeed: 'ARENA/v1/CommitteeSeed',
  // #630: a round's attestors are drawn on their own seed, H(this tag || committee seed) - never the settlement draw's
  attestorDraw: 'ARENA/v1/AttestorDraw',
  // Template 3: a round's two slash panels are drawn on their own seed, a release commits to its table, and a census key is named (5A.3B).
  slashPanel: 'ARENA/v1/SlashPanel',
  slashPayoutTable: 'ARENA/v1/SlashPayoutTable',
  slashEscrowOutputs: 'ARENA/v1/SlashEscrowOutputs',
  carrierEscrowPegIn: 'ARENA/v1/CarrierEscrowPegIn',
  // A LIQUIDATION ESCROW SPEND (kanban #1093 part 2, ruling #1111): the accepted claims it pays (claims_id), and its own outputs[] beside them
  liquidationClaims: 'ARENA/v1/LiquidationClaims',
  liquidationEscrowOutputs: 'ARENA/v1/LiquidationEscrowOutputs',
  censusKeyRecord: 'ARENA/v1/CensusKeyRecord',
  censusKeyShare: 'ARENA/v1/CensusKeyShare',
  reshareReady: 'ARENA/v1/ReshareReady',
  reshareList: 'ARENA/v1/ReshareList',
  carrierPegIn: 'ARENA/v1/CarrierPegIn',
  censusRun: 'ARENA/v1/CensusRun',
  censusDealer: 'ARENA/v1/CensusDealer',
  censusDeal: 'ARENA/v1/CensusDeal',
  censusSet: 'ARENA/v1/CensusSet',
  censusComplaint: 'ARENA/v1/CensusComplaint',
  checkpoint: 'ARENA/v1/Checkpoint',
  checkpointReceipt: 'ARENA/v1/CheckpointReceipt',
  result: 'ARENA/v1/Result',
  payoutTable: 'ARENA/v1/PayoutTable',
  inputBatch: 'ARENA/v1/InputBatch',
  transcript: 'ARENA/v1/Transcript',
  objection: 'ARENA/v1/Objection',
  slashProof: 'ARENA/v1/SlashProof',
  // The membership and floor a payout table was computed FROM. Its own tag
  // rather than the table's, because a proof binds to the inputs and a
  // signature binds to the table, and the two must never be interchangeable.
  payoutInputs: 'ARENA/v1/PayoutInputs',
  settlementAck: 'ARENA/v1/SettlementAck',
  settlementCommit: 'ARENA/v1/SettlementCommit',
  // protocol 27 (ruling #1135 1): an ack or commit over a settlement BODY id is signed under its own tag, so it is never read as one over a txid
  settlementAckBody: 'ARENA/v1/SettlementAckBody',
  settlementCommitBody: 'ARENA/v1/SettlementCommitBody',
  settlementAsk: 'ARENA/v1/SettlementAsk',
  stallNote: 'ARENA/v1/StallNote',
  settlementTable: 'ARENA/v1/SettlementTable',
  // One signer node's deal in a committee's key generation, and the id of the epoch
  // those deals belong to. Separate tags: a contribution binds to one epoch,
  // and an epoch is a set of signer nodes - neither may be produced by hashing the
  // other.
  dkgContribution: 'ARENA/v1/DkgContribution',
  dkgEpoch: 'ARENA/v1/DkgEpoch',
  // A FEDERATION'S RESERVE KEY (§27A.9.2): its own epoch, never a round committee's, even over the same seven nodes
  reserveEpoch: 'ARENA/v1/ReserveEpoch',
  // The record and the minimum a claim is measured against, bound as one hash
  // so an accuser cannot choose either of them after the fact.
  // The whole 22A table a claim is measured against: the gross, the fee and
  // every signer node's share. A proof names which table, or the accuser picks one.
  feeTable: 'ARENA/v1/FeeTable',
  donationSet: 'ARENA/v1/DonationSet',
  // The signed publication of a set, and the cold key's rotation. Separate
  // tags from `donationSet` and from each other: the authority signs a digest,
  // and a digest that could be produced by hashing a different object is a
  // signature that carries somewhere it was never given.
  signedDonationSet: 'ARENA/v1/SignedDonationSet',
  authorityRotation: 'ARENA/v1/AuthorityRotation',
  // §27A.4.1: what a developer proposes and what each recipient signs
  donationProposal: 'ARENA/v1/DonationProposal',
  donationApproval: 'ARENA/v1/DonationApproval',
  fundingProposal: 'ARENA/v1/FundingProposal',
  fundingComment: 'ARENA/v1/FundingComment',
  fundingSignal: 'ARENA/v1/FundingSignal',
  playerName: 'ARENA/v1/PlayerName',
  feeProposal: 'ARENA/v1/FeeProposal',
  feeApproval: 'ARENA/v1/FeeApproval',
  feeSignal: 'ARENA/v1/FeeSignal',   // kanban #1283, RULED #1277 B: a fee proposal's signal on chain
  leaderboardPayout: 'ARENA/v1/LeaderboardPayout',
  // The player's lock client's root, per round, from their seed (W1b). Its own
  // tag: it must never be the player key the same seed makes for the round.
  lockClientSecret: 'ARENA/v1/LockClientSecret',
  // The player wallet's root (§24A.1, v4.6.3): one per seed and FEDERATION - never per round. Its own tag, so it is
  // neither a round's lock client secret nor a player key over the same bytes.
  playerWalletSecret: 'ARENA/v1/PlayerWalletSecret',
  // A picture of another player's truck. Its own tag so a ghost's id can never
  // collide with a checkpoint's or a batch's over the same bytes: 0.10 says a
  // ghost is never an input, and a shared tag would be one way to forget it.
  ghost: 'ARENA/v1/Ghost',
  // A /play SOCKET SHOWN TO BE THE PLAYER'S (kanban #3742): the entry's session key signs the seat's key, a nonce the seat drew for
  // that one socket, and the entry id. Its own tag, so no checkpoint, batch or other message signed by the same key is ever this.
  playSocketOwner: 'ARENA/v1/PlaySocketOwner',
  playerSubSeed: 'ARENA/v1/PlayerSubSeed',
  // The census entries a contract's root is checked against, and the height
  // they were taken at. Its own tag: a proof binds to the INPUTS, and a
  // signature binds to the root, and the two must never be interchangeable.
  censusInputs: 'ARENA/v1/CensusInputs',
  vssShare: 'ARENA/v1/VssShare',
  // The key one signer node's share is sealed under, and the nonce it is sealed with.
  // Two tags and not one: a key and a nonce derived from the same bytes under
  // one tag would BE the same bytes, and a nonce that equals its own key is
  // not a nonce.
  vssShareKey: 'ARENA/v1/VssShareKey',
  vssShareNonce: 'ARENA/v1/VssShareNonce',
  // The id of a whole handout - the polynomial's commitments - which is what
  // an Entry Contract's `vss_shares_ref` names. Its own tag, so a ref can
  // never be produced by hashing a single share.
  vssHandout: 'ARENA/v1/VssHandout',
  remainder: 'ARENA/v1/Remainder',
  // One signer node's attestation of (round_id, claim_pk), and the attested set an
  // entry names as `claim_key_attestation_ref` (§7, §23.1 step 0, v4.6.2).
  claimKeyAttestation: 'ARENA/v1/ClaimKeyAttestation',
  claimKeyAttestationSet: 'ARENA/v1/ClaimKeyAttestationSet',
  // The player's per-round key from their own seed, and the fingerprint of the
  // refund key it makes - what the player compares outside the page (§24, F2).
  playerKey: 'ARENA/v1/PlayerKey',
  refundFingerprint: 'ARENA/v1/RefundFingerprint',
  // WHO A TAB IS IN THE LOBBY (M3.3-34): its identity key, from the same seed
  // as every round's player key but under its own tag, so it is never one.
  lobbyIdentity: 'ARENA/v1/LobbyIdentity',
  //: the key a player buys in-game items with, and its proof on an entry that plays with one (contracts.js)
  itemsKey: 'ARENA/v1/ItemsKey',
  entryItem: 'ARENA/v1/EntryItem',
  // ONE SIGNER NODE'S SIGNED WORD ABOUT A ROUND IN ITS LOBBY (M3.3-34): the page
  // offers Join only when the round's threshold of its own signer nodes signed it.
  lobbyListing: 'ARENA/v1/LobbyListing',
  // A BOND OF THE NETWORK BEFORE THIS ONE, CARRIED BY ITS OPERATOR (§27A.8.3, spec 0A.9): what the bond's
  // node key signs to say "this bond serves network_id too". Its own tag, so a re-affirmation is never a vote or an update.
  reaffirmation: 'ARENA/v1/Reaffirmation',
  // A JOINED PLAYER'S NAME FOR ONE ROUND (lobby-name.js), signed with the
  // round key it is joined under, so a signer node can serve it but not write it.
  lobbyName: 'ARENA/v1/LobbyName',
  // a seat's READY mark over a name record of a version-40 round (RULED #4420, kanban #4176): lobby-name.js lobbyNameReadyId
  lobbyNameReady: 'ARENA/v1/LobbyNameReady',
  // a seat's signed cancel list and its READY mark over a provisional market cancel of a version-40 round (RULED #4422/#4425, kanban #4181)
  cancelList: 'ARENA/v1/CancelList',
  cancelReady: 'ARENA/v1/CancelReady',
  // The nonce of a DKG dealer's round-1 proof of knowledge, derived from its
  // own secret so no randomness source can repeat it across two proofs.
  dkgProofNonce: 'ARENA/v1/DkgProofNonce',
  // What a signer node signs to say which contributions it combined for an epoch.
  dkgAgreement: 'ARENA/v1/DkgAgreement',
  // What a settlement signer node signs once it has posted a run's transcript (§13A).
  transcriptPosting: 'ARENA/v1/TranscriptPosting',
  // What a signer node signs when it re-runs a suspended result (§13A).
  rerunResult: 'ARENA/v1/RerunResult',
  // What a settlement seat signs when it signs a run FINAL (§13A, WINDOW-10-SPEC).
  finalSignature: 'ARENA/v1/FinalSignature',
  // A game's manifest (§0A.3): what its developer signs (the body), and its id, game_id = H(body || signature).
  // Two tags: the digest a key signs is never the id of the signed object, or a signature could carry somewhere else.
  gameManifestBody: 'ARENA/v1/GameManifestBody',
  gameManifest: 'ARENA/v1/GameManifest',
  // a game developer that is a KEY SET (kanban #3989, ruling 12109): its id, the 32 bytes a key-set manifest names as its developer
  devKeySet: 'ARENA/v1/DevKeySet',
  // a federation record's id, the bytes its guardians sign (federation-record.js)
  federationRecord: 'ARENA/v1/FederationRecord',
  //: a game's description and website, signed by its developer key beside its manifest (game-info.js)
  gameInfo: 'ARENA/v1/GameInfo',
  // A head-to-head player's hidden move: H(round_id || entry key || move || salt), revealed after entry close.
  headToHeadCommit: 'ARENA/v1/HeadToHeadCommit',
  // a market order's id, the bytes its player signs (order-book.js)
  marketOrder: 'ARENA/v1/MarketOrder',
  // a player's cancel of a market entry before its entry close
  marketCancel: 'ARENA/v1/MarketCancel',
  // one batch of a market's order book, the set its seats agreed and signed (order-book.js)
  marketBatch: 'ARENA/v1/MarketBatch',
  // a player's sell of shares its market entry holds (comment 1127)
  marketSell: 'ARENA/v1/MarketSell',
  // a seat's word that it did not sign a batch and never will (a batch is void once 5 can no longer be reached)
  marketBatchDecline: 'ARENA/v1/MarketBatchDecline',
  // a round seat's ask that the others answer whether they signed a batch past its signing window, or decline it (kanban #1167)
  marketBatchVoidAsk: 'ARENA/v1/MarketBatchVoidAsk',
  // a player's identity key naming its head-to-head entry, and a seat's signed running score of two identities
  // THE CERTIFIED LOCK SET (protocol 28, kanban #2561): the set's id, a seat's signature over (set id, its time), and a seat's signed view
  // (what it verified) - each its own tag, so a view is never a certificate's signature
  lockSet: 'ARENA/v1/LockSet',
  lockSetSignature: 'ARENA/v1/LockSetSignature',
  lockSetView: 'ARENA/v1/LockSetView',
  // THE CERTIFIED REVEAL SET (kanban #2832): the set's id and a seat's signature over (set id, its time)
  revealSet: 'ARENA/v1/RevealSet',
  revealSetSignature: 'ARENA/v1/RevealSetSignature',
  matchProof: 'ARENA/v1/MatchProof',
  matchRecord: 'ARENA/v1/MatchRecord',
  presence: 'ARENA/v1/Presence',
  // §5A.7 reserve seats
  seatPresent: 'ARENA/v1/SeatPresent',
  seating: 'ARENA/v1/Seating',
  // §5A.3/§5A.7 protocol 22: who a seated node held a PRESENT of at the seating close, and who the round's census left out
  seatingSeen: 'ARENA/v1/SeatingSeen',
  // §5A.7 protocol 22 (kanban #746): a seated node's SEATING signature binds the hash of its justification - the id it signs, and
  // that hash (of the empty string for a first signature). Below 22 a SEATING signature is over the seating id alone, as before.
  seatingSigned: 'ARENA/v1/SeatingSigned',
  seatingJustification: 'ARENA/v1/SeatingJustification',
  // §5A.3 protocol 22 the heartbeat (kanban #727): a node's HEARTBEAT, a member's HEARD, and the seed a slot's committee is drawn on
  heartbeat: 'ARENA/v1/Heartbeat',
  heartbeatHeard: 'ARENA/v1/HeartbeatHeard',
  heartbeatDraw: 'ARENA/v1/HeartbeatDraw',
  // §25B.6 protocol 41 the daily hosting test (kanban #3982): a prober's HOSTING_ATTEST, the draw of a node's probers and of their times, a
  // prober's signed ask at /hosting/probe, and the root of the nodes without standing a day's duty posting commits
  hostingAttest: 'ARENA/v1/HostingAttest',
  hostingProbers: 'ARENA/v1/HostingProbers',
  hostingProbeTime: 'ARENA/v1/HostingProbeTime',
  hostingProbeAsk: 'ARENA/v1/HostingProbeAsk',
  hostingNoStanding: 'ARENA/v1/HostingNoStanding',
  // §23A.5 a guardian's signed copy of a halted federation's spent-note set
  spentSet: 'ARENA/v1/SpentSet',
  // §13 who won a price round: BULLS / BEARS / FLAT by its attested open and close
  roundResult: 'ARENA/v1/RoundResult',
  // What an attestor signs for a non-replay round (§0A.7a): the outcome attestation's body.
  outcomeAttestation: 'ARENA/v1/OutcomeAttestation',
  // What a scalar market's attestors sign (feature 8): the value attestation's body - another tag than the outcome's,
  // so a signature over one is never a signature over the other, whatever their bytes
  valueAttestation: 'ARENA/v1/ValueAttestation',
  priceSample: 'ARENA/v1/PriceSample',
  priceTape: 'ARENA/v1/PriceTape',
  // protocol 5: ONE seat's own reading of one moment, and of the 64 moments before the start - each signed by that
  // seat alone; nobody signs anyone else's price
  priceReading: 'ARENA/v1/PriceReading',
  priceTapeReading: 'ARENA/v1/PriceTapeReading',
  // protocol 39 (kanban #3864): ONE committee-certified price sample (and tape) per tick
  certifiedPriceSample: 'ARENA/v1/CertifiedPriceSample',
  certifiedPriceTape: 'ARENA/v1/CertifiedPriceTape',
  // THE BALLOT (§27A.7.2-3): a proposal's body the proposer signs, its id, and what a bond key signs to vote
  configProposalBody: 'ARENA/v1/ConfigProposalBody',
  configProposal: 'ARENA/v1/ConfigProposal',
  vote: 'ARENA/v1/Vote',
  // the proposal a deposit commits to (§27A.7.2, ruled 2026-11-12 #2125/#2012): its body without the deposit txid
  configProposalCommit: 'ARENA/v1/ConfigProposalCommit',
  // ABSENCE AND DEPARTURE (§23A.4-5): what a guardian signs, and an abandonment proof's id
  absenceAttestation: 'ARENA/v1/AbsenceAttestation',
  departureNotice: 'ARENA/v1/DepartureNotice',
  emergencyKey: 'ARENA/v1/EmergencyKey',
  emergencySecret: 'ARENA/v1/EmergencySecret',
  emergencyDeparture: 'ARENA/v1/EmergencyDeparture',
  auditor: 'ARENA/v1/Auditor',
  audit: 'ARENA/v1/Audit',
  auditResults: 'ARENA/v1/AuditResults',
  // a seat handing an AUDIT on to the round's other seats signs this over its id: the forwarded copy counts until the close (§13A.1)
  auditForward: 'ARENA/v1/AuditForward',
  abandonmentProof: 'ARENA/v1/AbandonmentProof',
  // THE DAY LEVEL (§25A.8, ruling 12010 on kanban #3986; kanban #3988): the previous UTC day's candles as an attested value of a day
  // round. One seat's own reading of the day; the level the readings make, committed by hash; the certificate the committee signs
  dayLevelReading: 'ARENA/v1/DayLevelReading',
  dayLevel: 'ARENA/v1/DayLevel',
  dayLevelCertificate: 'ARENA/v1/DayLevelCertificate',
  // the id a day round's duty shape names its level by (kanban #3989): the kind of value the level is, not one day's bytes
  dayLevelValue: 'ARENA/v1/DayLevelValue',
});

/** Load-time guard (kanban #5005): every protocol hash tag string must be non-empty and unique across objects. */
function assertUniqueTags(tagMap) {
  const seen = new Map();
  for (const [name, value] of Object.entries(tagMap)) {
    if (typeof value !== 'string' || !value.length) throw new Error(`protocol tag ${name} must be a non-empty string`);
    if (seen.has(value)) throw new Error(`duplicate tag "${value}" shared by ${seen.get(value)} and ${name}`);
    seen.set(value, name);
  }
  return tagMap;
}
assertUniqueTags(TAG);

/**
 * WHERE THE OTHER HALF OF A SLASHED BOND GOES, and it is the one thing 5A.3
 * leaves to the contract.
 *
 * "Slashed bonds are distributed: half to the affected players of that round;
 * the other half 75% evenly to the active census nodes at the slashing height
 * minus the round's own seats (the witnesses) and 25% to the donation set of
 * §22A - the developers."
 *
 * BURN AND COMMITTEE ARE BOTH WITHDRAWN (RULED 2026-09-21), and so is the split between nodes and developers (RULED 2026-11-02,
 * kanban #976, slashing rule v2). "Nothing is ever burned": every remainder has a recipient, and that recipient is the protocol reserves
 * (§5A.3). That is one rule, so `slashRemainder` has one valid value and a round naming anything else is invalid.
 *
 * THE AMOUNTS ARE NOT A FIELD: a player's real loss is computed and the rest goes to the reserves. A contract that could move them would let
 * an operator write itself the bond, which is the fault a contract field exists to stop. Order is protocol: it indexes the byte.
 *
 * The value keeps its name and byte 0: a contract stored before names the same rule, and the money it describes is paid by v2. Byte 1, the
 * old COMMITTEE, no longer decodes at all.
 */
const SLASH_REMAINDERS = ['SPLIT'];
const slashRemainderByte = (where) => {
  const at = SLASH_REMAINDERS.indexOf(where);
  if (at < 0) throw new Error(`${where} is not one of ${SLASH_REMAINDERS.join(', ')}`);
  return at;
};
const slashRemainderOf = (byte) => {
  const where = SLASH_REMAINDERS[byte];
  if (!where) throw new Error(`${byte} is not a slash remainder byte`);
  return where;
};

/** Roles a bonded node can stand for. Order is protocol: it indexes roleByte. `audit` (§13A.1, protocol 22): replays rounds it is
 * drawn to audit; a decoder from protocol 22 on skips a role index it does not know instead of refusing the advertisement. */
const ROLES = ['game', 'verify', 'settlement', 'relay', 'audit'];
const roleByte = (role) => {
  const i = ROLES.indexOf(role);
  if (i < 0) throw new Error('unknown role: ' + role);
  return i;
};

/**
 * THE ONE ADDRESS EVERY BOND PAYS A DUST OUTPUT TO.
 *
 * Section 25.1: "A P2TR output is a 32-byte key and looks like every other
 * one, so a bond cannot be recognised from its output... OP_RETURN does not
 * help either: BIP158 compact filters exclude it." Hence the requirement:
 * "Every bond funding transaction MUST pay a dust output to BOND_MARKER, a
 * single address fixed by this protocol." One address for every bond, so it
 * appears in the compact filters and any light client can find every bond that
 * has ever existed without asking anyone. It costs one dust output, once.
 *
 * 2026-09-08: set for regtest and testnet. Mainnet stays unchosen.
 * Each program is taggedHash(ARENA/v1/BOND_MARKER, network-name) - 32 bytes,
 * not a wallet key. Compact filters match the P2TR script. Changing a value
 * makes every bond posted against the old one unfindable.
 */
const markerProgram = (network) => taggedHash('ARENA/v1/BOND_MARKER', utf8Encode(network));

const BOND_MARKER_REGTEST = markerProgram('regtest');
const BOND_MARKER_TESTNET = markerProgram('testnet');
const BOND_MARKER_MAINNET = null;

/** @deprecated use bondMarker(network). Mainnet is still null. */
const BOND_MARKER = BOND_MARKER_MAINNET;

function bondMarker(network) {
  if (network === 'regtest') return BOND_MARKER_REGTEST;
  // BOTH NAMES FOR ONE NETWORK, as `networkAnchor` already takes them. The
  // chain is called `bitcoin-testnet4` in genesis and `testnet` here, and a
  // census that looked up its marker by the id got 'testnet4' back and was
  // told no marker had been chosen - for a network that has one. Two
  // vocabularies for one chain is a translation waiting to be forgotten at a
  // call site, so both are answered here instead.
  if (network === 'testnet' || network === 'testnet4') return BOND_MARKER_TESTNET;
  throw new Error(
    'BOND_MARKER for ' + String(network || 'mainnet') + ' has not been chosen. '
    + 'Regtest and testnet are set; mainnet is fixed once, before the first '
    + 'mainnet bond, and every bond posted without it is unfindable');
}

/**
 * THE NETWORK THIS BUILD IS FOR, AND WHY IT IS ALSO NULL.
 *
 * 27A.4: `network_id = H(genesis_parameters || donation_authority_pubkey ||
 * donation_recovery_pubkey || predecessor || fork_certificate_hash)`. "Round
 * Contracts carry it, nodes and clients reject contracts that do not match the
 * one they were built for."
 *
 * 27A.9 makes it the trust anchor: "The trust anchor is the client's own
 * built-in `network_id`, NEVER A VALUE FROM THE CONTRACT." So it is a build
 * constant, not a field a round can talk this software into.
 *
 * 2026-09-08: regtest and testnet4 are set. Mainnet is not. This build's
 * default anchor is testnet4 (the live LND chain). Recovery keys are test keys
 * on disk, not cold-storage mainnet keys.
 */
const NETWORK_ID = NETWORK_ID_TESTNET4;

function networkAnchor(network) {
  if (!network) return NETWORK_ID;
  if (network === 'regtest') return NETWORK_ID_REGTEST;
  if (network === 'testnet4' || network === 'testnet') return NETWORK_ID_TESTNET4;
  throw new Error('NETWORK_ID for ' + network + ' has not been chosen');
}

/**
 * AND THE SAME QUESTION BACKWARDS: which network is this id?
 *
 * A round contract names its network by ID, and the findability rule names it
 * by MARKER - "every bond funding transaction MUST also pay a dust output to
 * BOND_MARKER" (5A.2), one address per network. A census holding the id and
 * checking the marker of some other network is checking a fact about a chain
 * it is not on, and the markers differ, so it would accept a bond posted
 * somewhere else entirely.
 *
 * Null for an id this build does not know: a contract for a network nobody
 * here has genesis for is not a contract whose bonds can be found, and saying
 * so beats guessing regtest.
 */
function networkOf(networkId) {
  if (!isBytes32(networkId)) return null;
  if (bytesEqual(NETWORK_ID_REGTEST, networkId)) return 'regtest';
  if (bytesEqual(NETWORK_ID_TESTNET4, networkId)) return 'testnet4';
  // PICK B (old-series.js): testnet4 under its id before genesis_series_start, for series 3cfbe516 alone
  if (isOldTestnet4Id(networkId)) return 'testnet4';
  return null;
}

/**
 * THE CONFIG THIS NETWORK STARTED ON, null for the same reason.
 *
 * Live core numbers: exposure 320 m, mouth 34 m, apron 22 m, front span 40 m,
 * T 0.25..1.5, rank 3/4, block 9000 ticks, node fee 2.00%, current heat.
 */
// RE-EXPORTED, NOT RE-DECLARED. `export const GENESIS_CONFIG_HASH = ...` here
// made a SECOND top-level binding of a name `genesis-ids.js` already owns, and
// the client bundler refuses that by design - it flattens the modules into one
// scope, so two top-level declarations of one name is two different values
// under one name for whoever reads it last. The build had been failing since
// the name arrived, which took the client's whole suite with it.
/* re-exported: GENESIS_CONFIG_HASH */

function genesisConfigHash() {
  return GENESIS_CONFIG_HASH;
}

/**
 * The objection window's reference length: ten minutes, in milliseconds.
 *
 * Section 13A gives "reference: 10 minutes, contract-defined". A REFERENCE is
 * not a default: the number lives in the round contract the player signed, and
 * this is here so a round can be written with the figure the spec suggests
 * rather than one somebody remembered.
 */
const OBJECTION_WINDOW_REFERENCE_MS = 600000n;

/**
 * THE OBJECTION WINDOW, FIXED (§13A, WINDOW-10-SPEC, RULED 2026-10-01 09:40): exactly 600 seconds of wall time from
 * the round's end as its contract fixes it. Not a contract choice, not blocks, not a range: a Round Contract whose
 * objection_window_W is anything else is invalid. It replaces the six-hour cap (MAX_OBJECTION_WINDOW_MS, withdrawn).
 */
const OBJECTION_WINDOW_MS = 600_000n;
/**
 * §13A'S ONE EXCEPTION, HEAD-TO-HEAD ROUNDS (RULED 2026-11-10, kanban #1398): a head-to-head round's result is a pure function of two
 * signed commitments and two signed reveals, so its window is 60 s (`objection_window_h2h`), 5 s on a regtest; replayed games keep 600 s.
 * A contract may name one of these; which one its round may name is its game's kind, checked where the game is known (objectionWindowFits).
 */
const OBJECTION_WINDOW_H2H_MS = 60_000n;
const OBJECTION_WINDOW_H2H_REGTEST_MS = 5_000n;
/** A window some round may name: 600 s, or a head-to-head round's 60 s (5 s on a regtest). */
const objectionWindowAllowed = (w) => w === OBJECTION_WINDOW_MS || w === OBJECTION_WINDOW_H2H_MS || w === OBJECTION_WINDOW_H2H_REGTEST_MS;
/**
 * The window a round of this kind may name: a replayed game exactly 600 s; a head-to-head game its short window (60 s, a regtest's 5 s) - or
 * 600 s, as every head-to-head round published before the ruling names. `regtest`: the contract names the regtest network.
 */
function objectionWindowFits(w, { headToHead = false, regtest = false } = {}) {
  if (w === OBJECTION_WINDOW_MS) return { ok: true };
  if (!headToHead) return { ok: false, why: `that round's objection window is ${w} ms; a replayed game's is exactly ${OBJECTION_WINDOW_MS} ms (§13A)` };
  const short = regtest ? OBJECTION_WINDOW_H2H_REGTEST_MS : OBJECTION_WINDOW_H2H_MS;
  return w === short ? { ok: true } : { ok: false, why: `that round's objection window is ${w} ms; a head-to-head game's is ${short} ms or ${OBJECTION_WINDOW_MS} ms (§13A, kanban #1398)` };
}
/** The clock tolerance (§13A, RULED with WINDOW-10-SPEC): a seat signs FINAL at window close + 5 s, and counts a signed time only within 5 s of its own clock. */
const FINAL_TOLERANCE_MS = 5_000n;

/**
 * WHICH CUSTODY CONSTRUCTION A ROUND USES. Section 23.6 says "The Round Contract names which construction it
 * uses", and it has one (the other it once named, a threshold-signed Lightning node, is withdrawn - RULED
 * 2026-09-22 22:59, below):
 *
 *   FEDERATION     V1. A Fedimint-class federation with the STAKE LOCK inside
 *                  it - LNv2's OutgoingContract, claimed by preimage and the
 *                  claim key, forfeited by the claim key to the refund key,
 *                  refunded after expiry, all enforced by the guardians'
 *                  consensus. Lightning only at the edges: deposits and
 *                  withdrawals through any of at least two gateways run by
 *                  different operators. No gateway holds a round's money.
 *
 * A round has to SAY which one it ran under: the residual differs by layer
 * (22: the settlement committee over a round's locks, and the guardians over
 * the federation - a halted federation freezes refunds), and a round settled
 * under one cannot be replayed as if it were the other.
 *
 * Naming a construction is not implementing one. The FEDERATION stake lock is
 * rehearsed on stock fedimintd 0.12.0 in arena-node/tools, but this field and
 * its byte do not bring custody into the node or the client.
 */

/**
 * THE CUSTODY FIELD HAS ONE VALUE (RULED 2026-09-22 22:59, §23.6):
 * "[the threshold-signed Lightning custody] does not exist, past rounds included, no decode-only value ... the custody field has
 * ONE value, FEDERATION, and no other value is defined, reserved, or kept for decoding. A round that
 * names anything else is invalid, PAST ROUNDS INCLUDED: a record from before this ruling that carries
 * the old value is not a round of this network and is neither decoded, replayed, settled, listed nor
 * counted; a node that holds such a record treats it as it treats bytes that do not parse."
 *
 * SO FEDERATION KEEPS BYTE 1, AND BYTE 0 IS NOT A VALUE. This is the whole of the wire design and it
 * follows from the ruling rather than from convenience: if FEDERATION were renumbered to 0 - the tidy
 * reading of "one value" - then every record written under the old byte 0 would DECODE, silently, as
 * FEDERATION. That is the one outcome the ruling forbids by name. Leaving 1 where it is makes the old
 * byte undefined, so those records do not parse, which is exactly what they are owed.
 *
 * `CUSTODY` is therefore sparse: index 0 is a hole, not a label. Nothing may fill it.
 */
const CUSTODY = Object.freeze([undefined, 'FEDERATION']);
const CUSTODY_VALUES = Object.freeze(['FEDERATION']);
const custodyByte = (which) => {
  const at = CUSTODY.indexOf(which);
  if (at < 0 || which === undefined)
    throw new Error(`${which} is not a custody this network has: the one value is ${CUSTODY_VALUES.join(', ')}`);
  return at;
};
/** The name a custody byte carries, or null when the byte is not a value of this network. */
const custodyName = (byte) => (byte === 1 ? 'FEDERATION' : null);

/**
 * HOW LONG A STAKE LOCK RUNS, in the federation's blocks: 144, one day (§23.1,
 * ruled 2026-09-11). It covers round + objection window + the settlement
 * transaction only - a forfeit stays redeemable after expiry, and after it the
 * player's key alone refunds, so delay is never loss.
 */
const STAKE_EXPIRY_BLOCKS = 144;

/**
 * HOW FAR BELOW THE VERIFYING HEIGHT A LOCK'S OWN HEIGHT MAY BE, in the federation's blocks: 12
 * (§23.1 step 5, `stake_lock_freshness_blocks`, RULED 2026-09-24). A lock verified within 12
 * blocks of its creation still has at least 132 blocks - 22 hours on mainnet - to cover the round, the
 * objection window and the settlement transaction.
 */
const STAKE_LOCK_FRESHNESS_BLOCKS = 12;

/**
 * THE SCORE'S UNIT: an integer count of 1e-5 points (2026-09-25: "Their product is the score, so the core's score
 * is that product"). The core's score is 1000 · E · T · C with each factor on a 1e-5 grid (core/src/rules/score.js,
 * SCORE_SCALE there is this number and core/test/score-scale.test.js pins the two together); a PlayerResult's u32 score
 * carries it as-is. A round contract's min_score is compared with it directly - multiplayer_p2p.md §18A.5, "score >=
 * min_score" - so min_score is in the same unit: the spec's reference value of 1 point is 100000.
 */
const SCORE_SCALE = 100000;

/**
 * 2026.0.34 - A RUN WHOSE MARKS NAME GENESIS IS DECIDED (RULED 2026-11-26, kanban #3762 option (a)). Since #3567 a close replays a run only
 * through the inputs its last carried mark commits to; a mark naming GENESIS commits to none, so no seat signed and the round never settled
 * (an old cached client, or a modified one on purpose). From 34 such a run is what its marks commit to - a run that never started: FORFEIT,
 * score 0 (§15), signed over the canonical transcript like every other close. It changes what seats sign, so rounds below 34 keep today's
 * close byte for byte. (34 is in SUPPORTED_PROTOCOL_VERSIONS on 2.0 since kanban #3897.)
 */
const GENESIS_RUN_VERSION = 34;
/** Whether a round of protocol version `v` decides a run with no committed inputs FORFEIT 0 at the close (kanban #3762). */
const decidesGenesisRun = (v) => Number.isInteger(v) && v >= GENESIS_RUN_VERSION;

return { ABANDONED_SLASH_HEIGHT, ABSENCE_CAP_BPS, ABSENCE_PROOF_SEATINGS, ABSENCE_PROOF_SPACING_MS, AUDITOR_VERSION, BOND_MARKER, BOND_MARKER_MAINNET, BOND_MARKER_REGTEST, BOND_MARKER_TESTNET, BOND_MEDIAN_ALL_VERSION, BOND_SUM_VERSION, CENSUS_KEY_VERSION, CERTIFIED_SAMPLE_VERSION, CHAIN_CENSUS_SUM_HEIGHT, CLIENT_CENSUS_FLOOR_BPS, COHORT_VERSION, COPIED_RUN_VERSION, CUSTODY, CUSTODY_GATEWAY_VERSION, CUSTODY_VALUES, DISJOINT_RULES_VERSION, DRAW_FREE_VERSION, EMERGENCY_VERSION, FINAL_TOLERANCE_MS, FOUNDING_PRESSURE_VERSION, FRONTEND_FEE_VERSION, GAME_MARKET_VERSION, GATEWAY_SEAT_VERSION, GENESIS_CONFIG_HASH, GENESIS_RUN_VERSION, GIFTS_IN_FEE_LOCK_VERSION, HEARTBEAT_DRAWN, HEARTBEAT_SLOTS_PER_ROUND, HEARTBEAT_SPACING_MS, HEARTBEAT_THRESHOLD, HELD_FIXES_VERSION, HOSTING_VERSION, ITEMS_VERSION, KIND_BY_CERTIFICATE_VERSION, LATE_NO_PUBLISHER_VERSION, LEADERBOARD_VERSION, LIQUIDITY_VERSION, LOCK_SET_VERSION, MIN_ENTRY_WINDOW_MS, MIN_PLAYERS_PER_ROUND, MIN_PUBLICATION_LEAD_MS, MULTI_FEDERATION_VERSION, NETWORK_ID, NO_QUORUM_FINAL_GRACE_MS, NO_QUORUM_RERUN_VERSION, OBJECTION_WINDOW_H2H_MS, OBJECTION_WINDOW_H2H_REGTEST_MS, OBJECTION_WINDOW_MS, OBJECTION_WINDOW_REFERENCE_MS, PAID_DAY_VERSION, PEG_IN_MAX_AGE, POCKET_VERSION, POOL_FIRST_VERSION, PRESENCE_VERSION, PRESSURE_WEIGHT_VERSION, PRICE_MEDIAN_VERSION, PROTOCOL_VERSION, RERUN_SETTLES_VERSION, RESERVES_VERSION, REVEAL_SET_VERSION, ROLES, ROUND_CLOCK_VERSION, ROUND_PERIOD_MS, SCALAR_TEMPLATE_VERSION, SCALAR_VERSION, SCORE_SCALE, SEATED_GUARDIAN_VERSION, SEATING_RULES_EPOCH, SETTLEMENT_ACK_VERSION, SETTLEMENT_ASK_HEIGHT, SIGNED_INPUT_BATCH_WIRE_BYTE, SLASH_REMAINDERS, SOURCE_HOSTS_VERSION, STAKE_EXPIRY_BLOCKS, STAKE_LOCK_FRESHNESS_BLOCKS, STAKE_NOT_SEEN, STALL_CAP_BPS, STALL_NOTE_QUORUM, STALL_PROOF_ROUNDS, STALL_SETTLEMENT_HEIGHT, STALL_SETTLEMENT_WAIT_MS, STALL_VERSION, STALL_WINDOW_MS, START_DEADLINE_TICKS, SUPPORTED_PROTOCOL_VERSIONS, TAG, TAG_SWITCH_VERSION, TIE_SALT_VERSION, TIE_SPLIT_VERSION, TOP_SPLIT_VERSION, TWO_ZERO_CAPITAL_BPS, TWO_ZERO_VERSION, TYPE_ABANDONED_PROOF, TYPE_ABSENCE_ATTESTATION, TYPE_ADVERT, TYPE_AUDIT, TYPE_AUDIT_SLASH_PROOF, TYPE_AUTHORITY_ROTATION, TYPE_BOUND_PROOF, TYPE_CENSUS_COMPLAINT, TYPE_CENSUS_DEAL, TYPE_CENSUS_LEAF, TYPE_CERTIFIED_PRICE_SAMPLE, TYPE_CERTIFIED_PRICE_TAPE, TYPE_CHECKPOINT, TYPE_CHECKPOINT_RECEIPT, TYPE_CLAIM_KEY_ATTESTATION, TYPE_CLIENT_SLASH_PROOF, TYPE_CONFIG_PROPOSAL, TYPE_CONTRIBUTION_AGREEMENT, TYPE_CONTRIBUTION_LEAVE, TYPE_CONTRIBUTION_TERMINATION, TYPE_DEPARTURE_NOTICE, TYPE_DKG_AGREEMENT, TYPE_DKG_CONTRIBUTION, TYPE_DONATION_APPROVAL, TYPE_DONATION_PROPOSAL, TYPE_DONATION_SET, TYPE_DONATION_SET_KEYS, TYPE_DONATION_SET_KEYS_VESTING, TYPE_EMERGENCY_DEPARTURE, TYPE_ENTRY_CONTRACT, TYPE_FEDERATION_RECORD, TYPE_FEE_APPROVAL, TYPE_FEE_PROPOSAL, TYPE_FEE_TABLE, TYPE_FINAL_SIGNATURE, TYPE_FRAUD_PROOF, TYPE_FUNDING_COMMENT, TYPE_FUNDING_PROPOSAL, TYPE_FUNDING_SIGNAL, TYPE_GAME_MANIFEST, TYPE_GHOST, TYPE_GUARDIAN_HALT_OBSERVATION, TYPE_HALT_ABANDONED_PROOF, TYPE_HALT_OBSERVATION, TYPE_HEARTBEAT, TYPE_HEARTBEAT_HEARD, TYPE_HOSTING_ATTEST, TYPE_INPUT_BATCH, TYPE_LEADERBOARD_PAYOUT, TYPE_LOCK_SET, TYPE_LOCK_SET_CERTIFICATE, TYPE_NAMED_CLAIM_EVIDENCE, TYPE_OBJECTION, TYPE_OUTCOME_ATTESTATION, TYPE_PAYOUT_TABLE, TYPE_PLAYER_NAME, TYPE_PRESENT, TYPE_PRICE_SAMPLE, TYPE_PRICE_TAPE, TYPE_RELEASE_EVIDENCE, TYPE_RERUN_RESULT, TYPE_RESULT, TYPE_RESULT_FRONT, TYPE_REVEAL_SET, TYPE_REVEAL_SET_CERTIFICATE, TYPE_ROUND_CONTRACT, TYPE_ROUND_RESULT, TYPE_SEATING, TYPE_SEATING_SEEN, TYPE_SERVED_FILE_PROOF, TYPE_SETTLEMENT_ACK, TYPE_SETTLEMENT_ASK, TYPE_SETTLEMENT_COMMIT, TYPE_SETTLEMENT_TABLE, TYPE_SIGNED_DONATION_SET, TYPE_SIGNED_INPUT_BATCH, TYPE_SLASH_PROOF, TYPE_SPENT_SET, TYPE_STALL_NOTE, TYPE_THEFT_PROOF, TYPE_TRANSCRIPT, TYPE_TRANSCRIPT_POSTING, TYPE_VALUE_ATTESTATION, TYPE_VSS_HANDOUT, VSS_NONCE_BYTES, VSS_SEALED_BYTES, abandonedSlashPoint, acksSettlement, advertisedVersions, assertUniqueTags, bondMarker, certifiesPrices, chainCensusSumPoint, custodyByte, custodyName, decidesGenesisRun, genesisConfigHash, kindByCertificate, latePaysNoPublisher, mediansAllBonds, mediansPrices, namesNoDraw, networkAnchor, networkOf, noQuorumGoesToRerun, objectionWindowAllowed, objectionWindowFits, pegInMaxAgeOf, poolsFirst, roleByte, runsDisjointRules, runsHeldFixes, runsPaidDay, runsPocketRule, runsTwoZeroRule, saltsTies, seatingRulesEpochOf, settlementAskPoint, settlesOnRerun, slashRemainderByte, slashRemainderOf, speaksVersion, splitsTies, stallSettlementPoint, takesAnyFederation, timesByRoundClock };
})();
__m["packages/arena-protocol/src/receipt.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A checkpoint receipt: a node saying it held this mark at this time.
//
// WHAT THE SPEC GIVES. Section 10, in full: "A checkpoint is accepted when
// enough nodes receive it within the required window; nodes timestamp receipt
// and return a signed CheckpointReceipt. This proves the player committed to
// that state at approximately that real time." The only field list anywhere
// is `IMPLEMENTATION.md:594` - `RECEIPT { checkpoint_hash, received_at,
// node_sig }`. There is no struct for it in the spec the way there is for
// `EntryReceipt`, and no type or tag was reserved for it.
//
// So three things here are DECIDED rather than quoted, and each follows a
// precedent already in this codebase rather than an invention:
//
//   - `nodePubkey` is carried. `IMPLEMENTATION.md`'s wire line omits it,
//     because over a live socket the client knows which node it is talking
//     to. But a receipt is not only a wire message: section 12 puts
//     `receipts[]` inside the round record, where it has to say WHO signed
//     without the connection to ask. `EntryReceipt` (section 7) carries
//     `node_pubkey` for exactly that reason, and this follows it, including
//     its field order - what is receipted, when, by whom.
//
//   - The signature sits BESIDE the object, as it does for a checkpoint. Put
//     inside, it would be covered by `receiptId`, and the id of a receipt
//     would change the moment it was signed.
//
//   - `TYPE_CHECKPOINT_RECEIPT` and `TAG.checkpointReceipt` are new. The spec
//     reserves neither; an object cannot exist without them.
//
// WHAT IS NOT HERE, and it is the larger half: nothing issues one. A node
// signs a receipt with its own key, and this daemon has no key and no place
// to put one - the node identity comes from the bond advertisement, which is
// M2.1 step 5b. The object can be built, hashed and checked now; issuing it
// waits for the node to have an identity to sign with.
//
// `checkpointId` alone names the mark. It is the tagged hash of an object
// that already carries the round and the entry, so repeating them here would
// only add two fields that could disagree with it - the same reason a
// checkpoint names its player by `entryId`.
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_CHECKPOINT_RECEIPT, TAG } = __m["packages/arena-protocol/src/constants.js"];

function encodeCheckpointReceipt(r) {
  const w = new Writer();
  w.u8(TYPE_CHECKPOINT_RECEIPT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(r.checkpointId);

  // Milliseconds since the epoch, as a u64. The spec's claim is "at
  // approximately that real time" - the node's clock is evidence of what it
  // saw and when, never a source of truth about the round.
  w.u64(r.receivedAtMs);

  w.bytes32(r.nodePubkey);
  return w.finish();
}

function decodeCheckpointReceipt(bytes) {
  const rd = new Reader(bytes);
  const type = rd.u8();
  if (type !== TYPE_CHECKPOINT_RECEIPT)
    throw new Error('not a checkpoint receipt: type ' + type);
  const version = rd.u16();
  if (!speaksVersion(version)) throw new Error('unknown protocol version');
  const r = {
    checkpointId: rd.bytes32(),
    receivedAtMs: rd.u64(),
    nodePubkey: rd.bytes32(),
  };
  if (rd.at !== bytes.length) throw new Error('trailing bytes after the receipt');
  return r;
}

const receiptId = (r) => taggedHash(TAG.checkpointReceipt, encodeCheckpointReceipt(r));

/** 1 type, 2 version, 32 checkpoint, 8 time, 32 node. Nothing variable-length. */
const RECEIPT_BYTES = 1 + 2 + 32 + 8 + 32;

/** The same 64 bytes a checkpoint's signature takes, and for the same reason. */
const RECEIPT_SIGNATURE_BYTES = 64;

/** A signed receipt on the wire: the receipt, then its signature. */
const SIGNED_RECEIPT_BYTES = RECEIPT_BYTES + RECEIPT_SIGNATURE_BYTES;

/**
 * Split a wire record into the part that is hashed and the part that signs it.
 * The curve is not this package's business, only the lengths.
 */
function splitSignedReceipt(bytes) {
  if (bytes.length !== SIGNED_RECEIPT_BYTES)
    throw new Error(
      `a signed receipt is ${SIGNED_RECEIPT_BYTES} bytes, got ${bytes.length}`);
  return {
    body: bytes.subarray(0, RECEIPT_BYTES),
    signature: bytes.subarray(RECEIPT_BYTES),
  };
}

/** The wire record: the encoding followed by the signature over its id. */
function joinSignedReceipt(bytes, signature) {
  if (signature.length !== RECEIPT_SIGNATURE_BYTES)
    throw new Error(
      `a signature is ${RECEIPT_SIGNATURE_BYTES} bytes, got ${signature.length}`);
  const out = new Uint8Array(SIGNED_RECEIPT_BYTES);
  out.set(bytes, 0);
  out.set(signature, RECEIPT_BYTES);
  return out;
}

return { RECEIPT_BYTES, RECEIPT_SIGNATURE_BYTES, SIGNED_RECEIPT_BYTES, decodeCheckpointReceipt, encodeCheckpointReceipt, joinSignedReceipt, receiptId, splitSignedReceipt };
})();
__m["packages/arena-protocol/src/checkpoint.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A checkpoint: where the player says the world was, at a tick both sides
// named beforehand.
//
// WHAT IT BUYS. A transcript already replays: hand the batches to `step` and
// the digest comes out the same, and a flipped bit breaks the chain. What it
// cannot do is say WHERE two runs part company - the answer is "somewhere in
// ninety seconds". A checkpoint is a state hash at roughly one per second, so
// a disagreement is located to a second instead of a round.
//
// AND IT IS THE EQUIVOCATION DETECTOR. Section 13B forfeits a player who
// publishes two different checkpoints for the same tick. That rule needs the
// checkpoint to be an addressable object with a key, which is exactly what
// `(round, entry, tick)` is - so the rule lives in a primary key rather than
// in a check a caller can forget.
//
// THE ENTRY NAMES THE PLAYER. The spec's shape (section 10) carries
// `player_pubkey`; this carries `entryId`, which is the tagged hash OF the
// entry contract, and that contract carries the player's key. One field
// instead of two that could disagree, and it is the key the node already
// stores rounds, ticks and batches under.
//
// THE SIGNATURE SITS BESIDE IT, NOT INSIDE IT. Section 10 lists
// `session_signature` as a field of the checkpoint; carrying it that way
// would put it inside `checkpointId`, and then the id of a mark would change
// the moment it was signed - so `previousHash` would have to name the signed
// id and the chain would shift underneath. Beside it, the id is the same
// whether or not the mark is signed, the chain rule stands, and the record
// stays fixed-size.
//
// What is signed is the tagged id, not the raw encoding: every other object
// in this protocol is committed to through its tagged hash, and keeping that
// means a checkpoint signature can never be replayed as a signature over
// some other object that happens to encode to the same bytes.
//
// The player signs, with the SESSION key - ephemeral, one per run, certified
// by the entry key inside the Entry Contract, so the long-term key is used
// once per entry and never per checkpoint. The verifier is `sessionPubkey`,
// already a field of that contract.
//
// The algorithm and the verifying live in the node. This package stays free
// of crypto dependencies for the same reason `hash.js` takes sha256 from the
// core rather than a library: a thing that pins money should not gain a
// dependency whose version could change its answer.
//
// The state hash comes from the CLIENT. `packages/nextblock`'s `hash(st)` produces
// it, and nothing in the node's `src/` imports the core - the node stores
// bytes it cannot recompute, which is what keeps the daemon a store rather
// than a second simulator.
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_CHECKPOINT, TAG } = __m["packages/arena-protocol/src/constants.js"];

/** What the first checkpoint of a round chains to. */
const NO_PREVIOUS = new Uint8Array(32);

function encodeCheckpoint(c) {
  const w = new Writer();
  w.u8(TYPE_CHECKPOINT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(c.roundId);
  w.bytes32(c.entryId);

  // Absolute, like the batches'. A checkpoint that numbered its tick relative
  // to anything would need that anything to be agreed first, and the whole
  // point is to name a place both sides can find.
  w.u32(c.tick);

  w.bytes32(c.stateHash);

  // The transcript's chain head at this tick: which inputs produced that
  // state. Without it a checkpoint says where the world was but not which
  // inputs claim to have put it there, and the two could be swapped.
  w.bytes32(c.inputChainHash);

  // The checkpoint before it. The first of a round chains to thirty-two zero
  // bytes, the same convention `InputBatch.previousHash` uses.
  w.bytes32(c.previousHash);
  return w.finish();
}

function decodeCheckpoint(bytes) {
  const r = new Reader(bytes);
  const type = r.u8();
  if (type !== TYPE_CHECKPOINT) throw new Error('not a checkpoint: type ' + type);
  const version = r.u16();
  if (!speaksVersion(version)) throw new Error('unknown protocol version');
  const c = {
    roundId: r.bytes32(),
    entryId: r.bytes32(),
    tick: r.u32(),
    stateHash: r.bytes32(),
    inputChainHash: r.bytes32(),
    previousHash: r.bytes32(),
  };
  if (r.at !== bytes.length) throw new Error('trailing bytes after the checkpoint');
  return c;
}

const checkpointId = (c) => taggedHash(TAG.checkpoint, encodeCheckpoint(c));

/**
 * The encoded checkpoint's length: 1 type, 2 version, 4 tick, five 32-byte
 * fields. Nothing here is variable-length, which is what lets a stream of
 * them be cut apart without a framing convention. A test asserts the encoder
 * agrees with this number rather than trusting the arithmetic.
 */
const CHECKPOINT_BYTES = 1 + 2 + 32 + 32 + 4 + 32 + 32 + 32;

/** An ed25519 signature. The length is the wire's business, the curve is not. */
const SIGNATURE_BYTES = 64;

/** A signed mark on the wire: the checkpoint, then its signature. */
const SIGNED_CHECKPOINT_BYTES = CHECKPOINT_BYTES + SIGNATURE_BYTES;

/**
 * Split a wire record into the part that is hashed and the part that signs it.
 *
 * The signature is deliberately NOT decoded here - this package does not know
 * what curve it is - only separated, so the node can hand the two halves to a
 * verifier and this one can go on knowing nothing about keys.
 */
function splitSigned(bytes) {
  if (bytes.length !== SIGNED_CHECKPOINT_BYTES)
    throw new Error(
      `a signed checkpoint is ${SIGNED_CHECKPOINT_BYTES} bytes, got ${bytes.length}`);
  return {
    body: bytes.subarray(0, CHECKPOINT_BYTES),
    signature: bytes.subarray(CHECKPOINT_BYTES),
  };
}

/** The wire record: the encoding followed by the 64 bytes that sign its id. */
function joinSigned(bytes, signature) {
  if (signature.length !== SIGNATURE_BYTES)
    throw new Error(`a signature is ${SIGNATURE_BYTES} bytes, got ${signature.length}`);
  const out = new Uint8Array(SIGNED_CHECKPOINT_BYTES);
  out.set(bytes, 0);
  out.set(signature, CHECKPOINT_BYTES);
  return out;
}

/**
 * IS THIS A PROOF THAT THE PLAYER SIGNED TWO WORLDS AT ONE TICK?
 *
 * Section 13B: "A player who publishes two different checkpoints for the same
 * (round_id, player_pubkey, tick), or two chains that diverge at any tick,
 * forfeits the entry... The two conflicting signed checkpoints are a complete,
 * portable proof; no replay is needed."
 *
 * PORTABLE is the word that matters. This takes the two signed records and the
 * session key the entry named, and answers from those alone - no node is
 * asked, no transcript is replayed, and nothing about a committee is needed.
 * Whoever holds the two records can check them, which is what makes 13B's
 * "nodes MUST publish such a proof" worth anything.
 *
 * TWO SHAPES, both from the two records alone. Two marks at one tick
 * contradict each other; two marks naming one parent are two chains, because
 * a chain has one child per parent. 13B calls both "two chains that diverge",
 * and a proof that needed a third record would not be portable.
 *
 * `verify` is injected, as everywhere else here: this package carries no curve.
 * It may answer a promise, so this does too.
 */
async function provesEquivocation(a, b, sessionPubkey, verify) {
  // THE DECODE IS INSIDE THE SAME TRY: measured before, two records of the right length whose body was not
  // a checkpoint made this reject ("not a checkpoint: type N") - and one of them is a peer's bytes.
  let one; let two; let x; let y;
  try {
    one = splitSigned(a);
    two = splitSigned(b);
    x = decodeCheckpoint(one.body);
    y = decodeCheckpoint(two.body);
  } catch (e) { return { ok: false, why: `that is not a signed checkpoint: ${e.message}` }; }

  const alike = (p, q) => p.length === q.length && p.every((v, i) => v === q[i]);
  if (!alike(x.roundId, y.roundId) || !alike(x.entryId, y.entryId))
    return { ok: false, why: 'those two marks are not from the same entry' };
  // 13B HAS TWO LIMBS: "two different checkpoints for the same (round_id,
  // player_pubkey, tick), OR two chains that diverge at any tick".
  //
  // The first is a contradiction at one tick. The second is a FORK: a chain
  // has one child per parent, so two marks naming the same parent are two
  // chains, whatever ticks they sit at. Both are provable from the two records
  // alone, which is what 13B means by portable; anything needing a third
  // record, or the chain in between, is not.
  const sameTick = x.tick === y.tick;
  const sameParent = alike(x.previousHash, y.previousHash);
  if (!sameTick && !sameParent)
    return {
      ok: false,
      why: `those two marks are at ticks ${x.tick} and ${y.tick} and name `
        + 'different parents, so they can be one chain',
    };

  // THE SAME MARK TWICE IS NOT EQUIVOCATION. A player re-sending what it
  // already sent is the ordinary case, and calling it a forfeit would take a
  // stake for a dropped socket.
  const idX = checkpointId(x);
  const idY = checkpointId(y);
  if (alike(idX, idY))
    return { ok: false, why: 'those are the same mark, sent twice' };

  // AND BOTH HAVE TO BE THE PLAYER'S. Anyone can write two conflicting
  // objects; only the session key the entry named can sign them, and without
  // that check this would forfeit a stake on somebody else's forgery.
  // A VERIFIER THAT THROWS IS A SIGNATURE THAT DID NOT VERIFY: measured before, its throw rejected the whole proof.
  const signedBy = async (signature, id) => { try { return !!await verify(signature, id, sessionPubkey); } catch { return false; } };
  if (!await signedBy(one.signature, idX))
    return { ok: false, why: 'the first mark is not signed by that entry' };
  if (!await signedBy(two.signature, idY))
    return { ok: false, why: 'the second mark is not signed by that entry' };

  return {
    ok: true,
    how: sameTick ? 'two marks at one tick' : 'two chains from one parent',
    tick: x.tick,
    ticks: [x.tick, y.tick],
    ids: [idX, idY],
  };
}

return { CHECKPOINT_BYTES, NO_PREVIOUS, SIGNATURE_BYTES, SIGNED_CHECKPOINT_BYTES, checkpointId, decodeCheckpoint, encodeCheckpoint, joinSigned, provesEquivocation, splitSigned };
})();
__m["packages/arena-client/src/reread.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A READ THAT SURVIVES A DEAD KEPT-ALIVE SOCKET (M3.3-27).
//
// Measured on the regtest rehearsal: after the event loop was held past the
// server's keep-alive (5 s by Node's default) - a replay does that - the next
// read went out on a pooled socket the server had already closed, and failed
// `fetch failed: ECONNRESET` in a few ms. The provider was counted as having
// given no chain, and `Client.at` refused. Asked again, the same read succeeds:
// measured 5 of 5 on the second attempt.
//
// So a READ is asked once more, and only when the failure is the connection's
// own - a reset, a broken pipe, the other side closed - never an HTTP answer
// and never a refused connection (a server that is down is down; asking twice
// is waiting twice). A write is never asked twice: posting a round, an entry or
// a handout again is a second act, whatever the door would make of it. A
// browser's fetch does this retry by itself, which is why the page never met
// the flake; Node's does not.
const CONNECTION_LOST = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

/** Did this fetch fail because the connection it rode was already gone? */
const connectionLost = (e) => !!(e && e.cause && CONNECTION_LOST.has(e.cause.code));

// AND A READ THAT NEVER ENDS ENDS (measured 2026-10-27: two market bots stood still for 7 min, each on one census read of a
// loaded seat that took the connection and never answered): a read with no signal of its own gives up after READ_MS
const READ_MS = 30000;

/** `fetcher(url, opts)`, asked once more if a read lost its connection. */
async function readWithOneRetry(fetcher, url, opts) {
  if (!(opts && opts.signal)) opts = { ...(opts || {}), signal: AbortSignal.timeout(READ_MS) };
  try {
    return await fetcher(url, opts);
  } catch (e) {
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    if (method !== 'GET' || !connectionLost(e) || (opts && opts.signal && opts.signal.aborted)) throw e;
    return fetcher(url, opts);
  }
}

// A SEAT'S ANSWER READ UP TO A BOUND (kanban #2740; moved here from committee.js for kanban #3848 so join.js can use it without a
// circular import): chunk by chunk, the stream cancelled past `max` (a Content-Length over it refused unread); over = that seat refused.
async function bytesUpTo(r, max) {
  const said = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(said) && said > max) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`its answer is ${said} bytes, more than ${max}`); }
  const reader = r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
  if (!reader) { const b = new Uint8Array(await r.arrayBuffer()); if (b.length > max) throw new Error(`its answer is more than ${max} bytes`); return b; }
  const parts = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) throw new Error(`its answer is more than ${max} bytes`);
      parts.push(value);
    }
  } catch (e) { try { await reader.cancel(); } catch { /* gone */ } throw e; }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

/** A seat's JSON answer read up to `max` bytes (bytesUpTo, kanban #4125); a stand-in answer with no body stream nor bytes (tests) is read by its json(). */
async function answerJsonUpTo(r, max) {
  const streams = r.body && typeof r.body.getReader === 'function';
  if (!streams && typeof r.arrayBuffer !== 'function' && typeof r.json === 'function') return r.json();
  return JSON.parse(new TextDecoder().decode(await bytesUpTo(r, max)));
}

// A SEAT'S WORD READ UP TO A BOUND (kanban #3946, gap in #3834 / #3833): a refusal reason or an acceptance line is a line - the page
// read it with r.text() whole, so one seat's gzip answer inflating to ~100 MB was held by the tab on every paid join and collect pass
// (seatPost's 4096-character cut came only after the whole body was read). Now the text is read chunk by chunk up to `max` bytes and
// the stream cancelled past it; what came before the cut is that seat's word, as the cut said before.
const SEAT_TEXT_MAX = 4096;
async function reasonUpTo(r, max = SEAT_TEXT_MAX) {
  const reader = r && r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
  if (!reader) return r && typeof r.text === 'function' ? String(await r.text()).slice(0, max) : '';   // a stand-in fetch with no body stream (tests)
  const parts = []; let n = 0;
  try {
    while (n < max) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value.byteLength > max - n ? value.subarray(0, max - n) : value);
      n += parts[parts.length - 1].byteLength;
    }
  } finally { try { await reader.cancel(); } catch { /* gone */ } }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

// A SEAT'S LINE READ UP TO A BOUND, OR NOT AT ALL (kanban #4017, follow-up of #3945 / #3946): a normal answer that is one line of text
// (a series template, a signed advertisement) was read with r.text() whole. Unlike a refusal's reason, a line cut short is not that
// seat's word: over `max` bytes the read is cancelled and this throws, so that seat counts as not answering (bytesUpTo, then decoded).
async function lineUpTo(r, max) {
  if (!(r && r.body && typeof r.body.getReader === 'function') && r && typeof r.arrayBuffer !== 'function' && typeof r.text === 'function') {
    const t = String(await r.text());   // a stand-in fetch with only text() (tests)
    if (new TextEncoder().encode(t).byteLength > max) throw new Error(`its answer is more than ${max} bytes`);
    return t;
  }
  return new TextDecoder().decode(await bytesUpTo(r, max));
}

return { READ_MS, SEAT_TEXT_MAX, answerJsonUpTo, bytesUpTo, connectionLost, lineUpTo, readWithOneRetry, reasonUpTo };
})();
__m["packages/arena-protocol/src/network-manifests.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GENERATED by tools/network-manifest.mjs - do not edit. The signed network manifests this build ships (network-manifest.js, kanban #5125):
// each network's body and its release-key signatures, hex. A seat verifies them when it starts; only a verified one is read.
const SIGNED_NETWORK_MANIFESTS = Object.freeze({
  regtest: '019855e6790b51f0a6ec3ee1a4d83f4de9ad4be7bffb169f0525ad00a59ced5b380000000a0101ebfd601144042ab8dbc0e52ce3302202ddae834639bc24d671365fb028c4c94b5f7bc35f9b24d7a901020fe305d0c5183dd8e55482a040b7481cefdd446ff907',
  testnet4: '011060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a150000003c0101ebf6a52778adf6efd8568c522a098437c5c95a608d81ade74ac098aeabf4fa23cb31e7fc1e34e9b94ae3ac6d477b55eaa8cead39f55506f2983e2174ac8b1f00',
});

return { SIGNED_NETWORK_MANIFESTS };
})();
__m["packages/arena-protocol/src/network-manifest.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SIGNED NETWORK MANIFEST (kanban #5125, spec ruling on #5202 point 1, 2026-12-16): the facts of a network that a rule reads and that are
// neither a constant in code nor a setting - signed by the release key set, as a game manifest of the release developer set is. Its first
// (and so far only) fact is the network's FASTEST BLOCK INTERVAL: mainnet 5 min, testnet4 1 min (its 20-minute rule bursts), regtest 10 s.
// A paid day round's lock expiry is read from it (lock-expiry.js dayExpiryBlocks):
//     expiry height = the posting's census height + 2 x (1,440 min / the fastest block interval) + 144
//
// THE BYTES (all big-endian):
//     body      u8 format (1) | network_id (32) | fastest_block_interval_s u32
//     id        tagged_hash("ARENA/v1/NetworkManifest", body)          - what every key signs
//     signed    body | u8 n | n x (u8 key index, 64-byte Ed25519 signature over the id), indices ascending and distinct
// A manifest stands with the release key set's threshold of distinct keys (2 of 3) on mainnet; on testnet4 and regtest with one key of the set
// (the owner's ruling for test builds, kanban #5124: release key 2 alone signs testnet). The key indices are the set's keys in ascending order,
// as manifest.js orders a developer key set.
//
// NO CURVE HERE, as everywhere in this package: `verify(signature, digest, key)` is handed in (arena-node ed25519.js). The signed manifests the
// build ships are in network-manifests.js; a seat verifies them when it starts (registerNetworkManifests) and only a verified one is read. A
// network without a standing manifest has no fastest block interval, and a rule that needs it refuses by name.
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { toHex, fromHex, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];
const { SIGNED_NETWORK_MANIFESTS } = __m["packages/arena-protocol/src/network-manifests.js"];

const TAG_NETWORK_MANIFEST = 'ARENA/v1/NetworkManifest';
const NETWORK_MANIFEST_FORMAT = 1;
const SIG_BYTES = 64;

/** The body's bytes: { networkId (32 bytes), fastestBlockIntervalS (whole seconds, 1 .. 86,400) }. */
function encodeNetworkManifestBody(m) {
  if (!m || !isBytes32(m.networkId)) throw new Error('a network manifest names its 32-byte network id');
  const s = m.fastestBlockIntervalS;
  if (!Number.isInteger(s) || s < 1 || s > 86400) throw new Error('a network manifest names its fastest block interval: 1 to 86,400 whole seconds');
  const w = new Writer();
  w.u8(NETWORK_MANIFEST_FORMAT);
  w.bytes32(m.networkId);
  w.u32(s);
  return w.finish();
}

/** What the keys sign: the tagged hash of the body. */
const networkManifestId = (m) => taggedHash(TAG_NETWORK_MANIFEST, encodeNetworkManifestBody(m));

/** The manifest on the wire: its body, then its signatures. */
function encodeSignedNetworkManifest(m) {
  const body = encodeNetworkManifestBody(m);
  const sigs = Array.isArray(m.signatures) ? m.signatures : [];
  if (!sigs.length || sigs.length > 16) throw new Error('a signed network manifest carries 1 to 16 signatures');
  let last = -1;
  for (const s of sigs) {
    if (!s || !Number.isInteger(s.index) || s.index <= last || s.index > 15) throw new Error('its signatures name key indices 0 to 15, ascending and distinct');
    if (!(s.signature instanceof Uint8Array) || s.signature.length !== SIG_BYTES) throw new Error(`each signature is ${SIG_BYTES} bytes`);
    last = s.index;
  }
  const out = new Uint8Array(body.length + 1 + sigs.length * (1 + SIG_BYTES));
  out.set(body, 0);
  let at = body.length;
  out[at++] = sigs.length;
  for (const s of sigs) { out[at++] = s.index; out.set(s.signature, at); at += SIG_BYTES; }
  return out;
}

/** -> { networkId, fastestBlockIntervalS, signatures: [{ index, signature }] }; throws on anything else (trailing bytes too). */
function decodeSignedNetworkManifest(bytes) {
  const r = new Reader(bytes instanceof Uint8Array ? bytes : fromHex(String(bytes)));
  const format = r.u8();
  if (format !== NETWORK_MANIFEST_FORMAT) throw new Error(`network manifest format ${format} is not ${NETWORK_MANIFEST_FORMAT}`);
  const networkId = r.bytes32();
  const fastestBlockIntervalS = r.u32();
  const n = r.u8();
  const signatures = [];
  for (let i = 0; i < n; i++) signatures.push({ index: r.u8(), signature: r.bytes(SIG_BYTES) });
  r.end();
  const m = { networkId, fastestBlockIntervalS, signatures };
  encodeSignedNetworkManifest(m);   // the same checks as writing it (range, order, count)
  return m;
}

/**
 * DOES IT STAND? `keySet` { threshold, keys: [32-byte keys, ascending] } - the release key set; `network` 'mainnet' | 'testnet4' | 'regtest' |
 * 'devnet' (the name of the network it names, constants.js networkOf); `verify(sig, digest, key)` Ed25519. -> { ok, by } | { ok: false, why }.
 * Mainnet needs the set's threshold of distinct keys; a test network one key of the set (kanban #5124).
 */
function networkManifestStands(m, { keySet, network, verify }) {
  if (!m || !Array.isArray(m.signatures) || !m.signatures.length) return { ok: false, why: 'that network manifest carries no signature' };
  if (!keySet || !Array.isArray(keySet.keys) || !Number.isInteger(keySet.threshold)) return { ok: false, why: 'no release key set to check it against' };
  if (typeof verify !== 'function') return { ok: false, why: 'no verifier to check its signatures' };
  let id; try { id = networkManifestId(m); } catch (e) { return { ok: false, why: `that network manifest does not encode: ${e.message}` }; }
  const by = new Set();
  for (const s of m.signatures) {
    const key = keySet.keys[s.index];
    if (!key) return { ok: false, why: `a signature names key ${s.index}, which is not one of the release key set's` };
    let ok = false; try { ok = verify(s.signature, id, key) === true; } catch { ok = false; }
    if (!ok) return { ok: false, why: `its signature by key ${toHex(key).slice(0, 16)} does not verify` };
    by.add(toHex(key));
  }
  const need = network === 'mainnet' ? keySet.threshold : 1;
  if (by.size < need) return { ok: false, why: `${by.size} release key(s) signed that ${network} network manifest, ${need} needed` };
  return { ok: true, by: [...by] };
}

/**
 * THE RELEASE KEY SET (the installer's pinned set, release-verify.js PINNED_KEYSET; a test holds the two equal): 2 of 3, its Ed25519 public keys
 * in ascending order - a signature's key index is its place here.
 */
const RELEASE_KEY_SET = Object.freeze({ threshold: 2, keys: Object.freeze([
  '5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95',
  '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e',
  'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892',
].map(fromHex)) });

// THE MANIFESTS THIS PROCESS HOLDS, VERIFIED: network id hex -> { fastestBlockIntervalS }. Filled by registerNetworkManifest only.
const held = new Map();

/** Verify a signed network manifest and hold it (a seat at start, a test). -> { ok, networkId } | { ok: false, why }. Never holds one that does not stand. */
function registerNetworkManifest(bytes, { keySet, network, verify }) {
  let m; try { m = decodeSignedNetworkManifest(bytes); } catch (e) { return { ok: false, why: `that network manifest does not decode: ${e.message}` }; }
  const s = networkManifestStands(m, { keySet, network, verify });
  if (!s.ok) return s;
  held.set(toHex(m.networkId), Object.freeze({ fastestBlockIntervalS: m.fastestBlockIntervalS, by: s.by }));
  return { ok: true, networkId: toHex(m.networkId), fastestBlockIntervalS: m.fastestBlockIntervalS };
}

/** The fastest block interval of `networkId` in ms (BigInt) from a held, verified network manifest - or null when none is held. */
function manifestFastestBlockMs(networkId) {
  let k; try { k = typeof networkId === 'string' ? networkId.toLowerCase() : toHex(networkId); } catch { return null; }
  const h = held.get(k);
  return h ? BigInt(h.fastestBlockIntervalS) * 1000n : null;
}

/**
 * A SEAT AT START: verify every network manifest this build ships (network-manifests.js) and hold those that stand. `keySet` the release key
 * set (manifest order: keys ascending), `verify` Ed25519, `networkOf(networkIdBytes)` -> network name. -> [{ network, ok, why? }].
 */
function registerShippedNetworkManifests({ keySet = RELEASE_KEY_SET, verify, networkOf }) {
  const out = [];
  for (const [network, hex] of Object.entries(SIGNED_NETWORK_MANIFESTS)) {
    let named = null; try { named = networkOf(decodeSignedNetworkManifest(fromHex(hex)).networkId); } catch { named = null; }
    if (named !== network) { out.push({ network, ok: false, why: `the manifest shipped as ${network} names network ${named}` }); continue; }
    const r = registerNetworkManifest(fromHex(hex), { keySet, network, verify });
    out.push({ network, ...r });
  }
  return out;
}

/**
 * THE LOGIN PAGE'S CLIENT: the shipped manifests held as the build carries them. The page has no curve; its whole bundle is the signed,
 * checked artifact (the login page verifies its hash), and every seat checks the same numbers again at its door with the signatures verified.
 */
function holdShippedNetworkManifestsAsBuilt() {
  for (const hex of Object.values(SIGNED_NETWORK_MANIFESTS)) {
    try { const m = decodeSignedNetworkManifest(fromHex(hex)); held.set(toHex(m.networkId), Object.freeze({ fastestBlockIntervalS: m.fastestBlockIntervalS, by: ['build'] })); } catch { /* not held */ }
  }
}

/** Forget every held manifest (tests only). */
function forgetNetworkManifests() { held.clear(); }

return { NETWORK_MANIFEST_FORMAT, RELEASE_KEY_SET, TAG_NETWORK_MANIFEST, decodeSignedNetworkManifest, encodeNetworkManifestBody, encodeSignedNetworkManifest, forgetNetworkManifests, holdShippedNetworkManifestsAsBuilt, manifestFastestBlockMs, networkManifestId, networkManifestStands, registerNetworkManifest, registerShippedNetworkManifests };
})();
__m["packages/arena-protocol/src/lock-expiry.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET ROUND'S LOCKS OUTLIVE ITS WHOLE LIFE (2026-10-09: "drop the fixed 144 blocks. Size expiry from
// the round end plus the void deadline plus the objection window plus a margin. Seats check that size; the page computes it").
//
// A lock expires back to its player at a block height, and nobody can claim it after: a lock that expires before its round
// is settled hands a loser its stake back. The fixed 144 blocks (§23.1) were a day on testnet4 and 24 minutes on the demo's
// 10 s regtest chain - shorter than one Up/Down window, its void deadline and its objection window together. So a market
// round names its own `stake_expiry_blocks`: enough blocks, at the FASTEST its chain can make them, to cover everything from
// its committee time (the earliest an entry can lock) to the latest it can be settled - window end, resolution delay, void
// deadline, objection window - and a margin. The page locks for exactly the round's number (page-lock.js, as before); every
// seat checks the round's number at its door and every lock against it. A game round keeps the ruled 144.
const { STAKE_EXPIRY_BLOCKS, runsPaidDay } = __m["packages/arena-protocol/src/constants.js"];
const { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } = __m["packages/arena-protocol/src/genesis-ids.js"];
const { OBJECTION_WINDOW_MS } = __m["packages/arena-protocol/src/constants.js"];
const { toHex } = __m["packages/arena-protocol/src/bytes.js"];
const { manifestFastestBlockMs } = __m["packages/arena-protocol/src/network-manifest.js"];

const lxHex = (b) => (b ? toHex(b) : '');

/**
 * THE FASTEST A CHAIN MAKES BLOCKS, per network: the demo's regtest chain is mined every 10 s; testnet4's are 10 min on
 * average but come in bursts at minimum difficulty (its 20-minute rule) - taken as one a minute, so a span sized by it
 * outlasts the time it was sized for. A network not named here has no market rounds.
 */
const FASTEST_BLOCK_MS = Object.freeze({ [lxHex(NETWORK_ID_REGTEST)]: 10000n, [lxHex(NETWORK_ID_TESTNET4)]: 60000n });
const LOCK_EXPIRY_MARGIN_MS = 30n * 60n * 1000n;
/** A grid series is posted for a day of rounds at most: the last round's entry close is within this of the committee time. */
const SERIES_DAY_MS = 24n * 3600n * 1000n;

const fastestBlockMsOf = (networkId) => FASTEST_BLOCK_MS[lxHex(networkId)] ?? null;

/** A day's 86,400 s (day-round.js DAY_ROUND_MS; not imported, so the contract check stays free of the day round's file). */
const DAY_MS = 86400000n;
/**
 * A PAID DAY ROUND'S LOCK SPAN FROM ITS CENSUS HEIGHT (kanban #5125; ruling on #5202 point 1): 2 x (a day / the network's FASTEST BLOCK
 * INTERVAL) + 144 - mainnet (5 min) 720, testnet4 (1 min) 3,024, regtest (10 s) 17,424 blocks. The interval is the SIGNED NETWORK MANIFEST's
 * (network-manifest.js), never a constant here nor a setting: a network without a held, verified manifest has none, and the answer is null
 * (no paid day round can be made or taken there).
 */
function dayExpiryBlocks(networkId) {
  const blockMs = manifestFastestBlockMs(networkId);
  if (blockMs === null || blockMs <= 0n) return null;
  return Number(2n * ((DAY_MS + blockMs - 1n) / blockMs)) + STAKE_EXPIRY_BLOCKS;
}
/**
 * THE ABSOLUTE EXPIRY HEIGHT OF A PAID DAY ROUND'S LOCKS (ruling on #5202 point 1): the posting's census height + its stake_expiry_blocks, both
 * in the signed round contract - one number for the round, the same at the page and every seat. Every lock of the round carries exactly it.
 */
function dayLockExpiryHeight(contract) {
  if (!contract || !Number.isInteger(contract.censusHeight) || !Number.isInteger(contract.stakeExpiryBlocks)) return null;
  return contract.censusHeight + contract.stakeExpiryBlocks;
}
/**
 * THE FEWEST BLOCKS A PAID DAY ROUND'S LOCK MUST STILL HAVE WHEN IT IS TAKEN (the settlement's margin, ruling 14997 rule 6): the ruled 144. A lock
 * taken closer to the round's expiry height is refused by name; the committee refunds an entry whose lock nears it before the settlement.
 */
const DAY_LOCK_MIN_LEFT = STAKE_EXPIRY_BLOCKS;
/** Does the manifest's day template stake (a paid day round's game, kanban #5125)? Read off the duty template alone (manifest-info.js DUTY_KIND.DAY = 4). */
const paidDayShape = (manifest) => !!manifest && Array.isArray(manifest.duty)
  && manifest.duty.some((s) => s && Number(s.kind) === 4 && Array.isArray(s.stakesSat) && s.stakesSat.length === 1 && BigInt(s.stakesSat[0]) > 0n);

/** The latest a market round can be settled: its entry close, its resolution delay, its void deadline, its objection window. */
function marketSettledByMs(contract, terms) {
  const objection = typeof contract.objectionWindowMs === 'bigint' ? contract.objectionWindowMs : OBJECTION_WINDOW_MS;
  return contract.entryCloseMs + terms.resolveAfterCloseMs + terms.deadlineAfterResolveMs + objection;
}

/** The blocks a market round's locks must last: from its committee time to its settled-by time and the margin. */
function marketExpiryBlocks(contract, terms) {
  const blockMs = fastestBlockMsOf(contract.networkId);
  if (!blockMs) return { ok: false, why: 'that round\'s network names no fastest block time: it holds no market round' };
  const spanMs = marketSettledByMs(contract, terms) - contract.committeeTimeMs + LOCK_EXPIRY_MARGIN_MS;
  if (spanMs <= 0n) return { ok: false, why: 'that round is settled before its committee time' };
  return { ok: true, blocks: Number((spanMs + blockMs - 1n) / blockMs), spanMs, blockMs };
}

/**
 * DOES THE ROUND NAME THE RIGHT LOCK SPAN? A market with terms (an attested manifest naming `marketTerms`): at least
 * `marketExpiryBlocks` and at most twice that or 144 past it (kanban #4668); any other round: the ruled 144. `manifest` is the round's game's, as the seat hosts it or the page
 * pinned it; none - the ruled 144.
 */
function stakeExpiryFits(contract, { manifest = null } = {}) {
  // A PAID DAY ROUND (kanban #5125 rule 6): exactly dayExpiryBlocks - its locks outlive the day and its settlement
  if (paidDayShape(manifest) && runsPaidDay(contract.protocolVersion) && typeof contract.stakeMsat === 'bigint' && contract.stakeMsat > 0n) {
    const want = dayExpiryBlocks(contract.networkId);
    if (want === null) return { ok: false, why: 'no signed network manifest names this network\'s fastest block interval: no paid day round is taken on it (kanban #5125)' };
    if (contract.stakeExpiryBlocks !== want)
      return { ok: false, why: `that paid day round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks expire ${want} blocks after its census height (2 x a day at the network's fastest block interval + 144, kanban #5125)` };
    return { ok: true, blocks: want, expiryHeight: dayLockExpiryHeight(contract) };
  }
  const terms = manifest && manifest.resultType === 2 && manifest.marketTerms ? manifest.marketTerms : null;
  if (!terms) {
    if (contract.stakeExpiryBlocks !== STAKE_EXPIRY_BLOCKS)
      return { ok: false, why: `that round names stake_expiry_blocks ${contract.stakeExpiryBlocks} where §23.1 rules ${STAKE_EXPIRY_BLOCKS}` };
    return { ok: true, blocks: STAKE_EXPIRY_BLOCKS };
  }
  const need = marketExpiryBlocks(contract, terms);
  if (!need.ok) return need;
  if (!Number.isInteger(contract.stakeExpiryBlocks) || contract.stakeExpiryBlocks < need.blocks)
    return { ok: false, why: `that market round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks must last ${need.blocks} blocks `
      + `(committee time to window end + void deadline + objection window + 30 min, at ${need.blockMs} ms a block)` };
  // ...AND AT MOST TWICE THAT, OR 144 PAST IT (kanban #4668): the page locks for exactly the round's number and every lock
  // no seat settles or forfeits comes back only at expiry, so a round naming 0xffffffff blocks froze its players' sats for
  // good. Creators name exactly `marketExpiryBlocks` (duty-day.js); the slack only absorbs a differing objection-window or
  // clock reading. Page and seats both refuse more, before any lock.
  // A ROUND OF A DAY'S GRID SERIES (kanban #4888, the owner's Up/Down entry refused 2026-12-13: round 17 of the day named 1241 blocks, its own
  // life needs 446, at most 892 were taken): every round of a grid names the span of the grid's LAST round (grid-build.js - one template, one
  // number), so an early round names far more than its own life. For a round of a series the bound is a whole day of rounds past its committee
  // time - still a bound (a day and its deadlines), never the 0xffffffff of #4668.
  let most = Math.max(need.blocks * 2, need.blocks + STAKE_EXPIRY_BLOCKS);
  if (contract.seriesId) {
    const day = marketExpiryBlocks({ ...contract, entryCloseMs: contract.committeeTimeMs + SERIES_DAY_MS }, terms);
    if (day.ok) most = Math.max(most, day.blocks);
  }
  if (contract.stakeExpiryBlocks > most)
    return { ok: false, why: `that market round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks need only ${need.blocks} blocks `
      + `(at most ${most} are taken: a longer lock freezes a player's stake past the round's whole life)` };
  return { ok: true, blocks: contract.stakeExpiryBlocks, need: need.blocks };
}

return { DAY_LOCK_MIN_LEFT, FASTEST_BLOCK_MS, LOCK_EXPIRY_MARGIN_MS, SERIES_DAY_MS, dayExpiryBlocks, dayLockExpiryHeight, fastestBlockMsOf, marketExpiryBlocks, marketSettledByMs, stakeExpiryFits };
})();
__m["packages/arena-protocol/src/point.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE ANSWER TO "IS THIS A KEY?" (kanban #1489, #1675). A key that is paid an output of a round's settlement transaction - a
// website's frontendPk, a donation recipient, a claim key, a purchase's payee or reserve key - must be a secp256k1 point: the
// settlement tool parses every payout key as a point, so one 0x02/0x03 || 32 bytes that is no point makes the round's ONE
// settlement transaction unbuildable for every entry in it. A prefix check alone let 0x02 || 0xff*32 through; every such
// check now asks this module.

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const bigOf = (x) => { let v = 0n; for (const b of x) v = (v << 8n) | BigInt(b); return v; };

/** Is `x` (32 bytes) the x coordinate of a secp256k1 point (BIP340 lift_x)? */
function onCurveX(x) {
  if (!(x instanceof Uint8Array) || x.length !== 32) return false;
  const v = bigOf(x);
  if (v >= P) return false;
  const c = (modpow(v, 3n, P) + 7n) % P;
  const y = modpow(c, (P + 1n) / 4n, P);
  return (y * y) % P === c;
}

/** Is `k` a 33-byte compressed secp256k1 point: 0x02 or 0x03, then an x on the curve? */
const isCompressedPoint = (k) => k instanceof Uint8Array && k.length === 33 && (k[0] === 0x02 || k[0] === 0x03) && onCurveX(k.subarray(1));

return { isCompressedPoint, onCurveX };
})();
__m["packages/arena-protocol/src/contracts.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The two artifacts everything else hangs off.
//
// A RoundContract is what every participant must agree on byte for byte before
// a round can start; its digest IS the round_id. An EntryContract is one
// player's commitment to that round.
//
// Field order is protocol. Adding a field means a new version, not an append -
// an old implementation reading a new contract must fail rather than silently
// mis-parse, which is why the version comes second, right after the type.

const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { bytesEqual, compareBytes, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];
const { stakeExpiryFits } = __m["packages/arena-protocol/src/lock-expiry.js"];
const { utf8Encode } = __m["packages/arena-protocol/src/utf8.js"];
const { isCompressedPoint } = __m["packages/arena-protocol/src/point.js"];
// THE RUN LENGTH IS THE CORE'S. `genesis.js` already reads it from the same
// place and writes it into the config hash a contract's network_id commits to;
// restating the number here would be the second clock letter 21 forbade.
const { TAG, PROTOCOL_VERSION, speaksVersion, SUPPORTED_PROTOCOL_VERSIONS, namesNoDraw, takesAnyFederation, TYPE_ROUND_CONTRACT, TYPE_ENTRY_CONTRACT, ROLES, GAME_MARKET_VERSION, SCALAR_TEMPLATE_VERSION, SOURCE_HOSTS_VERSION, runsTwoZeroRule, CUSTODY, custodyByte, custodyName, slashRemainderByte, slashRemainderOf, MIN_ENTRY_WINDOW_MS, STAKE_EXPIRY_BLOCKS, START_DEADLINE_TICKS, OBJECTION_WINDOW_MS, objectionWindowAllowed, SCORE_SCALE, TWO_ZERO_VERSION } = __m["packages/arena-protocol/src/constants.js"];

/**
 * The balance constants live in the contract because 18A.7 says they must:
 * a contract that leaves the rank curve flat or exposure additive is one whose
 * safe route is +EV, and a client has to be able to see that before entering.
 */
function encodeRoundContract(c) {
  // A CUSTODY THIS NETWORK HAS FIRST (§23.6): anything but FEDERATION throws that it is not one - before any
  // question that only a FEDERATION round is asked.
  custodyByte(c.custody);
  // A PAYING FEDERATION ROUND NAMES ITS FEDERATION, or it is not a contract (M3 W7).
  const named = federationIsNamed(c);
  if (!named.ok) throw new Error(named.why);
  const w = new Writer();
  w.u8(TYPE_ROUND_CONTRACT);
  // THE ROUND'S VERSION (2026.0.2): a contract that names one is written at it - a v2 round's rules differ -
  // and one that names none at this build's PROTOCOL_VERSION, as before
  const version = c.protocolVersion === undefined || c.protocolVersion === null ? PROTOCOL_VERSION : c.protocolVersion;
  if (!speaksVersion(version)) throw new Error(`protocol version ${version}, this build speaks ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`);
  w.u16(version);

  // WHICH NETWORK THIS ROUND IS FOR, section 27A.4: "Round Contracts carry it,
  // nodes and clients reject contracts that do not match the one they were
  // built for, and censuses are per-network."
  //
  // AND WHICH RULES IT RUNS UNDER, 27A.7.5: "A round is bound to the config it
  // was created under. The Round Contract carries `config_hash` alongside
  // `network_id`. A round created before activation and still running after it
  // keeps its own rules to the end."
  //
  // Both are here before anything uses them, which is the point: adding a
  // field to something signed is a format break, and after the first bond
  // exists a break costs every node its census entry. Neither VALUE can be
  // computed in this package - `networkAnchor()` and `genesisConfigHash()`
  // both refuse - but the fields are on version one, where they have to be.
  //
  // 27A.4 and 27A.7.5 both say the contract carries `network_id`; section 6's
  // field list does not name it, and predates them. They pair the two, so the
  // two sit together, ahead of the code hash: which network, then which rules,
  // then which build - a decoder can refuse a foreign contract before parsing
  // anything else about it.
  w.bytes32(c.networkId);
  // WHICH GAME (§0A.3, §6 game_id): the exact GameManifest this round plays, by its id. After the network
  // and before the rules: the manifest says which cores and configs the round may name (manifest.js roundFitsManifest),
  // and a node that does not host this game refuses the round by it before reading anything the game decides.
  if (!(c.gameId instanceof Uint8Array) || c.gameId.length !== 32) throw new Error('a round names the 32-byte id of the game it plays (game_id, §0A.3)');
  w.bytes32(c.gameId);
  w.bytes32(c.configHash);

  w.bytes32(c.simCoreHash);
  w.u64(c.startTimeMs);
  w.u64(c.entryCloseMs);

  // HOW LONG ANYONE HAS TO OBJECT, in milliseconds. Section 13A: "the window
  // W (reference: 10 minutes, CONTRACT-DEFINED)". It is in the contract and
  // not a constant here because a window the caller chooses is a window the
  // operator chooses - and the operator is the party a veto exists against.
  // The player signs up to it with the rest of the round.
  w.u64(c.objectionWindowMs);

  // WHICH CUSTODY CONSTRUCTION THE STAKE SITS IN, section 23.6: "The Round
  // Contract names which construction it uses." The two have the same residual
  // and different maturity, and a player is entitled to know which one they
  // staked into before they pay. Naming it is not implementing it.
  w.u8(custodyByte(c.custody));

  // WHICH FEDERATION HOLDS THE STAKE LOCKS, AND HOW LONG A LOCK MUST RUN,
  // section 6 (v4.6.2): "federation_id - the federation holding the stake
  // locks" and "stake_expiry_blocks - replaces htlc_cltv_days; 144 (§23.1)".
  // In the id because a custodian named after entry is one the creator picked
  // after seeing who entered, and a shorter expiry lets a loser refund before
  // settlement. All zeros names no federation: no stake lock is wired into the
  // node or the client yet, and a made-up id would claim one.
  w.bytes32(c.federationId);
  w.u32(c.stakeExpiryBlocks);

  // WHAT A NODE HAS TO HAVE DONE TO EARN ITS FEE SHARE, section 22A: "A
  // selected node earns its share only if it performed the CONTRACT-DEFINED
  // minimum service". It was an argument to the slashing check until this
  // field existed, and a minimum the caller chooses is a minimum the operator
  // chooses - the same fault the objection window was moved in here to fix,
  // and worse, because this one decides whether a bond is taken.
  w.u32(c.slashMinimumServed);

  // AND WHERE THE OTHER HALF OF A SLASHED BOND GOES, section 5A.3: "half to the
  // affected players of that round; the other half 75% evenly to the active
  // census nodes at the slashing height minus the round's own seats (the
  // witnesses) and 25% to the donation set of §22A - the developers". The
  // witnesses are the set the rule SUBTRACTS, not one it pays. The halves are
  // the spec's own numbers
  // and are a constant, because a contract that could move them would let an
  // operator write itself the whole bond.
  w.u8(slashRemainderByte(c.slashRemainder));

  // WHICH DONATION SET THIS ROUND'S ENTRIES WERE MADE UNDER, section 22A:
  // "The set is named in the Round Contract and its HASH IS PART OF THE
  // CONTRACT HASH, so it cannot change after entry."
  //
  // The id and not the set itself, which is what the spec asks for and keeps
  // the contract small. Before this a set had an id and nothing named which
  // one applied, so two honest nodes could agree on a set's bytes and still
  // disagree about whether it was the round's - the last way one player's
  // donation could be split by a list nobody signed up to.
  //
  // A SET THAT DOES NOT STAND CANNOT REACH HERE, because `donationSetId`
  // refuses to hash one: shares that do not sum to 10000, a payee listed
  // twice, or a mixed-case address all throw before there is an id to name.
  w.bytes32(c.donationSetId);

  w.u32(c.censusHeight);

  // HOW DEEP A BOND HAS TO BE, section 5A.11: "The Round Contract contains:
  // census_height, census_confirmations". It sits next to the height because
  // 5A.11 puts it there and because the two answer one question together.
  //
  // It was a caller argument on every census function, beside a height that
  // was already taken off the contract on purpose. A caller who picks the
  // depth picks which bonds are in the census, and the census picks the
  // committee - the same fault the version filter had, in the same file.
  w.u32(c.censusConfirmations);

  w.bytes32(c.censusRoot);

  // WHEN THE COMMITTEE COMES INTO EXISTENCE, and where its randomness comes
  // from. Section 6 lists both; this contract carried neither, and in their
  // place it carried a `committee_seed` - thirty-two bytes the AUTHOR wrote,
  // which the lottery read. That is the grinding attack 5A.5 exists to close:
  // 34 offline tries were enough to assign a chosen pair out of eight bonded
  // nodes. The seed is derived from the beacon now, so the field is gone, and
  // these two say WHICH beacon and WHEN - never its value, which does not
  // exist yet when a round is published.
  //
  // "committee_time  beacon value appears -> committees selected & verified"
  w.u64(c.committeeTimeMs);
  w.str(c.randomnessRule);

  // WHERE TRANSCRIPTS, ATTESTATIONS AND OBJECTIONS ARE POSTED, section 6
  // (v4.6.2) and 13A: a result is FINAL only once >=5 settlement signer nodes have
  // posted its transcript to these. "Data in the contract - any URL, any
  // relay, several - never infrastructure of this protocol." In the author's
  // order, because that order is what they signed.
  //
  // `publication_txid` is NOT here although section 6 lists it: it is the id
  // of a transaction carrying H(RoundContract), so a contract holding it has
  // no fixed point - like `round_id` and `creator_signature`, it rides beside
  // the contract, not in it.
  if (!Array.isArray(c.publicationRelays))
    throw new Error('publicationRelays is a list of URLs, and it may be empty');
  w.vec(c.publicationRelays, (s, ww) => ww.str(s));

  // HOW MANY SIGNER NODES EACH POOL HAS, section 5A.7: "GAME/VERIFY: 7 slots... 
  // SETTLEMENT: 7 slots". Section 6 carries them and says what they mean:
  // "echoed for readability; MUST equal genesis_parameters, which network_id
  // commits to. A contract disagreeing with the network it names is invalid,
  // NOT A SMALLER COMMITTEE."
  //
  // That last clause is why they are here. `selectCommittee` took `slots` from
  // whoever called it, so nobody had to forge a census to shrink a committee -
  // they could pass a smaller number. Five of seven is the whole security
  // argument; five of two is not.
  w.u8(c.gameVerifySlots);
  w.u8(c.settlementSlots);

  w.u64(c.stakeMsat);
  w.u64(c.bondMinSats);
  w.u16(c.blockTicks);

  // balance, all integers
  w.u32(c.exposureReference);
  w.u32(c.corridorHalfWidth);
  w.u32(c.spawnFreeRadius);
  w.u32(c.timeFloor);
  w.u32(c.timeCeil);
  w.u32(c.minScore);
  w.u8(c.rankNumerator);          // 3 of 4 = the 0.75 curve
  w.u8(c.rankDenominator);

  w.vec([...c.nodes].sort(compare32), (n, ww) => ww.bytes32(n), { sortedBy: compare32 });

  // THE START DEADLINE (§16), in ticks after a player's join tick - and LAST,
  // AND ONLY WHEN IT IS NOT THE DEFAULT. A round that names none (or names
  // START_DEADLINE_TICKS) encodes exactly as it did before the field existed,
  // so every round id already published stays what it was; one encoding per
  // contract, because the default and its omission are the same round.
  if (c.startDeadlineTicks !== undefined && c.startDeadlineTicks !== START_DEADLINE_TICKS) {
    if (!Number.isInteger(c.startDeadlineTicks) || c.startDeadlineTicks < 1 || c.startDeadlineTicks >= c.blockTicks)
      throw new Error(`startDeadlineTicks is a whole number of ticks from 1 to below the round's ${c.blockTicks}`);
    w.u32(c.startDeadlineTicks);
  }
  // THE SERIES AND THE INDEX, present only on a round of a series (ALL-BUT-MIN-1727; multiplayer_p2p.md "Round i of a
  // series is derived, never authored": round_id(i) = H(series_id || i)). Written after the deadline and only when
  // named, so every contract that names no series keeps its bytes and its id.
  if (c.seriesId !== undefined && c.seriesId !== null) {
    if (!(c.seriesId instanceof Uint8Array) || c.seriesId.length !== 32) throw new Error('a round of a series names its 32-byte series id');
    if (!Number.isInteger(c.roundIndex) || c.roundIndex < 0 || c.roundIndex > 0xffffffff) throw new Error('a round of a series names its index');
    w.bytes32(c.seriesId);
    w.u32(c.roundIndex);
  } else if (c.roundIndex !== undefined && c.roundIndex !== null) throw new Error('a round index without its series');
  // THE RULES IT IS SETTLED UNDER (§6 equivocation_rule_hash ... bond_min per role, 's sibling; 2026.0.3): after their
  // own marker, before the creator's key, only when named - 148 bytes: four rule hashes, disconnect_rule, claim_window_days, and the
  // bond floor of each role (rules.js). Every tail length that can follow stays distinct, so a contract naming none keeps its id.
  if (c.rules !== undefined && c.rules !== null) {
    if (!(version >= CREATOR_VERSION)) throw new Error(`a round names its rules from protocol version ${CREATOR_VERSION} on`);
    const r = c.rules;
    for (const k of ['equivocation', 'noQuorum', 'finality', 'slashing'])
      if (!(r[k] instanceof Uint8Array) || r[k].length !== 32) throw new Error(`a round names its ${k} rule by a 32-byte hash`);
    if (!Number.isInteger(r.disconnect) || r.disconnect < 0 || r.disconnect > 255) throw new Error('disconnect_rule is a byte');
    if (!Number.isInteger(r.claimWindowDays) || r.claimWindowDays < 0 || r.claimWindowDays > 0xffff) throw new Error('claim_window_days is 0 to 65535');
    if (typeof r.bondMinGameVerifySats !== 'bigint' || typeof r.bondMinSettlementSats !== 'bigint') throw new Error('a round names each role\'s bond floor in BigInt sats');
    w.u8(RULES_MARKER);
    for (const k of ['equivocation', 'noQuorum', 'finality', 'slashing']) w.bytes32(r[k]);
    w.u8(r.disconnect); w.u16(r.claimWindowDays); w.u64(r.bondMinGameVerifySats); w.u64(r.bondMinSettlementSats);
  }
  // THE CREATOR'S KEY (§6 `creator_pubkey`2026.0.3): the x-only key whose BIP-340 signature over the round id rides
  // beside the contract (creator.js), as the id does. Last, after its own marker, and only when named: 33 bytes, so a tail of
  // 33/37/69/73 bytes is never one of the 0/4/36/40 above, and every contract that names none keeps its bytes and its id.
  if (c.creatorPubkey !== undefined && c.creatorPubkey !== null) {
    if (!(c.creatorPubkey instanceof Uint8Array) || c.creatorPubkey.length !== 32 || c.creatorPubkey.every((b) => b === 0))
      throw new Error('a round names its creator by a 32-byte x-only key');
    if (!(version >= CREATOR_VERSION)) throw new Error(`a round names its creator from protocol version ${CREATOR_VERSION} on`);
    w.u8(CREATOR_MARKER);
    w.bytes32(c.creatorPubkey);
  }
  // THE ROUND A MARKET ON A GAME IS ON (feature 6; 2026.0.6): on a round of a game market (manifest.js `gameSource`)
  // the id of the one round of the source game whose signed result decides it. After the creator's key and before a question,
  // only when named, and only from version 6: so every contract below 6, and every one that names none, keeps its bytes and its
  // id. 34 bytes - its marker, the id, its marker again - so with it a contract's tail is one of the 16 lengths above plus 34,
  // none of which is one of those 16 (the decoder tells them apart by length alone, and only on a version-6 contract). Not on a
  // round of a series (its id H(series_id || i) would not hash the source, so the source would not be the round's), and not
  // beside a question: a market on a game asks its manifest's question, a round asking its own is a template's.
  if (c.sourceRoundId !== undefined && c.sourceRoundId !== null) {
    if (!(version >= GAME_MARKET_VERSION)) throw new Error(`a round names a source round from protocol version ${GAME_MARKET_VERSION} on`);
    if (!(c.sourceRoundId instanceof Uint8Array) || c.sourceRoundId.length !== 32 || c.sourceRoundId.every((b) => b === 0))
      throw new Error('a market on a game names its source round by a 32-byte round id');
    if (c.seriesId !== undefined && c.seriesId !== null) throw new Error('a market on a game is no round of a series: a series round\'s id H(series_id || i) does not hash its source round');
    if (c.event !== undefined && c.event !== null) throw new Error('a market on a game asks its manifest\'s question: a round that names a source round asks none of its own');
    w.u8(SOURCE_ROUND_MARKER);
    w.bytes32(c.sourceRoundId);
    w.u8(SOURCE_ROUND_MARKER);
  }
  // THE MARKET'S KIND (kanban #1425, ruling #1417 for the 2.0 line, spec §0A.7b): a market round names whether it is an order book or a pool, and
  // its seats refuse the other type at the door - nothing inferred. 3 bytes, its marker, the kind (1 book, 2 pool), its marker again; after the
  // source round and before a question; only when named and only from protocol 40. A market that names none keeps the certified-batch rule (#3948).
  if (c.marketKind !== undefined && c.marketKind !== null) {
    if (!(version >= TWO_ZERO_VERSION)) throw new Error(`a round names its market kind from protocol version ${TWO_ZERO_VERSION} on`);
    const k = MARKET_KIND_BYTE[c.marketKind];
    if (!k) throw new Error('a market round\'s kind is "book" or "pool"');
    w.u8(MARKET_KIND_MARKER); w.u8(k); w.u8(MARKET_KIND_MARKER);
  }
  // THE ROUND'S OWN QUESTION (feature 5): on a round of an event-market template (manifest.js `template`) the
  // question, its 2 to 16 outcome labels and its resolution time - the market's terms a round, not its manifest, names, so
  // anyone opens a question by publishing one round of the template. LAST OF ALL, after its own marker, and only when named,
  // so every contract without it keeps its bytes and its id. Its length is variable, so it also ENDS with its own length
  // and marker (contractEventTail reads it from the end); whether a template's round must carry it and a non-template's must
  // not is the manifest's to say (manifest.js roundFitsManifest), which a seat asks of every round it opens.
  if (c.event !== undefined && c.event !== null) {
    if (!(version >= EVENT_VERSION)) throw new Error(`a round asks its own question from protocol version ${EVENT_VERSION} on`);
    if (c.seriesId !== undefined && c.seriesId !== null) throw new Error('a round that asks its own question is no round of a series: a series round\'s id H(series_id || i) does not hash its question');
    const f = contractEventFits(c.event);
    if (!f.ok) throw new Error(f.why);
    const start = w.len;
    w.u8(EVENT_MARKER);
    w.str(c.event.question);
    w.vec(c.event.outcomes, (o, ww) => ww.str(o));
    w.u64(c.event.resolveAtMs);
    // A ROUND OF A SCALAR TEMPLATE NAMES ITS OWN BOUNDS (2026.0.8): two i64 after its resolution time, inside the tail - so its
    // length and closing marker cover them and every question without them keeps its bytes
    if (c.event.scalar !== undefined && c.event.scalar !== null) {
      if (!(version >= SCALAR_TEMPLATE_VERSION)) throw new Error(`a round names its own scalar bounds from protocol version ${SCALAR_TEMPLATE_VERSION} on`);
      w.i64(c.event.scalar.low); w.i64(c.event.scalar.high);
    }
    // A MARKET WITH A SOURCE IS HOSTED BY EVERY BONDED NODE (kanban #920): one byte after the rest, inside the tail, so a question without it keeps its bytes
    if (c.event.allBonded === true) {
      if (!runsTwoZeroRule(version, SOURCE_HOSTS_VERSION)) throw new Error(`a round opens to every bonded node from protocol version ${SOURCE_HOSTS_VERSION} on`);
      w.u8(1);
    }
    w.u16(w.len - start + 3);
    w.u8(EVENT_MARKER);
    return kindReadsBack(w.finish(), c);
  }
  // A CONTRACT THAT ASKS NO QUESTION NEVER READS AS ONE: its last bytes (a creator key is any 32) could end like a question's
  // tail by chance, and its decoding would then be another round than the one written - refused here, never misread there
  const out = w.finish();
  if (out[out.length - 1] === EVENT_MARKER && contractEventTail(out, out.length - contractTailStart(out))) throw new Error('these contract bytes would read back as a round that asks its own question: name another creator key');
  return kindReadsBack(out, c);
}

/** The byte around a market round's kind (kanban #1425), and the kind's byte. */
const MARKET_KIND_MARKER = 0xc5;
const MARKET_KIND_BYTE = Object.freeze({ book: 1, pool: 2 });
const MARKET_KIND_OF = Object.freeze({ 1: 'book', 2: 'pool' });
/** Where a contract's market kind stands before `tailEnd` (its question's start, or the end), or -1: only from 40, only as its 3 bytes. */
function marketKindAt(b, tailEnd, left, version) {
  return version >= TWO_ZERO_VERSION && left >= 3 && b[tailEnd - 1] === MARKET_KIND_MARKER && b[tailEnd - 3] === MARKET_KIND_MARKER && MARKET_KIND_OF[b[tailEnd - 2]] ? tailEnd - 3 : -1;
}
/** A contract whose bytes would read back with another kind than it names (a key ending like the kind's 3 bytes) is refused, never misread. */
function kindReadsBack(out, c) {
  const v = Number(c.protocolVersion === undefined || c.protocolVersion === null ? PROTOCOL_VERSION : c.protocolVersion);
  if (!(v >= TWO_ZERO_VERSION)) return out;
  let back;
  try { back = decodeRoundContract(out).marketKind; } catch (e) {
    // bytes naming no kind that end like one would be read as one and then fail: refused here, by name
    if ((c.marketKind || null) === null && out.length >= 3 && out[out.length - 1] === MARKET_KIND_MARKER && out[out.length - 3] === MARKET_KIND_MARKER && MARKET_KIND_OF[out[out.length - 2]])
      throw new Error('these contract bytes would read back with another market kind than they name: name another creator key or source');
    return out;                                                // what else it is, its own checks say
  }
  if ((back || null) !== (c.marketKind || null)) throw new Error('these contract bytes would read back with another market kind than they name: name another creator key or source');
  return out;
}

/**
 * A ROUND'S OWN QUESTION (feature 5): the byte before it and after it, its limits, and the version it is read
 * from - 2026.0.4, the first version whose builds read it (a template requires it: manifest.js TEMPLATE_MIN_PROTOCOL_VERSION, so
 * only seats that read it are seated for its rounds).
 * A question of 1 to 280 UTF-8 bytes (a tweet), 2 to 16 outcome labels of 1 to 64 UTF-8 bytes each, each named once, and
 * a resolution time in ms. How many outcomes a round may name and when it may resolve is its template's (manifest.js
 * eventFitsTemplate).
 */
const EVENT_MARKER = 0xc3;
const EVENT_VERSION = 4;
const EVENT_QUESTION_MAX_BYTES = 280;
const EVENT_LABEL_MAX_BYTES = 64;
const EVENT_OUTCOMES_MAX = 16;
// marker, the question (2 + 1), the outcome count (2), two labels (2 + 1 each), the time (8), the length (2), the marker
const EVENT_MIN_BYTES = 1 + 3 + 2 + 6 + 8 + 2 + 1;
function contractEventFits(ev) {
  if (!ev || typeof ev !== 'object') return { ok: false, why: 'a round\'s question is an object { question, outcomes, resolveAtMs }' };
  const bytesOf = (x) => { try { return utf8Encode(x).length; } catch { return -1; } };
  if (typeof ev.question !== 'string' || bytesOf(ev.question) < 1 || bytesOf(ev.question) > EVENT_QUESTION_MAX_BYTES)
    return { ok: false, why: `a round asks its question in 1 to ${EVENT_QUESTION_MAX_BYTES} bytes of UTF-8` };
  if (!Array.isArray(ev.outcomes) || ev.outcomes.length < 2 || ev.outcomes.length > EVENT_OUTCOMES_MAX)
    return { ok: false, why: `a round's question names 2 to ${EVENT_OUTCOMES_MAX} outcomes` };
  for (const o of ev.outcomes)
    if (typeof o !== 'string' || bytesOf(o) < 1 || bytesOf(o) > EVENT_LABEL_MAX_BYTES)
      return { ok: false, why: `a round's outcome is labelled in 1 to ${EVENT_LABEL_MAX_BYTES} bytes of UTF-8` };
  if (new Set(ev.outcomes).size !== ev.outcomes.length) return { ok: false, why: 'a round names each of its outcomes once' };
  if (typeof ev.resolveAtMs !== 'bigint' || ev.resolveAtMs < 0n || ev.resolveAtMs > 0xffffffffffffffffn)
    return { ok: false, why: 'a round names its resolution time as BigInt ms' };
  if (ev.scalar !== undefined && ev.scalar !== null) {
    const sc = ev.scalar, I64 = 0x7fffffffffffffffn;
    if (typeof sc.low !== 'bigint' || typeof sc.high !== 'bigint' || sc.low < -I64 - 1n || sc.high > I64)
      return { ok: false, why: 'a round names its scalar bounds low and high as signed 64-bit BigInt whole numbers' };
    if (sc.low >= sc.high) return { ok: false, why: `a round's low bound is below its high bound; this one names low ${sc.low} and high ${sc.high}` };
    if (ev.outcomes.length !== 2) return { ok: false, why: 'a round with scalar bounds names its two sides, long then short' };
  }
  return { ok: true };
}
// Where a contract's trailing fields begin: after its node list (its last field read the same way by every version).
function contractTailStart(bytes) {
  const r = new Reader(bytes);
  r.u8(); r.u16();
  for (let i = 0; i < 4; i++) r.bytes32();                               // network, game, config, core
  r.u64(); r.u64(); r.u64(); r.u8(); r.bytes32(); r.u32(); r.u32(); r.u8(); r.bytes32(); r.u32(); r.u32(); r.bytes32(); r.u64();
  r.str(); r.vec((rr) => rr.str()); r.u8(); r.u8(); r.u64(); r.u64(); r.u16();
  for (let i = 0; i < 6; i++) r.u32();
  r.u8(); r.u8(); r.vec((rr) => rr.bytes32());
  return r.at;
}
// The tail lengths a contract may end with before its question: the deadline (4), the series (36), both (40), the rules (148)
// and the creator key (33) - 16 lengths, each unique, which decodeRoundContract reads apart.
const contractTailFitsBare = (n) => [0, 4, 36, 40].some((b) => n === b || n === b + RULES_BYTES || n === b + 33 || n === b + RULES_BYTES + 33);
// ... and the same with a market's kind (3 bytes, kanban #1425) before the question, or a source round and the kind
const contractTailFits = (n) => contractTailFitsBare(n) || contractTailFitsBare(n - 3) || contractTailFitsBare(n - 3 - SOURCE_ROUND_BYTES);
/**
 * THE QUESTION AT THE END OF A CONTRACT'S `left` TRAILING BYTES, or null: its closing marker last, its length before that
 * pointing at its opening marker, its body read whole, and what stands before it one of the tails a contract without a
 * question may end with. Anything else is no question - and the decoder then reads the tail as before (and refuses what does
 * not fit). Never throws.
 */
function contractEventTail(bytes, left) {
  const end = bytes.length;
  if (left < EVENT_MIN_BYTES || bytes[end - 1] !== EVENT_MARKER) return null;
  const size = (bytes[end - 3] << 8) | bytes[end - 2];
  if (size < EVENT_MIN_BYTES || size > left || bytes[end - size] !== EVENT_MARKER) return null;
  if (!contractTailFits(left - size)) return null;
  try {
    const r = new Reader(bytes.subarray(end - size + 1, end - 3));
    const ev = { question: r.str(), outcomes: r.vec((rr) => rr.str()), resolveAtMs: r.u64() };
    // a scalar template's round (2026.0.8): its bounds, two i64, are what is left - the decoder holds the version to them
    if (r.b.length - r.at >= 16) ev.scalar = { low: r.i64(), high: r.i64() };
    if (r.b.length - r.at === 1) { if (r.u8() !== 1) return null; ev.allBonded = true; }
    r.end();
    if (!contractEventFits(ev).ok) return null;
    return { event: ev, size };
  } catch { return null; }
}

/**
 * THE BYTE AROUND A MARKET ROUND'S SOURCE ROUND (feature 6): marker, 32-byte round id, marker - 34 bytes, after the
 * creator's key. Read from protocol version 2026.0.6 (constants.js GAME_MARKET_VERSION) on, and only there.
 */
const SOURCE_ROUND_MARKER = 0xc4;
const SOURCE_ROUND_BYTES = 34;
/** The byte before a round's named rules (§6), before the creator's key; their tail is 148 bytes. */
const RULES_MARKER = 0xc2;
const RULES_BYTES = 148;
/** The byte before a round's creator key (§6), last of the contract. */
const CREATOR_MARKER = 0xc1;
/** The protocol version a round may name its creator from (2026.0.3). */
const CREATOR_VERSION = 3;

/**
 * A CUSTODY BYTE THIS NETWORK HAS, OR THE RECORD DOES NOT PARSE (RULED 2026-09-22 22:59).
 *
 * §23.6: "a record from before this ruling that carries the old value is not a round of this network
 * and is neither decoded, replayed, settled, listed nor counted; a node that holds such a record treats
 * it as it treats BYTES THAT DO NOT PARSE. There is no decode-only label and no history exception."
 *
 * So this throws, exactly as a bad length or an unknown type byte throws. It does not return a label,
 * a null, or a flag a caller could choose to ignore - any of which would be the decode-only value the
 * ruling refuses. Every byte but FEDERATION's throws the same sentence, byte 0 as byte 2: a message
 * that named what byte 0 once was would be that label.
 */
function custodyOrRefuse(byte) {
  const name = custodyName(byte);
  if (name === null)
    throw new Error(`custody byte ${byte} is not a custody of this network: the one value is FEDERATION`);
  return name;
}

function decodeRoundContract(bytes) {
  const r = new Reader(bytes);
  const type = r.u8();
  if (type !== TYPE_ROUND_CONTRACT) throw new Error('not a RoundContract: type ' + type);
  const version = r.u16();
  if (!speaksVersion(version))
    throw new Error('protocol version ' + version + ', this build speaks ' + SUPPORTED_PROTOCOL_VERSIONS.join(', '));   // kanban #4502

  const c = {
    // ON THE WIRE SINCE VERSION ONE AND DISCARDED BY THIS DECODER UNTIL NOW.
    // 5d wants a node's selectability decided against the round's version, and
    // the census could not read it off a contract that did not carry it back.
    protocolVersion: version,
    networkId: r.bytes32(),
    gameId: r.bytes32(),
    configHash: r.bytes32(),
    simCoreHash: r.bytes32(),
    startTimeMs: r.u64(),
    entryCloseMs: r.u64(),
    objectionWindowMs: r.u64(),
    custody: custodyOrRefuse(r.u8()),
    federationId: r.bytes32(),
    stakeExpiryBlocks: r.u32(),
    slashMinimumServed: r.u32(),
    slashRemainder: slashRemainderOf(r.u8()),
    donationSetId: r.bytes32(),
    censusHeight: r.u32(),
    censusConfirmations: r.u32(),
    censusRoot: r.bytes32(),
    committeeTimeMs: r.u64(),
    randomnessRule: r.str(),
    publicationRelays: r.vec((rr) => rr.str()),
    gameVerifySlots: r.u8(),
    settlementSlots: r.u8(),
    stakeMsat: r.u64(),
    bondMinSats: r.u64(),
    blockTicks: r.u16(),
    exposureReference: r.u32(),
    corridorHalfWidth: r.u32(),
    spawnFreeRadius: r.u32(),
    timeFloor: r.u32(),
    timeCeil: r.u32(),
    minScore: r.u32(),
    rankNumerator: r.u8(),
    rankDenominator: r.u8(),
    nodes: r.vec((rr) => rr.bytes32()),
  };
  // The start deadline, present only when the round named one that is not the
  // default. Written as the default it would be a second encoding of one round. And after it the series and the
  // index, only on a round of a series: 4 bytes left is the deadline, 36 the series, 40 both.
  let left = r.b.length - r.at;
  // THE ROUND'S OWN QUESTION, last of all when named (feature 5): read from the end by its closing marker and length
  const asked = contractEventTail(r.b, left);
  let tailEnd = asked ? r.b.length - asked.size : r.b.length;
  if (asked) left -= asked.size;
  // THE MARKET'S KIND (kanban #1425), just before the question: 3 bytes, from 40 only
  const kindAt = marketKindAt(r.b, tailEnd, left, c.protocolVersion);
  if (kindAt >= 0) { c.marketKind = MARKET_KIND_OF[r.b[kindAt + 1]]; left -= 3; tailEnd = kindAt; }
  // THE SOURCE ROUND OF A MARKET ON A GAME (feature 6), before the question: 34 bytes between two markers, looked for
  // ONLY on a contract of version 6 or later - a contract below 6 is read exactly as before - and only when what stands before
  // it is one of the tails a contract may end with (no tail of those 16 lengths is another one plus 34)
  const sourceAt = c.protocolVersion >= GAME_MARKET_VERSION && left >= SOURCE_ROUND_BYTES && contractTailFits(left - SOURCE_ROUND_BYTES)
    && r.b[tailEnd - 1] === SOURCE_ROUND_MARKER && r.b[tailEnd - SOURCE_ROUND_BYTES] === SOURCE_ROUND_MARKER ? tailEnd - SOURCE_ROUND_BYTES : -1;
  if (sourceAt >= 0) left -= SOURCE_ROUND_BYTES;
  const beforeSource = sourceAt >= 0 ? sourceAt : tailEnd;
  // THE CREATOR'S KEY, last when named: 33 more bytes, its marker first; and before it the rules, 148
  const base = [0, 4, 36, 40];
  const creatorAt = base.some((b) => left === b + 33 || left === b + RULES_BYTES + 33) ? beforeSource - 33 : -1;
  if (creatorAt >= 0) {
    if (r.b[creatorAt] !== CREATOR_MARKER) throw new Error(`a round contract with ${left} trailing bytes`);
    left -= 33;
  }
  const rulesAt = base.some((b) => left === b + RULES_BYTES) ? r.at + left - RULES_BYTES : -1;
  if (rulesAt >= 0) {
    if (r.b[rulesAt] !== RULES_MARKER) throw new Error(`a round contract with ${left} trailing bytes`);
    left -= RULES_BYTES;
  }
  if (left !== 0 && left !== 4 && left !== 36 && left !== 40) throw new Error(`a round contract with ${left} trailing bytes`);
  if (left === 4 || left === 40) {
    const d = r.u32();
    if (d === START_DEADLINE_TICKS) throw new Error('a start deadline equal to the default is written by omitting it');
    if (d < 1 || d >= c.blockTicks) throw new Error(`a start deadline of ${d} ticks is outside 1 to below the round's ${c.blockTicks}`);
    c.startDeadlineTicks = d;
  }
  if (left === 36 || left === 40) {
    c.seriesId = r.bytes32();
    c.roundIndex = r.u32();
  }
  if (rulesAt >= 0) {
    r.u8();
    const rules = {};
    for (const k of ['equivocation', 'noQuorum', 'finality', 'slashing']) rules[k] = r.bytes32();
    rules.disconnect = r.u8(); rules.claimWindowDays = r.u16(); rules.bondMinGameVerifySats = r.u64(); rules.bondMinSettlementSats = r.u64();
    c.rules = rules;
    if (!(c.protocolVersion >= CREATOR_VERSION)) throw new Error(`a round names its rules from protocol version ${CREATOR_VERSION} on`);
  }
  if (creatorAt >= 0) {
    r.u8();
    c.creatorPubkey = r.bytes32();
    if (c.creatorPubkey.every((b) => b === 0)) throw new Error('a round names its creator by a 32-byte x-only key');
    if (!(c.protocolVersion >= CREATOR_VERSION)) throw new Error(`a round names its creator from protocol version ${CREATOR_VERSION} on`);
  }
  if (sourceAt >= 0) {
    r.u8();
    c.sourceRoundId = r.bytes32();
    r.u8();
    if (c.sourceRoundId.every((b) => b === 0)) throw new Error('a market on a game names its source round by a 32-byte round id');
    if (c.seriesId !== undefined) throw new Error('a market on a game is no round of a series');
  }
  if (kindAt >= 0) r.bytes(3);                                // read above
  if (asked) {
    r.bytes(asked.size);                                      // read whole by contractEventTail
    c.event = asked.event;
    if (!(c.protocolVersion >= EVENT_VERSION)) throw new Error(`a round asks its own question from protocol version ${EVENT_VERSION} on`);
    if (c.event.allBonded && !runsTwoZeroRule(c.protocolVersion, SOURCE_HOSTS_VERSION)) throw new Error(`a round opens to every bonded node from protocol version ${SOURCE_HOSTS_VERSION} on`);
    if (c.event.scalar && !(c.protocolVersion >= SCALAR_TEMPLATE_VERSION)) throw new Error(`a round names its own scalar bounds from protocol version ${SCALAR_TEMPLATE_VERSION} on`);
    if (c.seriesId !== undefined) throw new Error('a round that asks its own question is no round of a series');
  }
  r.end();
  // AND BYTES FROM ANYWHERE ARE HELD TO THE SAME (M3 W7): a paying FEDERATION round naming none is refused.
  const named = federationIsNamed(c);
  if (!named.ok) throw new Error(named.why);
  return c;
}

/**
 * THE ROUND'S ID. A round of a series: H(series_id || i) - the series fixes the round, and a node holds its contract
 * only when it is exactly the one the series derives (series.js seriesRoundCheck). Any other round: its contract's hash.
 */
const roundId = (c) => {
  if (c && c.seriesId !== undefined && c.seriesId !== null) {
    encodeRoundContract(c);                                   // a contract that does not encode has no id
    return seriesRoundIdOf(c.seriesId, c.roundIndex);
  }
  return taggedHash(TAG.roundContract, encodeRoundContract(idBodyOf(c)));
};
/** Round i of a series' id, H(series_id || i), from the two alone (a seat looking at a series' earlier rounds). */
function seriesRoundIdOf(seriesIdBytes, index) {
  const i = new Uint8Array(4); new DataView(i.buffer).setUint32(0, index, false);
  const body = new Uint8Array(36); body.set(seriesIdBytes, 0); body.set(i, 32);
  return taggedHash(TAG.seriesRound, body);
}
/**
 * THE BYTES A ROUND'S ID HASHES (2026.0.2): a v2 contract's with `nodes` emptied - the seated nodes are the
 * draw's answer, written in by each seat after it, and never an input to the draw - and a v1 contract's whole, as before.
 */
const idBodyOf = (c) => (namesNoDraw(c) ? { ...c, nodes: [] } : c);

/**
 * IS THIS CONTRACT FOR THIS BUILD'S NETWORK, AND FOR RULES IT IS RUNNING?
 *
 * 27A.4: "nodes and clients reject contracts that do not match the one they
 * were built for". 27A.9: "The trust anchor is the client's own built-in
 * `network_id`, NEVER A VALUE FROM THE CONTRACT" - so the anchor is handed in
 * and is not read off the thing being judged, the same discipline
 * `censusRootMatchesRound` needed for its entries.
 *
 * AND 27A.7.5, the config half: "A node that has not upgraded simply stops
 * being selectable for rounds naming the new hash... It is not ejected and it
 * is not slashed; it serves nothing." That is why this answers rather than
 * throwing, and why the refusal names which of the two failed: not serving a
 * round is an ordinary outcome, not an error.
 *
 * This build's anchors are testnet4 + the live core config. A contract naming
 * another network is not selectable, not slashed.
 */
function contractIsForThisBuild(contract, { anchor, config } = {}) {
  if (!contract || !is32(contract.networkId))
    return { ok: false, why: 'that contract names no network' };
  if (!is32(contract.configHash))
    return { ok: false, why: 'that contract names no config' };
  if (!is32(anchor))
    return { ok: false, why: 'this build names no network to check it against' };
  if (!is32(config))
    return { ok: false, why: 'this build names no config to check it against' };

  if (!bytesEqual(contract.networkId, anchor))
    return {
      ok: false,
      why: 'that contract is for another network: a fork that changes the '
        + 'donation authority is a different network, not a theft',
    };
  if (!bytesEqual(contract.configHash, config))
    return {
      ok: false,
      why: 'that round runs a config this build is not running, so it is not '
        + 'selectable for it - not ejected, not slashed, it serves nothing',
    };
  return { ok: true, why: 'that contract is for this network and this config' };
}

const is32 = isBytes32;

// A WEBSITE PAYOUT KEY IS A POINT, NOT JUST A PREFIX (kanban #1489). The settlement pays it as an output of the round's ONE
// settlement transaction (fee.js frontendShares), and the settlement tool parses every payout key as a secp256k1 point: an x
// above the field prime, or one with no y, made that whole transaction unbuildable - every winner's payout and every fee claim
// with it. Such an entry is refused at encode and at decode; no honest client can name such a key.

function encodeEntryContract(e) {
  const w = new Writer();
  w.u8(TYPE_ENTRY_CONTRACT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(e.roundId);
  w.bytes32(e.playerPubkey);
  w.bytes32(e.sessionPubkey);
  w.bytes32(e.stakeCommitment);      // H(P), the hold-invoice preimage commitment
  w.u64(e.stakeMsat);
  w.u64(e.feeMsat);
  w.u64(e.donationMsat);
  w.u32(e.joinTick);
  // 2026-09-08: the world secret is on the entry so a node can replay.
  w.bytes32(e.worldSecret);
  // 23.1's `vss_shares_ref`: the id of the handout this entry's stake preimage
  // was split into. IN THE SIGNED BYTES, because that is the whole of what it
  // buys - a reference a player could change after signing would let a dealer
  // swap the polynomial under a committee that had already checked one.
  //
  // 32 zero bytes is a real value and means "this entry publishes no shares",
  // which is every entry in M2 until a stake exists to protect. It is not a
  // default the encoder supplies: a caller says which it means, because an
  // entry that forgot the field and an entry that has no shares must not be
  // the same bytes by accident.
  w.bytes32(e.vssSharesRef);

  // THE STAKE LOCK'S HALF OF THE ENTRY, section 7 (v4.6.2), §23.1 steps 0-5:
  //
  //   stake_point                P.G - a POINT, so a signer node can check Feldman's
  //                              A0 against it; with only H(P) a loser could
  //                              deal consistent shares of Q != P and escape
  //                              at expiry (F1)
  //   fee_preimage               F in clear: opens the fee lock once FINAL
  //   stake_lock_outpoint,       where the federation holds the two locks -
  //   fee_lock_outpoint          Fedimint's (txid, out_idx)
  //   claim_key_attestation_ref  the >=5 signer node signatures on (round_id, claim_pk)
  //
  // `stakeCommitment` = H(P) stays above them while the hold invoice is the
  // path that ships: its payment hash is that hash. Zeros in every one of these
  // name "no stake lock", which is every entry until the lock is wired - said
  // by the caller, never supplied here.
  w.bytes(e.stakePoint, STAKE_POINT_BYTES);
  w.bytes32(e.feePreimage);
  writeOutpoint(w, e.stakeLockOutpoint, 'stakeLockOutpoint');
  writeOutpoint(w, e.feeLockOutpoint, 'feeLockOutpoint');
  w.bytes32(e.claimKeyAttestationRef);
  // THE DONATION OUTPOINTS (2026-10-03, FEDERATION.md "Donations in the federation"): where the player's lock
  // transaction paid each recipient key of a set of keys its share - in the set's order, one per share above 0 msat
  // (donationOutputsExpected). WRITTEN ONLY WHEN THERE ARE ANY: an entry that pays no key - every entry before this, every
  // LNURL round - keeps exactly its bytes and its id. An empty list is never written, so an entry has one encoding.
  const donations = e.donationOutpoints || [];
  if (!Array.isArray(donations)) throw new Error('donationOutpoints is a list of federation outpoints');
  if (donations.length) w.vec(donations, (o, ww) => writeOutpoint(ww, o, 'a donation outpoint'));
  // THE PICK (§0A.7a): on a round of an attested game the entry backs one outcome by its index, in place of a
  // run. WRITTEN ONLY WHEN THERE IS ONE, after a marker no donation list can start with (its u16 count's first byte is 0
  // below 256 outpoints): every entry before this keeps exactly its bytes and its id.
  if (e.pick !== undefined && e.pick !== null) {
    if (!Number.isInteger(e.pick) || e.pick < 0 || e.pick > 255) throw new Error('a pick is an outcome index, 0 to 255');
    w.u8(PICK_MARKER);
    w.u8(e.pick);
  }
  // A MARKET ORDER (comment 1127): an entry whose pick is bought at a LIMIT PRICE (order-book.js, a fraction of
  // PRICE_SCALE in whole cents) and that stands until its EXPIRY (ms, 0: until it fills or is cancelled). Its stake lock is
  // its budget less its fee, its fee lock the fee - the locks every entry has. WRITTEN ONLY WHEN IT IS ONE, after the pick
  // and its own marker: every other entry keeps exactly its bytes and its id.
  if (e.limitPrice !== undefined && e.limitPrice !== null) {
    if (e.pick === undefined || e.pick === null) throw new Error('an order buys an outcome: it names a pick');
    if (!Number.isInteger(e.limitPrice) || e.limitPrice < 1 || e.limitPrice > 0xffffffff) throw new Error('a limit price is a whole number of the price scale');
    if (typeof (e.orderExpiryMs ?? 0n) !== 'bigint') throw new Error('an order\'s expiry is BigInt ms');
    w.u8(ORDER_MARKER);
    w.u32(e.limitPrice);
    w.u64(e.orderExpiryMs ?? 0n);
  }
  // THE HIDDEN MOVE: on a round of a head-to-head game the entry names H(round_id || session key || move ||
  // salt) (head-to-head.js), revealed after entry close. WRITTEN ONLY WHEN THERE IS ONE, after its own marker: every
  // other entry keeps exactly its bytes and its id. An entry backs a pick or hides a move, never both.
  if (e.commit !== undefined && e.commit !== null) {
    if (e.pick !== undefined && e.pick !== null) throw new Error('an entry backs an outcome or hides a move, not both');
    if (!(e.commit instanceof Uint8Array) || e.commit.length !== 32) throw new Error('a move commitment is 32 bytes');
    w.u8(COMMIT_MARKER);
    w.bytes32(e.commit);
  }
  // THE FEDERATION ITS LOCKS ARE IN (2026.0.3): on a round that takes any federation (takesAnyFederation) the entry
  // names where its stake and fee locks are. WRITTEN ONLY WHEN THERE IS ONE, last, after its own marker: every other entry keeps
  // exactly its bytes and its id.
  if (e.federationId !== undefined && e.federationId !== null) {
    if (!(e.federationId instanceof Uint8Array) || e.federationId.length !== 32 || e.federationId.every((b) => b === 0))
      throw new Error('an entry names its federation in 32 bytes, not zero');
    w.u8(FEDERATION_MARKER);
    w.bytes32(e.federationId);
  }
  // THE OPERATOR THIS PLAYER IS (§7 `operator_id_declaration`, §5A.13): "none" or the operator's key. WRITTEN ONLY
  // WHEN IT NAMES ONE, last, after its own marker: "none" is no bytes, so every other entry keeps exactly its bytes and its id.
  if (e.operatorId !== undefined && e.operatorId !== null) {
    if (!(e.operatorId instanceof Uint8Array) || e.operatorId.length !== 32 || e.operatorId.every((b) => b === 0))
      throw new Error('an entry declares its operator in 32 bytes, not zero ("none" is no declaration)');
    w.u8(OPERATOR_MARKER);
    w.bytes32(e.operatorId);
  }
  // THE WEBSITE THAT BROUGHT THIS ENTRY (2026.0.9): its 33-byte payout key, paid websitePct (today 10%; 20% until 2026-10-25) of the nodes' fee on this
  // stake at settlement (fee.js frontendShares). In the signed bytes, so no seat can swap it. WRITTEN ONLY WHEN IT NAMES ONE, last
  // of all, after its own marker: every other entry keeps exactly its bytes and its id.
  if (e.frontendPk !== undefined && e.frontendPk !== null) {
    if (!(e.frontendPk instanceof Uint8Array) || e.frontendPk.length !== 33 || !isCompressedPoint(e.frontendPk))
      throw new Error('an entry names the website that brought it by a 33-byte compressed payout key');
    w.u8(FRONTEND_MARKER);
    w.bytes(e.frontendPk, 33);
  }
  // THE ITEMS THIS ENTRY PLAYS WITH (protocol 10): each an item of the round's game by its id, the purchase that made its
  // owner, and the owner's proof - the BIP340 signature, by the key the purchase names (player-key.js itemsSecretFor),
  // over entryItemDigest(round, this entry's player key, purchase): the entry's key is fresh per round, the owner's is not, so the
  // seats check the purchase is kept and that its buyer signed for this entry. WRITTEN ONLY WHEN IT NAMES ANY, last of all, after its
  // own marker: every other entry keeps exactly its bytes and its id. Sorted by item id, each once.
  if (e.items !== undefined && e.items !== null) {
    if (!Array.isArray(e.items) || e.items.length < 1 || e.items.length > ENTRY_ITEMS_MAX) throw new Error(`an entry plays with 1 to ${ENTRY_ITEMS_MAX} items`);
    for (let i = 0; i < e.items.length; i++) {
      const it = e.items[i];
      if (!it || typeof it.itemId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(it.itemId) || !(it.purchaseId instanceof Uint8Array) || it.purchaseId.length !== 32)
        throw new Error('an entry names an item by its id and the 32-byte id of the purchase that made it the player\'s');
      if (!(it.ownerSig instanceof Uint8Array) || it.ownerSig.length !== 64)
        throw new Error('an entry\'s item carries its owner\'s 64-byte signature (entryItemDigest)');
      if (i > 0 && !(e.items[i - 1].itemId < it.itemId)) throw new Error('an entry\'s items are sorted by id, each once');
    }
    w.u8(ITEMS_ENTRY_MARKER);
    w.vec(e.items, (it, ww) => { ww.str(it.itemId); ww.bytes32(it.purchaseId); ww.bytes(it.ownerSig, 64); });
  }
  // THE RESERVE LOCK (protocol 11, §27A.9.2): where the entry's lock transaction locked the round's 2 % to the
  // federation's reserve key. WRITTEN ONLY WHEN THERE IS ONE, last of all, after its own marker: every other entry keeps exactly
  // its bytes and its id.
  if (e.reserveOutpoint !== undefined && e.reserveOutpoint !== null) {
    w.u8(RESERVE_ENTRY_MARKER);
    writeOutpoint(w, e.reserveOutpoint, 'reserveOutpoint');
  }
  // A BOT'S ENTRY (kanban #581, 2026-10-22: "The bots are also marked as bots, so they are excluded from the leaderboard. There is
  // a flag in the API and protocol to mark them as bots"): the market maker bots sign it in their own entry, so no seat can add or take it
  // away; the leaderboard leaves such entries out. WRITTEN ONLY FOR A BOT, last of all, its marker alone: every other entry keeps exactly
  // its bytes and its id.
  // THE ATTEMPT AN ENTRY OF A DAY ROUND IS (kanban #3990, ruling 12010 item 3): its index 0..attempts-1, after the reserve lock and before the bot
  // mark, only when named - so every entry without it keeps its bytes and its id. Which rounds must name one is the round's (day-round.js).
  if (e.attempt !== undefined && e.attempt !== null) {
    if (!Number.isInteger(e.attempt) || e.attempt < 0 || e.attempt > 255) throw new Error('an attempt is an index, 0 to 255');
    w.u8(ATTEMPT_ENTRY_MARKER);
    w.u8(e.attempt);
  }
  // THE COPIED-RUN RULE THE PLAYER ACCEPTS (§13D, kanban #3615/#3612, protocol 39): on a round written at 39 or later with a shared-world
  // config the entry names the rule's hash (copied-run.js COPIED_RUN_RULE_HASH), as §13B binds equivocation_rule_hash, so its player
  // accepted it before staking. WRITTEN ONLY WHEN NAMED, after the reserve lock (and a day round's attempt) and before the bot mark, after its own marker: every other
  // entry keeps exactly its bytes and its id.
  if (e.copiedRunRule !== undefined && e.copiedRunRule !== null) {
    if (!(e.copiedRunRule instanceof Uint8Array) || e.copiedRunRule.length !== 32) throw new Error('an entry names the copied-run rule by its 32-byte hash');
    w.u8(COPIED_RUN_ENTRY_MARKER);
    w.bytes32(e.copiedRunRule);
  }
  // THE IDENTITY THIS ENTRY PLAYS FOR (version 40, kanban #4281, RULED #4434 comment 13145): the identity key and that key's consent - its BIP340
  // signature over match.js matchProofId(round id, this entry's round key, identity key), the consent a name record carries - in the entry's own
  // bytes, so it is fixed when the entry is made, the same at every seat, before anything is played or revealed; the season books the entry to it
  // (season-read.js) and reads no name record for a round of 40. WRITTEN ONLY WHEN NAMED, after the copied-run rule and before the bot mark, after
  // its own marker: every other entry keeps exactly its bytes and its id. A seat takes it only on a round of 40 or later, its consent verified (round.js).
  if (e.identityPubkey !== undefined && e.identityPubkey !== null) {
    if (!(e.identityPubkey instanceof Uint8Array) || e.identityPubkey.length !== 32) throw new Error('an entry names the identity it plays for by its 32-byte key');
    if (!(e.identitySig instanceof Uint8Array) || e.identitySig.length !== 64) throw new Error('an entry that names an identity carries that identity\'s 64-byte consent');
    w.u8(IDENTITY_ENTRY_MARKER);
    w.bytes32(e.identityPubkey);
    w.bytes(e.identitySig, 64);
  } else if (e.identitySig !== undefined && e.identitySig !== null) throw new Error('an identity\'s consent without the identity it consents for');
  if (e.bot !== undefined && e.bot !== null && e.bot !== false) {
    if (e.bot !== true) throw new Error('an entry is a bot\'s (true) or not');
    w.u8(BOT_MARKER);
  }
  return w.finish();
}

/**
 * WHAT AN ITEM'S OWNER SIGNS FOR AN ENTRY: taggedHash("ARENA/v1/EntryItem", round id || the entry's player key ||
 * purchase id). Bound to the round and to this entry's key, so the proof is no good on any other entry.
 */
function entryItemDigest({ roundId, playerPubkey, purchaseId }) {
  for (const [n, b] of [['round id', roundId], ['player key', playerPubkey], ['purchase id', purchaseId]])
    if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error(`an entry item's proof names its ${n} in 32 bytes`);
  const m = new Uint8Array(96); m.set(roundId, 0); m.set(playerPubkey, 32); m.set(purchaseId, 64);
  return taggedHash(TAG.entryItem, m);
}

/** The byte before the items an entry plays with (protocol 10), last of all. */
const ITEMS_ENTRY_MARKER = 0xad;
/** An entry's reserve lock outpoint follows (protocol 11). */
const RESERVE_ENTRY_MARKER = 0xae;
/** The byte before an entry's attempt index in a day round (kanban #3990), before the bot mark. */
const ATTEMPT_ENTRY_MARKER = 0xb0;
/** The byte that says the entry is a bot's (kanban #581), last of all - no payload. */
const BOT_MARKER = 0xaf;
/** The byte before the copied-run rule's hash an entry names (§13D, protocol 39): never a donation list's first byte. */
const COPIED_RUN_ENTRY_MARKER = 0xb1;
/** The byte before the identity an entry plays for and its consent (version 40, kanban #4281), before the bot mark. */
const IDENTITY_ENTRY_MARKER = 0xb2;
const ENTRY_ITEMS_MAX = 8;

/** The byte before an entry's pick: never the first byte of a donation list (its count < 256 starts with 0). */
const PICK_MARKER = 0xa7;
/** The byte before an entry's move commitment (head-to-head), likewise never a donation list's first byte. */
const COMMIT_MARKER = 0xa8;
/** The byte before a market order's limit price and expiry, after its pick. */
const ORDER_MARKER = 0xa9;
/** The byte before the federation an entry's locks are in (2026.0.3), last. */
const FEDERATION_MARKER = 0xaa;
/** The byte before the payout key of the website that brought the entry (2026.0.9), last of all. */
const FRONTEND_MARKER = 0xac;
/** The byte before the operator an entry's player declares it is (§7, §5A.13), before the website's key. */
const OPERATOR_MARKER = 0xab;

/** The same compressed point as a Feldman commitment (`handout.js`). */
const STAKE_POINT_BYTES = 33;

function writeOutpoint(w, o, name) {
  if (!o || typeof o !== 'object') throw new Error(`${name} is a federation outpoint { txid, outIdx }`);
  w.bytes32(o.txid);
  w.u64(o.outIdx);
}

const readOutpoint = (r) => ({ txid: r.bytes32(), outIdx: r.u64() });

function decodeEntryContract(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_ENTRY_CONTRACT) throw new Error('not an EntryContract');
  const version = r.u16();
  if (!speaksVersion(version)) throw new Error('protocol version ' + version);
  const e = {
    roundId: r.bytes32(),
    playerPubkey: r.bytes32(),
    sessionPubkey: r.bytes32(),
    stakeCommitment: r.bytes32(),
    stakeMsat: r.u64(),
    feeMsat: r.u64(),
    donationMsat: r.u64(),
    joinTick: r.u32(),
    worldSecret: r.bytes32(),
    vssSharesRef: r.bytes32(),
    stakePoint: r.bytes(STAKE_POINT_BYTES),
    feePreimage: r.bytes32(),
    stakeLockOutpoint: readOutpoint(r),
    feeLockOutpoint: readOutpoint(r),
    claimKeyAttestationRef: r.bytes32(),
  };
  // the tail markers after the pick/move section: the federation, then the operator - either may stand alone
  // the bot mark ends an entry too (kanban #581: a bot's entry with no donation outputs, or a pick and no order, read the mark as a list)
  const tail = (b) => b === FEDERATION_MARKER || b === OPERATOR_MARKER || b === FRONTEND_MARKER || b === ITEMS_ENTRY_MARKER || b === RESERVE_ENTRY_MARKER || b === ATTEMPT_ENTRY_MARKER || b === COPIED_RUN_ENTRY_MARKER || b === IDENTITY_ENTRY_MARKER || b === BOT_MARKER;
  if (r.at < bytes.length && bytes[r.at] !== PICK_MARKER && bytes[r.at] !== COMMIT_MARKER && !tail(bytes[r.at])) {
    e.donationOutpoints = r.vec(readOutpoint);
    if (!e.donationOutpoints.length) throw new Error('an empty list of donation outpoints is not written: these bytes are not an entry\'s one encoding');
  }
  if (r.at < bytes.length && !tail(bytes[r.at])) {
    const marker = r.u8();
    if (marker === PICK_MARKER) e.pick = r.u8();
    else if (marker === COMMIT_MARKER) e.commit = r.bytes32();
    else throw new Error('these bytes carry something after the entry that is neither a pick nor a move commitment');
    if (marker === PICK_MARKER && r.at < bytes.length && !tail(bytes[r.at])) {
      if (r.u8() !== ORDER_MARKER) throw new Error('these bytes carry something after the pick that is not an order');
      e.limitPrice = r.u32();
      e.orderExpiryMs = r.u64();
    }
  }
  if (r.at < bytes.length && bytes[r.at] === FEDERATION_MARKER) {
    r.u8();
    e.federationId = r.bytes32();
    if (e.federationId.every((b) => b === 0)) throw new Error('an entry names its federation in 32 bytes, not zero');
  }
  if (r.at < bytes.length && bytes[r.at] === OPERATOR_MARKER) {
    r.u8();
    e.operatorId = r.bytes32();
    if (e.operatorId.every((b) => b === 0)) throw new Error('an entry declares its operator in 32 bytes, not zero');
  }
  if (r.at < bytes.length && bytes[r.at] === FRONTEND_MARKER) {
    r.u8();
    e.frontendPk = r.bytes(33);
    if (!isCompressedPoint(e.frontendPk)) throw new Error('an entry names the website that brought it by a 33-byte compressed payout key');
  }
  if (r.at < bytes.length && bytes[r.at] === ITEMS_ENTRY_MARKER) {
    r.u8();
    e.items = r.vec((rr) => ({ itemId: rr.str(), purchaseId: rr.bytes32(), ownerSig: rr.bytes(64) }));
    if (!e.items.length) throw new Error('an empty list of items is not written: these bytes are not an entry\'s one encoding');
  }
  if (r.at < bytes.length && bytes[r.at] === RESERVE_ENTRY_MARKER) {
    r.u8();
    e.reserveOutpoint = readOutpoint(r);
  }
  if (r.at < bytes.length && bytes[r.at] === ATTEMPT_ENTRY_MARKER) {
    r.u8();
    e.attempt = r.u8();
  }
  if (r.at < bytes.length && bytes[r.at] === COPIED_RUN_ENTRY_MARKER) {
    r.u8();
    e.copiedRunRule = r.bytes32();
  }
  if (r.at < bytes.length && bytes[r.at] === IDENTITY_ENTRY_MARKER) {
    r.u8();
    e.identityPubkey = r.bytes32();
    e.identitySig = r.bytes(64);
  }
  if (r.at < bytes.length) {
    if (r.u8() !== BOT_MARKER) throw new Error('these bytes carry something after the entry that is neither its federation, its operator, its website, its items, its reserve lock nor the bot mark (nor the copied-run rule or the identity before it)');
    e.bot = true;
  }
  r.end();
  return e;
}

const entryId = (e) => taggedHash(TAG.entryContract, encodeEntryContract(e));

/**
 * DO THE SHARES OPEN TO THE LOCK'S OWN SECRET? §23.1 step 2 (v4.6.2, F1): "Each
 * signer node verifies its share against the commitments AND THAT THE CONSTANT
 * COMMITMENT A0 EQUALS stake_point, and refuses the entry otherwise."
 *
 * Byte equality of two compressed points is point equality. An entry naming no
 * stake point is refused rather than passed: "no point" must never read as "a
 * point that matched".
 */
function stakePointIsTheHandouts(entry, handout) {
  if (!entry || !(entry.stakePoint instanceof Uint8Array) || entry.stakePoint.length !== STAKE_POINT_BYTES)
    return { ok: false, why: 'that entry names no 33-byte stake point' };
  if (entry.stakePoint.every((b) => b === 0))
    return { ok: false, why: 'that entry names no stake point, so no share can be checked against it' };
  const a0 = handout && Array.isArray(handout.commitments) ? handout.commitments[0] : undefined;
  if (!(a0 instanceof Uint8Array) || a0.length !== STAKE_POINT_BYTES)
    return { ok: false, why: 'that handout publishes no constant commitment A0' };
  for (let i = 0; i < STAKE_POINT_BYTES; i++)
    if (a0[i] !== entry.stakePoint[i])
      return {
        ok: false,
        why: 'the handout\'s A0 is not the entry\'s stake point: these shares open to a '
          + 'different secret than the lock',
      };
  return { ok: true };
}

/**
 * IS THIS ROUND'S RUN LENGTH THE ONE THE SIMULATOR ACTUALLY USES?
 *
 * `blockTicks` is section 6's `player_run_duration` in the unit the core
 * counts in, and the core is where it lives: `rules/gate.js` ends a run
 * `RUN_MISSED` at `BLOCK_TICKS` elapsed ticks, and `genesis.js` writes that
 * same number into the config hash a contract's `network_id` commits to.
 *
 * So the field on the contract is section 6's own words - "echoed for
 * readability; MUST equal genesis_parameters, which network_id commits to. A
 * contract disagreeing with the network it names is invalid" - and this is
 * that check, the same one letter 16 wrote for the committee slot counts.
 *
 * MEASURED BEFORE IT EXISTED: a round naming 9000, one naming 4500 and one
 * naming 1 were all accepted, while the core stopped every run at 9000
 * regardless. The number on the wire meant nothing, and a node bounded batches
 * with it - a second clock disagreeing with the first, which is exactly what
 * letter 21 put the tick in the core to prevent.
 */
//
// AND SINCE M3 R1 R3 (2026-09-15 08:07: several cores at once) "the core" is the ROUND'S core
// under the round's config - handed in as `coreTicks` by whoever resolved it (the signer node's plugins.js) -
// and no longer the truck's BLOCK_TICKS read from its rules: the protocol names no game.
function runLengthIsTheCores(contract, coreTicks) {
  if (!contract || !Number.isInteger(contract.blockTicks))
    return { ok: false, why: 'that round names no run length' };
  if (!Number.isInteger(coreTicks) || coreTicks < 1)
    return { ok: false, why: 'there is no core run length to check that round against' };
  if (contract.blockTicks !== coreTicks)
    return {
      ok: false,
      why: `that round says a run is ${contract.blockTicks} ticks and this core ends one at `
        + `${coreTicks}: a contract disagreeing with the network it names is invalid, and a `
        + 'second clock is not a shorter round',
    };
  return { ok: true, blockTicks: coreTicks };
}

/**
 * THE LAST TICK A RUN MAY CARRY, for an entry that joined at `joinTick`: THE ROUND'S LAST TICK, for every entry.
 *
 * EVERY RUN OF A ROUND ENDS AT THE ROUND'S 82 s (2026-10-04 14:30: "They always end at the 82/90
 * boundary: the run ends at 82 s, the slot at 90 s. A later join does not extend the round. The late joiner has less
 * time"). Ticks are counted from the round's start; an entry joined at tick J carries ticks J .. blockTicks - 1, and its
 * run is blockTicks - J (runTicksForEntry). Before, the last tick was joinTick + blockTicks - 1 - a whole run from the
 * join - which every entry made so far met with joinTick 0, the same tick as now: old rounds replay as they did.
 */
// A DAY ROUND'S RUN HAS ITS OWN CLOCK (kanban #3990, ruling 12010 item 4: "the one departure from the series rule"): `ownClock` true - the
// caller's reading of the round (day-round.js dayRoundOf) - and the run is blockTicks from the join tick, joinTick .. joinTick + blockTicks - 1.
function lastTickOfRun(joinTick, blockTicks, ownClock = false) {
  // The run length is the round's (its contract's blockTicks, checked against its core) - M3 R1 R3.
  if (!Number.isInteger(blockTicks) || blockTicks < 1)
    throw new Error('a run\'s last tick is counted from the round\'s run length, and none was given');
  if (ownClock === true) {
    if (!Number.isInteger(joinTick) || joinTick < 0) throw new Error(`an entry joins at a whole tick, not ${joinTick}`);
    return joinTick + blockTicks - 1;
  }
  if (!Number.isInteger(joinTick) || joinTick < 0 || joinTick >= blockTicks)
    throw new Error(`an entry joins at a tick of the round's run, 0 to ${blockTicks - 1}, not ${joinTick}`);
  return blockTicks - 1;
}

// THE LAST ENTRY OF A LATE-JOIN ROUND (2026-10-04 14:30: "Join closes when 45 s remain. A player who
// would have 45 s or less left must not enter"): remaining is the round clock to its run's end at start + 82 s, so an entry
// is taken only before start + 37 s; at that instant 45 s remain and it is refused. Stricter than the bytes (entry_close
// start + 45 s), which stay as posted: no new series.
const LATE_JOIN_RUN_MS = 82000n;
const LATE_JOIN_LEFT_MS = 45000n;
const LATE_JOIN_LAST_ENTRY_MS = LATE_JOIN_RUN_MS - LATE_JOIN_LEFT_MS;   // 37 000 ms after the start

/** THE RUN AN ENTRY GETS: from its join tick to the round's last tick - blockTicks - joinTick ticks. */
function runTicksForEntry(joinTick, blockTicks, ownClock = false) {
  return lastTickOfRun(joinTick, blockTicks, ownClock) - joinTick + 1;
}


function compare32(a, b) {
  return compareBytes(a, b);
}

/**
 * Warnings a client must show before a player stakes anything.
 *
 * Spec 18A.7: a contract whose rank curve is flat, or whose paying ranks cover
 * most of the field, is one whose safe route is positive expected value. The
 * protocol does not forbid it - balance is not protocol - but a player is
 * entitled to know before paying.
 */
/**
 * THE 5A.5 WINDOWS: is there time to enter this round at all?
 *
 *   entry_open_time == committee_time
 *   start_time      >= committee_time + min_entry_window
 *
 * ENTRY OPENS AT COMMITTEE_TIME, and that is not a policy this contract can
 * set differently: 23.1 encrypts the preimage shares TO the settlement
 * committee, so an entry cannot be constructed before the committee exists.
 * There is no separate `entry_open_time` on this contract and there must not
 * be one - a second field could disagree with `committee_time`, and the spec's
 * own line is an equality, not a range. So the equality holds by construction
 * and what is checked here is the half that can be got wrong: the window
 * AFTER it.
 *
 * A round with no window is not a strict round, it is one nobody can join -
 * the committee appears and the round has already begun.
 */
function roundWindowsAreValid(c) {
  if (!c || typeof c.committeeTimeMs !== 'bigint')
    return { ok: false, why: 'that round names no committee time, so nothing says when entry opens' };
  if (typeof c.startTimeMs !== 'bigint')
    return { ok: false, why: 'that round names no start time' };

  const opensAt = c.committeeTimeMs;
  const earliestStart = opensAt + MIN_ENTRY_WINDOW_MS;
  if (c.startTimeMs < earliestStart)
    return {
      ok: false,
      opensAt,
      why: `that round starts at ${c.startTimeMs} and its committee forms at ${opensAt}, `
        + `leaving ${c.startTimeMs - opensAt}ms to enter where this protocol asks for `
        + `${MIN_ENTRY_WINDOW_MS}`,
    };

  // AND THE LAST LATE JOIN CANNOT BE BEFORE THE FIRST. `entry_close_time` is
  // the end of the same window entry_open_time begins.
  if (typeof c.entryCloseMs === 'bigint' && c.entryCloseMs < opensAt)
    return {
      ok: false,
      opensAt,
      why: `that round closes entry at ${c.entryCloseMs}, before its committee forms at ${opensAt}`,
    };

  // AND ITS OBJECTION WINDOW IS EXACTLY 600 000 ms (§13A, WINDOW-10-SPEC, RULED 2026-10-01 09:40): "A Round
  // Contract whose objection_window_W is not exactly 600000 ms is invalid: a node refuses to open it, list it or take an
  // entry for it." The field was contract-defined with a 10-minute reference and a 6-hour cap; neither stands.
  if (typeof c.objectionWindowMs !== 'bigint')
    return { ok: false, opensAt, why: 'that round names no objection window, so nothing says when a result may become final' };
  // ...OR A HEAD-TO-HEAD ROUND'S 60 s (5 s on a regtest; RULED 2026-11-10, kanban #1398) - which one a round may name is its game's, checked by a node that holds it
  if (!objectionWindowAllowed(c.objectionWindowMs))
    return {
      ok: false,
      opensAt,
      why: `that round's objection window is ${c.objectionWindowMs}ms: the objection window is exactly ${OBJECTION_WINDOW_MS}ms `
        + '(600 s of wall time from the round\'s end, §13A), so the contract is invalid',
    };

  return { ok: true, opensAt, earliestStart };
}

/**
 * DO THE CUSTODY FIELDS SAY WHAT v4.6.2 RULES?
 *
 * Three things the spec states and a contract can get wrong: the expiry is
 * 144 blocks (ruled 2026-09-11, §23.1) - not a number an author tunes; a round
 * that takes a stake into a FEDERATION names which one (§23.6); and every relay
 * is a URL, each once (§13A). Whether the named federation's guardians are
 * bonded census nodes is the client's check against the census, not this one.
 */
const RELAY_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'];

// `manifest`: the round's game's, where the checker knows it - a market's round names its own lock span (lock-expiry.js,
//), every other round the ruled 144
function custodyFieldsAreValid(c, { manifest = null } = {}) {
  if (!c) return { ok: false, why: 'no contract' };
  const span = stakeExpiryFits(c, { manifest });
  if (!span.ok) return span;
  if (!is32(c.federationId)) return { ok: false, why: 'that round names no 32-byte federation_id' };
  const named = federationIsNamed(c);
  if (!named.ok) return named;
  return publicationRelaysAreValid(c);
}

/**
 * DOES A ROUND THAT TAKES A STAKE INTO A FEDERATION SAY WHICH ONE? (§23.6, M3 W7). A zero
 * federation_id on a paying FEDERATION round is unsigned custody - nothing says who holds its
 * stake locks - so such a contract is not a contract: encoding and decoding refuse it, for every
 * builder and for bytes from anywhere. A free round moves no money and names no federation; it
 * passes. Whether the named federation's guardians are bonded census nodes is
 * federationIsBonded, parked with "which guardians".
 */
function federationIsNamed(c) {
  if (!c) return { ok: false, why: 'no contract' };
  if (!(typeof c.stakeMsat === 'bigint' && c.stakeMsat > 0n)) return { ok: true };
  // FROM 2026.0.3 A ZERO federation_id IS "ANY": each entry names the federation its lock is in (takesAnyFederation)
  if (takesAnyFederation(c)) return { ok: true };
  if (!is32(c.federationId) || c.federationId.every((b) => b === 0))
    return {
      ok: false,
      why: 'that round takes a stake into a FEDERATION and names no federation_id, '
        + 'so nothing says who holds its stake locks',
    };
  return { ok: true };
}

/**
 * CAN THIS ROUND'S TRANSCRIPTS BE POSTED ANYWHERE? Every relay a URL, each
 * once (§13A) - and at least one on a round that takes a stake. Since P2 no
 * result is FINAL until the round's settlement signer nodes have posted its
 * transcript to these relays, so a paying round naming none could never settle
 * a stake it took: measured, two daemons opened one, held both players' stakes
 * and were still provisionally final after the window. A free round moves no
 * money and may name none.
 */
/**
 * A ROUND MAY NOT NAME MORE SITTING SEATS THAN ITS OWN POOLS HAVE SLOTS (§22A).
 *
 * 22A pays the node fee to "the round's **sitting seats** - the seats the census seated for this round, its
 * `nodes` - however many there are: two in a 2-of-2, seven in a 5-of-7", and says it again as a warning:
 * "**Not seven census slots when the round is 2-of-2**". A fee lock is sized for the same seats the
 * settlement pays, so a contract that names seven seats on a two-slot round mints a lock divided seven ways
 * and a settlement that pays seven - from a committee of two. The extra shares go to seats that never sat.
 *
 * MEASURED BEFORE THIS EXISTED: `feeLockPays` reads `contract.nodes` and never looks at the slot counts, so a
 * 2-of-2 round naming seven seats answered `pays true, signerNodes 7`. The lock was sized for seven.
 *
 * IT IS AN UPPER BOUND, NOT AN EQUALITY, and that is deliberate. The spec's number is "however many there
 * are", and a slot a census left unfilled is a round with fewer seats than slots - legitimate, and not this
 * rule's business. Only naming MORE seats than the round has slots is the fault 22A warns about, so that is
 * all this refuses.
 */
function sittingSeatsFitTheSlots(c) {
  if (!c) return { ok: false, why: 'no contract' };
  const seats = Array.isArray(c.nodes) ? c.nodes.length : 0;
  const gv = Number.isInteger(c.gameVerifySlots) ? c.gameVerifySlots : 0;
  const st = Number.isInteger(c.settlementSlots) ? c.settlementSlots : 0;
  const slots = Math.max(gv, st);
  // RESERVE SEATS (§5A.7decision A: the contract names the draw): a round may name its draw - two reserves
  // over the seats, 9 for 7 and 3 for 2 (sortition.js drawnForRole) - and its seating certificate says who sits
  const t = slots === 7 ? 5 : slots === 2 ? 2 : Math.floor(slots / 2) + 1;
  const drawn = slots < 1 ? 0 : Math.min(slots + 2, 2 * t - 1);
  if (seats > drawn)
    return { ok: false, seats, slots,
      why: `that round seats ${seats} signer nodes on ${gv}/${st} slots: 22A pays the seats the census `
        + `seated, and a fee lock sized for more of them pays seats that never sat (a round names at most its draw, ${drawn})` };
  return { ok: true, seats, slots, why: '' };
}

function publicationRelaysAreValid(c) {
  if (!c) return { ok: false, why: 'no contract' };
  if (!Array.isArray(c.publicationRelays))
    return { ok: false, why: 'that round names no publication relays list' };
  const seen = new Set();
  for (const relay of c.publicationRelays) {
    let url;
    try { url = new URL(relay); } catch { url = null; }
    if (!url || !RELAY_SCHEMES.includes(url.protocol))
      return { ok: false, why: `publication relay ${JSON.stringify(relay)} is not an http(s) or ws(s) URL` };
    if (seen.has(relay)) return { ok: false, why: `publication relay ${relay} is named twice` };
    seen.add(relay);
  }
  if (c.stakeMsat > 0n && !c.publicationRelays.length)
    return {
      ok: false,
      why: 'that round takes a stake and names no publication relay: none of its results can become '
        + 'final (§13A), so no stake in it could ever settle',
    };
  return { ok: true };
}

/**
 * WHAT A CLIENT WARNS ABOUT BEFORE ANYONE STAKES. The engine's own: a flat rank curve (§18A.7) and a min_score that is a
 * danger rule. THE GAME'S FIELDS ARE THE GAME'S TO JUDGE: `gameWarnings` is the round's game's own check of
 * the fields only it reads - nextblock's `roundWarnings` (exposure ignored, a degenerate time factor) - appended here.
 */
function contractWarnings(c, gameWarnings = null) {
  const out = [];
  // Integer comparison, not a quotient. This is only a client warning and a
  // float here would change nothing - which is exactly why it is worth not
  // writing: a division on a money-shaped number is a habit, and the next one
  // will be somewhere it matters.
  // A ROUND WITH NO RANK CURVE (an attested market, §0A.7a: rank 0 of 0) is not flat - it has none
  if (c.rankDenominator > 0 && Math.imul(c.rankNumerator, 100) >= Math.imul(c.rankDenominator, 95))
    out.push('flat_rank_curve');
  // min_score is in the score's unit, 1e-5 points (constants.js SCORE_SCALE): a floor above 100 points is a danger rule
  if (c.minScore > 0 && c.minScore > 100 * SCORE_SCALE) out.push('minimum_score_is_a_danger_rule');
  if (typeof gameWarnings === 'function') out.push(...gameWarnings(c));
  return out;
}

/**
 * THE FEDERATION AN ENTRY'S LOCKS ARE IN (2026.0.3): on a round that takes any federation (takesAnyFederation) the
 * one the entry names - an entry naming none is refused; on any other round the round's own - an entry naming another is
 * refused. Answers { ok, federationId } or { ok: false, why }. Which federations a seat takes is the seat's (OPEN, bonded).
 */
function entryFederation(round, entry) {
  if (!round || !entry) return { ok: false, why: 'no round or no entry' };
  const named = entry.federationId instanceof Uint8Array && entry.federationId.length === 32 && !entry.federationId.every((b) => b === 0) ? entry.federationId : null;
  if (takesAnyFederation(round)) {
    if (!named) return { ok: false, why: 'that round takes a lock in any federation, and the entry names none: it says where its locks are (2026.0.3)' };
    return { ok: true, federationId: named };
  }
  if (!is32(round.federationId) || round.federationId.every((b) => b === 0)) return { ok: false, why: 'that round names no federation, so its stake is not a lock' };
  if (named && !bytesEqual(named, round.federationId))
    return { ok: false, why: 'that entry names another federation than its round\'s, which takes one federation only' };
  return { ok: true, federationId: round.federationId };
}

return { ATTEMPT_ENTRY_MARKER, BOT_MARKER, COMMIT_MARKER, COPIED_RUN_ENTRY_MARKER, CREATOR_MARKER, CREATOR_VERSION, ENTRY_ITEMS_MAX, EVENT_LABEL_MAX_BYTES, EVENT_MARKER, EVENT_OUTCOMES_MAX, EVENT_QUESTION_MAX_BYTES, EVENT_VERSION, FEDERATION_MARKER, FRONTEND_MARKER, IDENTITY_ENTRY_MARKER, ITEMS_ENTRY_MARKER, LATE_JOIN_LAST_ENTRY_MS, LATE_JOIN_LEFT_MS, LATE_JOIN_RUN_MS, MARKET_KIND_BYTE, MARKET_KIND_MARKER, OPERATOR_MARKER, ORDER_MARKER, PICK_MARKER, RESERVE_ENTRY_MARKER, RULES_MARKER, SOURCE_ROUND_MARKER, STAKE_POINT_BYTES, contractEventFits, contractEventTail, contractIsForThisBuild, contractWarnings, custodyFieldsAreValid, decodeEntryContract, decodeRoundContract, encodeEntryContract, encodeRoundContract, entryFederation, entryId, entryItemDigest, federationIsNamed, idBodyOf, lastTickOfRun, publicationRelaysAreValid, roundId, roundWindowsAreValid, runLengthIsTheCores, runTicksForEntry, seriesRoundIdOf, sittingSeatsFitTheSlots, stakePointIsTheHandouts };
})();
__m["packages/arena-protocol/src/payout.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The payout table. Pure, and identical in node, client and replayer.
//
// Millisatoshi BigInt throughout. No float goes anywhere near money - not for
// a share, not for a rank weight, not for a percentage. Every division here is
// integer division with an explicit remainder, and the remainder is then
// distributed by a rule rather than dropped.

const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash, bytesToBigInt } = __m["packages/arena-protocol/src/hash.js"];
const { toHex, compareBytes } = __m["packages/arena-protocol/src/bytes.js"];
const { TAG, TYPE_PAYOUT_TABLE, PROTOCOL_VERSION, speaksVersion, saltsTies, splitsTies } = __m["packages/arena-protocol/src/constants.js"];

const DELIVERED = 'DELIVERED';
const FAILED = 'FAILED';
const FORFEIT = 'FORFEIT';
const VOID = 'VOID';

/**
 * An entry that never left the door.
 *
 * Section 14's ladder names both - "VOID / ENTRY_VOID (refund; reachable only
 * from PROVISIONAL)" - and section 18 gives them one pool rule: "VOID and
 * ENTRY_VOID entries neither contribute to nor draw from the pool." 23.2 gives
 * them one hold: do nothing, it expires, the wallet is refunded.
 *
 * So they behave alike everywhere money is counted, and they are still two
 * words, because they say different things about what happened. VOID is a
 * round that was played and could not be settled; ENTRY_VOID is an entry that
 * never activated - section 16: "before stake commitment: no financial entry
 * exists; no loss". Writing the second as the first would record a round
 * nobody played.
 */
const ENTRY_VOID = 'ENTRY_VOID';

/** The two words that mean the stake goes home and the pool never sees it. */
const REFUNDS = [VOID, ENTRY_VOID];
const isRefund = (outcome) => REFUNDS.includes(outcome);

/**
 * F′: F WITH THE STAKES THE FEDERATION NO LONGER HOLDS READ AS REFUNDED (RULED 2026-11-06, kanban #1146 A). A loser's stake lock that is gone before the
 * settlement - spent by a forfeit, or run out and refunded to its player - cannot be claimed, so its entry leaves the pool as a refunded one does: the
 * same table code then makes F′, and every seat that reads the same gone locks builds the same bytes. `gone` is a Set of player key hex (or a Map /
 * array of them). THE ONE COPY: the settlement's table (lock-settlement.js through settlement.js planOf) and offence (b)'s real loss (slash.js
 * namedClaimLosses) both read F′ from here. An entry already a refund stays as it is.
 */
function withGoneStakes(entries, gone) {
  const keys = gone instanceof Set ? gone : new Set(gone instanceof Map ? gone.keys() : (gone || []));
  if (!keys.size) return entries;
  const hexOf = (k) => (k instanceof Uint8Array ? toHex(k) : String(k).toLowerCase());
  return entries.map((e) => (e && !isRefund(e.outcome) && keys.has(hexOf(e.pubkey || e.playerPubkey)) ? { ...e, outcome: ENTRY_VOID, stakeGone: true } : e));
}

/**
 * WHAT OF AN ENTRY'S STAKE IS GAME MONEY, AND THIS IS THE ONLY PLACE THAT SAYS.
 *
 * 22A, "Collection: inclusive in the stake (changed)": wallet commitment 100
 * sat, node fee 2, donation 2, "net game stake 96 sat -> the pool". "'Play for
 * 100' now means 100 leaves the wallet." So `stakeMsat` is the commitment -
 * the one number the player approves - and the fee and the donation come OUT
 * of it. What is left is what the stake lock holds, what a loser's claim
 * puts in the pool, what a qualifier's returned lock hands back, and what a
 * qualifier's share is weighted by.
 *
 * Until 6e this repo read 18's older sentence instead - fees "charged on top
 * of the stake" - and the net stake did not exist: a loser who had donated 2%
 * credited the pool with 100000 msat where 96000 was game money, and the hold
 * invoice for the net was refused. The spec keeps the fee and the donation OUT
 * of the pool wallet (23.5: "paid from separate entry-time commitments"), and
 * a DELIVERED hold is cancelled back to its player (23.2), so a hold for the
 * whole commitment would hand every winner their own fee back.
 *
 * ALL THREE NUMBERS ARE REQUIRED. An entry with no fee or no donation named is
 * refused rather than read as zero, because zero is exactly the on-top reading
 * coming back through a missing field.
 */
// A FREE ROUND IS THREE ZEROS, NOT THREE MISSING FIELDS. Every entry the door
// takes is decoded from signed bytes, so its three amounts are BigInt whether
// the round asks 0 or 100000; the free round the owner photographed refused at
// 11:15 was a daemon started between two edits, when the fee rule already
// asked for the donation and the door did not yet pass it. Coercing a missing
// or numeric amount to BigInt here would hide exactly that kind of wiring
// fault - and a float stake is refused outright, as it always was.
function netStakeMsat(e) {
  if (!e || typeof e.stakeMsat !== 'bigint' || typeof e.feeMsat !== 'bigint'
      || typeof e.donationMsat !== 'bigint')
    throw new Error('stakes must be BigInt millisatoshi, and an entry names its stake, its fee '
      + 'and its donation: the net stake is the first less the other two (22A)');
  const stake = e.stakeMsat;
  const fee = e.feeMsat;
  const donation = e.donationMsat;
  if (stake < 0n || fee < 0n || donation < 0n)
    throw new Error('a stake, a fee and a donation cannot be negative');
  const net = stake - fee - donation;
  if (net < 0n)
    throw new Error(`a fee of ${e.feeMsat} and a donation of ${e.donationMsat} come out of a `
      + `stake of ${e.stakeMsat}, and cannot come to more than it`);
  return net;
}

/**
 * Rank weights as EXACT INTEGERS.
 *
 * The curve is geometric with r = 3/4 (spec 18A.4). Written as a float it
 * would be 0.75^(i-1), which is unrepresentable and would put rounding
 * between two nodes' payout tables. Multiplied through by 4^(K-1) it becomes
 *
 *     w_i = 3^(i-1) * 4^(K-i)
 *
 * which is an integer, sums exactly, and gives identical shares everywhere.
 */
function rankWeights(k) {
  if (k <= 0) return [];
  const w = [];
  for (let i = 1; i <= k; i++) w.push(3n ** BigInt(i - 1) * 4n ** BigInt(k - i));
  return w;
}

/** K = ceil(qualifiers / 4), at least one. Spec 18A.4. */
const payingRanks = (qualifiers) =>
  qualifiers <= 0 ? 0 : Math.max(1, Math.ceil(qualifiers / 4));

/**
 * The order leftover millisatoshi are handed out in.
 *
 * Deterministic and unguessable in advance: ascending H(round_id || pubkey).
 * Dropping the remainder instead would break the sum invariant below, and
 * giving it to the top rank would be a silent extra prize.
 */
const remainderKey = (roundId, pubkey) => {
  const w = new Writer();
  w.bytes32(roundId);
  w.bytes32(pubkey);
  return bytesToBigInt(taggedHash(TAG.remainder, w.finish()));
};
function remainderOrder(roundId, entries) {
  return entries
    .map((e) => ({ e, key: remainderKey(roundId, e.pubkey) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((x) => x.e);
}

/**
 * computePayoutTable
 *
 * `entries` carry: pubkey (32 bytes), the entry's own stakeMsat, feeMsat and
 * donationMsat (BigInt), outcome, score. Every amount below is the NET stake
 * (`netStakeMsat`); the commitment itself appears nowhere in the table.
 * Returns a payout per entry plus the pool that produced it.
 *
 * The invariant at the end is the whole point of the function. If it does not
 * hold the node REFUSES TO SIGN rather than signing something inconsistent -
 * one assertion that catches a whole class of mistakes for free.
 */
/**
 * A QUALIFIER (§18): DELIVERED and score >= min_score. One rule, read by the
 * payout table, by the preimage release and by the forfeit (W5b) - a Delivered
 * run below the score is not a qualifier; it keeps its stake by the refund.
 */
const isQualifier = (e, minScore = 0) => e.outcome === DELIVERED && e.score >= minScore;

/**
 * TOP-N PRIZE SPLITS (feature 3; manifest.js PAYOUT_RULE.TOP_SPLIT). A replayed game's manifest may pay its
 * pot by fixed shares over its top places instead of §18A's curve - [10000] winner takes all, [5000, 3000, 2000] the
 * classic 50/30/20. The shares are basis points of the pot: 1 to PAYOUT_SHARES_MAX of them, each a whole number of at
 * least 1, none above the place before it (a lower place is never paid more than a higher one), together exactly
 * PAYOUT_SHARES_TOTAL - so no basis point is left for anyone to keep, and none is invented. One rule, read by the
 * manifest's encoder (what a developer may sign) and by `computePayoutTable` (what a table may be computed with).
 */
const PAYOUT_SHARES_MAX = 10;
const PAYOUT_SHARES_TOTAL = 10000;
function payoutSharesFit(shares) {
  if (!Array.isArray(shares) || shares.length < 1 || shares.length > PAYOUT_SHARES_MAX)
    return { ok: false, why: `a top split names 1 to ${PAYOUT_SHARES_MAX} shares` };
  for (let i = 0; i < shares.length; i++) {
    const s = shares[i];
    if (!Number.isInteger(s) || s < 1 || s > PAYOUT_SHARES_TOTAL)
      return { ok: false, why: `a top split's share is a whole number of basis points, 1 to ${PAYOUT_SHARES_TOTAL}; place ${i + 1} names ${s}` };
    if (i > 0 && s > shares[i - 1])
      return { ok: false, why: `a top split never pays a lower place more: place ${i + 1} names ${s} bps after ${shares[i - 1]}` };
  }
  const sum = shares.reduce((t, s) => t + s, 0);
  if (sum !== PAYOUT_SHARES_TOTAL) return { ok: false, why: `a top split's shares come to ${PAYOUT_SHARES_TOTAL} bps (the whole pot); these come to ${sum}` };
  return { ok: true };
}

// `payoutShares`: the round's game's top split (manifest.js payoutSharesOf), or null for §18A's rank curve - the default,
// so every caller that names none computes exactly the table it always did.
// `protocolVersion`: the round contract's version. From TIE_SALT_VERSION (29) equal scores are ordered by H(round_id || pubkey), the
// remainder rule's key (kanban #1614); below it, or unnamed, by the bare key as every round already played was.
function computePayoutTable({ roundId, entries, minScore = 0, payoutShares = null, protocolVersion = null }) {
  if (payoutShares !== null && payoutShares !== undefined) {
    const fit = payoutSharesFit(payoutShares);
    if (!fit.ok) throw new Error(fit.why);
  }
  const split = payoutShares !== null && payoutShares !== undefined;
  const net = new Map(entries.map((e) => [e, netStakeMsat(e)]));

  const activated = entries.filter((e) => !isRefund(e.outcome));
  const pool = activated
    .filter((e) => e.outcome === FAILED || e.outcome === FORFEIT)
    .reduce((s, e) => s + net.get(e), 0n);

  // Qualification is generous on purpose: a cautious player keeps their stake
  // and simply does not place. Disqualifying them would move their stake into
  // the pool, which is a levy on a legal strategy rather than balance.
  // TIES (kanban #1614): from protocol 29 decided by the same rule the remainder uses, H(round_id || pubkey), so the
  // order is neither the order the entries arrived in nor a key the player ground to win every tie; below 29 by the bare
  // key, as the rounds already played were settled
  const salted = saltsTies(protocolVersion);
  const tieKey = salted ? new Map(entries.map((e) => [e, remainderKey(roundId, e.pubkey)])) : null;
  const qualifiers = activated
    .filter((e) => isQualifier(e, minScore))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (salted) {
        const ka = tieKey.get(a), kb = tieKey.get(b);
        if (ka !== kb) return ka < kb ? -1 : 1;
      }
      return compareBytes(a.pubkey, b.pubkey);
    });

  // WHOSE STAKE ACTUALLY ENTERS THE POT.
  //
  // Not every activated entry. A delivered player below the score "keeps their
  // stake and simply does not place" - the comment above has always said so -
  // and the table paid them ZERO, which with a settled hold is the operator
  // keeping it. With no loser in the round the pool is empty, the check below
  // was skipped, and nothing noticed. They are excluded from the pot instead:
  // their lock returns to them and the money never leaves them.
  //
  // This set is returned, so `lockActions` (lock-action.js) cannot decide it differently.
  // Two places deciding which stakes move is two places to get it wrong.
  const keepsTheirStake = (e) => e.outcome === DELIVERED && e.score < minScore;
  const settling = activated.filter((e) => !keepsTheirStake(e));

  const payouts = new Map();
  for (const e of activated) payouts.set(e, 0n);
  for (const e of qualifiers) payouts.set(e, net.get(e));       // net stake back

  // THE PAYING PLACES: §18A's K = ceil(qualifiers / 4) under the curve; under a top split, its places - or every
  // qualifier, when fewer qualified than it has places
  const k = split ? Math.min(payoutShares.length, qualifiers.length)
    : Math.min(payingRanks(qualifiers.length), qualifiers.length);

  // 22A'S NET-STAKE WEIGHTING (M3.2-6e, ruled 2026-09-13, pick A). With an
  // inclusive donation "players no longer contribute equally", and left there
  // "donating would be rewarded twice". So within the paying ranks a player's
  // weight is its §18A rank weight TIMES its own net stake, the pool is split
  // in proportion to those weights - each share floored - and the leftover goes
  // out by §18A.6's rule, ascending H(round_id || pubkey), unchanged. The pool
  // is spent exactly.
  //
  // WITH EVERY NET EQUAL THE NET CANCELS EXACTLY: floor(pool*w*n / (W*n)) is
  // floor(pool*w / W), so such a table is byte-identical to the unweighted one
  // and no round played with no donation moves.
  //
  // THE LIMIT, ACCEPTED: with one paying rank - every round of four qualifiers
  // or fewer - the winner takes the whole pool whatever it donated; "no double
  // reward for donating" bites only when two or more ranks pay.
  //
  // Measured before (TASKBOOK, 6e): qualifiers with different nets were refused
  // and every hold expired - one 2% donor, and the pool got 0 of the loser's
  // 98000 msat.
  //
  // A TOP SPLIT IS THE SAME ARITHMETIC WITH ITS SHARES FOR THE CURVE: place i's weight is its share in bps
  // times its own net stake, so 22A's pick A holds for it unchanged (no double reward for donating; with every net equal
  // the net cancels and the pot is split exactly by the shares), the floors and the leftover go exactly as above, and the
  // pot is spent exactly.
  //
  // FEWER QUALIFIERS THAN PLACES: the unused places' shares go to the qualifiers PRO RATA TO THEIR OWN SHARES - the
  // weights are renormalised over the places filled, so [5000, 3000, 2000] with two qualifiers pays 5000/8000 and
  // 3000/8000 of the pot (62.5 % / 37.5 %), and with one, the whole pot. Picked over the alternatives because it is no
  // second rule (the same weighted split, over fewer places), it keeps the order of the places (a higher place still never
  // gets less), and it hands out the whole pot with no share left for an operator to keep; "unused shares to the winner"
  // would be a silent extra prize for first place, and "unused shares split evenly" would bend the proportions between
  // the places the developer signed.
  const weights = (split ? payoutShares.slice(0, k).map((s) => BigInt(s)) : rankWeights(k))
    .map((w, i) => w * net.get(qualifiers[i]));
  const total = weights.reduce((s, w) => s + w, 0n);

  // A TIE AT A PAID PLACE IS ONE SHARE, SPLIT EVENLY (kanban #2687, ruling #2776, protocol 31): see evenTieShares below
  let reserveMsat = 0n;
  if (splitsTies(protocolVersion)) {
    const even = evenTieShares({ roundId, qualifiers, k, pool, net, split, payoutShares });
    if (even) {
      for (const [e, share] of even.shares) payouts.set(e, payouts.get(e) + share);
      reserveMsat = even.reserveMsat;
      const paid31 = [...payouts.values()].reduce((s, v) => s + v, 0n);
      const staked31 = settling.reduce((s, e) => s + net.get(e), 0n);
      if (qualifiers.length > 0 && paid31 + reserveMsat !== staked31)
        throw new Error(`payout invariant broken: paid ${paid31} and ${reserveMsat} to the reserves against staked ${staked31}`);
      return { pool, qualifiers: qualifiers.length, payingRanks: even.payingRanks, settling, activated, reserveMsat,
        table: activated.map((e) => ({ pubkey: e.pubkey, amountMsat: payouts.get(e) })) };
    }
  }

  let handed = 0n;
  if (total > 0n && pool > 0n) {
    for (let i = 0; i < k; i++) {
      const share = (pool * weights[i]) / total;              // floor
      payouts.set(qualifiers[i], payouts.get(qualifiers[i]) + share);
      handed += share;
    }
    // whatever the floors left behind, one millisatoshi at a time
    let left = pool - handed;
    if (left > 0n) {
      const order = remainderOrder(roundId, qualifiers.slice(0, k));
      for (let i = 0; left > 0n; i = (i + 1) % order.length) {
        payouts.set(order[i], payouts.get(order[i]) + 1n);
        left -= 1n;
      }
      handed = pool;
    }
  }

  const paid = [...payouts.values()].reduce((s, v) => s + v, 0n);
  const staked = settling.reduce((s, e) => s + net.get(e), 0n);

  // The fee and the donation come out of the commitment before anything here
  // (22A), so the equality is over NET stakes and neither appears in it. It
  // no longer waits for a non-empty pool: an empty one was where the cautious
  // player's stake went missing.
  if (qualifiers.length > 0 && paid !== staked)
    throw new Error(`payout invariant broken: paid ${paid} against staked ${staked}`);

  return {
    pool,
    qualifiers: qualifiers.length,
    payingRanks: k,
    settling,
    activated,
    reserveMsat: 0n,
    table: activated.map((e) => ({ pubkey: e.pubkey, amountMsat: payouts.get(e) })),
  };
}

/**
 * THE PAID PLACES WITH TIES SPLIT EVENLY (protocol 31, kanban #2687, ruling #2776): `qualifiers` in place order (score first). Entries tied on
 * score are one group; a group that reaches a paid place (one of the first `k`) occupies its places p..p+n-1 and shares the sum of their weights -
 * the places past k weigh nothing - EQUALLY: no order among its members is ever computed. 22A's net weighting is kept order-free: a place's
 * weight times its occupant's net stake for an untied place, and for a group the mean of its places' weights times the sum of its members'
 * nets. Each untied place's and each group's share is floored; a group's share is divided by its size and the odd msat of that division goes
 * to the protocol reserves; what the floors leave goes as before by H(round_id || pubkey), over the untied paid places only (to the reserves
 * when every paid place is in a tie). Answers null when no paid place is tied (the table is then exactly the protocol-29 one).
 */
function evenTieShares({ roundId, qualifiers, k, pool, net, split, payoutShares }) {
  if (k === 0 || pool <= 0n) return null;
  const groups = [];
  for (let i = 0; i < qualifiers.length;) {
    let j = i + 1;
    while (j < qualifiers.length && qualifiers[j].score === qualifiers[i].score) j++;
    if (i < k) groups.push({ from: i, members: qualifiers.slice(i, j) });
    i = j;
  }
  if (!groups.some((g) => g.members.length > 1)) return null;
  const placeW = split ? payoutShares.slice(0, k).map((s) => BigInt(s)) : rankWeights(k);
  const wAt = (p) => (p < k ? placeW[p] : 0n);
  // weights over a common scale L (the least common multiple of the group sizes), so a group's mean place weight stays whole
  const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
  const L = groups.reduce((l, g) => { const n = BigInt(g.members.length); return (l * n) / gcd(l, n); }, 1n);
  const units = groups.map((g) => {
    const n = BigInt(g.members.length);
    let sumW = 0n; for (let p = g.from; p < g.from + g.members.length; p++) sumW += wAt(p);
    const nets = g.members.reduce((s, e) => s + net.get(e), 0n);
    return { g, n, weight: (sumW * (L / n)) * nets };
  });
  const total = units.reduce((s, u) => s + u.weight, 0n);
  if (total <= 0n) return null;
  const shares = new Map();
  let handed = 0n, reserveMsat = 0n;
  const untied = [];
  for (const u of units) {
    const share = (pool * u.weight) / total;
    handed += share;
    if (u.n === 1n) { shares.set(u.g.members[0], share); untied.push(u.g.members[0]); continue; }
    const each = share / u.n;
    for (const e of u.g.members) shares.set(e, each);
    reserveMsat += share - each * u.n;   // the odd msat of the tie's division: the reserves', no player's
  }
  let left = pool - handed;
  if (left > 0n) {
    const paidUntied = untied.filter((e) => wAt(qualifiers.indexOf(e)) > 0n);
    if (!paidUntied.length) { reserveMsat += left; left = 0n; }
    else {
      const order = remainderOrder(roundId, paidUntied);
      for (let i = 0; left > 0n; i = (i + 1) % order.length) { shares.set(order[i], shares.get(order[i]) + 1n); left -= 1n; }
    }
  }
  const payingRanks = Math.max(k, ...groups.map((g) => g.from + g.members.length));
  return { shares, reserveMsat, payingRanks };
}

/**
 * THE TABLE AS BYTES, so a node can sign one thing and a stranger can check
 * the same thing years later.
 *
 * §20 fixes `F` and says "nodes sign the payout-table hash" - it does not fix
 * the bytes that hash is taken over. `TYPE_PAYOUT_TABLE` was reserved for this
 * object before anything used it, so filling that slot is the same move the
 * objection made when the spec gave a field list and no encoding: the layout
 * is written down here rather than left for two implementations to guess at
 * differently.
 *
 * THE ROUND IS IN IT. Without it a table is a list of amounts that could
 * belong to any round with the same players, and a signature over it would
 * carry across rounds - which is exactly the replay a tagged hash exists to
 * stop one level down.
 *
 * THE ORDER IS THE TABLE'S OWN. `computePayoutTable` returns rows in
 * `activated` order, which is the caller's entry order, so it is sorted here
 * by pubkey: two honest nodes handed the same entries in a different order
 * must sign the same bytes, or `F` being deterministic buys nothing.
 */
function encodePayoutTable({ roundId, table }) {
  const w = new Writer();
  w.u8(TYPE_PAYOUT_TABLE);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(roundId);
  const rows = [...table].sort((a, b) => compareBytes(a.pubkey, b.pubkey));
  w.vec(rows, (row, ww) => {
    ww.bytes32(row.pubkey);
    ww.u64(row.amountMsat);
  });
  return w.finish();
}

function decodePayoutTable(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_PAYOUT_TABLE) throw new Error('not a payout table');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const roundId = r.bytes32();
  const table = r.vec((rr) => ({ pubkey: rr.bytes32(), amountMsat: rr.u64() }));
  if (r.at !== bytes.length) throw new Error('trailing bytes after the payout table');
  return { roundId, table };
}

/** What §20's "nodes sign the payout-table hash" means, in bytes. */
const payoutTableId = (t) => taggedHash(TAG.payoutTable, encodePayoutTable(t));

// Exported because `interest.js` needs the same total order over ids, and a
// second copy of a comparator is a second place for it to drift - the reason
// `slotsForRole` imports 22A's pool mapping rather than restating it.


/**
 * WHAT AN ENTRY BECOMES WHEN THE COMMITTEE COULD NOT AGREE.
 *
 * Section 13C's no-quorum rule, and its asymmetry is the whole of it: "a
 * player cannot manufacture a refund by causing disagreement, because the only
 * way a player can cause it is equivocation, and equivocation forfeits.
 * Everything else that goes wrong is the infrastructure's fault and refunds."
 *
 *   a result with 5-of-7            the committee agreed; this rule does not
 *                                   apply and says so rather than guessing
 *   a proven fork, no quorum        FORFEIT. The stake joins the loser pool.
 *   no proof, no quorum             VOID. The entry is excluded from the pool
 *                                   and from the payout table, and the stake
 *                                   goes back.
 *
 * THE PROOF IS TAKEN AS ALREADY CHECKED, and that is deliberate rather than
 * lax: `provesEquivocation` verifies signatures and needs a curve, this
 * package carries none, and a decision that re-verified would need one here.
 * The caller passes what it has verified - a node that publishes a proof has
 * verified it, and a caller that passes `true` on an unchecked object has
 * forfeited somebody's stake on its own say-so.
 *
 * PLAYER_LOST IS NOT A WORD HERE. FORFEIT already names the case where the
 * player's own conduct costs the stake, and a synonym would be a second word
 * for one outcome and a second place to get it wrong.
 */
function noQuorumOutcome({ signatures, needed, equivocationProven, state }) {
  if (!Number.isInteger(signatures) || signatures < 0)
    throw new Error('signatures is a count of committee members, and cannot be negative');
  if (!Number.isInteger(needed) || needed <= 0)
    throw new Error('the threshold is a positive count of committee members');

  // A FINAL RESULT CANNOT BE VOIDED, AND THIS IS WHERE THAT IS SAID.
  //
  // Section 14's ladder: "PROVISIONAL -> VOID / ENTRY_VOID (refund; REACHABLE
  // ONLY FROM PROVISIONAL)", and its opening line: "once a player's result is
  // FINAL, later infrastructure failure does not erase it."
  //
  // Measured before this refusal existed: a result that five committee members
  // had signed, whose objection window had closed, answered FINAL - and this
  // function, asked afterwards with a low count, answered VOID. Both were
  // right on their own and nothing crossed them, so a settled round could be
  // refunded after the fact. That is the escape hatch section 14 exists to
  // shut, and it is the operator's as much as the player's: a node that went
  // quiet after finality could unmake a loss.
  if (state === 'FINAL')
    return {
      outcome: null,
      why: 'that result is already FINAL, and a later failure does not erase it: '
        + 'VOID is reachable only from PROVISIONAL',
    };

  if (signatures >= needed)
    return { outcome: null, why: `the committee agreed: ${signatures} of ${needed}` };

  if (equivocationProven === true)
    return {
      outcome: FORFEIT,
      why: `no quorum at ${signatures} of ${needed}, and the player signed two `
        + 'chains: 13B forfeits the entry',
    };

  return {
    outcome: VOID,
    why: `no quorum at ${signatures} of ${needed}, and nothing shows the player `
      + 'caused it: the fault is the operator side and the stake goes back',
  };
}

/**
 * 5-of-7, the threshold on both preimage shares and settlement signatures. What each outcome does to its stake lock
 * under it is lock-action.js (§23.2): the hold invoice's vocabulary that stood here - its three actions and their wire
 * bytes, its settle-or-cancel split, its state machine and its invoice check - is deleted with the custody it served
 * (§23.6, RULED 2026-09-22 22:59; cut 6b, RULED 2026-09-24).
 */
const SETTLEMENT_THRESHOLD = 5;

return { DELIVERED, ENTRY_VOID, FAILED, FORFEIT, PAYOUT_SHARES_MAX, PAYOUT_SHARES_TOTAL, REFUNDS, SETTLEMENT_THRESHOLD, VOID, compareBytes, computePayoutTable, decodePayoutTable, encodePayoutTable, isQualifier, isRefund, netStakeMsat, noQuorumOutcome, payingRanks, payoutSharesFit, payoutTableId, rankWeights, remainderOrder, withGoneStakes };
})();
__m["packages/arena-protocol/src/tick.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TIME, IN THE ONLY UNIT THE SIMULATION HAS.
//
// The round contract measures a round in TIME - `startTimeMs`, `entryCloseMs`,
// `objectionWindowMs`, and section 6's `player_run_duration // T_run` with the
// worked example at "T_run: 3 minutes" - while the transcript, the
// checkpoints, the ghosts and `blockTicks` all count TICKS. Nothing converted
// between them, which is why the CLTV floor of 15 and the run length of 19 are
// both parked: "the round contract measures its length in TICKS and an HTLC in
// TIME, and the protocol defines no tick rate to convert between them."
//
// THE RATE IS THE NETWORK'S, STATED HERE (2026-10-07: "Engine states the tick rate; a nextblock
// test checks the core matches"). It was imported from the core - the one game - and the engine imports no game now. A
// game runs at this rate or it cannot be a game of this network: nextblock/test/engine-shared.test.js holds the core's
// TICK_DT and ticks per second to these three numbers, so the two still cannot drift - the check moved from an import
// to a test.
//
// TICK_DT is 1092 in Q16.16 (1092 / 65536 s a tick, 60.0147 ticks a second); ticks per second is ONE / TICK_DT.
const TICK_DT = 1092;
const TICKS_PER_SECOND_NUM = 65536;
const TICKS_PER_SECOND_DEN = TICK_DT;


/**
 * MILLISECONDS PER TICK, AS A REDUCED INTEGER RATIO.
 *
 *     TICK_DT / ONE seconds  =  1092 / 65536 s  =  1092000 / 65536 ms
 *                            =  34125 / 2048 ms   (exactly, after gcd)
 *
 * Derived, not typed: the numerator and denominator come out of the core's own
 * two numbers and a thousand, so there is no third literal here that could
 * drift away from the tick it was written for. Reduced once at load, because
 * the reduction is what keeps every product below the range where a caller
 * might be tempted to narrow it.
 */
const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
const MS_NUM_RAW = BigInt(TICKS_PER_SECOND_DEN) * 1000n;
const MS_DEN_RAW = BigInt(TICKS_PER_SECOND_NUM);
const G = gcd(MS_NUM_RAW, MS_DEN_RAW);

/** One tick is `MS_PER_TICK_NUM / MS_PER_TICK_DEN` milliseconds, exactly. */
const MS_PER_TICK_NUM = MS_NUM_RAW / G;
const MS_PER_TICK_DEN = MS_DEN_RAW / G;

const whole = (v, what) => {
  const n = typeof v === 'bigint' ? v : BigInt(v);
  if (n < 0n) throw new RangeError(`${what} cannot be negative: ${n}`);
  return n;
};

/**
 * TICKS TO SECONDS, EXACTLY, IN THE CORE'S OWN Q16.16.
 *
 * The only conversion with no remainder anywhere: a tick IS `TICK_DT` of these
 * units, so a count of ticks is a multiplication and nothing is lost. Every
 * other unit below has to divide, and dividing is where a clock starts lying.
 */
function secondsQ16ForTicks(ticks) {
  return whole(ticks, 'a tick count') * BigInt(TICK_DT);
}

/**
 * TICKS TO MILLISECONDS: the whole milliseconds, and the part that is left.
 *
 * `10800n` ticks is 179956 ms and 112/2048 of a millisecond - 179.9560546875
 * seconds - and not the three minutes anyone would assume. The remainder is
 * RETURNED rather than rounded away, because a millisecond dropped per call is
 * how a run and the invoice that covers it end up disagreeing about when the
 * round is over, and `exact` says outright whether anything was dropped.
 */
function msForTicks(ticks) {
  const total = whole(ticks, 'a tick count') * MS_PER_TICK_NUM;
  const ms = total / MS_PER_TICK_DEN;
  const remainder = total - ms * MS_PER_TICK_DEN;
  return { ms, remainder, divisor: MS_PER_TICK_DEN, exact: remainder === 0n };
}

/**
 * MILLISECONDS TO TICKS: floor, and the leftover named as a fraction of a tick.
 *
 * FLOOR AND NOT ROUND. Three minutes is 10802.637 ticks: rounding gives 10803,
 * which is a tick of run nobody simulated, and a round whose last tick exists
 * only in the contract is a round whose transcript is short by one - a
 * disagreement between two honest nodes with nothing to arbitrate it. Floor
 * always lands inside the time available, and the 0.637 that is left comes
 * back as `remainder / divisor` so a caller can see it rather than discover it.
 *
 * The remainder is a fraction of ONE TICK, not a duration in some third unit:
 * inventing a unit here would be inventing a clock here.
 */
function ticksForMs(ms) {
  const total = whole(ms, 'a duration in milliseconds') * MS_PER_TICK_DEN;
  const ticks = total / MS_PER_TICK_NUM;
  const remainder = total - ticks * MS_PER_TICK_NUM;
  return { ticks, remainder, divisor: MS_PER_TICK_NUM, exact: remainder === 0n };
}

/**
 * AND WHEN A CALLER NEEDS AN EXACT ANSWER, IT REFUSES RATHER THAN GUESSES.
 *
 * Some numbers must not be approximately right: a CLTV that expires half a
 * tick before the round ends is an escape hatch, and a run length that is a
 * tick out is a transcript that cannot be replayed to its own end. Those
 * callers ask here, and a duration that is not a whole number of ticks comes
 * back refused and named, with the remainder in the reason - not rounded to
 * the nearest tick with the difference unmentioned.
 */
function exactTicksForMs(ms) {
  const got = ticksForMs(ms);
  if (!got.exact) {
    return {
      ok: false,
      why: `${ms} ms is ${got.ticks} ticks and ${got.remainder}/${got.divisor} of a tick, `
        + 'which is not a whole number of ticks',
    };
  }
  return { ok: true, ticks: got.ticks };
}

return { MS_PER_TICK_DEN, MS_PER_TICK_NUM, TICKS_PER_SECOND_DEN, TICKS_PER_SECOND_NUM, TICK_DT, exactTicksForMs, msForTicks, secondsQ16ForTicks, ticksForMs };
})();
__m["packages/arena-protocol/src/first-mark.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S FIRST MARK AGAINST THE ROUND'S START DEADLINE (§15, §16, §13C).
//
// A round names a start deadline in ticks after a player's join tick (or gets
// START_DEADLINE_TICKS). The first mark - the one that chains to nothing - is
// where the player commits to a first tick, under the entry's session key; the
// tick it names is the player's own, and every signer node reads the same number.
//
// RULED (M3, pick (a)): A FIRST MARK SIGNED AFTER join_tick + THE DEADLINE IS
// THE PLAYER'S OWN ACT, so it is FORFEIT - player conduct (§15: "the player
// normally becomes FAILED or FORFEIT") - and NOT ENTRY_VOID. The world is known
// before the first tick, so a late first mark that refunded would be a refund
// the player chose after seeing the run; §13C: "a player cannot manufacture a
// refund". ENTRY_VOID stays §16's outage refund ("if fewer than 5 game/verify
// nodes are available ... refunded"), and it is not decided here.
//
// In time: nothing is decided here; the mark goes on as any mark. No first mark
// yet: nothing from this function - the walk-away is decided AT THE DOOR once the entry's start window has passed
// (ALL-BUT-MIN-1727, 2026-09-29 17:27: FORFEIT, score 0, "not left undecided until the close"; the node's
// door sweep, by the close's own peer-checked `stoppedOutcome`), never ENTRY_VOID and never a refund.
//
// THE LOCK: a FORFEIT stake is claimed in the round's settlement transaction
// (§23.2) - W4, parked behind the fee-lock ruling. Until then a FORFEIT lock
// refunds at expiry: the money hole every loser has, listed, not closed.
const { START_DEADLINE_TICKS } = __m["packages/arena-protocol/src/constants.js"];
const { FORFEIT, FAILED } = __m["packages/arena-protocol/src/payout.js"];
const { msForTicks } = __m["packages/arena-protocol/src/tick.js"];

/** The round's start deadline, in ticks after a player's join tick. */
const startDeadlineOf = (contract) =>
  (contract && contract.startDeadlineTicks !== undefined ? contract.startDeadlineTicks : START_DEADLINE_TICKS);

const firstMarkIsChainStart = (previousHash) =>
  previousHash === undefined || (previousHash instanceof Uint8Array && previousHash.length === 32 && previousHash.every((b) => b === 0));

/**
 * WHAT THE PLAYER'S FIRST MARK DECIDES.
 *
 *   joinTick        the entry's join tick
 *   deadlineTicks   the round's start deadline (startDeadlineOf(contract))
 *   firstMark       { tick, previousHash? } - a first mark chains to nothing
 *                   (previousHash is 32 zeros) - or null when there is none
 *
 * @returns {{ outcome: 'FORFEIT' | null, lastTick: number, why: string }}
 */
function firstMarkOutcome({ joinTick, originTick, originName = 'join', deadlineTicks, firstMark } = {}) {
  // THE WINDOW COUNTS FROM WHEN THE PLAYER CAN ACTUALLY DRIVE (2026-09-21).
  //
  // It counted from the entry's `joinTick`, which a paying browser sets to 0 - so the 900 ticks were spent
  // while the player was still waiting to pay. MEASURED on the live Daily: the first mark landed 4320 ticks
  // late, and 3803 of those (88%) were the round's clock running through the invoice wait; only 188 fell
  // after the stake was held. A window that opens before the money arrives is not a start deadline, it is a
  // payment deadline, and it forfeited a stake that was paid and held.
  //
  // `originTick` is that origin. Callers that name none keep the old behaviour exactly, wording included -
  // a free round has nothing to wait for, so its join tick IS when it can drive.
  const origin = Number.isInteger(originTick) ? originTick : joinTick;
  if (!Number.isInteger(origin) || origin < 0) throw new Error('a join tick is a whole tick, not negative');
  if (!Number.isInteger(deadlineTicks) || deadlineTicks < 1) throw new Error('a start deadline is a whole number of ticks, at least 1');
  const lastTick = origin + deadlineTicks;
  if (firstMark == null)
    return { outcome: null, lastTick,
      why: 'no first mark yet: not ENTRY_VOID - a walk-away is §15\'s FORFEIT, decided at the door once the start window has passed' };
  if (!Number.isInteger(firstMark.tick) || firstMark.tick < joinTick)
    throw new Error(`a first mark is at a tick at or after the join tick ${joinTick}`);
  if (!firstMarkIsChainStart(firstMark.previousHash))
    throw new Error('that mark chains to another: it is not the first mark');
  if (firstMark.tick <= lastTick)
    return { outcome: null, lastTick,
      why: `the first mark at tick ${firstMark.tick} is inside the start deadline (${originName} ${origin} + ${deadlineTicks} = ${lastTick})` };
  return { outcome: FORFEIT, lastTick,
    why: `the first mark at tick ${firstMark.tick} is after the start deadline (${originName} ${origin} + ${deadlineTicks} = ${lastTick}): `
      + 'a late start is the player\'s own act, not a refund' };
}

/**
 * §15 AT THE ROUND'S CLOSE: "A TRANSCRIPT THAT STOPS BECOMES A DETERMINISTIC
 * RESULT" - never a refund (ruled 2026-09-12). Closing the tab is no escape:
 *   - no receipted first mark once the start deadline has passed (the round's
 *     close is past it) is FORFEIT: the player never started - the late
 *     start's family - score 0, over the empty receipted transcript;
 *   - a run whose checkpoints stopped before the close ends at its last
 *     receipted checkpoint; one still LIVE there did not deliver: FAILED,
 *     scored at that checkpoint.
 * Neither is VOID (§13C: signer nodes that cannot agree through no fault of the
 * player) or ENTRY_VOID (§16: signer nodes out before the first tick). A run that
 * ended on its own is its replay's, and nothing is decided here.
 *
 *   receiptedMarks  marks the committee carried (the canonical prefix)
 *   liveAtLast      that prefix replays to a run still LIVE at its last mark
 *   deadlinePassed  the round's start deadline has passed
 * @returns {{ outcome: 'FORFEIT' | 'FAILED' | null, why: string }}
 */
function stoppedOutcome({ receiptedMarks, liveAtLast = false, deadlinePassed } = {}) {
  if (!Number.isInteger(receiptedMarks) || receiptedMarks < 0) throw new Error('receipted marks are a whole count');
  if (receiptedMarks === 0)
    return deadlinePassed
      ? { outcome: FORFEIT, why: 'no receipted first mark by the start deadline: the player never started - FORFEIT, score 0, as a late start is; not a refund' }
      : { outcome: null, why: 'no first mark yet, and the start deadline has not passed' };
  if (liveAtLast)
    return { outcome: FAILED, why: 'the checkpoints stopped before the round closed: the run ends at its last receipted checkpoint, undelivered - FAILED' };
  return { outcome: null, why: 'the run ended on its own: its replay decides' };
}

/**
 * WHEN A ROUND IS OVER, so its signer nodes close it (M3.3-34, the Daily's close): the
 * latest a player can join (entry close), plus the start deadline their first
 * tick may take, a whole run (BLOCK_TICKS - the network's, which every valid
 * contract carries), and the start deadline once more for the last mark to
 * reach the signer nodes: the window the first mark already gets, not a new constant.
 * Rounded UP to the millisecond, so no run is cut short by a remainder. By then
 * every run has ended or stopped (§15), and the close decides nothing a player
 * could still change.
 * @returns {bigint} milliseconds
 */
function roundEndMs(contract) {
  if (!contract || contract.entryCloseMs === undefined) throw new Error('a round\'s end is counted from its entry close, and it names none');
  // the round's own run length (M3 R1 R3): its contract's blockTicks, which the signer node checked against its core
  if (!Number.isInteger(contract.blockTicks) || contract.blockTicks < 1) throw new Error('a round\'s end is counted from its run length, and it names none');
  const span = msForTicks(2 * startDeadlineOf(contract) + contract.blockTicks);
  return BigInt(contract.entryCloseMs) + span.ms + (span.exact ? 0n : 1n);
}

return { firstMarkOutcome, roundEndMs, startDeadlineOf, stoppedOutcome };
})();
__m["packages/arena-protocol/src/batch.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// An input batch: what a player sends while a round is running.
//
// THE SHAPE IS THE CORE'S, not a new one. `packages/nextblock`'s `step` takes
// throttle, steer, brake, handbrake and practice, in that order, and the
// golden vectors record exactly those five per tick. A batch carries the same
// five in the same order, so a node's transcript and a golden vector are the
// same list of numbers and a round can be replayed by handing them to `step`
// unchanged.
//
// AND THE LIQUIDATIONS, which the five do not carry. A liquidation reaches the
// core through `submitLiquidation` between ticks, not through `step`, so a
// transcript with only the five would replay a round with no strike, no
// crater and no fallout in it - a different game from the one that was
// played. They are sparse because they are rare: `[tick, size]`, the same
// shape `test-vectors/*.json` uses.
//
// AND THE LOAD, which the five do not carry either. What went on the bed
// decides how hard the war hunts the truck, and it used to be a HOST WRITE:
// Unity worked the wanted level out in floats and pushed the answer through
// `BlwpSetHeat`, which is in no batch, no mark and no transcript. The page's
// core carried 57229 and every replay of the same transcript carried 0, so a
// committee - and every ghost a committee draws - walked a run the war was
// hunting less hard than it hunted the player. `[tick, feeSats,
// btcHundredths]`, sparse like the liquidations, because a load is declared
// at roll-out and rarely again; the core decides what it costs.
//
// AND THE PRICE SAMPLES (2026-09-17 16:01: the chart was frozen - nothing ever submitted one). The live
// BTCUSD price every 300 ticks moves the tape, the candles, the seam and the market the army reads, so a transcript
// without them replays a different war. `[tick, price]` (the tape's unit, 256 a dollar), sparse like the
// liquidations. Written only when there are any: a batch without samples is byte for byte the batch it was before,
// so every stored batch keeps its id.
//
// AND THEY ARE CHAINED. `previous_hash` is the spec's own field (section 11):
// each batch names the one before it, so a transcript is an ordered object
// rather than a bag of rows that happen to sit in a table. Without it, "hand
// me the transcript" means "hand me whatever you have and trust it is all of
// it"; with it, a missing or altered batch breaks the chain at a named place.
// The first batch of a round chains to thirty-two zero bytes.
//
// Ticks are absolute, not relative to the batch. A repeat is then harmless -
// the node writes the same tick number twice and keeps one - and a gap is
// visible, because the numbers themselves say what is missing. That is the
// property `M2.1` step 2 needs and it costs nothing to have from the start.
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_INPUT_BATCH, TYPE_SIGNED_INPUT_BATCH, SIGNED_INPUT_BATCH_WIRE_BYTE, TAG } = __m["packages/arena-protocol/src/constants.js"];

/** The prices a live tape carries: the core's SAMPLES. */
const TAPE_PRICES = 64;

/**
 * AND THE COMMITTEE'S SIGNATURES ON THEM (§11): `[tick, kind, cents, sigs]` - kind 0 the sample at that
 * tick (cents: its price), kind 1 the tape (cents: its 64 prices) - each sig `[key32, sig64]` of the round's committee
 * over priceSampleId / priceTapeId. A fourth optional tail after the rooms, written only when there is one: every batch
 * before it keeps its bytes and its id. One attested sample a tick (a batch held through a stall can cover several 5 s
 * samples) up to MAX_ATTESTED_SAMPLES, one tape, each with at most MAX_ATTEST_SIGS.
 *
 * PROTOCOL 5 (each seat signs its own reading, the price is their median - price-sample.js): kind 2 a sample
 * `[tick, 2, cents, [[key32, cents, sig64], ...]]` and kind 3 the tape `[tick, 3, prices, [[key32, prices, sig64], ...]]` -
 * the median and the seats' signed readings it is the median of, at most MAX_ATTEST_SIGS of them. Kinds 0 and 1 keep their
 * bytes; one sample a tick and one tape a batch count both kinds.
 */
const MAX_ATTEST_SIGS = 9;
const MAX_ATTESTED_SAMPLES = 256;
/** How many words of input a tick carries. The core's `step` arity. */
const INPUT_WORDS = 5;

function encodeInputBatch(b) {
  const w = new Writer();
  w.u8(TYPE_INPUT_BATCH);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(b.roundId);
  w.bytes32(b.entryId);
  w.bytes32(b.previousHash);
  w.u32(b.firstTick);

  // The ticks themselves, five signed words each. Q16.16, the units the core
  // takes; nothing is scaled at this boundary, which is where a rounding rule
  // could differ between two implementations.
  w.vec(b.ticks, (t, ww) => {
    if (t.length !== INPUT_WORDS) throw new Error('a tick carries five words');
    for (const v of t) ww.i32(v);
  });

  // `[tick, size]`, sorted and absolute. Sorted so two nodes that received
  // them in a different order still encode the same bytes.
  const liq = [...(b.liquidations || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  w.vec(liq, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); });

  // `[tick, feeSats, btcHundredths]`, sorted the same way and for the same
  // reason. Twelve bytes each and there is one of them in an ordinary run.
  const loads = [...(b.loads || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  w.vec(loads, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); ww.i32(l[2]); });

  // `[tick, price]`, sorted; absent when empty (see the head of this file).
  const samples = [...(b.samples || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  // THE LIVE TAPE (2026-09-17 16:44): `[tick, p0 .. p63]`, the 64 live prices a page handed its core before any
  // sample, in their own order (oldest first - not sorted inside). Absent when empty; when present the sample vector is
  // written before it even if empty, so the two optional tails read back unambiguously.
  const tapes = [...(b.tapes || [])].sort((x, y) => x[0] - y[0]);
  // one a batch at most: a run hands over one tape, and the transport ceiling stays a short message
  if (tapes.length > 1) throw new Error('a batch carries at most one tape');
  // THE ROOM A LOAD FILLS (2026-10-04 08:54: the cargo factor C is the bed fill): `[tick, room]` for each load
  // that carries a fourth word, the room its bed takes (cargo.js roomFor summed), so a replay sets the same C. A third
  // optional tail after the samples and the tape, written only when a load carries a room - so every batch before it,
  // and every load that carries none, is byte for byte what it was and keeps its id. The two tails before it are written
  // (empty) when this one is, so the three read back unambiguously.
  const rooms = loads.filter((l) => l.length > 3 && l[3] !== undefined && l[3] !== null).map((l) => [l[0], l[3] | 0]);
  if (new Set(rooms.map((r) => r[0])).size !== rooms.length) throw new Error('a batch carries one room a load tick');
  const attests = [...(b.attests || [])].sort((x, y) => x[1] - y[1] || x[0] - y[0]);
  const sampleTicks = attests.filter((a) => a[1] === 0 || a[1] === 2 || a[1] === 4).map((a) => a[0]);
  if (new Set(sampleTicks).size !== sampleTicks.length || sampleTicks.length > MAX_ATTESTED_SAMPLES || attests.filter((a) => a[1] === 1 || a[1] === 3 || a[1] === 5).length > 1
    || attests.some((a) => a[1] !== 0 && a[1] !== 1 && a[1] !== 2 && a[1] !== 3 && a[1] !== 4 && a[1] !== 5))
    throw new Error(`a batch carries one attested sample a tick (at most ${MAX_ATTESTED_SAMPLES}) and at most one attested tape`);
  if (samples.length || tapes.length || rooms.length || attests.length) w.vec(samples, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); });
  if (tapes.length || rooms.length || attests.length) w.vec(tapes, (l, ww) => {
    if (l.length !== 1 + TAPE_PRICES) throw new Error(`a tape carries ${TAPE_PRICES} prices`);
    ww.u32(l[0]); for (let i = 1; i <= TAPE_PRICES; i++) ww.i32(l[i]);
  });
  if (rooms.length || attests.length) w.vec(rooms, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); });
  if (attests.length) w.vec(attests, (a, ww) => {
    const [tick, kind, cents, sigs, certSigs] = a;
    const tapeOf = (ps) => { if (!Array.isArray(ps) || ps.length !== TAPE_PRICES) throw new Error(`an attested tape carries ${TAPE_PRICES} prices`); return ps; };
    ww.u32(tick); ww.u8(kind);
    if (kind === 0 || kind === 2 || kind === 4) ww.i32(cents);
    else for (const c of tapeOf(cents)) ww.i32(c);
    if (!Array.isArray(sigs) || sigs.length > MAX_ATTEST_SIGS) throw new Error(`an attestation carries at most ${MAX_ATTEST_SIGS} signatures`);
    if (kind < 2) ww.vec(sigs, (sg, w3) => { w3.bytes32(sg[0]); w3.bytes(sg[1], 64); });
    // protocol 5 (kinds 2, 3) and protocol 39 (kinds 4, 5): each reading its key, its own price(s) and its signature
    else ww.vec(sigs, (sg, w3) => { w3.bytes32(sg[0]); if (kind === 2 || kind === 4) w3.i32(sg[1]); else for (const c of tapeOf(sg[1])) w3.i32(c); w3.bytes(sg[2], 64); });
    // protocol 39 (kanban #3864): kinds 4 and 5 also carry the committee's certification signatures [key32, sig64]
    if (kind === 4 || kind === 5) {
      if (!Array.isArray(certSigs) || certSigs.length > MAX_ATTEST_SIGS) throw new Error(`a certified attestation carries at most ${MAX_ATTEST_SIGS} signatures`);
      ww.vec(certSigs, (sg, w3) => { w3.bytes32(sg[0]); w3.bytes(sg[1], 64); });
    }
  });
  return w.finish();
}

function decodeInputBatch(bytes) {
  const r = new Reader(bytes);
  const type = r.u8();
  if (type !== TYPE_INPUT_BATCH) throw new Error('not an input batch');
  const version = r.u16();
  if (!speaksVersion(version)) throw new Error('unknown protocol version');
  const b = {
    roundId: r.bytes32(),
    entryId: r.bytes32(),
    previousHash: r.bytes32(),
    firstTick: r.u32(),
  };
  b.ticks = r.vec((rr) => {
    const t = [];
    for (let i = 0; i < INPUT_WORDS; i++) t.push(rr.i32());
    return t;
  });
  b.liquidations = r.vec((rr) => [rr.u32(), rr.i32()]);
  b.loads = r.vec((rr) => [rr.u32(), rr.i32(), rr.i32()]);
  // whatever follows the loads is a sample vector, then a tape vector, then a room vector, or nothing; bytes that do not
  // read as those are trailing bytes
  try {
    b.samples = r.at < bytes.length ? r.vec((rr) => [rr.u32(), rr.i32()]) : [];
    b.tapes = r.at < bytes.length ? r.vec((rr) => { const t = [rr.u32()]; for (let i = 0; i < TAPE_PRICES; i++) t.push(rr.i32()); return t; }) : [];
    var rooms = r.at < bytes.length ? r.vec((rr) => [rr.u32(), rr.i32()]) : [];
    b.attests = r.at < bytes.length ? r.vec((rr) => {
      const tick = rr.u32(); const kind = rr.u8();
      const tape = () => Array.from({ length: TAPE_PRICES }, () => rr.i32());
      const cents = kind === 0 || kind === 2 || kind === 4 ? rr.i32() : kind === 1 || kind === 3 || kind === 5 ? tape() : (() => { throw new Error('kind'); })();
      const sigs = kind < 2 ? rr.vec((r3) => [r3.bytes32(), r3.bytes(64)])
        : rr.vec((r3) => { const key = r3.bytes32(); const own = kind === 2 || kind === 4 ? r3.i32() : Array.from({ length: TAPE_PRICES }, () => r3.i32()); return [key, own, r3.bytes(64)]; });
      if (sigs.length > MAX_ATTEST_SIGS) throw new Error('sigs');
      if (kind === 4 || kind === 5) {
        const certSigs = rr.vec((r3) => [r3.bytes32(), r3.bytes(64)]);
        if (certSigs.length > MAX_ATTEST_SIGS) throw new Error('certSigs');
        return [tick, kind, cents, sigs, certSigs];
      }
      return [tick, kind, cents, sigs];
    }) : [];
  } catch { throw new Error('trailing bytes after the batch'); }
  if (!b.attests.length) delete b.attests;
  // each room joins the load at its tick; a room with no load there is not a batch this encoder writes
  // ONE PASS, NOT ROOMS x LOADS (kanban #2707, audit #1489 r4-play-4): a frame of 65,535 loads with a room each joined in ~4.3e9 steps
  let loadAt = null;
  for (const [at, room] of rooms) {
    if (!loadAt) { loadAt = new Map(); for (const x of b.loads) loadAt.set(x[0], loadAt.has(x[0]) ? null : x); }
    const l = loadAt.get(at);
    if (!l || l.length > 3) throw new Error('a room names no single load at its tick');
    l.push(room);
  }
  if (b.tapes.length > 1) throw new Error('a batch carries at most one tape');
  // one encoding per batch: empty optional tails are written as none
  if (r.at !== bytes.length) throw new Error('trailing bytes after the batch');
  // ONE BATCH, ONE BYTE STRING (kanban #2927, feedback #233): the check was by length only, so vectors out of the encoder's order decoded -
  // batchId hashes the sorted re-encode while a seat keeps the received bytes, and two samples at one tick stored in two orders replayed to
  // two state hashes under one batch id. The bytes must be exactly the encoder's.
  const again = encodeInputBatch(b);
  if (again.length !== bytes.length) throw new Error('an empty optional vector is not canonical');
  for (let i = 0; i < again.length; i++) if (again[i] !== bytes[i]) throw new Error('a batch\'s vectors are not in canonical order');
  return b;
}

const batchId = (b) => taggedHash(TAG.inputBatch, encodeInputBatch(b));

/**
 * The most ticks a batch CAN carry, and it is not a policy: `Writer.vec`
 * writes a u16 length, so a batch with more than this cannot be encoded and a
 * frame claiming more cannot be decoded. The same ceiling holds the
 * liquidations.
 */
const MAX_BATCH_TICKS = 0xffff;

/**
 * Header, then five signed words a tick, eight bytes a liquidation and twelve
 * a load.
 */
const BATCH_HEADER_BYTES = 1 + 2 + 32 + 32 + 32 + 4;

/**
 * The largest batch that can decode at all: header, the tick vector at its
 * ceiling, the liquidation vector at its ceiling, the load vector at its
 * ceiling. Measured against the encoder rather than reasoned about - a test
 * builds one and compares.
 *
 * This is what a transport can refuse without inspecting: anything longer is
 * not a short protocol message, it is not a protocol message.
 */
const MAX_INPUT_BATCH_BYTES =
  BATCH_HEADER_BYTES + 2 + MAX_BATCH_TICKS * 20 + 2 + MAX_BATCH_TICKS * 8
  + 2 + MAX_BATCH_TICKS * 12 + 2 + MAX_BATCH_TICKS * 8 + 2 + (4 + 4 * TAPE_PRICES)
  // the rooms (a load's bed fill, 2026-10-04), one a load at most
  + 2 + MAX_BATCH_TICKS * 8
  // the attested sample and tape (§11): tick, kind, price(s), and up to MAX_ATTEST_SIGS readings + MAX_ATTEST_SIGS cert
  // signatures each - at their largest the protocol-39 certified kinds 4 and 5 (kanban #3864): 100 bytes a sample reading,
  // 352 a tape reading, plus 2 + MAX_ATTEST_SIGS * 96 bytes of committee certification signatures each
  + 2 + MAX_ATTESTED_SAMPLES * (4 + 1 + 4 + 2 + MAX_ATTEST_SIGS * 100 + 2 + MAX_ATTEST_SIGS * 96)
  + (4 + 1 + 4 * TAPE_PRICES + 2 + MAX_ATTEST_SIGS * (32 + 4 * TAPE_PRICES + 64) + 2 + MAX_ATTEST_SIGS * 96);

/** The absolute tick numbers a batch covers, in order. */
const batchTicks = (b) =>
  Array.from({ length: b.ticks.length }, (_, i) => b.firstTick + i);

/**
 * A BATCH THE PLAYER SIGNED (kanban #1503, feedback #012 by Hexbox Tools). An unsigned batch was taken on /play for any
 * entry whose id the sender knew - and entry ids are public - so anybody could write ticks and a load into another
 * player's run: the victim's own next batch no longer followed the chain head, its marks were refused, and the run was
 * FORFEIT on inputs it never sent.
 *
 * The frame is its own type byte, then the batch's bytes unchanged, then 64 bytes: ed25519 under the entry's SESSION
 * key over the batch's tagged id (batchId) - the key and the message a mark is signed with, under the batch's own tag,
 * so a mark's signature can never stand as a batch's or the other way round. Beside the batch, not inside it, for the
 * reason checkpoint.js gives: the batch's id, its chain and every stored transcript stay byte for byte what they were.
 * The curve is the node's and the client's business; this package only frames.
 */
const SIGNED_BATCH_SIGNATURE_BYTES = 64;

/** The largest signed batch a transport can be handed: the type byte, the largest batch, the signature. */
const MAX_SIGNED_INPUT_BATCH_BYTES = 1 + MAX_INPUT_BATCH_BYTES + SIGNED_BATCH_SIGNATURE_BYTES;

/** A frame of /play that is a signed batch: 1.9's wire byte or 2.0's own (kanban #3923). */
const isSignedBatchFrame = (bytes) => !!bytes && (bytes[0] === TYPE_SIGNED_INPUT_BATCH || bytes[0] === SIGNED_INPUT_BATCH_WIRE_BYTE);
/** A /play frame as a 2.0 seat reads it: a signed batch sent with 1.9's byte gets 2.0's (a copy); every other frame as it came (kanban #3923). */
function signedBatchFrame(bytes) {
  if (!bytes || bytes[0] !== SIGNED_INPUT_BATCH_WIRE_BYTE) return bytes;
  const out = Uint8Array.from(bytes);
  out[0] = TYPE_SIGNED_INPUT_BATCH;
  return out;
}

/** The wire frame: the type byte (1.9's, so seats of both lines take it: kanban #3923), the encoded batch, the 64 bytes that sign its id. */
function joinSignedBatch(batchBytes, signature) {
  if (!signature || signature.length !== SIGNED_BATCH_SIGNATURE_BYTES)
    throw new Error(`a signature is ${SIGNED_BATCH_SIGNATURE_BYTES} bytes, got ${signature ? signature.length : 0}`);
  if (!batchBytes || batchBytes[0] !== TYPE_INPUT_BATCH) throw new Error('only an input batch is signed as one');
  const out = new Uint8Array(1 + batchBytes.length + SIGNED_BATCH_SIGNATURE_BYTES);
  out[0] = SIGNED_INPUT_BATCH_WIRE_BYTE;
  out.set(batchBytes, 1);
  out.set(signature, 1 + batchBytes.length);
  return out;
}

/**
 * The frame cut apart: `body` the batch's own bytes, `batch` decoded, `id` what the signature must sign, `signature`.
 * Nothing is verified here - that needs the session key, which lives in the entry the node stores.
 */
function splitSignedBatch(bytes) {
  if (!isSignedBatchFrame(bytes)) throw new Error('not a signed input batch');
  if (bytes.length < 1 + BATCH_HEADER_BYTES + SIGNED_BATCH_SIGNATURE_BYTES) throw new Error('a signed input batch too short to hold a batch and its signature');
  const body = bytes.subarray(1, bytes.length - SIGNED_BATCH_SIGNATURE_BYTES);
  const signature = bytes.subarray(bytes.length - SIGNED_BATCH_SIGNATURE_BYTES);
  const batch = decodeInputBatch(body);
  return { body, batch, id: batchId(batch), signature };
}

/** A batch signed by `sign(id)` (sync or async, as markHashed takes it): the frame /play takes. */
async function signBatch(b, sign) {
  const bytes = encodeInputBatch(b);
  return joinSignedBatch(bytes, await sign(batchId(b)));
}

/** The same with a synchronous `sign(id)` that answers the 64 bytes (a harness's ed25519.sign under the session key). */
const signedBatchOf = (b, sign) => joinSignedBatch(encodeInputBatch(b), sign(batchId(b)));

return { INPUT_WORDS, MAX_ATTESTED_SAMPLES, MAX_ATTEST_SIGS, MAX_BATCH_TICKS, MAX_INPUT_BATCH_BYTES, MAX_SIGNED_INPUT_BATCH_BYTES, SIGNED_BATCH_SIGNATURE_BYTES, TAPE_PRICES, batchId, batchTicks, decodeInputBatch, encodeInputBatch, isSignedBatchFrame, joinSignedBatch, signBatch, signedBatchFrame, signedBatchOf, splitSignedBatch };
})();
__m["packages/orange-pill-run/client/src/hosted-plan.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A HOSTED CLIENT, ITS PURE PARTS (kanban #3991 part 2, #3926 step 6, spec §25A.8, §25B): what the hosted client at a node's
// own address decides without a screen - the run's clock, how the run is cut into signed batches and marks, which level the seats agree on,
// whether the entry the seats hold is the one handed over, and the day's board as rows. The screen (hosted-run.js) and the tests use these.
//
// THE RUN'S CLOCK (the day round of #3990, ruling 12010 item 3): an entry's run is its own - tick 0 of the run is the round's tick `joinTick`,
// tick t falls due at start + msForTicks(joinTick + t). A seat takes no batch before its last tick fell due, so the client steps tick t only
// once it is due (plus LAG_MS, the seats' clocks a little behind the player's) and never ahead: the run is played in the round's real time.
//
// THE WIRE, AS THE DEVNET'S PLAYER SENDS IT (packages/arena-node/tools/devnet.mjs play-day, measured 7 of 7 on #3990): a first batch of
// ticks 0..59 with a mark at 60, then batches of 600, and a last batch with the run's last mark at the tick the run ended. Each batch chains
// to the one before (its previousHash the batch id before it, GENESIS first), each mark names the batch chain's head and the mark before it.
const { msForTicks } = __m["packages/arena-protocol/src/tick.js"];
const { signBatch, batchId } = __m["packages/arena-protocol/src/batch.js"];
const { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } = __m["packages/arena-protocol/src/checkpoint.js"];

/** The first mark comes at run tick 60 (play-day's), the batches after it carry 600 ticks each. */
const FIRST_MARK = 60;
const BATCH_TICKS = 600;
/** How far behind the round's own clock the client steps a tick: a seat whose clock runs a little late still finds every batch due. */
const LAG_MS = 400;
/** The batches before a run's end: [from, to) of run ticks, in order. A run of `steps` ticks ends with a batch ending at `steps`. */
function cutsOf(steps) {
  const out = [];
  for (let from = 0; from < steps;) { const to = from === 0 ? Math.min(FIRST_MARK, steps) : Math.min(steps, from + BATCH_TICKS); out.push([from, to]); from = to; }
  return out;
}
/** The end of the batch that run tick `from` opens (the run not over): the first batch ends at FIRST_MARK, the others BATCH_TICKS on. */
const batchEnd = (from) => (from === 0 ? FIRST_MARK : from + BATCH_TICKS);
/** Whether a batch [from, to) of a run that is `over` (or not) carries a mark: at FIRST_MARK, and at the run's last tick. */
const marksAt = (to, steps, over) => to === FIRST_MARK || (over && to === steps);
/** The ms (Number, since the epoch) at which run tick `t` of an entry joining at `joinTick` of a round started at `startMs` falls due. */
function dueMs(startMs, joinTick, t) { return Number(BigInt(startMs) + msForTicks(BigInt(joinTick + t)).ms); }
/** The run ticks due by `nowMs` (each stepped once it is due plus LAG_MS): 0 before the join, at most `runTicks`. */
function ticksDue(startMs, joinTick, nowMs, runTicks, lagMs = LAG_MS) {
  const since = Number(nowMs) - lagMs - dueMs(startMs, joinTick, 0);
  if (since < 0) return 0;
  // the step count is the first t not yet due; msForTicks is the exact clock, the division only a first guess
  let t = Math.floor(since / (34125 / 2048));
  while (t > 0 && dueMs(startMs, joinTick, t) + lagMs > Number(nowMs)) t--;
  while (t < runTicks && dueMs(startMs, joinTick, t + 1) + lagMs <= Number(nowMs)) t++;
  return Math.min(runTicks, t + 1);
}

/**
 * ONE BATCH AND ITS MARK, SIGNED: `ticks` the jump of each tick of [from, to) (1 held, 0 not), the run's own previous batch id (`prev`,
 * GENESIS first) and mark id (`prevMark`, NO_PREVIOUS first), `stateHash` (hex) the core's state after `to` ticks when this batch carries a
 * mark, `sign(bytes)` the session key's Ed25519 signature (async). -> { msgs: [signed batch, signed mark?], prev, prevMark }
 */
async function batchMessages({ roundId, entryId, joinTick, from, to, ticks, prev, prevMark, stateHash = null, sessionPubkey, sign }) {
  if (ticks.length !== to - from) throw new Error("a batch carries one input per tick");
  const b = { roundId, entryId, previousHash: prev, firstTick: joinTick + from, ticks: ticks.map((j) => [j ? 1 : 0, 0, 0, 0, 0]), liquidations: [], loads: [] };
  const msgs = [await signBatch(b, sign)];
  const head = batchId(b);
  let mark = prevMark;
  if (stateHash) {
    const m = { roundId, entryId, tick: joinTick + to, stateHash: hexBytes(stateHash), inputChainHash: head, previousHash: prevMark, sessionPubkey };
    msgs.push(joinSigned(encodeCheckpoint(m), await sign(checkpointId(m))));
    mark = checkpointId(m);
  }
  return { msgs, prev: head, prevMark: mark };
}
/** NO_PREVIOUS, for the first mark of a run. */
const FIRST_PREVIOUS_MARK = NO_PREVIOUS;

const hexBytes = (h) => { const s = String(h); const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out; };
const hexOf = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * THE LEVEL THE SEATS AGREE ON: `boards` the seats' GET /day-board answers (null for one that did not answer). The level most seats name
 * (seed, level hash and candles), once at least `needed` seats name it - else null with the reason. -> { ok, level, seats } | { ok: false, why }
 */
function agreedLevel(boards, needed) {
  const groups = new Map();
  for (const b of boards || []) {
    const l = b && b.level;
    if (!l || !Array.isArray(l.candles) || !Number.isSafeInteger(l.seed)) continue;
    const k = JSON.stringify([l.seed, String(l.levelHash || ""), l.candles]);
    const g = groups.get(k) || { level: l, seats: 0 }; g.seats++; groups.set(k, g);
  }
  const best = [...groups.values()].sort((a, b) => b.seats - a.seats)[0];
  if (!best) return { ok: false, why: "no node of the round holds the day's level yet" };
  if (best.seats < needed) return { ok: false, why: `only ${best.seats} of the round's nodes name the same level, ${needed} are needed` };
  return { ok: true, level: best.level, seats: best.seats };
}
/**
 * THE DAY'S BOARD THE SEATS AGREE ON (kanban #4597): the client painted the board, its `final` flag and the player's rank from the FIRST seat
 * whose unsigned GET /day-board carried `boards` (at the day's end the first that said `final`) - one seat of 7 answering the agreed level and
 * run with 98 invented rows ahead of the player and final: true showed every player a forged final board and rank 99. Now a board is shown
 * only when at least `needed` seats name it identically (its final flag and every row of both lists), as agreedLevel does for the level;
 * else nothing is shown and the reason is given. -> { ok, board, seats } | { ok: false, why }
 */
function agreedBoard(boards, needed) {
  const rowKey = (r) => (r && typeof r === "object" ? [r.rank, String(r.player || ""), Number(r.score) || 0, r.outcome || null, String(r.entryId || "")] : null);
  const groups = new Map();
  for (const b of boards || []) {
    const bb = b && b.boards;
    if (!bb || typeof bb !== "object" || !Array.isArray(bb.players || [])) continue;
    const auto = Array.isArray(bb.automated) ? bb.automated : [];
    const k = JSON.stringify([b.final === true, (bb.players || []).map(rowKey), auto.map(rowKey)]);
    const g = groups.get(k) || { board: b, seats: 0 }; g.seats++; groups.set(k, g);
  }
  const best = [...groups.values()].sort((a, b) => b.seats - a.seats)[0];
  if (!best) return { ok: false, why: "no node of the round holds today's board yet" };
  if (best.seats < needed) return { ok: false, why: `only ${best.seats} of the round's nodes name the same board, ${needed} are needed` };
  return { ok: true, board: best.board, seats: best.seats };
}
/**
 * A PAID DAY'S POT THE SEATS AGREE ON (kanban #5125 rule 9): a protocol-43 day round's GET /day-board carries `pot` - the stake, the players,
 * the pot, the share of each place and each place's payout so far. Unsigned like the board, so it is shown only when at least `needed` seats
 * name it identically (as agreedBoard), never one seat's word; a free day (no `pot`) answers { ok: false, free: true }. Amounts in sat.
 * -> { ok, pot: { stakeSat, attempts, minPlayers, maxPlayers, players, potSat, shares, refunded, decided, full, ranking }, seats }
 *    | { ok: false, free?, why }
 */
function agreedPot(boards, needed) {
  const sat = (v) => { try { return Number(BigInt(String(v)) / 1000n); } catch (e) { return NaN; } };
  const groups = new Map();
  let seen = 0;
  for (const b of boards || []) {
    const p = b && b.pot;
    if (!p || typeof p !== "object") continue;
    seen++;
    if (p.why) continue;
    const ranking = (Array.isArray(p.ranking) ? p.ranking : []).filter((r) => r && typeof r === "object")
      .map((r) => ({ place: Number(r.place) || 0, player: String(r.player || ""), best: Number(r.best) || 0, payoutSat: sat(r.payoutMsat || 0), bot: r.bot === true }));
    const pot = { stakeSat: sat(p.stakeMsat), attempts: Number(p.attempts) || 0, minPlayers: Number(p.minPlayers) || 0, maxPlayers: Number(p.maxPlayers) || 0,
      players: Number(p.players) || 0, potSat: sat(p.potMsat || 0), shares: Array.isArray(p.shares) ? p.shares.map(Number) : [], refunded: p.refunded === true,
      decided: p.decided === true, full: p.full === true, ranking };
    if (!Number.isFinite(pot.stakeSat) || !Number.isFinite(pot.potSat)) continue;
    const k = JSON.stringify(pot);
    const g = groups.get(k) || { pot, seats: 0 }; g.seats++; groups.set(k, g);
  }
  const best = [...groups.values()].sort((a, b) => b.seats - a.seats)[0];
  if (!best) return seen ? { ok: false, why: "no node of the round names a readable pot" } : { ok: false, free: true, why: "a free day round" };
  if (best.seats < needed) return { ok: false, why: `only ${best.seats} of the round's nodes name the same pot, ${needed} are needed` };
  return { ok: true, pot: best.pot, seats: best.seats };
}
/** The paid day's terms in one line: "100 sat per day, 5 attempts, refunded if fewer than 3 players". */
const potTerms = (pot) => `${pot.stakeSat} sat per day, ${pot.attempts} attempts, refunded if fewer than ${pot.minPlayers} players`;
/** The share of a place in percent ("60 %"), from the basis points the seats name. */
const sharePct = (bp) => (Number(bp) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " %";
/** The core's candles (dollars) from the board's (cents), as arena-protocol day-level.js coreCandles. */
const coreCandles = (cents) => cents.map(([t, ...p]) => [t, ...p.map((c) => c / 100)]);

/** Whether the entry the seats hold is the one handed over: null, or why not. `C` the client library (entryId, toHex). */
function entryRefusal(entry, h, sessionPubHex, C) {
  if (!entry) return "no node of the round holds the entry your login page made";
  if (C.toHex(C.entryId(entry)) !== h.entry) return "the entry the nodes hold is not the one handed over";
  if (C.toHex(entry.roundId) !== h.round) return "that entry is for another round";
  if (C.toHex(entry.sessionPubkey) !== sessionPubHex) return "that entry names another session key than the one handed over";
  if (!Number.isInteger(entry.joinTick) || entry.joinTick < 0) return "that entry names no join tick";
  return null;
}

/**
 * THE DAY'S BOARD AS ROWS: the players' board (or the automated one) of a seat's GET /day-board, the top `top` rows and this player's own
 * best row below them when it is not among them. `me` this player's key (hex). -> { rows: [{ rank, player, score, outcome, me }], own }
 */
function boardRows(board, me, { top = 10, automated = false } = {}) {
  // kanban #4700: a seat's unsigned answer may name its lists as anything; a non-array list, or a row that is no object, counts as none
  const raw = board && board.boards && (automated ? board.boards.automated : board.boards.players);
  const list = Array.isArray(raw) ? raw.filter((r) => r && typeof r === "object") : [];
  const mine = String(me || "").toLowerCase();
  const row = (r) => ({ rank: r.rank, player: String(r.player || ""), score: Number(r.score) || 0, outcome: r.outcome || null, me: String(r.player || "").toLowerCase() === mine });
  const rows = list.slice(0, top).map(row);
  const ownAt = list.findIndex((r) => String(r.player || "").toLowerCase() === mine);
  return { rows, own: ownAt >= top ? row(list[ownAt]) : null };
}
/** This entry's run as a seat's board lists it (`runs`), or null. */
// kanban #4700: one seat answering `runs` as a non-array (or with null rows) threw here and stopped finish() for every player; such a
// seat now counts as one that does not list the run
const runOf = (board, entryHex) => (board && Array.isArray(board.runs) ? board.runs : []).find((r) => r && typeof r === "object" && r.entryId === entryHex) || null;

/** m:ss of a duration in ms, never below 0. */
function clock(ms) { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }

/**
 * THE RUN AS THIS TAB KEEPS IT (a reload goes on): the presses of the ticks already SIGNED ([down, up) run ticks), the chain's heads after
 * them, and the signed messages of the cuts not yet reported as delivered (`pending`: [{ from, to, mark, msgs }], the exact bytes).
 * WRITTEN AHEAD (kanban #4773): the run was kept only once a cut was reported delivered, so a tab that died between signing a cut and that
 * report (a reload, the OS killing the tab; minutes when seats are silent) came back without it, played those ticks again as no input and
 * signed a SECOND batch on the same previousHash and a second mark at the same tick - a §13B equivocation proof, the entry FORFEIT. Now the
 * cut is kept with its signed bytes before its first message leaves; after a reload those bytes are sent again, never signed again.
 * Ticks played but not yet signed are not kept - after a reload they are played again as no input, and nothing of them was ever sent.
 * A record without `pending` (kept before #4773) reads as one with none.
 */
const PENDING_MAX = 256, PENDING_MSG_HEX_MAX = 2 * 256 * 1024;
function keptRun(presses, sentTo, prev, prevMark, receipts, pending = []) {
  return { v: 1, presses: presses.map(([a, b]) => [a, b]), sentTo, prev: hexOf(prev), prevMark: hexOf(prevMark), receipts: receipts | 0,
    pending: pending.map((p) => ({ from: p.from, to: p.to, mark: !!p.mark, msgs: p.msgs.map(hexOf) })) };
}
/** The jump of run tick `t` from kept presses. */
const heldAt = (presses, t) => presses.some(([a, b]) => a <= t && t < b);
/** A kept run read back, or null when it is not one. */
function readKept(k) {
  if (!k || k.v !== 1 || !Array.isArray(k.presses) || !Number.isInteger(k.sentTo) || !/^[0-9a-f]{64}$/.test(k.prev) || !/^[0-9a-f]{64}$/.test(k.prevMark)) return null;
  if (!k.presses.every((p) => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] < p[1] && p[1] <= k.sentTo)) return null;
  const pending = k.pending === undefined ? [] : k.pending;
  if (!Array.isArray(pending) || pending.length > PENDING_MAX || !pending.every((p) => p && Number.isInteger(p.from) && Number.isInteger(p.to) && p.from >= 0 && p.from < p.to
    && p.to <= k.sentTo && Array.isArray(p.msgs) && p.msgs.length >= 1 && p.msgs.length <= 2
    && p.msgs.every((m) => typeof m === "string" && m.length <= PENDING_MSG_HEX_MAX && m.length % 2 === 0 && /^[0-9a-f]+$/.test(m)))) return null;
  return { presses: k.presses, sentTo: k.sentTo, prev: hexBytes(k.prev), prevMark: hexBytes(k.prevMark), receipts: Number(k.receipts) || 0,
    pending: pending.map((p) => ({ from: p.from, to: p.to, mark: !!p.mark, msgs: p.msgs.map(hexBytes) })) };
}

return { BATCH_TICKS, FIRST_MARK, FIRST_PREVIOUS_MARK, LAG_MS, agreedBoard, agreedLevel, agreedPot, batchEnd, batchMessages, boardRows, clock, coreCandles, cutsOf, dueMs, entryRefusal, heldAt, keptRun, marksAt, potTerms, readKept, runOf, sharePct, ticksDue };
})();
__m["packages/orange-pill-run/client/src/hosted-run.js"] = (() => {
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A HOSTED CLIENT (kanban #3991 part 2, #3926 step 6, spec §25A.8, §25B): the game at a node's own address, for one entry of
// a day round. Built into tools/hosted-games/opr.js (tools/hosted-games/opr-build.mjs) with the simulation, the core, the renderer, the
// frame clock, the sound and the protocol's batch and mark encoders; the HTML around it is tools/hosted-games/client.mjs's.
//
// THE ENTRY IS MADE ON THE LOGIN PAGE BEFORE THE HAND-OVER (part 1, arena-client day-entry.js): the handoff names it, with the session key it
// was made under. This client holds no money and makes no entry. What it does:
//   1. reads the entry from the round's nodes (GET /entry) - its id must be the handoff's, its session key the handoff's - and from it the
//      attempt and the join tick: the run's own clock (hosted-plan.js);
//   2. reads the day's level from the round's nodes (GET /day-board at every seat): the level as many seats name as a result needs, and the
//      seed derived here again by the core from the candles and the round (CORE.levelSeed) - never the hoster's word alone;
//   3. plays the run in the round's real time from its join tick: every tick's jump goes into the core, the screen draws the core's world;
//      the inputs go to EVERY seat of the round as signed batches (the session key, WebCrypto Ed25519) with marks at tick 60 and at the
//      run's end, over each seat's /play socket - the hoster carries nothing;
//   4. shows the result (the core's own, and the run as the seats replayed it), the day's board as the seats rank it (provisional until the
//      day's end), and the result as the committee signs it once the day is closed - then back to the login page.
// A reload goes on: the presses of the ticks already signed, the chain's heads and the signed bytes not yet delivered are kept in this tab's
// storage of this origin - written before the first message of a cut leaves (kanban #4773), re-sent after a reload, never signed again.
const { CORE } = __m["packages/orange-pill-run/src/sim/core.js"];
const { MAX_STEPS, GAME_VERSION } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { resultOf } = __m["packages/orange-pill-run/src/sim/replay.js"];
const { fit, drawWorld, usd } = __m["packages/orange-pill-run/client/src/render.js"];
const { makeAudio, snapWorld, worldEvents } = __m["packages/orange-pill-run/client/src/audio.js"];
const { snapMovers, drawBetween } = __m["packages/orange-pill-run/client/src/frameloop.js"];
const { RULES, RULES_TITLE, hintText } = __m["packages/orange-pill-run/client/src/rules.js"];
const { receiptsNeeded } = __m["packages/arena-protocol/src/threshold.js"];
const { SIGNED_RECEIPT_BYTES, splitSignedReceipt, decodeCheckpointReceipt, receiptId } = __m["packages/arena-protocol/src/receipt.js"];
const { splitSigned, decodeCheckpoint, checkpointId } = __m["packages/arena-protocol/src/checkpoint.js"];
const { bytesUpTo } = __m["packages/arena-client/src/reread.js"];
// THE ENTRY AS THE TREE DECODES IT (measured on a devnet: the games' frozen client library, built before #3990, refuses a day round's entry -
// its attempt marker is "something after the entry" there): this script carries the protocol's own decoder and id
const { decodeEntryContract, entryId, runTicksForEntry } = __m["packages/arena-protocol/src/contracts.js"];
const { roundEndMs } = __m["packages/arena-protocol/src/first-mark.js"];
const { FIRST_MARK, LAG_MS, batchEnd, marksAt, dueMs, ticksDue, batchMessages, FIRST_PREVIOUS_MARK, agreedLevel, agreedBoard, coreCandles, entryRefusal, boardRows, runOf, clock, keptRun, readKept, heldAt, cutsOf, agreedPot, potTerms, sharePct } = __m["packages/orange-pill-run/client/src/hosted-plan.js"];

const W0 = window;
W0.ARENA_OPR_HOSTED = { cutsOf, batchEnd, marksAt, dueMs, ticksDue, agreedLevel, agreedBoard, agreedPot, coreCandles, entryRefusal, boardRows, runOf, clock, keptRun, readKept, heldAt, FIRST_MARK, LAG_MS };
const C = W0.ARENACLIENT, A = W0.ARENA_HOSTED;
const O = W0.ARENA_OPR_HOSTED;
const $ = (id) => document.getElementById(id);
const say = (t, bad) => { const el = $("say"); if (el) { el.textContent = t; el.className = "why" + (bad ? " bad" : ""); } };
const sheet = (id) => { for (const s of ["intro", "result", "rules"]) $(s).hidden = s !== id; };
const store = (() => { try { return W0.sessionStorage; } catch (e) { return null; } })();
const finePointer = () => { try { return matchMedia("(pointer: fine)").matches; } catch (_) { return false; } };
const step = (s, extra) => { if (A && A.step) A.step(s, extra); };
const stop = (why) => { step("stopped", { why }); sheet("intro"); say("Not played: " + why, true); O.stopped = why; };
const short = (h) => String(h || "").slice(0, 8);

// ---------- input: one button, as the game's own page (tap anywhere on the field, Space, ArrowUp, W) ----------
const input = { jump: false, seen: false, letGo: false };
let playing = false;
const press = () => { input.jump = true; input.seen = false; input.letGo = false; };
const release = () => { if (input.seen) input.jump = false; else input.letGo = true; };
const KEYS = { Space: 1, ArrowUp: 1, KeyW: 1 };
addEventListener("keydown", (e) => { if (!KEYS[e.code]) return; if (!e.repeat) press(); if (playing) e.preventDefault(); });
addEventListener("keyup", (e) => { if (KEYS[e.code]) release(); });
document.addEventListener("pointerdown", (e) => { if (playing && !e.target.closest("#sndBtn, #back")) { press(); if (e.cancelable) e.preventDefault(); } }, { passive: false });
["pointerup", "pointercancel"].forEach((ev) => document.addEventListener(ev, () => { if (input.jump) release(); }));
["touchstart", "touchmove", "gesturestart", "dblclick"].forEach((ev) => document.addEventListener(ev, (e) => { if (playing && e.cancelable && !(e.target.closest && e.target.closest("#sndBtn, #back"))) e.preventDefault(); }, { passive: false }));
document.addEventListener("contextmenu", (e) => { if (playing) e.preventDefault(); });
let audio = null; try { audio = makeAudio({ store: W0.localStorage }); } catch (_) { audio = null; }
for (const ev of ["pointerup", "touchend", "click", "keydown"]) document.addEventListener(ev, () => { if (!audio) return; audio.unlock(); if (playing && audio.mode === "on") audio.startMusic(); }, { capture: true, passive: true });
const paintSound = () => { const b = $("sndBtn"); if (!b) return; if (!audio) { b.hidden = true; return; } const m = audio.mode; b.textContent = m === "on" ? "🔊" : m === "fx" ? "🔉" : "🔇"; b.setAttribute("aria-label", m === "on" ? "Sound: music and effects" : m === "fx" ? "Sound: effects only" : "Sound off"); };
$("sndBtn").onclick = (e) => { e.stopPropagation(); if (!audio) return; audio.unlock(); audio.next(); if (playing && audio.mode === "on") audio.startMusic(); paintSound(); };
$("sndBtn").addEventListener("pointerdown", (e) => e.stopPropagation());
$("back").onclick = () => { if (A && A.back) A.back("the player"); };
$("againBtn").onclick = () => { if (A && A.back) A.back("the player"); };
$("rulesLink").onclick = (e) => { e.preventDefault(); const ol = $("rulesList"); $("rulesTitle").textContent = RULES_TITLE; if (!ol.childElementCount) for (const [k, v] of RULES) { const li = document.createElement("li"), b = document.createElement("b"); b.textContent = k + ". "; li.append(b, v); ol.append(li); } sheet("rules"); };
$("rulesBack").onclick = () => sheet(O.result ? "result" : "intro");

// ---------- the seats ----------
/** One message to one seat's /play socket: its answer (text, or bytes - a receipt). */
function sayAt(seat, bytes) {
  return new Promise((ok, no) => {
    let ws; try { ws = new WebSocket(seat.replace(/^http/, "ws") + "/play"); } catch (e) { no(e); return; }
    ws.binaryType = "arraybuffer";
    const t = setTimeout(() => { try { ws.close(); } catch (_) { /* closed */ } no(new Error("no answer in 20 s")); }, 20000);
    ws.onopen = () => ws.send(bytes);
    ws.onmessage = (m) => {
      clearTimeout(t); try { ws.close(); } catch (_) { /* closed */ }
      const n = typeof m.data === "string" ? m.data.length : m.data.byteLength;
      if (n > PLAY_ANSWER_MAX) no(new Error("its answer is more than " + PLAY_ANSWER_MAX + " bytes"));   // kanban #4760: not kept nor counted
      else ok(typeof m.data === "string" ? m.data : new Uint8Array(m.data));
    };
    ws.onerror = () => { clearTimeout(t); no(new Error("the node did not take the socket")); };
  });
}
// ONE SEAT'S ANSWER IS READ UP TO A BOUND (kanban #4760, as #2740/#3835/#4125 on the login page): getJson took r.json() whole, so ONE seat
// answering GET /day-board with a valid board behind hundreds of MB of whitespace (a gzip bomb: ~0.1 MB on the wire, inside the 6 s limit)
// made every player's page inflate and parse it on its main thread - at the level read before the run (a phone tab killed, the attempt lost)
// and on every replay poll - and still counted it as that seat's board. Now each answer is counted as it arrives and dropped past its bound:
// a seat over it is a seat that did not answer. A day board (the day's candles and a row per entry) stays far under DAY_BOARD_ANSWER_MAX.
const DAY_BOARD_ANSWER_MAX = 4 * 1024 * 1024, ENTRY_ANSWER_MAX = 64 * 1024, PLAY_ANSWER_MAX = 64 * 1024;
const getJson = (u, ms = 6000, max = DAY_BOARD_ANSWER_MAX) => fetch(u, { signal: AbortSignal.timeout(ms), cache: "no-store" })
  .then((r) => (r.ok ? bytesUpTo(r, max).then((b) => new Response(b).json()) : null)).catch(() => null);
const boards = (seats, rid) => Promise.all(seats.map((s) => getJson(s + "/day-board?round=" + rid)));
// ONLY THE HANDED-OVER ENTRY COUNTS AS AN ANSWER (kanban #4670): any decodable body was taken, so one seat of rank 0 answering GET /entry
// with another entry of the round (another player's, or one of its own making) stopped every player's run at entryRefusal - though the other
// seats held the right one. An entry whose id is not the asked one is no answer: the next seat is asked.
function entryAt(seats, eid, i = 0) {
  if (i >= seats.length) return Promise.resolve(null);
  return fetch(seats[i] + "/entry?id=" + eid, { signal: AbortSignal.timeout(6000) })
    .then((r) => (r.ok ? bytesUpTo(r, ENTRY_ANSWER_MAX).then((b) => decodeEntryContract(b)) : null))
    .then((e) => (e && C.toHex(entryId(e)) === String(eid).toLowerCase() ? e : null)).catch(() => null)
    .then((e) => e || entryAt(seats, eid, i + 1));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the game ----------
if (!A || !A.ready || !C) { stop("this page lacks the client library"); }
else A.ready.then(async () => {
  const h = A.handoff, seats = A.seats, rid = h.round;
  $("who").textContent = "Round " + short(rid) + " · hosted by node " + short(h.hoster) + " at " + location.host + " (rank " + h.rank + ") · run by " + h.committee.length + " nodes";
  if (!h.entry) return stop("an Orange Pill Run entry is made on your login page before it hands you over, and this hand-over carries none");
  say("Reading your entry from the round's nodes …");
  const entry = await entryAt(seats, h.entry);
  const bad = entryRefusal(entry, h, A.sessionPubHex, { toHex: C.toHex, entryId });
  if (bad) return stop(bad);
  const round = A.round, startMs = Number(round.startTimeMs), join = entry.joinTick;
  const needed = receiptsNeeded(round.gameVerifySlots);
  // THE DAY AND ITS LEVEL, as the seats name it
  say("Reading today's level from the round's nodes …");
  let bs = [], lv = { ok: false, why: "not read" };
  for (let n = 0; n < 24; n++) { bs = await boards(seats, rid); lv = agreedLevel(bs, needed); if (lv.ok) break; say(lv.why + " - asking again …"); await wait(5000); }
  if (!lv.ok) return stop(lv.why);
  // THE RUN'S LENGTH AND THE DAY'S END ARE THE SIGNED ROUND'S, NOT ONE SEAT'S (kanban #4546): they were read from the first /day-board that
  // carried a `day` - one seat of rank 0 answering the agreed level with runTicks: 1 ended every player's run after one tick (FAILED, an
  // attempt spent). Now the run is the contract's blockTicks from the join tick (a day round's own clock, as every seat replays it,
  // plugins.js), the day's end the contract's (first-mark.js roundEndMs), and the attempt count shown only one that `needed` seats name.
  let runTicks = 0, endMs = NaN;
  // (the core caps a longer run at its own RUN_TICKS, as it does in every seat's replay - CORE.start)
  try { runTicks = Math.min(CORE.RUN_TICKS, runTicksForEntry(join, round.blockTicks, true)); endMs = Number(roundEndMs(round)); } catch (e) { return stop("the round names no run length: " + e.message); }
  const named = new Map(); for (const b of bs) { const n = b && b.day ? Number(b.day.attempts) : NaN; if (Number.isInteger(n) && n > 0) named.set(n, (named.get(n) || 0) + 1); }
  const attempts = ([...named].find(([, c]) => c >= needed) || [0])[0];
  // A PAID DAY (kanban #5125 rule 9): the stake, the players and the pot as `needed` seats name them; a free day shows none of it
  const ap = agreedPot(bs, needed);
  const candles = coreCandles(lv.level.candles);
  // the seed derived here again: the same candles and round give the same level at every seat and in every page (CORE.levelSeed, ruling 12050 Q2)
  say("Building the level …");
  await wait(30);
  const own = CORE.levelSeed(candles, rid, { version: GAME_VERSION });
  if (own.seed !== lv.level.seed) return stop("the level the nodes name is not the one this game derives from the day's chart (seed " + lv.level.seed + ", here " + own.seed + ")");
  const st = CORE.start(0, { version: GAME_VERSION }, { runTicks, level: { candles, seed: own.seed } });
  const W = st.W, L = st.L;
  O.run = { round: rid, entry: h.entry, attempt: entry.attempt, attempts, joinTick: join, runTicks, seed: own.seed, levelSeats: lv.seats, startMs, endMs, needed };
  step("level", { seed: own.seed, seats: lv.seats, attempt: entry.attempt, joinTick: join });
  $("modeTag").textContent = attempts ? "Attempt " + (Number(entry.attempt) + 1) + "/" + attempts : "Day round";
  {
    const cs = candles, open = cs[0][1], lastC = cs[cs.length - 1][4], ch = (lastC - open) / open * 100, el = $("iPrice"); el.textContent = "";
    const bb = document.createElement("b"), sp = document.createElement("span"), sm = document.createElement("small");
    bb.textContent = "BTC " + usd(lastC); sp.className = ch >= 0 ? "up" : "dn"; sp.textContent = (ch >= 0 ? "▲ " : "▼ ") + Math.abs(ch).toFixed(1) + "% in 24 h";
    sm.textContent = "the day's chart, as " + lv.seats + " of the round's nodes hold it"; el.append(bb, sp, sm);
    const dl = $("iFacts"); dl.textContent = ""; dl.hidden = false;
    const facts = [["Attempt", attempts ? (Number(entry.attempt) + 1) + " of " + attempts : String(Number(entry.attempt) + 1)], ["Run", Math.round(runTicks / 60) + " s at most"], ["Board until", Number.isFinite(endMs) ? new Date(endMs).toISOString().slice(11, 16) + " UTC" : "-"]];
    if (ap.ok) facts.push(["Stake", ap.pot.stakeSat.toLocaleString("en-US") + " sat"], ["Pot", ap.pot.potSat.toLocaleString("en-US") + " sat · " + ap.pot.players + " players"]);
    O.pot = ap.ok ? ap.pot : null;
    if (ap.ok) $("iLine").textContent = "Run yesterday's Bitcoin chart. " + potTerms(ap.pot) + ".";
    for (const [k, v] of facts) {
      const d = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd"); dt.textContent = k; dd.textContent = v; d.append(dt, dd); dl.append(d);
    }
  }
  fit(); drawWorld(W, []);

  // THE RUN SO FAR (a reload): the ticks already signed, played again as they were; nothing after them was ever sent. The cuts signed but
  // not reported delivered are sent again below as the same bytes (kanban #4773).
  const keptKey = "arena.hosted.opr." + h.entry;
  const tape = [];
  let steps = 0, from = 0, prev = C.GENESIS, prevMark = FIRST_PREVIOUS_MARK, receipts = 0, sentTo = 0, signedTo = 0, over = false;
  const pending = [];
  const k = readKept((() => { try { return JSON.parse(store.getItem(keptKey) || "null"); } catch (e) { return null; } })());
  if (k) {
    for (let t = 0; t < k.sentTo; t++) { const j = heldAt(k.presses, t) ? 1 : 0; tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); }
    steps = from = sentTo = signedTo = k.sentTo; prev = k.prev; prevMark = k.prevMark; receipts = k.receipts;
    over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
    step("resumed", { sentTo, over });
  }
  const presses = (n) => { const out = []; let down = -1; for (let t = 0; t < n; t++) { if (tape[t] && down < 0) down = t; else if (!tape[t] && down >= 0) { out.push([down, t]); down = -1; } } if (down >= 0) out.push([down, n]); return out; };
  // WRITE AHEAD (kanban #4773): the heads kept are those of the last cut SIGNED (signedTo), with the signed bytes of every cut not yet reported
  // (pending) - kept before its first message leaves. Kept only after the report, a tab that died in between signed those ticks again.
  const keep = () => { try { store.setItem(keptKey, JSON.stringify(keptRun(presses(signedTo), signedTo, prev, prevMark, receipts, pending))); } catch (e) { /* no storage: a reload starts over */ } };

  // THE WIRE: batches and marks, signed by the session key, to every seat in order - ONE QUEUE PER SEAT (kanban #4629). One chain for all
  // seats behind Promise.all let one seat that takes the /play socket and never answers (3 tries x 20 s each message) hold every later batch
  // and the run's last mark back from EVERY seat for minutes, past the lag bound the honest seats refuse a mark at (round.js #3704, final
  // #4275): one seat voided an honest run. Now the messages are built in order on their own chain (no seat waited on), each seat sends its
  // copies in order on its own queue (a slow seat delays only its own copy), and a cut is reported once `needed` seats took all of it.
  const sign = async (bytes) => new Uint8Array(await crypto.subtle.sign("Ed25519", A.sessionKey, bytes));
  const sessionPubkey = A.sessionPub, roundId = C.fromHex(rid), entryIdBytes = C.fromHex(h.entry);
  const sent = O.sent = [];
  const queues = new Map(seats.map((s) => [s, Promise.resolve()]));
  let built = Promise.resolve(), chain = Promise.resolve();
  // A RECEIPT IS COUNTED ONLY WHEN IT IS ONE (kanban #4569): every /play answer of SIGNED_RECEIPT_BYTES was counted, unread, for every
  // message to that seat - the batch's too. One seat answering the batch and the mark with junk of that length counted twice: 3 seats
  // holding the run's last mark were shown as "held by 5" (5 needed), and the player was never warned. Now only the mark's answer counts,
  // once it decodes to a receipt of THIS mark (checkpointId), signed (receiptId, BIP-340) by a node key the handoff's committee names for
  // the seat that answered; and a node counts once per mark. Anything else is that seat's refusal. Without a verifier nothing counts.
  const originOf = (e) => (A.httpOf ? A.httpOf(e) : ((m) => (m ? m[1].toLowerCase().replace(/^ws/, "http") + "://" + m[2].toLowerCase() : null))(/^(wss?|https?):\/\/([^/?#]+)/i.exec(String(e))));
  const seatKeys = new Map();
  for (const c of h.committee || []) { const o = originOf(c && c.endpoint); if (!o) continue; if (!seatKeys.has(o)) seatKeys.set(o, new Set()); seatKeys.get(o).add(String(c.node).toLowerCase()); }
  const curve = A.verify || (W0.ARENA_CURVE && W0.ARENA_CURVE.verify ? (sig, msg, key) => { try { return !!W0.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } } : null);
  const markIdOf = (msgs) => { try { return msgs.length === 2 ? C.toHex(checkpointId(decodeCheckpoint(splitSigned(msgs[1]).body))) : null; } catch (e) { return null; } };
  /** The node key (hex) that signed `bytes` as seat `s`'s receipt of mark `markId` (hex), or null. */
  const receiptBy = (s, bytes, markId) => {
    try {
      const { body, signature } = splitSignedReceipt(bytes), r = decodeCheckpointReceipt(body), key = C.toHex(r.nodePubkey);
      if (!curve || !markId || C.toHex(r.checkpointId) !== markId || !(seatKeys.get(s) || new Set()).has(key)) return null;
      return curve(signature, receiptId(r), r.nodePubkey) ? key : null;
    } catch (e) { return null; }
  };
  const toSeat = async (s, msgs, row, mark) => {
    let whole = true;
    for (const [i, m] of msgs.entries()) {
      let got = null;
      for (let tries = 0; tries < 3; tries++) {
        try { got = await sayAt(s, m); break; } catch (e) { got = "error " + e.message; await wait(1500); }
      }
      const by = i === 1 && got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES ? receiptBy(s, got, mark.id) : null;
      if (by) { if (!mark.held.has(by)) { mark.held.add(by); row.receipts++; } }
      else if (i === 0 && typeof got === "string" && /^\d+$/.test(got)) row.batches++;
      else { whole = false; if (row.refusals.length < 3) row.refusals.push(s.replace(/^https?:\/\//, "") + ": " + (got instanceof Uint8Array ? got.length + " bytes" + (got.length === SIGNED_RECEIPT_BYTES ? ", not its receipt of this mark" : "") : String(got).slice(0, 120))); }
    }
    return whole;
  };
  /** Queues the cut's messages at every seat; resolves with its row once `needed` seats took every message or every seat is done. */
  const deliver = (msgs, cut) => new Promise((done) => {
    const row = { from: cut[0], to: cut[1], batches: 0, receipts: 0, refusals: [] };
    const mark = { id: markIdOf(msgs), held: new Set() };   // kanban #4569: the mark's id, and the nodes whose receipt of it counted
    let whole = 0, settled = 0;
    const one = (ok) => { whole += ok ? 1 : 0; settled++; if (whole >= needed || settled === seats.length) done(row); };
    for (const s of seats) {
      const q = queues.get(s).then(() => toSeat(s, msgs, row, mark)).then(one, () => one(false));
      queues.set(s, q);
    }
  });
  /** Reports a cut once delivered (in cut order): its row, the receipts of its mark, and the kept run without it. */
  const report = (r, a, b, mark) => {
    chain = chain.then(async () => {
      const { p, row: rowOf } = await r;
      const row = await rowOf;
      sent.push(row);
      if (mark) receipts = row.receipts;
      const at = pending.indexOf(p); if (at >= 0) pending.splice(at, 1);
      sentTo = b; keep();
      step("sent", { from: a, to: b, batches: row.batches, receipts: mark ? row.receipts : null, refusals: row.refusals });
      if (mark && row.receipts < needed) pill("bad", "Your run is held by " + row.receipts + " of the " + needed + " nodes it needs");
      else if (mark) pill("ok", "Held by " + row.receipts + " nodes");
    }).catch((e) => { step("not sent", { from: a, to: b, why: e.message }); pill("bad", "Not sent: " + e.message); });
  };
  const cut = (a, b, mark) => {
    const ticks = tape.slice(a, b), stateHash = mark ? CORE.stateHash(st) : null;
    const r = built = built.then(async () => {
      const r = await batchMessages({ roundId, entryId: entryIdBytes, joinTick: join, from: a, to: b, ticks, prev, prevMark, stateHash, sessionPubkey, sign });
      prev = r.prev; prevMark = r.prevMark;
      // kanban #4773: kept (with its signed bytes) BEFORE the first message leaves
      const p = { from: a, to: b, mark: !!stateHash, msgs: r.msgs };
      pending.push(p); signedTo = b; keep();
      return { p, row: deliver(r.msgs, [a, b]) };
    });
    built = r.catch(() => {});   // a cut that failed to build does not stop the cuts after it from being built (as the one chain did)
    report(r, a, b, !!stateHash);
  };
  const pill = (kind, text) => { const p = $("pill"); p.hidden = !text; p.className = kind || ""; p.textContent = text || ""; };
  // AFTER A RELOAD (kanban #4773): the cuts signed before it but not reported delivered go to every seat again AS THEY WERE SIGNED - a seat
  // that holds them takes the same batch again (round.js: a batch already seen), and no second batch or mark is ever signed for those ticks
  if (k) for (const p of k.pending) { pending.push(p); report(Promise.resolve({ p, row: deliver(p.msgs, [p.from, p.to]) }), p.from, p.to, p.mark); }

  // THE LOOP: a tick is stepped once it is due on the round's clock (never ahead of it), every frame drawn between the last two ticks
  let snap = audio ? snapWorld(W) : null, prevMovers = null;
  const jumpNow = () => { input.seen = input.seen || input.jump; return input.jump ? 1 : 0; };
  const tickOnce = () => {
    prevMovers = snapMovers(W);
    const j = jumpNow();
    tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); steps++;
    if (input.letGo && input.seen) { input.jump = false; input.letGo = false; }
    if (audio) { const n = snapWorld(W); for (const e of worldEvents(snap, n)) audio.play(e); snap = n; }
    over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
    if (steps === batchEnd(from) || over) { cut(from, steps, marksAt(steps, steps, over)); from = steps; }
  };
  const countdown = () => {
    const left = dueMs(startMs, join, 0) + LAG_MS - Date.now();
    say(left > 0 ? "Your run starts in " + clock(left) + ". Tap, click or press Space to jump." : "Your run is on.");
    return left;
  };
  const loop = () => {
    if (over) return finish();
    const now = Date.now(), due = ticksDue(startMs, join, now, runTicks);
    if (due > 0 && !playing) {
      playing = true; sheet(null); document.body.classList.add("playing");
      if (steps < due - 5) step("late", { behindTicks: due - steps });
      step("running", { joinTick: join, due });
      if (audio) { audio.unlock(); audio.startMusic(); }
      const hint = $("hint"); hint.textContent = hintText(finePointer()); hint.hidden = false; setTimeout(() => { hint.hidden = true; }, 3000);
    }
    if (!playing) { countdown(); drawWorld(W, []); requestAnimationFrame(loop); return; }
    while (steps < due && !over) tickOnce();
    const alpha = steps ? Math.max(0, Math.min(1, (now - LAG_MS - dueMs(startMs, join, steps - 1)) / (34125 / 2048))) : 1;
    drawBetween(W, prevMovers, alpha, (fr) => drawWorld(W, [], fr));
    if (over) return finish();
    requestAnimationFrame(loop);
  };

  // THE END: the core's result, the run as the seats hold it, the day's board, the committee's signed result
  let finished = false;
  async function finish() {
    if (finished) return; finished = true;
    playing = false; document.body.classList.remove("playing"); if (audio) audio.stopMusic(); $("hint").hidden = true;
    drawWorld(W, []);
    const res = resultOf(W), core = CORE.result(st);
    O.local = { outcome: core.outcome, score: core.score, steps, timeS: res.timeS, finished: res.finished, bot: core.bot ? core.bot.score : null };
    step("over", O.local);
    $("rTitle").textContent = res.finished ? "Flag reached in " + res.timeS.toFixed(1) + " s" : "Run over";
    const t = $("rScore"); t.textContent = "";
    const row = (a, v, cls) => { const tr = t.insertRow(), x = tr.insertCell(), y = tr.insertCell(); x.textContent = a; y.textContent = v; if (cls) y.className = cls; };
    for (const [k2, v] of Object.entries(res.parts || {})) if (typeof v === "number") row(k2, v.toLocaleString("en-US"));
    row("Score", core.score.toLocaleString("en-US"), "tot");
    sheet("result");
    O.result = { local: O.local };
    const rEntry = $("rEntry"), rSay = $("rSay");
    rEntry.className = "entry wait"; rEntry.textContent = "Sending the last of your run to the round's nodes …";
    await chain;
    const last = sent[sent.length - 1];
    O.result.receipts = last ? last.receipts : receipts;
    rEntry.className = "entry " + (O.result.receipts >= needed ? "ok" : "bad");
    rEntry.textContent = O.result.receipts >= needed ? "Your run is held by " + O.result.receipts + " of the round's " + seats.length + " nodes."
      : "Only " + O.result.receipts + " of the round's nodes took your run's last mark (" + needed + " needed).";
    // THE DAY'S BOARD, as the seats replay it (provisional until the day's end); this run on it once the seats have replayed it
    const paintBoard = (b) => {
      const tb = $("bTable"); tb.textContent = "";
      const { rows, own } = boardRows(b, h.entry ? C.toHex(entry.playerPubkey) : "", { top: 10 });
      const add = (x, gap) => { const tr = tb.insertRow(); tr.className = [x.me ? "me" : "", gap ? "gap" : ""].join(" ").trim(); for (const v of [x.rank, short(x.player), x.score.toLocaleString("en-US"), String(x.outcome || "").toLowerCase()]) { const td = tr.insertCell(); td.textContent = String(v); } };
      for (const x of rows) add(x);
      if (own) add(own, true);
      if (!rows.length) { const tr = tb.insertRow(); const td = tr.insertCell(); td.textContent = "No ranked run yet"; }
      $("bLine").textContent = (b.final === true ? "Today's board, final" : "Today's board, provisional until " + new Date(endMs).toISOString().slice(11, 16) + " UTC") + " · " + (b.boards && b.boards.players ? b.boards.players.length : 0) + " players";
    };
    // kanban #4597: only a board `needed` seats name identically is painted (final only when they all say final), never one seat's answer
    const showBoard = (got) => {
      showPot(got);
      const ab = agreedBoard(got, needed);
      if (!ab.ok) { if (!O.board) $("bLine").textContent = "Today's board: " + ab.why; return; }
      const b = ab.board; paintBoard(b);
      O.board = { final: b.final === true, players: (b.boards.players || []).length, rank: ((b.boards.players || []).find((r) => r.entryId === h.entry) || {}).rank || null };
    };
    // THE PAID DAY'S POT (kanban #5125 rule 9): stake, players, pot, each place's share and payout so far, and this player's place - only as
    // `needed` seats name it, and only where this client's page has the room for it (a client without #potLine shows none)
    const showPot = (got) => {
      const line = $("potLine"), tb = $("pTable");
      if (!line) return;
      const ap2 = agreedPot(got, needed);
      if (!ap2.ok) { if (!ap2.free && !O.potShown) line.textContent = "Today's pot: " + ap2.why; return; }
      const p = ap2.pot, me = C.toHex(entry.playerPubkey), mineAt = p.ranking.find((r) => r.player === me);
      O.pot = p; O.potShown = true;
      line.hidden = false;
      line.textContent = p.refunded ? "Today's pot: " + p.players + " players - every stake is refunded (" + potTerms(p) + ")."
        : "Today's pot: " + p.potSat.toLocaleString("en-US") + " sat from " + p.players + " players" + (p.decided ? ", final" : ", provisional") + (mineAt ? " · your place " + mineAt.place : "") + ". " + potTerms(p) + ".";
      if (!tb) return;
      tb.textContent = ""; tb.hidden = false;
      p.shares.forEach((bp, i) => {
        const r = p.ranking.find((x) => x.place === i + 1), tr = tb.insertRow();
        if (r && r.player === me) tr.className = "me";
        for (const v of ["#" + (i + 1), sharePct(bp), r ? short(r.player) : "-", r ? r.payoutSat.toLocaleString("en-US") + " sat" : "-"]) { const td = tr.insertCell(); td.textContent = v; }
      });
    };
    let mine = null, agreeing = 0;
    for (let n = 0; n < 40 && !(mine && agreeing >= needed); n++) {
      const got = await boards(seats, rid);
      const runs = got.map((b) => runOf(b, h.entry)).filter((r) => r && r.outcome);
      const by = new Map(); for (const r of runs) { const key = r.outcome + "/" + r.score; by.set(key, (by.get(key) || 0) + 1); }
      const top = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top) { agreeing = top[1]; mine = runs.find((r) => r.outcome + "/" + r.score === top[0]); }
      showBoard(got);
      rSay.textContent = mine ? "The round's nodes replayed your run: " + String(mine.outcome).toLowerCase() + ", " + Number(mine.score).toLocaleString("en-US") + " (" + agreeing + " agree)." : "Waiting for the round's nodes to replay your run …";
      if (!(mine && agreeing >= needed)) await wait(3000);
    }
    O.result.seats = mine ? { outcome: mine.outcome, score: mine.score, agreeing, same: mine.score === core.score } : null;
    step("replayed", O.result.seats);
    // THE SIGNED RESULT: the committee signs the day's results at its end; a day that ends soon is waited for, a later one the login page reads
    const left = endMs - Date.now();
    if (!(left < 20 * 60000)) { rSay.textContent += " The round's nodes sign the day's results at " + new Date(endMs).toISOString().slice(11, 16) + " UTC; your login page shows them then."; step("shown", { signedLater: true }); return; }
    rSay.textContent += " The day ends in " + clock(left) + ": its signed result follows then.";
    await wait(Math.max(0, left));
    for (const until = Date.now() + 15 * 60000; Date.now() < until;) {
      const sr = await C.handoffSignedResult({ roundId: rid, entryId: h.entry, committee: h.committee, verify: A.verify });
      if (sr.ok) { O.result.signed = { outcome: sr.outcome, score: Number(sr.score), signers: sr.signers.length, final: !!sr.final }; rSay.textContent = "Result signed by " + sr.signers.length + " nodes: " + String(sr.outcome).toLowerCase() + ", " + Number(sr.score).toLocaleString("en-US") + (sr.final ? "." : " (" + sr.needed + " needed) …"); }
      if (sr.ok && sr.final) break;
      await wait(5000);
    }
    showBoard(await boards(seats, rid));
    step("signed", O.result.signed || null);
  }
  if (over) { finish(); return; }
  sheet("intro"); countdown();
  requestAnimationFrame(loop);
}).catch((e) => stop((e && e.message) || String(e)));

paintSound();
addEventListener("resize", () => { try { fit(); } catch (_) { /* not laid out yet */ } });

return {  };
})();
})();
