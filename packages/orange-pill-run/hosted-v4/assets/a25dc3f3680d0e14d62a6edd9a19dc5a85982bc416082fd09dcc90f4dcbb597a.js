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
//   8a3f50ac008998d9 packages/arena-protocol/src/utf8.js
//   3ba39b03f462208b packages/arena-protocol/src/encode.js
//   d37961d4c145447b packages/arena-protocol/src/sha256.js
//   3d9727361acb2f35 packages/arena-protocol/src/bytes.js
//   8a9328c96a68a59d packages/arena-protocol/src/hash.js
//   43a6acec9cbbb306 packages/arena-protocol/src/old-series.js
//   6f4c793364d64821 packages/arena-protocol/src/genesis-ids.js
//   5aa82736f16a7e30 packages/arena-protocol/src/constants.js
//   8f3b7f294b4ad509 packages/arena-protocol/src/receipt.js
//   55c06392e9026ce8 packages/arena-protocol/src/checkpoint.js
//   a8eaddde8fbcfe27 packages/arena-client/src/reread.js
//   a55e87f3c9771d44 packages/arena-protocol/src/lock-expiry.js
//   17797ad58199b0ff packages/arena-protocol/src/point.js
//   85b2337cb70e172e packages/arena-protocol/src/payout.js
//   4e98a66c333222fb packages/arena-protocol/src/contribution.js
//   aa8ccf7c8ba4c8d9 packages/arena-protocol/src/donation.js
//   f06c1aca13fdce8b packages/arena-protocol/src/contracts.js
//   569208b5a74074fc packages/arena-protocol/src/tick.js
//   d8359b5128f28b1f packages/arena-protocol/src/first-mark.js
//   fe9e208208601567 packages/arena-protocol/src/batch.js
//   eeb4ab48dab9b405 packages/arena-protocol/src/transcript.js
//   e6238e71786fe96f packages/arena-protocol/src/inputs-read.js
//   0c9f081eba29c1f8 packages/arena-protocol/src/entry-proof.js
//   f8e6d405f9a47bda packages/orange-pill-run/client/src/hosted-plan.js
//   9726ad1f0164168e packages/orange-pill-run/client/src/hosted-run.js
(() => {
"use strict";
const __m = Object.create(null);
__m["packages/orange-pill-run/src/sim/constants.js"] = (() => {
const VERSIONS = {
  "opr-1": { run: 3.2, boost: 4.8, foe: 1, hopP: 80, hopUp: 40, timePerS: 2 },
  "opr-2": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20 },
  "opr-3": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true },
  "opr-4": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2 },
  "opr-5": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2, more: 0.2 },
  "opr-6": { run: 2.88, boost: 4.32, foe: 0.9, hopP: 88, hopUp: 44, timePerS: 20, safeCp: true, runOut: 2, more: 0.2, minJ: 9 },
};
const GAME_VERSION = "opr-6";
const RUN_OUT = 18;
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

const COL = { text: "#f6ece4", soft: "#c8bab2", dim: "#8c8086", btc: "#f7931a", gold: "#ffd166", blue: "#58a6ff", green: "#3fb950", red: "#f85149" };

const PW_INFO = {
  pill: { t: 1200, text: "ORANGE PILL · bigger, survives 1 hit", color: "#f7931a", icon: "💊" },
  diamond: { t: 480, text: "DIAMOND HANDS · 8 s invincible", color: "#7ee8ff", icon: "💎" },
  laser: { t: 720, text: "LASER EYES · 12 s, shoots foes", color: "#ff4a3a", icon: "👁" },
  magnet: { t: 720, text: "SATS MAGNET · 12 s, pulls coins", color: "#c08cff", icon: "🧲" },
  moon: { t: 600, text: "MOON BOOTS · 10 s, double jump", color: "#ffe9a8", icon: "🌙" },
};
const PW_ORDER = ["pill", "moon", "diamond", "laser", "magnet"];

function fmtUsd(v) {
  const s = String(Math.round(v)); let out = "";
  for (let i = 0; i < s.length; i++) { if (i > 0 && (s.length - i) % 3 === 0 && s[i - 1] !== "-") out += ","; out += s[i]; }
  return "$" + out;
}

return { ACC, C0, COL, CUT_V, DEATH_PENALTY, GAME_VERSION, GRAV, JUMP_V, MAXFALL, MAX_STEPS, PH, PW, PW_INFO, PW_ORDER, RESPAWN_GRACE, ROWS, RUN_OUT, SAFE_STEPS, STEP, T, TILE, TIME_LIMIT, VERSIONS, VH, fmtUsd, isSolid, rulesOf };
})();
__m["packages/orange-pill-run/src/sim/trig.js"] = (() => {
const PI = 3.141592653589793;
const TWO_PI = 2 * PI;
const SIN_N = 4096;                       // table entries per full turn
const SIN_ONE = 65536;                           // table values are sin * 65536, rounded to integers
const SIN_TABLE = new Int32Array(SIN_N);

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

function sinIdx(i) { return SIN_TABLE[((i % SIN_N) + SIN_N) % SIN_N] / SIN_ONE; }
function sinRad(x) { return sinIdx(Math.floor(x * RAD_TO_IDX + 0.5)); }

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
const { T, ROWS, VH, STEP, GRAV, JUMP_V, CUT_V, ACC, MAXFALL, PW, PH, TIME_LIMIT, DEATH_PENALTY, RESPAWN_GRACE, C0, TILE, isSolid, COL, PW_INFO, PW_ORDER, fmtUsd, rulesOf } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { sinRad, hypotD } = __m["packages/orange-pill-run/src/sim/trig.js"];

const copyOf = (v) => Array.isArray(v) ? v.map(copyOf) : ArrayBuffer.isView(v) ? v.slice()
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).map((k) => [k, copyOf(v[k])])) : v;

function newWorld(L) {
  const Lw = copyOf(L);
  return { L: Lw, R: rulesOf(Lw.version || "opr-1"), f: 0, done: false, time: 0, penalty: 0, rugs: new Map(), rugGone: [], fx: [], bills: [], qHits: 0, qN: 0,
    p: { x: 3 * T, y: 12 * T - PH, vx: 0, vy: 0, ground: false, coyote: 0, buffer: 0, facing: 1, hurtT: 0, shield: false, boost: 0, pw: { pill: 0, diamond: 0, laser: 0, magnet: 0, moon: 0 }, cp: 0, anim: 0, prevJump: false, landT: 0, dying: 0, fell: false, why: "", cause: "", dj: false },
    stats: { coins: 0, blocks: 0, stomps: 0, hits: 0, high: false, finished: false, printers: 0, powers: 0 } };
}
const tileAt = (W, tx, ty) => (tx < 0 || tx >= W.L.w) ? TILE.GROUND : ty >= ROWS ? TILE.EMPTY : ty < 0 ? TILE.EMPTY : W.L.t[ty * W.L.w + tx];
function respawn(W) { const p = W.p; if (p.dying > 0) return; W.stats.hits++; p.dying = 55; p.fell = p.y > VH; p.why = p.fell || p.cause === "fell" ? "you fell" : ""; p.cause = ""; p.vx = 0; p.vy = p.fell ? 0 : -6; p.boost = 0; p.shield = false; p.pw = { pill: 0, diamond: 0, laser: 0, magnet: 0, moon: 0 }; }
function respawnNow(W) { const p = W.p, c = W.L.checkpoints[p.cp]; W.rugGone.forEach((k) => { W.L.t[k] = TILE.RUG; W.rugs.delete(k); }); W.rugGone = []; p.x = c.x * T; p.y = c.row * T - PH; p.vx = 0; p.vy = 0; p.hurtT = RESPAWN_GRACE;
  if (W.R.safeCp) { p.buffer = 0; p.coyote = 0; p.dj = false; W.bills = []; W.L.enemies.forEach((e) => { if (e.kind === "bear" && !(e.dead === 0 || e.dead)) { e.x = e.x0; e.charging = false; } }); }
  W.penalty += DEATH_PENALTY; W.time = W.f * STEP + W.penalty; W.fx.push({ kind: "text", text: "+3 s penalty", x: p.x + 8, y: p.y - 6, t: 60, color: COL.red }); }
function givePower(W, kind, x, y) { const p = W.p, info = PW_INFO[kind]; p.pw[kind] = info.t; W.stats.powers++;
  W.fx.push({ kind: "text", text: info.text.split(" · ")[0] + "!", x, y: y - 14, t: 80, color: info.color }); W.fx.push({ kind: "ring", x: p.x + 8, y: p.y + 11, t: 24, color: info.color }); }
function killFoe(W, e, text) { e.dead = 34; W.stats.stomps++; W.fx.push({ kind: "text", text, x: e.x + 10, y: (e.y || e.row * T - 20) - 8, t: 50, color: COL.gold }); W.fx.push({ kind: "puff", x: e.x + 10, y: (e.y || e.row * T - 20) + 14, t: 18 }); }
function hurt(W) { const p = W.p; if (p.hurtT > 0 || p.pw.diamond > 0) return;
  if (p.pw.pill > 0) { p.pw.pill = 0; p.hurtT = 70; W.fx.push({ kind: "text", text: "orange pill used up", x: p.x + 8, y: p.y - 6, t: 60, color: COL.btc }); return; } if (p.shield) { p.shield = false; p.hurtT = 60; W.fx.push({ kind: "text", text: "wallet saved you", x: p.x + 8, y: p.y - 6, t: 60, color: COL.blue }); return; } respawn(W); }
const camXHint = (W) => W.p.x - 300;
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
const { T, ROWS, PW, PH, C0, TILE, GAME_VERSION, SAFE_STEPS, RUN_OUT, isSolid, rulesOf } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { newWorld, stepWorld } = __m["packages/orange-pill-run/src/sim/world.js"];
const { sinRad } = __m["packages/orange-pill-run/src/sim/trig.js"];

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

function checkpointSafe(L, cx, row, hz = hazardList(L)) {
  const paths = respawnPaths(L, cx, row);
  return !!paths && !hz.some((h) => touches(L, paths, h));
}

const surfaceOf = (L, cx) => (cx >= 0 && cx < L.w && L.colMeta[cx] >= 0 ? L.meta[L.colMeta[cx]].top : -1);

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
  const meta = []; let prevTop = 12;
  cs.forEach(([t, o, h, l, c], i) => { let top = Math.round(rowOf(Math.max(o, c))); top = Math.min(11, Math.max(top, prevTop - 3, 5));
    meta.push({ i, t, o, h, l, c, green: c >= o, move: (c - o) / o, top, bottom: Math.max(top, Math.round(rowOf(Math.min(o, c)))), wick: Math.max(1, top - 4, Math.round(rowOf(h))) }); prevTop = top; });
  const segs = []; meta.forEach((m) => { const s = segs[segs.length - 1]; if (s && s.top === m.top) s.items.push(m); else segs.push({ top: m.top, items: [m] }); });
  let x = C0; segs.forEach((s, si) => { s.x0 = x; s.items.forEach((m, k) => { m.x0 = x; m.real = k === 0; m.seg = si; x += 3; }); s.x1 = x - 1; x += 1; });
  const endX = x;
  const L = { w: endX + 24, t: new Uint8Array((endX + 24) * ROWS), meta, segs, colMeta: new Int16Array(endX + 24).fill(-1), coins: [], enemies: [], clouds: [], items: [], checkpoints: [{ x: 3, row: 12 }], goal: endX + (R.runOut || RUN_OUT), chartEnd: endX, rampEnd: endX + RUN_OUT, dayHigh: null, seed: seed | 0, version, from: cs[0][0], to: cs[n - 1][0] };
  const set = (cx, y, v) => { if (cx >= 0 && cx < L.w && y >= 0 && y < ROWS) L.t[y * L.w + cx] = v; };
  const get = (cx, y) => L.t[y * L.w + cx];
  const coin = (cx, y) => L.coins.push({ x: cx * T + T / 2, y: y * T + T / 2, got: false });
  const foe = (cx, row, half) => L.enemies.push({ x: cx * T, row, x0: cx * T, dir: -1, span: half * T });
  for (let cx = 0; cx < C0; cx++) { set(cx, 12, 1); set(cx, 13, 1); }
  for (let cx = 5; cx <= 7; cx++) set(cx, 8, cx === 6 ? 4 : 2);
  coin(9, 10); coin(10, 10); coin(11, 10); L.items.push({ kind: "wallet", x: 2 * T + 12, y: 10 * T, got: false });
  meta.forEach((m) => { for (let cx = m.x0; cx < m.x0 + 3; cx++) { L.colMeta[cx] = m.i; for (let y = m.top; y <= 11; y++) set(cx, y, m.real ? (m.green ? 7 : 8) : 10); set(cx, 12, 1); set(cx, 13, 1); } });
  segs.forEach((s, si) => { const nx = s.x1 + 1, nxt = segs[si + 1]; if (!nxt) return;
    const dump = nxt.top > s.top + 1 && si > 0;
    if (dump) { set(nx, Math.max(s.top, nxt.top), 6); s.pit = true; return; }
    for (let y = Math.max(s.top, nxt.top) + 1; y <= 13; y++) set(nx, y, 9); });
  meta.forEach((m) => { if (!m.real) return; if (m.green) { coin(m.x0, m.top - 2); coin(m.x0 + 2, m.top - 2); } if (m.wick < m.top - 1) coin(m.x0 + 1, m.wick); });
  meta.forEach((m) => { if (!m.real || m.i < 2) return; if (!m.green) L.enemies.push({ x: (m.x0 + 1) * T, row: m.top, x0: (m.x0 + 1) * T, dir: -1, span: 1.1 * T });
    else if (m.i % 2 === 0) L.enemies.push({ x: (m.x0 + 1) * T, row: m.top, x0: (m.x0 + 1) * T, dir: 0, span: 0, hop: true }); });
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
  if (R.safeCp) { const plan = []; for (let k = 6; k < n; k += 6) plan.push(meta[k].x0 + 1);
    const GAP = 3, SHIFT = 18, row = (cx) => surfaceOf(L, cx), cpPaths = [respawnPaths(L, 3, 12)];
    const SHIFTS = []; for (let k = 1; k <= SHIFT; k++) SHIFTS.push(k);
    L.moved = 0; L.taken = 0;
    const standOk = (cx, r) => cx >= 0 && cx < L.w && L.colMeta[cx] >= 0 && [TILE.CG, TILE.CR, TILE.PLAT].includes(get(cx, r)) && get(cx, r - 1) === TILE.EMPTY && !isSolid(get(cx, r - 2));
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
      const tryMove = (c, takeRest) => { const done = [], out = [];
        for (const src of c.hit) { const e = shifted(src, c.paths);
          if (e) { done.push([src, { ...src }]); Object.assign(src, e); }
          else if (takeRest) out.push(src);
          else { done.forEach(([s0, was]) => Object.assign(s0, was)); return false; } }
        L.moved += done.length; L.taken += out.length;
        L.enemies = L.enemies.filter((e) => !out.includes(e)); L.clouds = L.clouds.filter((e) => !out.includes(e)); return true; };
      for (const c of byHits) if (tryMove(c, false)) return place(c);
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
  const bd = cfg.billDist || 0;
  const bill = bd > 0 && p.ground && W.bills.some((bl) => bl.x - (p.x + PW) > -6 && bl.x - (p.x + PW) < bd && (bl.by === undefined ? bl.y : bl.by) + 8 > p.y && (bl.by === undefined ? bl.y : bl.by) < p.y + PH + 2);
  if ((gap || wall || foe || bill) && !cfg.hold) cfg.hold = cfg.jumpFrames;
  if (cfg.hold > 0) cfg.hold--;
  return { jump: cfg.hold > 0 };
}

return { BOT_CONFIGS, botInput };
})();
__m["packages/orange-pill-run/src/sim/score.js"] = (() => {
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
const { GAME_VERSION, VERSIONS, MAX_STEPS } = __m["packages/orange-pill-run/src/sim/constants.js"];
const { newWorld, stepWorld } = __m["packages/orange-pill-run/src/sim/world.js"];
const { scoreOf } = __m["packages/orange-pill-run/src/sim/score.js"];

const MAX_PRESSES = MAX_STEPS;                 // more presses than steps cannot be real
const MAX_STEP_VALUE = 10_000_000;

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

const { sqrtD } = __m["packages/orange-pill-run/src/sim/trig.js"];

const HOLD_ABOVE = 70;
const GRID_SHARE = 0.8;
const REACT_BEFORE = 30, REACT_AFTER = 40;   // a press belongs to a hazard when it goes down from 30 steps before to 40 after it showed

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => { if (xs.length < 2) return 0; const m = mean(xs); return sqrtD(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length); };
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const r3 = (x) => Math.round(x * 1000) / 1000;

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
  if (cross.devicePlayers >= 5) add(5, `${cross.devicePlayers} players on one device type`);
  if (flags.hidden || (t && (Number(t.hidden) > 0 || Number(t.hiddenMs) > 0 || Number(t.blur) > 0))) add(10, 'the game tab was hidden or lost focus during the run');
  if (t && t.first != null && Number(t.first) >= 0 && Number(t.first) < 120 && (feat.n || 0) > 0) add(10, `first press ${Math.round(t.first)} ms after the level showed`);
  if (cross.ageMs != null && cross.ageMs < 10 * 60000 && cross.newNearby >= 3) add(15, `one of ${cross.newNearby} new players within minutes`);
  out.sort((a, b) => b.points - a.points);
  return { score: Math.min(100, out.reduce((a, r) => a + r.points, 0)), reasons: out };
}

const topReasons = (s, n = 3) => (s && s.reasons ? s.reasons.slice(0, n).map((r) => r.why) : []);

return { GRID_SHARE, HOLD_ABOVE, gridOf, logSignals, runFeatures, scoreRun, topReasons };
})();
__m["packages/orange-pill-run/src/sim/core.js"] = (() => {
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
  BOT_HOLD_ABOVE: HOLD_ABOVE,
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

function over(st) { return st.W.done || st.W.f >= MAX_STEPS || st.ticks >= st.length; }

function played(st) { return st.down >= 0 ? [...st.presses, [st.down, st.W.f]] : st.presses.slice(); }

function stateText(st) {
  const W = st.W, L = W.L;
  let tiles = "";
  for (let i = 0; i < L.t.length; i++) tiles += (L.t[i] < 16 ? "0" : "") + L.t[i].toString(16);
  return JSON.stringify([st.forfeit, st.ticks, st.length, st.down, st.presses.length, W.f, W.done, W.time, W.penalty, W.qHits, W.qN, W.p, W.stats,
    W.bills, [...W.rugs], W.rugGone, L.coins, L.enemies, L.items, L.dayHigh, L.checkpoints, tiles]);
}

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

const AHEAD_COLS = 6;
const POP_LIFE = 48;              // a popup lives 48 steps = 0.8 s (60 steps a second), whatever the simulation's own fx timer says
const POP_RISE = 0.6;             // px per step it drifts up
const HINT_LIFE = 300, HINT_GAP = 320;

function aheadZone(runner, col) {
  const x0 = runner.x + runner.w;
  return { x0, x1: x0 + AHEAD_COLS * col, y0: runner.top, y1: runner.bottom };
}
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const popSize = (small) => (small ? 12 : 16);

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

function layoutHint(w, cssW, hudTop, runner, col) {
  const bw = w + 20, x0 = Math.max(8, cssW / 2 - bw / 2), r = { x0, x1: Math.min(cssW - 8, x0 + bw), y0: hudTop + 4, y1: hudTop + 32 };
  return overlaps(r, aheadZone(runner, col)) ? null : r;
}

function hintAge(seen, key, f, onScreen) {
  const s = seen[key];
  if (s === undefined) { if (onScreen && f >= (seen.next || 0)) { seen[key] = f; seen.next = f + HINT_GAP; } return -1; }
  const age = f - s; return age >= 0 && age < HINT_LIFE ? age : -1;
}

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

const fmtSats = (n) => Math.max(0, Math.floor(Number(n) || 0)).toLocaleString("en-US");
function fmtLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? h + " h " + m + " min" : m ? m + " min " + x + " s" : x + " s";
}
const fmtTime = (t) => (Number.isFinite(Number(t)) ? Number(t).toFixed(1) + " s" : "-");

const isMine = (r, me) => !!(r && me && ((r.player && me.pubkey) ? r.player === me.pubkey : (r.key && me.rowKey) ? r.key === me.rowKey : false));

function myBest(me, board) {
  const runs = ((me && me.attempts) || []).filter((a) => a && a.state === "scored" && a.score && Number.isFinite(a.score.total));
  if (!runs.length) return null;
  runs.sort((a, b) => (b.score.total - a.score.total) || (a.score.timeS - b.score.timeS));
  const best = runs[0];
  const row = (board || []).find((r) => isMine(r, me));
  return { total: best.score.total, timeS: best.score.timeS, attempt: best.attempt, rank: row ? row.rank : null };
}

function usedOf(me, opened = []) {
  const ids = new Set(((me && me.attempts) || []).map((a) => a && a.attempt).filter(Boolean));
  for (const a of opened || []) if (a) ids.add(a);
  return Math.max(me ? Number(me.used || 0) : 0, ids.size);
}

const INTRO_TOP = 10;
function introBoard(board, me, n = INTRO_TOP) {
  const rows = (board || []).map((r) => ({ rank: String(r.rank), name: String(r.name || ""), score: fmtSats(r.score), time: fmtTime(r.timeS), me: isMine(r, me) }));
  const top = rows.slice(0, n), own = rows.slice(n).find((r) => r.me) || null;
  return { rows: top, own, empty: top.length ? null : "No run yet - be the first" };
}

const isFree = (round) => !!round && !(Number(round.entrySats) > 0);
const FREE_LABEL = "Play · free";
function introModel({ round, me, board, wallet, nowMs = Date.now(), loading = false, opened = [], top = INTRO_TOP }) {
  const m = { line: "Run yesterday's Bitcoin chart. Tap to jump. Don't fall.", practice: false };
  if (!wallet) {
    m.practice = true;
    m.button = { label: "Practice run (free)", disabled: false, why: "Open the game in the Arena to play the daily round." };
    return m;
  }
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
  m.tag = (round.test ? "TEST " : "DAY ") + (round.number || "");
  m.best = round.best ? fmtSats(round.best.score) + " in " + fmtTime(round.best.timeS) + " by " + round.best.name : "No run yet - be the first";
  const used = usedOf(me, opened);
  m.attempts = "Your attempts: " + used + " of " + max;
  const mine = me ? myBest(me, board) : null;
  m.mine = mine ? "Your best: " + fmtSats(mine.total) + (mine.rank ? " · rank " + mine.rank : "") : "Your best: no run yet";
  m.left = round.phase === "soon" ? "Opens in " + fmtLeft(round.startMs - nowMs) : "Time left: " + fmtLeft(round.endMs - nowMs);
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
  else if (pay.state === "short") {
    off(wallet.canTopUp ? "You need about " + fmtSats(pay.need) + " sats - get 300 free sats" : "Your balance is too low: you need about " + fmtSats(pay.need) + " testnet sats (the entry and the payment's fee).");
    if (wallet.canTopUp) m.topUp = { label: "Get 300 free sats" };
  }
  else m.button = { label, disabled: false, why: pay.state === "coming" ? (wallet.welcomeComing ? "Your welcome sats are on their way" : "Your sats are on their way") + " - they pay the entry while you play." : "" };
  return m;
}

const FEE_GUESS_SATS = 3;
function payableOf(wallet, entry = 100) {
  const b = wallet && wallet.balance;
  if (!b) return { state: wallet && (wallet.welcomeComing || wallet.topUpComing) ? "coming" : "unknown", need: entry + FEE_GUESS_SATS };
  const best = Number.isFinite(Number(b.best)) && b.best != null ? Number(b.best) : Number(b.sats) || 0;
  const payable = b.payable == null || !Number.isFinite(Number(b.payable)) ? null : Number(b.payable);
  const fee = Math.max(FEE_GUESS_SATS, payable !== null && best > 0 ? best - payable : 0);
  const need = entry + fee;
  if (best >= need) return { state: "ok", need };
  const coming = Number(b.coming) || 0;
  if (wallet.welcomeComing || wallet.topUpComing || (coming > 0 && best + coming >= need)) return { state: "coming", need };
  return { state: "short", need };
}

function entryLine(entry, why) {
  if (entry === "paid") return { kind: "ok", text: "Entry paid - this run counts." };
  if (entry === "not-paid") return { kind: "bad", text: "Entry not paid - this run does not count." + (why ? " (" + why + ")" : "") };
  if (entry === "practice") return { kind: "", text: "Practice run - not sent." };
  if (entry === "free") return { kind: "", text: "" };   // a free round has no entry to speak of (#3273)
  return { kind: "wait", text: "Waiting for your entry - the run counts once the 100 sats are paid." };
}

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
  if (me) { const best = Math.max(after ? after.total : 0, before ? before.total : 0);
    out.facts = [after && after.rank ? "Rank " + after.rank : "Not ranked yet", best > 0 ? "best " + fmtSats(best) : null, Math.max(0, max - usedOf(me, opened)) + " of " + max + " left"].filter(Boolean).join(" · "); }
  return out;
}

const boardRows = (board, me = null) => (board || []).map((r) => ({ rank: String(r.rank), name: String(r.name || ""), score: fmtSats(r.score), time: fmtTime(r.timeS), replay: r.replay || null, me: isMine(r, me) }));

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

const cv = document.getElementById("cv"), ctx = cv.getContext("2d");
let cssW = 800, cssH = 450, dpr = 1, zoom = 1, viewW = 600, viewH = 336, camX = 0, camY = 0, R = 1;
let hudTop = 0, hudTopPill = 0, camW = null;
const PAD = 10, PILL_H = 26;
const OUT = "rgba(20,10,8,.55)";
const mk = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const hash = (a, c) => { let h = (a * 374761393 + c * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
let ASSET = {};
function fit() {
  const st = document.getElementById("stage"); cssW = Math.max(240, st.clientWidth); cssH = Math.max(180, st.clientHeight);
  dpr = window.devicePixelRatio || 1; cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr); cv.style.width = cssW + "px"; cv.style.height = cssH + "px";
  const small = cssW < 600, mid = !small && cssW < 900, h = (small ? 15 : 18) + 14, mh = mid ? 40 : 58;
  const hudBottom = small ? PAD + h + 6 + h + 6 + mh : mid ? PAD + h + 6 + mh : PAD + Math.max(h, mh);
  const pillY = small ? hudBottom + 6 : PAD + h + 6;     // the entry pill: under the mini chart (narrow), under the stat pills (wide)
  hudTop = hudBottom + 6; hudTopPill = Math.max(hudTop, pillY + PILL_H + 6);
  const pl = document.getElementById("pill");
  if (pl) Object.assign(pl.style, small ? { top: pillY + "px", left: "50%", transform: "translateX(-50%)", maxWidth: (cssW - 2 * PAD) + "px" }
    : { top: pillY + "px", left: PAD + "px", transform: "none", maxWidth: (mid ? cssW - Math.min(360, cssW * .5) - 4 * PAD : Math.max(160, cssW - 440 - 2 * PAD)) + "px" });
  const band = Math.max(120, cssH - hudTop);
  zoom = Math.max(.85, Math.min(band / (VH * 0.62), cssW / ((small ? 15 : 25) * T)));
  viewW = cssW / zoom; viewH = cssH / zoom; R = dpr * zoom; camW = null;
  buildAssets();
}
function buildAssets() {
  ASSET = {};
  const dirt = mk(96 * R, 96 * R), g = dirt.getContext("2d"); g.scale(R, R);
  const dg = g.createLinearGradient(0, 0, 0, 96); dg.addColorStop(0, "#4a2c22"); dg.addColorStop(1, "#2e1913"); g.fillStyle = dg; g.fillRect(0, 0, 96, 96);
  for (let i = 0; i < 140; i++) { const x = hash(i, 1) * 96, y = hash(i, 2) * 96, r = .6 + hash(i, 3) * 2.2; g.fillStyle = hash(i, 4) > .5 ? "rgba(120,80,56,.55)" : "rgba(10,4,2,.35)"; g.beginPath(); g.ellipse(x, y, r * 1.4, r, hash(i, 5) * 3, 0, 7); g.fill(); }
  for (let i = 0; i < 8; i++) { const x = hash(i, 9) * 96, y = hash(i, 8) * 96; const sg = g.createRadialGradient(x - 1, y - 1, 0, x, y, 4); sg.addColorStop(0, "#9a7a62"); sg.addColorStop(1, "#4a3024"); g.fillStyle = sg; g.beginPath(); g.ellipse(x, y, 4, 3, 0, 0, 7); g.fill(); }
  ASSET.dirt = ctx.createPattern(dirt, "repeat");
  const br = mk(48 * R, 48 * R), b = br.getContext("2d"); b.scale(R, R); b.fillStyle = "#2a1612"; b.fillRect(0, 0, 48, 48);
  for (let r = 0; r < 4; r++) for (let c = -1; c < 3; c++) { const x = c * 24 + (r % 2 ? 12 : 0) + 1, y = r * 12 + 1, w = 22, h = 10;
    const bg2 = b.createLinearGradient(0, y, 0, y + h); const base = hash(r * 7 + c, 3) * 20; bg2.addColorStop(0, `rgb(${190 + base},${100 + base / 2},${62})`); bg2.addColorStop(1, `rgb(${120 + base},${54},${34})`);
    b.fillStyle = bg2; b.beginPath(); b.roundRect ? b.roundRect(x, y, w, h, 1.5) : b.rect(x, y, w, h); b.fill(); b.fillStyle = "rgba(255,230,200,.18)"; b.fillRect(x + 1, y + 1, w - 2, 1.2); }
  ASSET.brick = ctx.createPattern(br, "repeat");
  ASSET.clouds = [0, 1, 2].map((k) => { const w = 260, h = 90, c = mk(w * R, h * R), cg = c.getContext("2d"); cg.scale(R, R); cg.filter = "blur(" + 7 + "px)";
    for (let i = 0; i < 9; i++) { const x = 30 + hash(k, i) * 200, y = 40 + (hash(i, k) - .5) * 26, r = 18 + hash(k + 3, i) * 26; const gg = cg.createRadialGradient(x, y - r * .3, 2, x, y, r); gg.addColorStop(0, "rgba(255,200,170,.22)"); gg.addColorStop(1, "rgba(120,70,110,0)"); cg.fillStyle = gg; cg.beginPath(); cg.arc(x, y, r, 0, 7); cg.fill(); }
    return c; });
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

const STARS = Array.from({ length: 160 }, (_, i) => [hash(i, 1), hash(i, 2), hash(i, 3)]);
let L0 = null;
function drawBackdrop(f) {
  SCR(); const sky = ctx.createLinearGradient(0, 0, 0, cssH);
  sky.addColorStop(0, "#0a0716"); sky.addColorStop(.45, "#1d1032"); sky.addColorStop(.75, "#4a1d3a"); sky.addColorStop(.92, "#8a3a26"); sky.addColorStop(1, "#b5561a");
  ctx.fillStyle = sky; ctx.fillRect(0, 0, cssW, cssH);
  STARS.forEach(([a, b2, k]) => { const x = ((a * cssW * 1.6 - camX * zoom * .02) % cssW + cssW) % cssW, y = b2 * cssH * .55; ctx.globalAlpha = .25 + .6 * Math.abs(Math.sin(f / 50 + k * 30)); ctx.fillStyle = "#fff6e0"; ctx.fillRect(x, y, k > .85 ? 2 : 1.2, k > .85 ? 2 : 1.2); });
  ctx.globalAlpha = 1;
  const mx = cssW * .8 - camX * zoom * .01, my = cssH * .16, mr = Math.min(cssW, cssH) * .07;
  const halo = ctx.createRadialGradient(mx, my, mr * .8, mx, my, mr * 4); halo.addColorStop(0, "rgba(255,215,150,.35)"); halo.addColorStop(1, "rgba(255,215,150,0)"); ctx.fillStyle = halo; ctx.fillRect(mx - mr * 4, my - mr * 4, mr * 8, mr * 8);
  const mg = ctx.createRadialGradient(mx - mr * .35, my - mr * .35, mr * .1, mx, my, mr); mg.addColorStop(0, "#fff8e6"); mg.addColorStop(.7, "#f4dca8"); mg.addColorStop(1, "#d8b478"); ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(mx, my, mr, 0, 7); ctx.fill();
  [[-.3, .2, .18], [.35, -.25, .12], [.15, .4, .1]].forEach(([dx, dy, r]) => { ctx.fillStyle = "rgba(180,140,90,.25)"; ctx.beginPath(); ctx.arc(mx + dx * mr, my + dy * mr, r * mr, 0, 7); ctx.fill(); });
  ctx.globalAlpha = .18; ctx.fillStyle = "#a06a2a"; ctx.font = "700 " + Math.round(mr * 1.1) + "px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("₿", mx + mr * .05, my + mr * .05); ctx.globalAlpha = 1;
  ASSET.clouds.forEach((c, i) => { const w = c.width / dpr, h = c.height / dpr, x = ((i * 420 - camX * zoom * .08 - f * .15 * (i + 1)) % (cssW + w) + cssW + w) % (cssW + w) - w, y = cssH * (.12 + i * .1); ctx.drawImage(c, x, y, w, h); });
  if (L0) { const m = L0.meta, hi = Math.max(...m.map((c) => c.h)), lo = Math.min(...m.map((c) => c.l)), span = cssW * 1.5, x0 = cssW * .04 - camX * zoom * .05, top = cssH * .2, h = cssH * .24, cw = span / m.length;
    const py = (pp) => top + (hi - pp) / (hi - lo || 1) * h;
    ctx.save(); m.forEach((c, i) => { const x = x0 + i * cw; if (x < -10 || x > cssW + 10) return; const col = c.green ? "rgba(86,211,100," : "rgba(255,123,114,";
      ctx.fillStyle = col + ".16)"; ctx.fillRect(x + cw * .45, py(c.h), Math.max(1, cw * .1), Math.max(1, py(c.l) - py(c.h)));
      ctx.shadowColor = c.green ? "#3fb950" : "#f85149"; ctx.shadowBlur = 5; ctx.fillStyle = col + ".22)"; ctx.fillRect(x + cw * .2, py(Math.max(c.o, c.c)), cw * .6, Math.max(1.5, py(Math.min(c.o, c.c)) - py(Math.max(c.o, c.c)))); ctx.shadowBlur = 0; }); ctx.restore(); }
  const base = (VH - camY) * zoom;
  [[.12, "#2a1734", 110, 46], [.22, "#21122a", 80, 34]].forEach(([par, col, hgt, amp]) => { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, cssH);
    for (let x = 0; x <= cssW + 20; x += 16) { const wx = (x / zoom + camX * par); ctx.lineTo(x, base - (hgt + amp * Math.sin(wx / 140) + amp * .5 * Math.sin(wx / 53)) * zoom); } ctx.lineTo(cssW, cssH); ctx.fill(); });
  const sw = ASSET.skylineW * zoom, sh = ASSET.skylineH * zoom, off = ((camX * zoom * .35) % sw + sw) % sw;
  for (let x = -off; x < cssW; x += sw) ctx.drawImage(ASSET.skyline, x, base - sh - 44 * zoom, sw, sh);
  ctx.fillStyle = "#150a10"; ctx.beginPath(); ctx.moveTo(0, cssH); for (let x = 0; x <= cssW + 20; x += 12) { const wx = x / zoom + camX * .6; ctx.lineTo(x, base - (28 + 10 * Math.sin(wx / 70) + 5 * Math.sin(wx / 23)) * zoom); } ctx.lineTo(cssW, cssH); ctx.fill();
  const hz = ctx.createLinearGradient(0, base - 140 * zoom, 0, base); hz.addColorStop(0, "rgba(181,86,26,0)"); hz.addColorStop(1, "rgba(181,86,26,.18)"); ctx.fillStyle = hz; ctx.fillRect(0, base - 140 * zoom, cssW, 140 * zoom);
}

function drawCandle(m, f) {
  const x = m.x0 * T, w = 3 * T, top = m.top * T, bodyB = (m.bottom + 1) * T, bot = 12 * T, g = m.green;
  const c1 = g ? ["#0f4a22", "#2ea043", "#5fe07a", "#1a7f37", "#0b3518"] : ["#5a1214", "#c8302e", "#ff7f78", "#a12a28", "#3e0c0e"];
  let sg = ctx.createLinearGradient(x, 0, x + w, 0); sg.addColorStop(0, g ? "#0c2814" : "#2a0c0d"); sg.addColorStop(.35, g ? "#1d4a2a" : "#4d1a1c"); sg.addColorStop(1, g ? "#081a0d" : "#1c0809");
  ctx.fillStyle = sg; ctx.fillRect(x + 2, bodyB, w - 4, bot - bodyB);
  ctx.fillStyle = "rgba(255,255,255,.04)"; for (let y = bodyB + 8; y < bot; y += 16) ctx.fillRect(x + 2, y, w - 4, 1);
  const bg = ctx.createLinearGradient(x, 0, x + w, 0); bg.addColorStop(0, c1[0]); bg.addColorStop(.18, c1[1]); bg.addColorStop(.34, c1[2]); bg.addColorStop(.55, c1[1]); bg.addColorStop(.85, c1[3]); bg.addColorStop(1, c1[4]);
  glow(g ? "rgba(63,185,80,.45)" : "rgba(248,81,73,.45)", 16, () => { rr(x + 1, top, w - 2, bodyB - top, 5); ctx.fillStyle = bg; ctx.fill(); });
  const vg = ctx.createLinearGradient(0, top, 0, bodyB); vg.addColorStop(0, "rgba(255,255,255,.25)"); vg.addColorStop(.25, "rgba(255,255,255,0)"); vg.addColorStop(1, "rgba(0,0,0,.25)");
  rr(x + 1, top, w - 2, bodyB - top, 5); ctx.fillStyle = vg; ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.35)"; rr(x + w * .22, top + 4, 4, Math.max(4, bodyB - top - 10), 2); ctx.fill();
  ctx.fillStyle = g ? "#a8ffb8" : "#ffc2bd"; rr(x + 3, top, w - 6, 3, 1.5); ctx.fill();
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
  for (let tx = a; tx <= e; tx++) for (let ty = 0; ty < ROWS; ty++) if (L.t[ty * L.w + tx] === TILE.FILL) { const yy = ty * T; const ng = ctx.createLinearGradient(tx * T, 0, tx * T + T, 0); ng.addColorStop(0, "#0d0812"); ng.addColorStop(.5, "#1c1426"); ng.addColorStop(1, "#0d0812"); ctx.fillStyle = ng; ctx.fillRect(tx * T, yy, T, T); }
  let run = -1; for (let tx = a; tx <= e + 1; tx++) { const exposed = tx <= e && L.t[12 * L.w + tx] === TILE.GROUND && !isSolid(tileAt(W, tx, 11)); if (exposed && run < 0) run = tx; if (!exposed && run >= 0) { drawGround(run, tx - 1, 12, L); run = -1; } }
  for (let tx = a; tx <= e; tx++) if (L.t[12 * L.w + tx] === TILE.GROUND && isSolid(tileAt(W, tx, 11))) { ctx.fillStyle = ASSET.dirt; ctx.fillRect(tx * T, 12 * T, T, 2 * T); }
  for (let tx = a; tx <= e; tx++) { const mi = L.colMeta[tx]; if (mi < 0) continue; const m = L.meta[mi]; if (L.t[m.top * L.w + tx] !== TILE.PLAT) continue; if (tx > a && L.colMeta[tx - 1] >= 0 && L.meta[L.colMeta[tx - 1]].top === m.top && L.t[m.top * L.w + tx - 1] === TILE.PLAT) continue;
    let tx2 = tx; while (tx2 + 1 <= L.w - 1 && L.colMeta[tx2 + 1] >= 0 && L.meta[L.colMeta[tx2 + 1]].top === m.top && L.t[m.top * L.w + tx2 + 1] === TILE.PLAT) tx2++; drawPlateau(tx, tx2, m.top, L); }
  L.meta.forEach((m) => { if (m.real && m.x0 * T < camX + viewW + 80 && (m.x0 + 3) * T > camX - 80) drawCandle(m, f); });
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

function drawHero(x, y, facing, anim, run, air, tint, alpha, f) {
  ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x + 8, y + 22); ctx.scale(1.3, 1.3); ctx.translate(0, -22); if (facing < 0) ctx.scale(-1, 1);
  const s = run ? Math.sin(anim) : air ? .6 : 0, bob = run ? Math.abs(Math.cos(anim)) * 1.2 : 0;
  if (alpha === 1) { ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(0, 22.5, 8, 2, 0, 0, 7); ctx.fill(); }
  const limb = (x0, y0, ang, len, wdt, col) => { ctx.save(); ctx.translate(x0, y0); ctx.rotate(ang); rr(-wdt / 2, 0, wdt, len, wdt / 2); ctx.fillStyle = col; ctx.fill(); ctx.restore(); };
  limb(-2, 14 - bob, -s * .7, 8.5, 4.2, "#1c2236"); limb(-1, 8 - bob, s * .8, 7, 3.4, "#24365e");
  const bg = ctx.createLinearGradient(-7, 0, 7, 0); bg.addColorStop(0, "#2a3f6e"); bg.addColorStop(.5, "#3c5a9a"); bg.addColorStop(1, "#1a2746"); rr(-6.5, 6.5 - bob, 13, 10, 4); ctx.fillStyle = bg; ctx.fill();
  glow(tint, 6, () => { ctx.fillStyle = tint; ctx.beginPath(); ctx.arc(0.5, 11.5 - bob, 3.2, 0, 7); ctx.fill(); }); ctx.font = "700 5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#2a1408"; ctx.fillText("₿", .5, 11.8 - bob);
  limb(2, 14 - bob, s * .7, 8.5, 4.2, "#262e48"); ctx.save(); ctx.translate(2, 14 - bob); ctx.rotate(s * .7); rr(-2.6, 7, 6.2, 2.6, 1.2); ctx.fillStyle = "#5a321a"; ctx.fill(); ctx.restore();
  ctx.save(); ctx.translate(-2, 14 - bob); ctx.rotate(-s * .7); rr(-2.6, 7, 6.2, 2.6, 1.2); ctx.fillStyle = "#4a2814"; ctx.fill(); ctx.restore();
  const hg = ctx.createRadialGradient(1, 0 - bob, 1, 0, 2 - bob, 7); hg.addColorStop(0, "#ffd9b8"); hg.addColorStop(1, "#c98a62"); ctx.fillStyle = hg; ctx.beginPath(); ctx.ellipse(.5, 2.5 - bob, 5, 5.2, 0, 0, 7); ctx.fill();
  ctx.fillStyle = "#5a321c"; ctx.beginPath(); ctx.ellipse(-.5, 5.5 - bob, 4.2, 2.4, 0, 0, Math.PI); ctx.fill();
  ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.ellipse(3, 2 - bob, .8, 1, 0, 0, 7); ctx.fill();
  const hm = ctx.createRadialGradient(-1, -4 - bob, 1, 0, -1 - bob, 8); hm.addColorStop(0, "#ffd27a"); hm.addColorStop(.5, tint); hm.addColorStop(1, "#8a3a06");
  ctx.fillStyle = hm; ctx.beginPath(); ctx.ellipse(0, -.5 - bob, 6.6, 4.6, 0, Math.PI, 0); ctx.fill(); rr(-7.5, -1 - bob, 15, 2, 1); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.55)"; ctx.beginPath(); ctx.ellipse(-2.5, -3 - bob, 2, 1, -.3, 0, 7); ctx.fill();
  if (alpha === 1) glow("#fff3b0", 10, () => { ctx.fillStyle = "#fffbe0"; ctx.beginPath(); ctx.arc(6.4, -2 - bob, 1.8, 0, 7); ctx.fill(); });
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
  [[-4, f % 20 < 10 ? 0 : 1], [4, f % 20 < 10 ? 1 : 0]].forEach(([dx, k]) => { ctx.fillStyle = "#3a2010"; ctx.beginPath(); ctx.ellipse(x + dx, y + 9 - k, 3, 1.6, 0, 0, 7); ctx.fill(); });
  [[0, 5, 10, 5], [0, 0, 8, 4.2], [0, -4.6, 5.5, 3.4]].forEach(([dx, dy, rx, ry], i) => { const g1 = ctx.createRadialGradient(x - 3, yy + dy - 2, 1, x, yy + dy, rx + 2); g1.addColorStop(0, "#d79a5a"); g1.addColorStop(.5, "#8a5524"); g1.addColorStop(1, "#4a2a10"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(x + dx, yy + dy, rx, ry, 0, 0, 7); ctx.fill(); });
  ctx.fillStyle = "#6a3e18"; ctx.beginPath(); ctx.moveTo(x - 1, yy - 7); ctx.quadraticCurveTo(x + 3, yy - 12, x + 1.5, yy - 9); ctx.fill();
  ctx.fillStyle = "rgba(255,240,220,.5)"; ctx.beginPath(); ctx.ellipse(x - 3.5, yy - 5.5, 1.6, .8, -.4, 0, 7); ctx.fill();
  [[-3, 0], [3, 0]].forEach(([dx]) => { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.ellipse(x + dx, yy + 1, 2.2, 2.5, 0, 0, 7); ctx.fill(); ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.arc(x + dx + d * .9, yy + 1.5, 1.1, 0, 7); ctx.fill(); });
  ctx.strokeStyle = "#1b0f0c"; ctx.lineWidth = 1.2; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(x - 5.5, yy - 2.6); ctx.lineTo(x - 1.2, yy - 1.2); ctx.moveTo(x + 5.5, yy - 2.6); ctx.lineTo(x + 1.2, yy - 1.2); ctx.stroke();
  ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.ellipse(x, yy + 5.2, 3, 1.4, 0, 0, Math.PI); ctx.fill(); ctx.fillStyle = "#fff"; ctx.fillRect(x - 1.6, yy + 5.1, 1.1, .9); ctx.fillRect(x + .4, yy + 5.1, 1.1, .9);
  ctx.fillStyle = "#3fb950"; ctx.font = "700 5px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("$", x + 6.5, yy + 6);
}
function drawBear(e, f) {
  const x = e.x + 12, base = e.row * T, run = e.charging, k = run ? Math.sin(f / 3) : 0;
  ctx.save(); ctx.translate(x, base); ctx.scale(1.35, 1.35); ctx.translate(-x, -base);
  ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(x, base - .5, 13, 2.4, 0, 0, 7); ctx.fill();
  if (e.dead) { const g1 = ctx.createLinearGradient(0, base - 8, 0, base); g1.addColorStop(0, "#7a5034"); g1.addColorStop(1, "#3a2414"); ctx.fillStyle = g1; ctx.beginPath(); ctx.ellipse(x, base - 3.5, 14, 4, 0, 0, 7); ctx.fill(); ctx.restore(); return; }
  const leg = (dx, ph) => { ctx.fillStyle = "#3e2616"; ctx.beginPath(); ctx.ellipse(x + dx + Math.sin(ph) * 2.2, base - 3, 2.6, 3.4, 0, 0, 7); ctx.fill(); };
  leg(-7, f / 3); leg(5, f / 3 + 2);
  const bg = ctx.createRadialGradient(x + 2, base - 15, 2, x, base - 10, 14); bg.addColorStop(0, "#a8734a"); bg.addColorStop(.6, "#6e4428"); bg.addColorStop(1, "#3a2212"); ctx.fillStyle = bg; ctx.beginPath(); ctx.ellipse(x + 1, base - 11 + k * .6, 12, 8.5, 0, 0, 7); ctx.fill();
  leg(-4, f / 3 + 1); leg(8, f / 3 + 3);
  const hx = x - 10, hy = base - 15 + k * .8; const hg = ctx.createRadialGradient(hx + 1, hy - 2, 1, hx, hy, 8); hg.addColorStop(0, "#b07c52"); hg.addColorStop(1, "#5a3620"); ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(hx, hy, 6.5, 0, 7); ctx.fill();
  [[-3, -5.5], [3.5, -5]].forEach(([dx, dy]) => { ctx.fillStyle = "#5a3620"; ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 2.4, 0, 7); ctx.fill(); ctx.fillStyle = "#c99a74"; ctx.beginPath(); ctx.arc(hx + dx, hy + dy, 1.1, 0, 7); ctx.fill(); });
  ctx.fillStyle = "#d8b08a"; ctx.beginPath(); ctx.ellipse(hx - 3.5, hy + 2, 3.4, 2.4, 0, 0, 7); ctx.fill(); ctx.fillStyle = "#1b0f0c"; ctx.beginPath(); ctx.arc(hx - 5.6, hy + 1.2, 1, 0, 7); ctx.fill();
  glow("#ff3b30", 8, () => { ctx.fillStyle = "#ff4a3a"; ctx.beginPath(); ctx.arc(hx - 2, hy - 1.5, 1.2, 0, 7); ctx.arc(hx + 2.2, hy - 1.5, 1.2, 0, 7); ctx.fill(); });
  ctx.strokeStyle = "#1b0f0c"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(hx - 3.6, hy - 3.6); ctx.lineTo(hx - .6, hy - 2.4); ctx.moveTo(hx + 4, hy - 3.6); ctx.lineTo(hx + 1, hy - 2.4); ctx.stroke();
  ctx.strokeStyle = "#f85149"; ctx.lineWidth = 1.4; ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(x - 1, base - 16); ctx.lineTo(x + 3, base - 12); ctx.lineTo(x + 5, base - 14); ctx.lineTo(x + 9, base - 8); ctx.stroke();
  ctx.restore();
}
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
  SCR();
  const vg = ctx.createRadialGradient(cssW / 2, cssH * .55, Math.min(cssW, cssH) * .3, cssW / 2, cssH / 2, Math.max(cssW, cssH) * .75); vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(5,0,10,.5)"); ctx.fillStyle = vg; ctx.fillRect(0, 0, cssW, cssH);
  const sx = (wx) => (wx - camX) * zoom, sy = (wy) => (wy - camY) * zoom;
  ghosts.forEach((gh) => { const i = Math.min(gh.path.length / 2 - 1, Math.floor(f / 2)) * 2; if (i >= 0) label(gh.name, sx(gh.path[i] + 8), sy(gh.path[i + 1]) - 14, 13, gh.color, .85); });
  drawn = []; const big = p.pw.pill > 0 ? 1.35 : 1, col = T * zoom;
  runnerBox = { x: (p.x - camX) * zoom, w: PW * zoom, top: (p.y + PH - PH * big - camY) * zoom, bottom: (p.y + PH - camY) * zoom };
  introduce(W, sx, sy);
  drawPops(W);
  if (p.dying > 0) { const k = p.dying / 55; ctx.fillStyle = `rgba(60,0,0,${.35 * k})`; ctx.fillRect(0, 0, cssW, cssH); label(p.why ? "REKT · " + p.why : "REKT", cssW / 2, cssH * .42, Math.min(72, cssW / 8), "#ff6b62", Math.min(1, k * 2)); label("+3 s · back to the last checkpoint", cssW / 2, cssH * .42 + Math.min(60, cssW / 10), 18, COL.text, Math.min(1, k * 2)); }
  drawHud(W, ghosts);
}
function pillShown() { const pl = document.getElementById("pill"); return !!pl && !pl.hidden; }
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
  const pp = small ? 18 : 24, gap = small ? 5 : 6;
  let x = pad; ctx.font = "700 " + fs + "px " + FONT;
  pills.forEach(([t, c]) => { const w = ctx.measureText(t).width + pp; pill(x, pad, w, h); label(t, x + w / 2, pad + h / 2 + 1, fs, c); x += w + gap; });
  x = placeHud(x, pad, h, small);
  const ptxt = onChart ? hhmm(m.t) + " UTC  " + usd(m.c) + "  " + (m.move >= 0 ? "▲ " : "▼ ") + Math.abs(m.move * 100).toFixed(2) + "%" : (chartPrice(L.meta) || { text: "BTC" }).text;   // kanban #3793: the intro's words for the same chart
  const pc = onChart ? (m.green ? COL.green : COL.red) : COL.text;
  ctx.font = "700 " + fs + "px " + FONT; let pw = ctx.measureText(ptxt).width + 24, px = small ? pad : x, py = small ? pad + h + 6 : pad;
  pill(px, py, pw, h); label(ptxt, px + pw / 2, py + h / 2 + 1, fs, pc);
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

const KEYS = ["x", "y", "by"];
const movers = (W) => [W.p, ...W.L.enemies, ...W.bills, ...W.L.clouds, ...W.L.items, ...W.L.coins];
const TELEPORT = 48;

function snapMovers(W) {
  const m = new Map();
  for (const o of movers(W)) m.set(o, [o.x, o.y, o.by]);
  return m;
}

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

const hintText = (fine) => (fine ? "Click, Space or ↑: short = small hop, hold = high jump" : "Tap: small hop · hold: high jump");

return { RULES_TITLE, RULES, hintText };
})();
__m["packages/arena-protocol/src/threshold.js"] = (() => {
function receiptsNeeded(slots) {
  if (slots === 2) return 2;
  if (slots === 7) return 5;
  if (slots === 9) return 5;
  if (slots === 3) return 2;
  throw new Error(`no committee threshold for ${slots} slots`);
}

function guardianThreshold(n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`no guardian threshold for ${n} seats`);
  return n - Math.floor((n - 1) / 3);
}

return { guardianThreshold, receiptsNeeded };
})();
__m["packages/arena-protocol/src/utf8.js"] = (() => {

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

function utf8Decode(bytes) {
  const units = [];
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

    if (c < 0x10000) units.push(c);
    else {
      c -= 0x10000;
      units.push(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
    }
    i += need + 1;
  }
  if (units.length <= 4096) return String.fromCharCode.apply(null, units);
  const parts = [];
  for (let k = 0; k < units.length; k += 4096) parts.push(String.fromCharCode.apply(null, units.slice(k, k + 4096)));
  return parts.join('');
}

return { utf8Decode, utf8Encode };
})();
__m["packages/arena-protocol/src/encode.js"] = (() => {

const { utf8Encode, utf8Decode } = __m["packages/arena-protocol/src/utf8.js"];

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

  i64(v) {
    if (typeof v !== 'bigint') throw new Error('i64 needs a BigInt, got ' + typeof v);
    if (v < -0x8000000000000000n || v > 0x7fffffffffffffffn) throw new Error('i64 out of range: ' + v);
    return this.u64(v < 0n ? v + 0x10000000000000000n : v);
  }

  bytes(b, expected) {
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

  end() {
    if (this.at !== this.b.length)
      throw new Error('trailing bytes: ' + (this.b.length - this.at));
  }
}

return { Reader, Writer };
})();
__m["packages/arena-protocol/src/sha256.js"] = (() => {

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

const _sha256NodeCrypto = typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
  ? process.getBuiltinModule('node:crypto')
  : null;
const _sha256NativeHash = _sha256NodeCrypto && typeof _sha256NodeCrypto.hash === 'function'
  ? _sha256NodeCrypto.hash
  : null;
const _sha256NativeCreate = _sha256NodeCrypto && typeof _sha256NodeCrypto.createHash === 'function'
  ? _sha256NodeCrypto.createHash
  : null;

function _toTightUint8(buf) {
  if (buf.buffer.byteLength === 32 && buf.byteOffset === 0) {
    return new Uint8Array(buf.buffer, 0, 32);
  }
  const out = new Uint8Array(32);
  out.set(buf);
  return out;
}

function sha256bytesPure(bytes) {
  return words(bytes);
}

function sha256bytes(bytes) {
  if (_sha256NativeHash !== null) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return _toTightUint8(_sha256NativeHash('sha256', view, 'buffer'));
  }
  return words(bytes);
}

function sha256pair(a, b) {
  if (_sha256NativeCreate !== null) {
    const va = a instanceof Uint8Array ? a : new Uint8Array(a);
    const vb = b instanceof Uint8Array ? b : new Uint8Array(b);
    return _toTightUint8(_sha256NativeCreate('sha256').update(va).update(vb).digest());
  }
  const buf = new Uint8Array(a.length + b.length);
  buf.set(a, 0);
  buf.set(b, a.length);
  return words(buf);
}

function sha256hex(bytes) {
  if (_sha256NativeHash !== null) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return _sha256NativeHash('sha256', view, 'hex');
  }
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

return { sha256bytes, sha256bytesPure, sha256hex, sha256pair };
})();
__m["packages/arena-protocol/src/bytes.js"] = (() => {

const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

const HEX_NIBBLE = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_NIBBLE[48 + i] = i;
for (let i = 0; i < 6; i++) { HEX_NIBBLE[65 + i] = 10 + i; HEX_NIBBLE[97 + i] = 10 + i; }

function toHex(bytes) {
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = HEX_PAIRS[bytes[i]];
  return out.join('');
}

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

const isBytes = (v, len) => v instanceof Uint8Array && (len === undefined || v.length === len);

const isBytes32 = (v) => v instanceof Uint8Array && v.length === 32;

function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function compareBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) throw new TypeError('compareBytes expects Uint8Array');
  const n = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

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

const { sha256bytes, sha256pair } = __m["packages/arena-protocol/src/sha256.js"];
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

const sha256 = (bytes) => sha256bytes(bytes);

function taggedHash(tag, bytes) {
  return sha256pair(tagPrefix(tag), bytes);
}

const { toHex, fromHex } = __m["packages/arena-protocol/src/bytes.js"];

function bytesToBigInt(bytes) {
  const n = bytes.length;
  if (bytes instanceof Uint8Array && n > 0 && n % 8 === 0) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, n);
    let w = 0n;
    for (let i = 0; i < n; i += 8) w = (w << 64n) | dv.getBigUint64(i, false);
    return w;
  }
  let v = 0n;
  for (let i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]);
  return v;
}

return { bytesToBigInt, fromHex, sha256, taggedHash, toHex };
})();
__m["packages/arena-protocol/src/old-series.js"] = (() => {
const { fromHex } = __m["packages/arena-protocol/src/hash.js"];

const NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS = fromHex('26b9162e72a397a4433f3cae8ea213a9a3fc2094bc04c1789a91b691edc9f62f');

const OLD_TESTNET4_SERIES_ID = fromHex('3cfbe516d93ddf4bd2ca31c4fff6bd1dbe2dc4154e05fb7f184f1a5fd5a16d93');

const sameId = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);
const isOldTestnet4Id = (networkId) => sameId(networkId, NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS);
const isOldTestnet4Series = (seriesIdBytes) => sameId(seriesIdBytes, OLD_TESTNET4_SERIES_ID);

const OLD_TESTNET4_SERIES_CENSUS_FROM = 154152;

const OLD_TESTNET4_SERIES_BOND_HEIGHT = 154300;

return { NETWORK_ID_TESTNET4_BEFORE_SERIES_GENESIS, OLD_TESTNET4_SERIES_BOND_HEIGHT, OLD_TESTNET4_SERIES_CENSUS_FROM, OLD_TESTNET4_SERIES_ID, isOldTestnet4Id, isOldTestnet4Series };
})();
__m["packages/arena-protocol/src/genesis-ids.js"] = (() => {
const { fromHex } = __m["packages/arena-protocol/src/hash.js"];

const GENESIS_CONFIG_HASH = fromHex('bbae68dc11e6e25f3dbb4d225cd52f2d4b32095a61a3bd1d8ced655eed82a5f1');
const NETWORK_ID_REGTEST = fromHex('9855e6790b51f0a6ec3ee1a4d83f4de9ad4be7bffb169f0525ad00a59ced5b38');
const NETWORK_ID_TESTNET4 = fromHex('1060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15');
const AUTHORITY_PUBKEY_REGTEST = fromHex('6a0bbf5d24255489cdd44d0c33ac1e3ff4006491ec7d76bc1ea5723e5c59b700');
const RECOVERY_PUBKEY_REGTEST = fromHex('981ca74b57d303c6053b9c1335d111817a74bd82ced80f87491d1d9a4fb9d7ae');
const AUTHORITY_PUBKEY_TESTNET4 = fromHex('ea65169edd6387d681a3c6b14c5a17243d49fcdcdbf60816b0e2cb2771a8c9bc');
const RECOVERY_PUBKEY_TESTNET4 = fromHex('6aa9f9a67f0dba65360fadaff996b3bc0223283b3a88d527df6970625ecec453');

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

const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { bytesEqual, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];
const { isOldTestnet4Id } = __m["packages/arena-protocol/src/old-series.js"];
const { utf8Encode } = __m["packages/arena-protocol/src/utf8.js"];
const { GENESIS_CONFIG_HASH, NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } = __m["packages/arena-protocol/src/genesis-ids.js"];

const PROTOCOL_VERSION = 1;

const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([PROTOCOL_VERSION, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);   // 40: TWO_ZERO_VERSION (kanban #3921); 41: HOSTING_VERSION (kanban #3982); 42: HELD_FIXES_VERSION (kanban #5109, #5125, #4895 - one version)

function advertisedVersions(upTo, supported = SUPPORTED_PROTOCOL_VERSIONS) {
  const raw = upTo === undefined || upTo === null ? '' : String(upTo).trim();
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 1) return [...supported];
  const out = supported.filter((v) => v <= n);
  return out.length ? out : [Math.min(...supported)];
}
const TWO_ZERO_VERSION = 40;
const runsTwoZeroRule = (v, since) => { const n = Number(v); return Number.isInteger(n) && ((n >= since && n <= 26) || n >= TWO_ZERO_VERSION); };
const TWO_ZERO_CAPITAL_BPS = 8000n;
const HOSTING_VERSION = 41;
const HELD_FIXES_VERSION = 42;
const runsHeldFixes = (v) => { const n = Number(v); return Number.isInteger(n) && n >= HELD_FIXES_VERSION; };
const POCKET_VERSION = HELD_FIXES_VERSION;
const runsPocketRule = (v) => { const n = Number(v); return Number.isInteger(n) && n >= POCKET_VERSION; };
const CENSUS_KEY_VERSION = 25;
const STALL_VERSION = 26;
const STALL_NOTE_QUORUM = 4;
const STALL_PROOF_ROUNDS = 3;
const STALL_WINDOW_MS = 72n * 3600n * 1000n;
const STALL_CAP_BPS = 1000n;
const ABSENCE_CAP_BPS = 2000n;
const CLIENT_CENSUS_FLOOR_BPS = 7500n;
const STALL_SETTLEMENT_WAIT_MS = 7200000n;
const SOURCE_HOSTS_VERSION = 23;
const FOUNDING_PRESSURE_VERSION = 24;
const TAG_SWITCH_VERSION = 18;
const BOND_SUM_VERSION = 19;
const PRESSURE_WEIGHT_VERSION = 20;
const AUDITOR_VERSION = 22;
const SETTLEMENT_ACK_VERSION = 22;
const acksSettlement = (c) => !!c && runsTwoZeroRule(c.protocolVersion, SETTLEMENT_ACK_VERSION);
const RERUN_SETTLES_VERSION = 22;
const settlesOnRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, RERUN_SETTLES_VERSION);
const NO_QUORUM_RERUN_VERSION = 22;
const noQuorumGoesToRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, NO_QUORUM_RERUN_VERSION);
const NO_QUORUM_FINAL_GRACE_MS = 60000n;
const PRESENCE_VERSION = 22;
const ABSENCE_PROOF_SEATINGS = 3;
const HEARTBEAT_SLOTS_PER_ROUND = 1;
const ABSENCE_PROOF_SPACING_MS = 3600000n;
const HEARTBEAT_SPACING_MS = 300000n;
const HEARTBEAT_DRAWN = 9;
const HEARTBEAT_THRESHOLD = 5;
const GIFTS_IN_FEE_LOCK_VERSION = 27;
const LOCK_SET_VERSION = 28;
const TIE_SALT_VERSION = 29;
const saltsTies = (v) => Number.isInteger(v) && v >= TIE_SALT_VERSION;
const BOND_MEDIAN_ALL_VERSION = 30;
const mediansAllBonds = (v) => Number.isInteger(v) && v >= BOND_MEDIAN_ALL_VERSION;
const TIE_SPLIT_VERSION = 31;
const REVEAL_SET_VERSION = 32;
const splitsTies = (v) => Number.isInteger(v) && v >= TIE_SPLIT_VERSION;
const DISJOINT_RULES_VERSION = 33;
const runsDisjointRules = (v) => Number.isInteger(v) && v >= DISJOINT_RULES_VERSION;
const POOL_FIRST_VERSION = 35;
const LATE_NO_PUBLISHER_VERSION = 37;
const latePaysNoPublisher = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= LATE_NO_PUBLISHER_VERSION;
const KIND_BY_CERTIFICATE_VERSION = 38;
const kindByCertificate = (v) => Number.isInteger(v) && v >= KIND_BY_CERTIFICATE_VERSION;
const poolsFirst = (v) => Number.isInteger(v) && v >= POOL_FIRST_VERSION;
const ROUND_CLOCK_VERSION = 39;
const timesByRoundClock = (v) => Number.isInteger(v) && v >= ROUND_CLOCK_VERSION;
const COPIED_RUN_VERSION = 39;
const CERTIFIED_SAMPLE_VERSION = 39;
const certifiesPrices = (c) => {
  const v = typeof c === 'number' ? c : (c && c.protocolVersion);
  return Number.isInteger(v) && (v === CERTIFIED_SAMPLE_VERSION || v >= HELD_FIXES_VERSION);
};
const DRAW_FREE_VERSION = 2;
const namesNoDraw = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= DRAW_FREE_VERSION;
const MULTI_FEDERATION_VERSION = 3;
const takesAnyFederation = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= MULTI_FEDERATION_VERSION
  && c.federationId instanceof Uint8Array && c.federationId.length === 32 && c.federationId.every((b) => b === 0);
const TOP_SPLIT_VERSION = 4;
const PRICE_MEDIAN_VERSION = 5;
const mediansPrices = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= PRICE_MEDIAN_VERSION;
const GAME_MARKET_VERSION = 6;
const SCALAR_VERSION = 7;
const SCALAR_TEMPLATE_VERSION = 8;
const FRONTEND_FEE_VERSION = 9;
const ITEMS_VERSION = 10;
const RESERVES_VERSION = 11;
const LEADERBOARD_VERSION = 12;
const SEATED_GUARDIAN_VERSION = 13;
const COHORT_VERSION = 14;
const GATEWAY_SEAT_VERSION = 15;
const LIQUIDITY_VERSION = 16;
const CUSTODY_GATEWAY_VERSION = 22;
const SEATING_RULES_EPOCH = Object.freeze({ regtest: 0, devnet: 0, testnet4: null, mainnet: null });
const PEG_IN_MAX_AGE = Object.freeze({ mainnet: 4320, testnet4: 1008, regtest: 100, devnet: 100 });
const pegInMaxAgeOf = (network) => { const n = network === 'testnet' ? 'testnet4' : network; return Object.prototype.hasOwnProperty.call(PEG_IN_MAX_AGE, n) ? PEG_IN_MAX_AGE[n] : null; };
const seatingRulesEpochOf = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SEATING_RULES_EPOCH, n) ? SEATING_RULES_EPOCH[n] : null;
};
const ABANDONED_SLASH_HEIGHT = Object.freeze({ mainnet: 0, testnet4: 157492, regtest: 0, devnet: 0 });
const abandonedSlashPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(ABANDONED_SLASH_HEIGHT, n) ? ABANDONED_SLASH_HEIGHT[n] : null;
};
const CHAIN_CENSUS_SUM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
const chainCensusSumPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(CHAIN_CENSUS_SUM_HEIGHT, n) ? CHAIN_CENSUS_SUM_HEIGHT[n] : null;
};
const STALL_SETTLEMENT_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
const stallSettlementPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(STALL_SETTLEMENT_HEIGHT, n) ? STALL_SETTLEMENT_HEIGHT[n] : null;
};
const SETTLEMENT_ASK_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
const settlementAskPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SETTLEMENT_ASK_HEIGHT, n) ? SETTLEMENT_ASK_HEIGHT[n] : null;
};
const EMERGENCY_VERSION = 17;
const speaksVersion = (v) => SUPPORTED_PROTOCOL_VERSIONS.includes(v);

const MIN_PLAYERS_PER_ROUND = 2;

const MIN_ENTRY_WINDOW_MS = 60000n;

const MIN_PUBLICATION_LEAD_MS = 300000n;

const START_DEADLINE_TICKS = 900;

const TYPE_ROUND_CONTRACT = 0x01;
const TYPE_ENTRY_CONTRACT = 0x02;
const TYPE_ADVERT = 0x03;
const TYPE_CENSUS_LEAF = 0x04;
const TYPE_CHECKPOINT = 0x05;
const TYPE_RESULT = 0x06;
const TYPE_PAYOUT_TABLE = 0x07;

const STAKE_NOT_SEEN = 'stake not seen: ';

const TYPE_INPUT_BATCH = 0x08;

const TYPE_TRANSCRIPT = 0x09;

const TYPE_CHECKPOINT_RECEIPT = 0x0a;

const TYPE_OBJECTION = 0x0b;

const TYPE_SLASH_PROOF = 0x0c;

const TYPE_SETTLEMENT_ACK = 0x3e;
const TYPE_SETTLEMENT_TABLE = 0x3f;
const TYPE_SETTLEMENT_COMMIT = 0x40;
const TYPE_STALL_NOTE = 0x41;
const TYPE_SETTLEMENT_ASK = 0x45;
const TYPE_ABANDONED_PROOF = 0x42;
const TYPE_THEFT_PROOF = 0x46;
const TYPE_NAMED_CLAIM_EVIDENCE = 0x47;

const TYPE_FEE_TABLE = 0x0e;

const TYPE_DONATION_SET = 0x10;

const TYPE_GHOST = 0x11;

const TYPE_VSS_HANDOUT = 0x12;

const TYPE_DKG_CONTRIBUTION = 0x13;

const TYPE_SIGNED_DONATION_SET = 0x14;
const TYPE_DONATION_SET_KEYS = 0x1b;
const TYPE_AUTHORITY_ROTATION = 0x15;
const TYPE_CLAIM_KEY_ATTESTATION = 0x16;
const TYPE_DKG_AGREEMENT = 0x17;
const TYPE_TRANSCRIPT_POSTING = 0x18;
const TYPE_RERUN_RESULT = 0x19;
const TYPE_FINAL_SIGNATURE = 0x1a;
const ROUND_PERIOD_MS = 90000n;
const TYPE_GAME_MANIFEST = 0x1c;
const TYPE_OUTCOME_ATTESTATION = 0x1d;
const TYPE_PRICE_SAMPLE = 0x1e;
const TYPE_PRICE_TAPE = 0x1f;
const TYPE_FEDERATION_RECORD = 0x20;
const TYPE_PRESENT = 0x21;
const TYPE_SEATING = 0x22;
const TYPE_CONFIG_PROPOSAL = 0x23;
const TYPE_ABSENCE_ATTESTATION = 0x24;
const TYPE_DEPARTURE_NOTICE = 0x25;
const TYPE_EMERGENCY_DEPARTURE = 0x35;
const TYPE_AUDIT = 0x36;
const TYPE_AUDIT_SLASH_PROOF = 0x37;
const TYPE_FRAUD_PROOF = 0x43;
const TYPE_RELEASE_EVIDENCE = 0x44;
const TYPE_SEATING_SEEN = 0x38;
const TYPE_HEARTBEAT = 0x39;
const TYPE_HEARTBEAT_HEARD = 0x3a;
const TYPE_HOSTING_ATTEST = 0x58;
const TYPE_CLIENT_SLASH_PROOF = 0x59;
const TYPE_SERVED_FILE_PROOF = 0x5a;
const TYPE_CENSUS_DEAL = 0x3b;
const TYPE_CENSUS_COMPLAINT = 0x3d;
const TYPE_SIGNED_INPUT_BATCH = 0x4e;
const SIGNED_INPUT_BATCH_WIRE_BYTE = 0x36;
const TYPE_LOCK_SET = 0x50;
const TYPE_LOCK_SET_CERTIFICATE = 0x51;
const TYPE_REVEAL_SET = 0x52;
const TYPE_REVEAL_SET_CERTIFICATE = 0x53;
const TYPE_CERTIFIED_PRICE_SAMPLE = 0x54;
const TYPE_CERTIFIED_PRICE_TAPE = 0x55;
const TYPE_SPENT_SET = 0x26;
const TYPE_ROUND_RESULT = 0x27;
const TYPE_RESULT_FRONT = 0x28;
const TYPE_HALT_OBSERVATION = 0x29;
const TYPE_GUARDIAN_HALT_OBSERVATION = 0x48;
const TYPE_CONTRIBUTION_AGREEMENT = 0x49;
const TYPE_CONTRIBUTION_LEAVE = 0x4a;
const TYPE_CONTRIBUTION_TERMINATION = 0x4b;
const TYPE_BOUND_PROOF = 0x4c;
const TYPE_HALT_ABANDONED_PROOF = 0x4f;
const TYPE_VALUE_ATTESTATION = 0x2a;
const TYPE_DONATION_PROPOSAL = 0x2b;
const TYPE_DONATION_APPROVAL = 0x2c;
const TYPE_DONATION_SET_KEYS_VESTING = 0x2d;
const TYPE_FUNDING_PROPOSAL = 0x2e;
const TYPE_FUNDING_COMMENT = 0x2f;
const TYPE_FUNDING_SIGNAL = 0x30;
const TYPE_PLAYER_NAME = 0x31;
const TYPE_FEE_PROPOSAL = 0x32;
const TYPE_FEE_APPROVAL = 0x33;
const TYPE_LEADERBOARD_PAYOUT = 0x34;

const VSS_SEALED_BYTES = 48;
const VSS_NONCE_BYTES = 12;

const TAG = Object.freeze({
  roundContract: 'ARENA/v1/RoundContract',
  seriesRound: 'ARENA/v1/SeriesRound',
  roundCreator: 'ARENA/v1/RoundCreator',
  seriesCreator: 'ARENA/v1/SeriesCreator',
  contractRule: 'ARENA/v1/ContractRule',
  haltObservation: 'ARENA/v1/HaltObservation',
  guardianHaltObservation: 'ARENA/v1/GuardianHaltObservation',
  contributionAgreement: 'ARENA/v1/ContributionAgreement',
  contributionLeave: 'ARENA/v1/ContributionLeave',
  contributionTermination: 'ARENA/v1/ContributionTermination',
  haltProof: 'ARENA/v1/HaltProof',
  entryContract: 'ARENA/v1/EntryContract',
  advert: 'ARENA/v1/Advert',
  censusLeaf: 'ARENA/v1/CensusLeaf',
  censusBranch: 'ARENA/v1/CensusBranch',
  ticket: 'ARENA/v1/Ticket',
  committeeSeed: 'ARENA/v1/CommitteeSeed',
  attestorDraw: 'ARENA/v1/AttestorDraw',
  slashPanel: 'ARENA/v1/SlashPanel',
  slashPayoutTable: 'ARENA/v1/SlashPayoutTable',
  slashEscrowOutputs: 'ARENA/v1/SlashEscrowOutputs',
  carrierEscrowPegIn: 'ARENA/v1/CarrierEscrowPegIn',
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
  payoutInputs: 'ARENA/v1/PayoutInputs',
  settlementAck: 'ARENA/v1/SettlementAck',
  settlementCommit: 'ARENA/v1/SettlementCommit',
  settlementAckBody: 'ARENA/v1/SettlementAckBody',
  settlementCommitBody: 'ARENA/v1/SettlementCommitBody',
  settlementAsk: 'ARENA/v1/SettlementAsk',
  stallNote: 'ARENA/v1/StallNote',
  settlementTable: 'ARENA/v1/SettlementTable',
  dkgContribution: 'ARENA/v1/DkgContribution',
  dkgEpoch: 'ARENA/v1/DkgEpoch',
  reserveEpoch: 'ARENA/v1/ReserveEpoch',
  feeTable: 'ARENA/v1/FeeTable',
  donationSet: 'ARENA/v1/DonationSet',
  signedDonationSet: 'ARENA/v1/SignedDonationSet',
  authorityRotation: 'ARENA/v1/AuthorityRotation',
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
  lockClientSecret: 'ARENA/v1/LockClientSecret',
  playerWalletSecret: 'ARENA/v1/PlayerWalletSecret',
  ghost: 'ARENA/v1/Ghost',
  playSocketOwner: 'ARENA/v1/PlaySocketOwner',
  playerSubSeed: 'ARENA/v1/PlayerSubSeed',
  censusInputs: 'ARENA/v1/CensusInputs',
  vssShare: 'ARENA/v1/VssShare',
  vssShareKey: 'ARENA/v1/VssShareKey',
  vssShareNonce: 'ARENA/v1/VssShareNonce',
  vssHandout: 'ARENA/v1/VssHandout',
  remainder: 'ARENA/v1/Remainder',
  claimKeyAttestation: 'ARENA/v1/ClaimKeyAttestation',
  claimKeyAttestationSet: 'ARENA/v1/ClaimKeyAttestationSet',
  playerKey: 'ARENA/v1/PlayerKey',
  refundFingerprint: 'ARENA/v1/RefundFingerprint',
  lobbyIdentity: 'ARENA/v1/LobbyIdentity',
  itemsKey: 'ARENA/v1/ItemsKey',
  entryItem: 'ARENA/v1/EntryItem',
  lobbyListing: 'ARENA/v1/LobbyListing',
  reaffirmation: 'ARENA/v1/Reaffirmation',
  lobbyName: 'ARENA/v1/LobbyName',
  lobbyNameReady: 'ARENA/v1/LobbyNameReady',
  cancelList: 'ARENA/v1/CancelList',
  cancelReady: 'ARENA/v1/CancelReady',
  dkgProofNonce: 'ARENA/v1/DkgProofNonce',
  dkgAgreement: 'ARENA/v1/DkgAgreement',
  transcriptPosting: 'ARENA/v1/TranscriptPosting',
  rerunResult: 'ARENA/v1/RerunResult',
  finalSignature: 'ARENA/v1/FinalSignature',
  gameManifestBody: 'ARENA/v1/GameManifestBody',
  gameManifest: 'ARENA/v1/GameManifest',
  devKeySet: 'ARENA/v1/DevKeySet',
  federationRecord: 'ARENA/v1/FederationRecord',
  gameInfo: 'ARENA/v1/GameInfo',
  headToHeadCommit: 'ARENA/v1/HeadToHeadCommit',
  marketOrder: 'ARENA/v1/MarketOrder',
  marketCancel: 'ARENA/v1/MarketCancel',
  marketBatch: 'ARENA/v1/MarketBatch',
  marketSell: 'ARENA/v1/MarketSell',
  marketBatchDecline: 'ARENA/v1/MarketBatchDecline',
  marketBatchVoidAsk: 'ARENA/v1/MarketBatchVoidAsk',
  lockSet: 'ARENA/v1/LockSet',
  lockSetSignature: 'ARENA/v1/LockSetSignature',
  lockSetView: 'ARENA/v1/LockSetView',
  revealSet: 'ARENA/v1/RevealSet',
  revealSetSignature: 'ARENA/v1/RevealSetSignature',
  matchProof: 'ARENA/v1/MatchProof',
  matchRecord: 'ARENA/v1/MatchRecord',
  presence: 'ARENA/v1/Presence',
  seatPresent: 'ARENA/v1/SeatPresent',
  seating: 'ARENA/v1/Seating',
  seatingSeen: 'ARENA/v1/SeatingSeen',
  seatingSigned: 'ARENA/v1/SeatingSigned',
  seatingJustification: 'ARENA/v1/SeatingJustification',
  heartbeat: 'ARENA/v1/Heartbeat',
  heartbeatHeard: 'ARENA/v1/HeartbeatHeard',
  heartbeatDraw: 'ARENA/v1/HeartbeatDraw',
  hostingAttest: 'ARENA/v1/HostingAttest',
  hostingProbers: 'ARENA/v1/HostingProbers',
  hostingProbeTime: 'ARENA/v1/HostingProbeTime',
  hostingProbeAsk: 'ARENA/v1/HostingProbeAsk',
  hostingNoStanding: 'ARENA/v1/HostingNoStanding',
  spentSet: 'ARENA/v1/SpentSet',
  roundResult: 'ARENA/v1/RoundResult',
  outcomeAttestation: 'ARENA/v1/OutcomeAttestation',
  valueAttestation: 'ARENA/v1/ValueAttestation',
  priceSample: 'ARENA/v1/PriceSample',
  priceTape: 'ARENA/v1/PriceTape',
  priceReading: 'ARENA/v1/PriceReading',
  priceTapeReading: 'ARENA/v1/PriceTapeReading',
  certifiedPriceSample: 'ARENA/v1/CertifiedPriceSample',
  certifiedPriceTape: 'ARENA/v1/CertifiedPriceTape',
  configProposalBody: 'ARENA/v1/ConfigProposalBody',
  configProposal: 'ARENA/v1/ConfigProposal',
  vote: 'ARENA/v1/Vote',
  configProposalCommit: 'ARENA/v1/ConfigProposalCommit',
  absenceAttestation: 'ARENA/v1/AbsenceAttestation',
  departureNotice: 'ARENA/v1/DepartureNotice',
  emergencyKey: 'ARENA/v1/EmergencyKey',
  emergencySecret: 'ARENA/v1/EmergencySecret',
  emergencyDeparture: 'ARENA/v1/EmergencyDeparture',
  auditor: 'ARENA/v1/Auditor',
  audit: 'ARENA/v1/Audit',
  auditResults: 'ARENA/v1/AuditResults',
  auditForward: 'ARENA/v1/AuditForward',
  abandonmentProof: 'ARENA/v1/AbandonmentProof',
  dayLevelReading: 'ARENA/v1/DayLevelReading',
  dayLevel: 'ARENA/v1/DayLevel',
  dayLevelCertificate: 'ARENA/v1/DayLevelCertificate',
  dayLevelValue: 'ARENA/v1/DayLevelValue',
});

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

const ROLES = ['game', 'verify', 'settlement', 'relay', 'audit'];
const roleByte = (role) => {
  const i = ROLES.indexOf(role);
  if (i < 0) throw new Error('unknown role: ' + role);
  return i;
};

const markerProgram = (network) => taggedHash('ARENA/v1/BOND_MARKER', utf8Encode(network));

const BOND_MARKER_REGTEST = markerProgram('regtest');
const BOND_MARKER_TESTNET = markerProgram('testnet');
const BOND_MARKER_MAINNET = null;

const BOND_MARKER = BOND_MARKER_MAINNET;

function bondMarker(network) {
  if (network === 'regtest') return BOND_MARKER_REGTEST;
  if (network === 'testnet' || network === 'testnet4') return BOND_MARKER_TESTNET;
  throw new Error(
    'BOND_MARKER for ' + String(network || 'mainnet') + ' has not been chosen. '
    + 'Regtest and testnet are set; mainnet is fixed once, before the first '
    + 'mainnet bond, and every bond posted without it is unfindable');
}

const NETWORK_ID = NETWORK_ID_TESTNET4;

function networkAnchor(network) {
  if (!network) return NETWORK_ID;
  if (network === 'regtest') return NETWORK_ID_REGTEST;
  if (network === 'testnet4' || network === 'testnet') return NETWORK_ID_TESTNET4;
  throw new Error('NETWORK_ID for ' + network + ' has not been chosen');
}

function networkOf(networkId) {
  if (!isBytes32(networkId)) return null;
  if (bytesEqual(NETWORK_ID_REGTEST, networkId)) return 'regtest';
  if (bytesEqual(NETWORK_ID_TESTNET4, networkId)) return 'testnet4';
  if (isOldTestnet4Id(networkId)) return 'testnet4';
  return null;
}

function genesisConfigHash() {
  return GENESIS_CONFIG_HASH;
}

const OBJECTION_WINDOW_REFERENCE_MS = 600000n;

const OBJECTION_WINDOW_MS = 600_000n;
const OBJECTION_WINDOW_H2H_MS = 60_000n;
const OBJECTION_WINDOW_H2H_REGTEST_MS = 5_000n;
const objectionWindowAllowed = (w) => w === OBJECTION_WINDOW_MS || w === OBJECTION_WINDOW_H2H_MS || w === OBJECTION_WINDOW_H2H_REGTEST_MS;
function objectionWindowFits(w, { headToHead = false, regtest = false } = {}) {
  if (w === OBJECTION_WINDOW_MS) return { ok: true };
  if (!headToHead) return { ok: false, why: `that round's objection window is ${w} ms; a replayed game's is exactly ${OBJECTION_WINDOW_MS} ms (§13A)` };
  const short = regtest ? OBJECTION_WINDOW_H2H_REGTEST_MS : OBJECTION_WINDOW_H2H_MS;
  return w === short ? { ok: true } : { ok: false, why: `that round's objection window is ${w} ms; a head-to-head game's is ${short} ms or ${OBJECTION_WINDOW_MS} ms (§13A, kanban #1398)` };
}
const FINAL_TOLERANCE_MS = 5_000n;

const CUSTODY = Object.freeze([undefined, 'FEDERATION']);
const CUSTODY_VALUES = Object.freeze(['FEDERATION']);
const custodyByte = (which) => {
  const at = CUSTODY.indexOf(which);
  if (at < 0 || which === undefined)
    throw new Error(`${which} is not a custody this network has: the one value is ${CUSTODY_VALUES.join(', ')}`);
  return at;
};
const custodyName = (byte) => (byte === 1 ? 'FEDERATION' : null);

const STAKE_EXPIRY_BLOCKS = 144;

const STAKE_LOCK_FRESHNESS_BLOCKS = 12;

const SCORE_SCALE = 100000;

const GENESIS_RUN_VERSION = 34;
const decidesGenesisRun = (v) => Number.isInteger(v) && v >= GENESIS_RUN_VERSION;

return { ABANDONED_SLASH_HEIGHT, ABSENCE_CAP_BPS, ABSENCE_PROOF_SEATINGS, ABSENCE_PROOF_SPACING_MS, AUDITOR_VERSION, BOND_MARKER, BOND_MARKER_MAINNET, BOND_MARKER_REGTEST, BOND_MARKER_TESTNET, BOND_MEDIAN_ALL_VERSION, BOND_SUM_VERSION, CENSUS_KEY_VERSION, CERTIFIED_SAMPLE_VERSION, CHAIN_CENSUS_SUM_HEIGHT, CLIENT_CENSUS_FLOOR_BPS, COHORT_VERSION, COPIED_RUN_VERSION, CUSTODY, CUSTODY_GATEWAY_VERSION, CUSTODY_VALUES, DISJOINT_RULES_VERSION, DRAW_FREE_VERSION, EMERGENCY_VERSION, FINAL_TOLERANCE_MS, FOUNDING_PRESSURE_VERSION, FRONTEND_FEE_VERSION, GAME_MARKET_VERSION, GATEWAY_SEAT_VERSION, GENESIS_CONFIG_HASH, GENESIS_RUN_VERSION, GIFTS_IN_FEE_LOCK_VERSION, HEARTBEAT_DRAWN, HEARTBEAT_SLOTS_PER_ROUND, HEARTBEAT_SPACING_MS, HEARTBEAT_THRESHOLD, HELD_FIXES_VERSION, HOSTING_VERSION, ITEMS_VERSION, KIND_BY_CERTIFICATE_VERSION, LATE_NO_PUBLISHER_VERSION, LEADERBOARD_VERSION, LIQUIDITY_VERSION, LOCK_SET_VERSION, MIN_ENTRY_WINDOW_MS, MIN_PLAYERS_PER_ROUND, MIN_PUBLICATION_LEAD_MS, MULTI_FEDERATION_VERSION, NETWORK_ID, NO_QUORUM_FINAL_GRACE_MS, NO_QUORUM_RERUN_VERSION, OBJECTION_WINDOW_H2H_MS, OBJECTION_WINDOW_H2H_REGTEST_MS, OBJECTION_WINDOW_MS, OBJECTION_WINDOW_REFERENCE_MS, PEG_IN_MAX_AGE, POCKET_VERSION, POOL_FIRST_VERSION, PRESENCE_VERSION, PRESSURE_WEIGHT_VERSION, PRICE_MEDIAN_VERSION, PROTOCOL_VERSION, RERUN_SETTLES_VERSION, RESERVES_VERSION, REVEAL_SET_VERSION, ROLES, ROUND_CLOCK_VERSION, ROUND_PERIOD_MS, SCALAR_TEMPLATE_VERSION, SCALAR_VERSION, SCORE_SCALE, SEATED_GUARDIAN_VERSION, SEATING_RULES_EPOCH, SETTLEMENT_ACK_VERSION, SETTLEMENT_ASK_HEIGHT, SIGNED_INPUT_BATCH_WIRE_BYTE, SLASH_REMAINDERS, SOURCE_HOSTS_VERSION, STAKE_EXPIRY_BLOCKS, STAKE_LOCK_FRESHNESS_BLOCKS, STAKE_NOT_SEEN, STALL_CAP_BPS, STALL_NOTE_QUORUM, STALL_PROOF_ROUNDS, STALL_SETTLEMENT_HEIGHT, STALL_SETTLEMENT_WAIT_MS, STALL_VERSION, STALL_WINDOW_MS, START_DEADLINE_TICKS, SUPPORTED_PROTOCOL_VERSIONS, TAG, TAG_SWITCH_VERSION, TIE_SALT_VERSION, TIE_SPLIT_VERSION, TOP_SPLIT_VERSION, TWO_ZERO_CAPITAL_BPS, TWO_ZERO_VERSION, TYPE_ABANDONED_PROOF, TYPE_ABSENCE_ATTESTATION, TYPE_ADVERT, TYPE_AUDIT, TYPE_AUDIT_SLASH_PROOF, TYPE_AUTHORITY_ROTATION, TYPE_BOUND_PROOF, TYPE_CENSUS_COMPLAINT, TYPE_CENSUS_DEAL, TYPE_CENSUS_LEAF, TYPE_CERTIFIED_PRICE_SAMPLE, TYPE_CERTIFIED_PRICE_TAPE, TYPE_CHECKPOINT, TYPE_CHECKPOINT_RECEIPT, TYPE_CLAIM_KEY_ATTESTATION, TYPE_CLIENT_SLASH_PROOF, TYPE_CONFIG_PROPOSAL, TYPE_CONTRIBUTION_AGREEMENT, TYPE_CONTRIBUTION_LEAVE, TYPE_CONTRIBUTION_TERMINATION, TYPE_DEPARTURE_NOTICE, TYPE_DKG_AGREEMENT, TYPE_DKG_CONTRIBUTION, TYPE_DONATION_APPROVAL, TYPE_DONATION_PROPOSAL, TYPE_DONATION_SET, TYPE_DONATION_SET_KEYS, TYPE_DONATION_SET_KEYS_VESTING, TYPE_EMERGENCY_DEPARTURE, TYPE_ENTRY_CONTRACT, TYPE_FEDERATION_RECORD, TYPE_FEE_APPROVAL, TYPE_FEE_PROPOSAL, TYPE_FEE_TABLE, TYPE_FINAL_SIGNATURE, TYPE_FRAUD_PROOF, TYPE_FUNDING_COMMENT, TYPE_FUNDING_PROPOSAL, TYPE_FUNDING_SIGNAL, TYPE_GAME_MANIFEST, TYPE_GHOST, TYPE_GUARDIAN_HALT_OBSERVATION, TYPE_HALT_ABANDONED_PROOF, TYPE_HALT_OBSERVATION, TYPE_HEARTBEAT, TYPE_HEARTBEAT_HEARD, TYPE_HOSTING_ATTEST, TYPE_INPUT_BATCH, TYPE_LEADERBOARD_PAYOUT, TYPE_LOCK_SET, TYPE_LOCK_SET_CERTIFICATE, TYPE_NAMED_CLAIM_EVIDENCE, TYPE_OBJECTION, TYPE_OUTCOME_ATTESTATION, TYPE_PAYOUT_TABLE, TYPE_PLAYER_NAME, TYPE_PRESENT, TYPE_PRICE_SAMPLE, TYPE_PRICE_TAPE, TYPE_RELEASE_EVIDENCE, TYPE_RERUN_RESULT, TYPE_RESULT, TYPE_RESULT_FRONT, TYPE_REVEAL_SET, TYPE_REVEAL_SET_CERTIFICATE, TYPE_ROUND_CONTRACT, TYPE_ROUND_RESULT, TYPE_SEATING, TYPE_SEATING_SEEN, TYPE_SERVED_FILE_PROOF, TYPE_SETTLEMENT_ACK, TYPE_SETTLEMENT_ASK, TYPE_SETTLEMENT_COMMIT, TYPE_SETTLEMENT_TABLE, TYPE_SIGNED_DONATION_SET, TYPE_SIGNED_INPUT_BATCH, TYPE_SLASH_PROOF, TYPE_SPENT_SET, TYPE_STALL_NOTE, TYPE_THEFT_PROOF, TYPE_TRANSCRIPT, TYPE_TRANSCRIPT_POSTING, TYPE_VALUE_ATTESTATION, TYPE_VSS_HANDOUT, VSS_NONCE_BYTES, VSS_SEALED_BYTES, abandonedSlashPoint, acksSettlement, advertisedVersions, assertUniqueTags, bondMarker, certifiesPrices, chainCensusSumPoint, custodyByte, custodyName, decidesGenesisRun, genesisConfigHash, kindByCertificate, latePaysNoPublisher, mediansAllBonds, mediansPrices, namesNoDraw, networkAnchor, networkOf, noQuorumGoesToRerun, objectionWindowAllowed, objectionWindowFits, pegInMaxAgeOf, poolsFirst, roleByte, runsDisjointRules, runsHeldFixes, runsPocketRule, runsTwoZeroRule, saltsTies, seatingRulesEpochOf, settlementAskPoint, settlesOnRerun, slashRemainderByte, slashRemainderOf, speaksVersion, splitsTies, stallSettlementPoint, takesAnyFederation, timesByRoundClock };
})();
__m["packages/arena-protocol/src/receipt.js"] = (() => {
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_CHECKPOINT_RECEIPT, TAG } = __m["packages/arena-protocol/src/constants.js"];

function encodeCheckpointReceipt(r) {
  const w = new Writer();
  w.u8(TYPE_CHECKPOINT_RECEIPT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(r.checkpointId);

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

const RECEIPT_BYTES = 1 + 2 + 32 + 8 + 32;

const RECEIPT_SIGNATURE_BYTES = 64;

const SIGNED_RECEIPT_BYTES = RECEIPT_BYTES + RECEIPT_SIGNATURE_BYTES;

function splitSignedReceipt(bytes) {
  if (bytes.length !== SIGNED_RECEIPT_BYTES)
    throw new Error(
      `a signed receipt is ${SIGNED_RECEIPT_BYTES} bytes, got ${bytes.length}`);
  return {
    body: bytes.subarray(0, RECEIPT_BYTES),
    signature: bytes.subarray(RECEIPT_BYTES),
  };
}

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
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_CHECKPOINT, TAG } = __m["packages/arena-protocol/src/constants.js"];

const NO_PREVIOUS = new Uint8Array(32);

function encodeCheckpoint(c) {
  const w = new Writer();
  w.u8(TYPE_CHECKPOINT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(c.roundId);
  w.bytes32(c.entryId);

  w.u32(c.tick);

  w.bytes32(c.stateHash);

  w.bytes32(c.inputChainHash);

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

const CHECKPOINT_BYTES = 1 + 2 + 32 + 32 + 4 + 32 + 32 + 32;

const SIGNATURE_BYTES = 64;

const SIGNED_CHECKPOINT_BYTES = CHECKPOINT_BYTES + SIGNATURE_BYTES;

function splitSigned(bytes) {
  if (bytes.length !== SIGNED_CHECKPOINT_BYTES)
    throw new Error(
      `a signed checkpoint is ${SIGNED_CHECKPOINT_BYTES} bytes, got ${bytes.length}`);
  return {
    body: bytes.subarray(0, CHECKPOINT_BYTES),
    signature: bytes.subarray(CHECKPOINT_BYTES),
  };
}

function joinSigned(bytes, signature) {
  if (signature.length !== SIGNATURE_BYTES)
    throw new Error(`a signature is ${SIGNATURE_BYTES} bytes, got ${signature.length}`);
  const out = new Uint8Array(SIGNED_CHECKPOINT_BYTES);
  out.set(bytes, 0);
  out.set(signature, CHECKPOINT_BYTES);
  return out;
}

async function provesEquivocation(a, b, sessionPubkey, verify) {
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
  const sameTick = x.tick === y.tick;
  const sameParent = alike(x.previousHash, y.previousHash);
  if (!sameTick && !sameParent)
    return {
      ok: false,
      why: `those two marks are at ticks ${x.tick} and ${y.tick} and name `
        + 'different parents, so they can be one chain',
    };

  const idX = checkpointId(x);
  const idY = checkpointId(y);
  if (alike(idX, idY))
    return { ok: false, why: 'those are the same mark, sent twice' };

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
const CONNECTION_LOST = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

const connectionLost = (e) => !!(e && e.cause && CONNECTION_LOST.has(e.cause.code));

const READ_MS = 30000;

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

async function answerJsonUpTo(r, max) {
  const streams = r.body && typeof r.body.getReader === 'function';
  if (!streams && typeof r.arrayBuffer !== 'function' && typeof r.json === 'function') return r.json();
  return JSON.parse(new TextDecoder().decode(await bytesUpTo(r, max)));
}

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
__m["packages/arena-protocol/src/lock-expiry.js"] = (() => {
const { STAKE_EXPIRY_BLOCKS } = __m["packages/arena-protocol/src/constants.js"];
const { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } = __m["packages/arena-protocol/src/genesis-ids.js"];
const { OBJECTION_WINDOW_MS } = __m["packages/arena-protocol/src/constants.js"];
const { toHex } = __m["packages/arena-protocol/src/bytes.js"];

const lxHex = (b) => (b ? toHex(b) : '');

const FASTEST_BLOCK_MS = Object.freeze({ [lxHex(NETWORK_ID_REGTEST)]: 10000n, [lxHex(NETWORK_ID_TESTNET4)]: 60000n });
const LOCK_EXPIRY_MARGIN_MS = 30n * 60n * 1000n;
const SERIES_DAY_MS = 24n * 3600n * 1000n;

const fastestBlockMsOf = (networkId) => FASTEST_BLOCK_MS[lxHex(networkId)] ?? null;

function marketSettledByMs(contract, terms) {
  const objection = typeof contract.objectionWindowMs === 'bigint' ? contract.objectionWindowMs : OBJECTION_WINDOW_MS;
  return contract.entryCloseMs + terms.resolveAfterCloseMs + terms.deadlineAfterResolveMs + objection;
}

function marketExpiryBlocks(contract, terms) {
  const blockMs = fastestBlockMsOf(contract.networkId);
  if (!blockMs) return { ok: false, why: 'that round\'s network names no fastest block time: it holds no market round' };
  const spanMs = marketSettledByMs(contract, terms) - contract.committeeTimeMs + LOCK_EXPIRY_MARGIN_MS;
  if (spanMs <= 0n) return { ok: false, why: 'that round is settled before its committee time' };
  return { ok: true, blocks: Number((spanMs + blockMs - 1n) / blockMs), spanMs, blockMs };
}

function stakeExpiryFits(contract, { manifest = null } = {}) {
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
  let most = Math.max(need.blocks * 2, need.blocks + STAKE_EXPIRY_BLOCKS);
  if (contract.seriesId) {
    const day = marketExpiryBlocks({ ...contract, entryCloseMs: contract.entryCloseMs + SERIES_DAY_MS }, terms);
    if (day.ok) most = Math.max(most, day.blocks);
  }
  if (contract.stakeExpiryBlocks > most)
    return { ok: false, why: `that market round names stake_expiry_blocks ${contract.stakeExpiryBlocks}, and its locks need only ${need.blocks} blocks `
      + `(at most ${most} are taken: a longer lock freezes a player's stake past the round's whole life)` };
  return { ok: true, blocks: contract.stakeExpiryBlocks, need: need.blocks };
}

return { FASTEST_BLOCK_MS, LOCK_EXPIRY_MARGIN_MS, SERIES_DAY_MS, fastestBlockMsOf, marketExpiryBlocks, marketSettledByMs, stakeExpiryFits };
})();
__m["packages/arena-protocol/src/point.js"] = (() => {
const { toHex } = __m["packages/arena-protocol/src/hash.js"];

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const SQRT_EXP = (P + 1n) / 4n;
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const bigOf = (x) => { let v = 0n; for (const b of x) v = (v << 8n) | BigInt(b); return v; };

const ON_CURVE_CACHE_MAX = 8192;
const onCurveCache = new Map();

function onCurveCacheSize() {
  return onCurveCache.size;
}

function onCurveX(x) {
  if (!(x instanceof Uint8Array) || x.length !== 32) return false;
  const key = toHex(x);
  const hit = onCurveCache.get(key);
  if (hit !== undefined) {
    onCurveCache.delete(key);
    onCurveCache.set(key, hit);
    return hit;
  }
  const v = bigOf(x);
  let ok = false;
  if (v < P) {
    const v2 = (v * v) % P;
    const c = ((v2 * v) % P + 7n) % P;
    const y = modpow(c, SQRT_EXP, P);
    ok = (y * y) % P === c;
  }
  if (onCurveCache.size >= ON_CURVE_CACHE_MAX) {
    onCurveCache.delete(onCurveCache.keys().next().value);
  }
  onCurveCache.set(key, ok);
  return ok;
}

const isCompressedPoint = (k) => k instanceof Uint8Array && k.length === 33 && (k[0] === 0x02 || k[0] === 0x03) && onCurveX(k.subarray(1));

return { ON_CURVE_CACHE_MAX, isCompressedPoint, onCurveCacheSize, onCurveX };
})();
__m["packages/arena-protocol/src/payout.js"] = (() => {

const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash, bytesToBigInt } = __m["packages/arena-protocol/src/hash.js"];
const { toHex, compareBytes } = __m["packages/arena-protocol/src/bytes.js"];
const { TAG, TYPE_PAYOUT_TABLE, PROTOCOL_VERSION, speaksVersion, saltsTies, splitsTies } = __m["packages/arena-protocol/src/constants.js"];

const DELIVERED = 'DELIVERED';
const FAILED = 'FAILED';
const FORFEIT = 'FORFEIT';
const VOID = 'VOID';

const ENTRY_VOID = 'ENTRY_VOID';

const REFUNDS = [VOID, ENTRY_VOID];
const isRefund = (outcome) => REFUNDS.includes(outcome);

function withGoneStakes(entries, gone) {
  const keys = gone instanceof Set ? gone : new Set(gone instanceof Map ? gone.keys() : (gone || []));
  if (!keys.size) return entries;
  const hexOf = (k) => (k instanceof Uint8Array ? toHex(k) : String(k).toLowerCase());
  return entries.map((e) => (e && !isRefund(e.outcome) && keys.has(hexOf(e.pubkey || e.playerPubkey)) ? { ...e, outcome: ENTRY_VOID, stakeGone: true } : e));
}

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

function rankWeights(k) {
  if (k <= 0) return [];
  const w = [];
  for (let i = 1; i <= k; i++) w.push(3n ** BigInt(i - 1) * 4n ** BigInt(k - i));
  return w;
}

const payingRanks = (qualifiers) =>
  qualifiers <= 0 ? 0 : Math.max(1, Math.ceil(qualifiers / 4));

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

const isQualifier = (e, minScore = 0) => e.outcome === DELIVERED && e.score >= minScore;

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

  const keepsTheirStake = (e) => e.outcome === DELIVERED && e.score < minScore;
  const settling = activated.filter((e) => !keepsTheirStake(e));

  const payouts = new Map();
  for (const e of activated) payouts.set(e, 0n);
  for (const e of qualifiers) payouts.set(e, net.get(e));       // net stake back

  const k = split ? Math.min(payoutShares.length, qualifiers.length)
    : Math.min(payingRanks(qualifiers.length), qualifiers.length);

  const weights = (split ? payoutShares.slice(0, k).map((s) => BigInt(s)) : rankWeights(k))
    .map((w, i) => w * net.get(qualifiers[i]));
  const total = weights.reduce((s, w) => s + w, 0n);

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

const payoutTableId = (t) => taggedHash(TAG.payoutTable, encodePayoutTable(t));

function noQuorumOutcome({ signatures, needed, equivocationProven, state }) {
  if (!Number.isInteger(signatures) || signatures < 0)
    throw new Error('signatures is a count of committee members, and cannot be negative');
  if (!Number.isInteger(needed) || needed <= 0)
    throw new Error('the threshold is a positive count of committee members');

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

const SETTLEMENT_THRESHOLD = 5;

return { DELIVERED, ENTRY_VOID, FAILED, FORFEIT, PAYOUT_SHARES_MAX, PAYOUT_SHARES_TOTAL, REFUNDS, SETTLEMENT_THRESHOLD, VOID, compareBytes, computePayoutTable, decodePayoutTable, encodePayoutTable, isQualifier, isRefund, netStakeMsat, noQuorumOutcome, payingRanks, payoutSharesFit, payoutTableId, rankWeights, remainderOrder, withGoneStakes };
})();
__m["packages/arena-protocol/src/contribution.js"] = (() => {
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash, toHex } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_CONTRIBUTION_AGREEMENT, TYPE_CONTRIBUTION_LEAVE, TYPE_CONTRIBUTION_TERMINATION, TAG } = __m["packages/arena-protocol/src/constants.js"];
const CONTRIB_KEY_BYTES = 33, CONTRIB_BPS_TOTAL = 10000, CONTRIB_DAY_BLOCKS = 144;
const isContribRecipientKey = (b) => b instanceof Uint8Array && b.length === CONTRIB_KEY_BYTES && (b[0] === 0x02 || b[0] === 0x03);

const MILESTONES = Object.freeze(['first-paid', 'retention', 'gross-share', 'new-share']);
const RETENTION_BLOCKS = 4032;
const T1_IDENTITIES = 1000, T2_RETAINED = 300, T3_GROSS_BPS = 2000, T4_NEW_BPS = 3000, T4_WINDOWS = 6, T4_WINDOW_BLOCKS = 4320;
const SPEC_SCALE = Object.freeze({ t1Identities: T1_IDENTITIES, t2Retained: T2_RETAINED, retentionBlocks: RETENTION_BLOCKS, t3GrossBps: T3_GROSS_BPS,
  t3WindowBlocks: null, t4NewBps: T4_NEW_BPS, t4Windows: T4_WINDOWS, t4WindowBlocks: T4_WINDOW_BLOCKS, lagBlocks: 288 });
const TEST_SCALE = Object.freeze({ t1Identities: 3, t2Retained: 2, retentionBlocks: 6, t3GrossBps: 2000, t3WindowBlocks: 12,
  t4NewBps: 3000, t4Windows: 3, t4WindowBlocks: 6, lagBlocks: 6 });
const CONTRIBUTION_SCALE = Object.freeze({ mainnet: SPEC_SCALE, testnet4: SPEC_SCALE, regtest: TEST_SCALE, devnet: TEST_SCALE });
const contributionScaleOf = (network) => CONTRIBUTION_SCALE[network] || SPEC_SCALE;
const REFERENCE_AGREEMENT = Object.freeze({
  base: Object.freeze({ targetBps: 250, cliffBlocks: 26280, days: 730 }),
  tranche: Object.freeze({ bps: 250, windowBlocks: 12960, expiresAfter: 157680 }),
  attributionFloorBps: 3000, tailBlocks: 52560,
});

const CONTRIB_SITE_KEY_BYTES = 33;
const isContribSiteKey = (b) => b instanceof Uint8Array && b.length === CONTRIB_SITE_KEY_BYTES && (b[0] === 2 || b[0] === 3);
const contribHexOf = (k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k));
const isContribU32 = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

function agreementStands(a) {
  if (!a || !isContribRecipientKey(a.recipientPk)) return { ok: false, why: 'an agreement names the contributor\'s recipient key (33 bytes)' };
  if (!Array.isArray(a.siteKeys) || !a.siteKeys.length || a.siteKeys.length > 256 || !a.siteKeys.every(isContribSiteKey))
    return { ok: false, why: 'an agreement names 1 to 256 site keys, 33-byte compressed keys each' };
  if (new Set(a.siteKeys.map(toHex)).size !== a.siteKeys.length) return { ok: false, why: 'a site key is named twice' };
  if (!isContribU32(a.startHeight)) return { ok: false, why: 'start_height is a block height' };
  const b = a.base || {};
  if (!Number.isInteger(b.targetBps) || b.targetBps < 0 || !isContribU32(b.cliffBlocks) || !Number.isInteger(b.days) || b.days < 1 || b.days > 0xffff)
    return { ok: false, why: 'the base is { target_bps, cliff_blocks, days >= 1 }' };
  if (!Array.isArray(a.tranches) || a.tranches.length !== MILESTONES.length) return { ok: false, why: `an agreement has ${MILESTONES.length} tranches, one per milestone` };
  for (const [i, t] of a.tranches.entries()) {
    if (t.milestone !== MILESTONES[i]) return { ok: false, why: `tranche ${i + 1} is the ${MILESTONES[i]} milestone` };
    if (!Number.isInteger(t.bps) || t.bps < 0 || !isContribU32(t.windowBlocks) || t.windowBlocks < 1 || !isContribU32(t.expiresHeight) || t.expiresHeight <= a.startHeight)
      return { ok: false, why: `tranche ${i + 1} is { bps, window_blocks >= 1, expires_height after start_height }` };
  }
  const total = b.targetBps + a.tranches.reduce((s, t) => s + t.bps, 0);
  if (total > CONTRIB_BPS_TOTAL) return { ok: false, why: `the agreement's base and tranches come to ${total} basis points, more than the whole set` };
  if (!Number.isInteger(a.attributionFloorBps) || a.attributionFloorBps < 0 || a.attributionFloorBps > CONTRIB_BPS_TOTAL) return { ok: false, why: 'the attribution floor is 0 to 10000 basis points' };
  if (!isContribU32(a.tailBlocks)) return { ok: false, why: 'tail_blocks is a block count' };
  return { ok: true, targetBps: total };
}

function encodeContributionAgreement(a) {
  const s = agreementStands(a);
  if (!s.ok) throw new Error(s.why);
  const w = new Writer();
  w.u8(TYPE_CONTRIBUTION_AGREEMENT);
  w.u16(PROTOCOL_VERSION);
  w.bytes(a.recipientPk, CONTRIB_KEY_BYTES);
  w.vec([...a.siteKeys].sort((x, y) => (toHex(x) < toHex(y) ? -1 : 1)), (k) => w.bytes(k, CONTRIB_SITE_KEY_BYTES));
  w.u32(a.startHeight);
  w.u16(a.base.targetBps); w.u32(a.base.cliffBlocks); w.u16(a.base.days);
  for (const t of a.tranches) { w.u16(t.bps); w.u8(MILESTONES.indexOf(t.milestone)); w.u32(t.windowBlocks); w.u32(t.expiresHeight); }
  w.u16(a.attributionFloorBps);
  w.u32(a.tailBlocks);
  return w.finish();
}

function decodeContributionAgreement(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CONTRIBUTION_AGREEMENT) throw new Error('not a contribution agreement');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const recipientPk = r.bytes(CONTRIB_KEY_BYTES);
  const siteKeys = r.vec(() => r.bytes(CONTRIB_SITE_KEY_BYTES));
  const startHeight = r.u32();
  const base = { targetBps: r.u16(), cliffBlocks: r.u32(), days: r.u16() };
  const tranches = MILESTONES.map(() => {
    const bps = r.u16(), m = r.u8();
    if (m >= MILESTONES.length) throw new Error('an unknown milestone');
    return { bps, milestone: MILESTONES[m], windowBlocks: r.u32(), expiresHeight: r.u32() };
  });
  const attributionFloorBps = r.u16();
  const tailBlocks = r.u32();
  if (r.at !== bytes.length) throw new Error('trailing bytes after the contribution agreement');
  const a = { recipientPk, siteKeys, startHeight, base, tranches, attributionFloorBps, tailBlocks };
  const s = agreementStands(a);
  if (!s.ok) throw new Error(s.why);
  return a;
}

const contributionAgreementId = (a) => taggedHash(TAG.contributionAgreement, encodeContributionAgreement(a));

function encodeContributionLeave(l) {
  if (!(l.agreementId instanceof Uint8Array) || l.agreementId.length !== 32 || !isContribU32(l.atHeight)) throw new Error('a leave names an agreement and a height');
  const w = new Writer();
  w.u8(TYPE_CONTRIBUTION_LEAVE); w.u16(PROTOCOL_VERSION); w.bytes32(l.agreementId); w.u32(l.atHeight);
  return w.finish();
}
function decodeContributionLeave(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CONTRIBUTION_LEAVE) throw new Error('not a contribution leave');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const out = { agreementId: r.bytes32(), atHeight: r.u32() };
  if (r.at !== bytes.length) throw new Error('trailing bytes after the contribution leave');
  return out;
}
const contributionLeaveDigest = (l) => taggedHash(TAG.contributionLeave, encodeContributionLeave(l));

function encodeContributionTermination(t) {
  if (!(t.agreementId instanceof Uint8Array) || t.agreementId.length !== 32 || !isContribU32(t.atHeight)) throw new Error('a termination names an agreement and a height');
  if (typeof t.cause !== 'string' || !t.cause.trim() || t.cause.length > 500) throw new Error('a termination states its cause, at most 500 characters');
  const w = new Writer();
  w.u8(TYPE_CONTRIBUTION_TERMINATION); w.u16(PROTOCOL_VERSION); w.bytes32(t.agreementId); w.u32(t.atHeight); w.str(t.cause);
  return w.finish();
}
function decodeContributionTermination(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CONTRIBUTION_TERMINATION) throw new Error('not a contribution termination');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const out = { agreementId: r.bytes32(), atHeight: r.u32(), cause: r.str() };
  if (r.at !== bytes.length) throw new Error('trailing bytes after the contribution termination');
  return out;
}
const contributionTerminationDigest = (t) => taggedHash(TAG.contributionTermination, encodeContributionTermination(t));

function contributionFacts(facts, siteKeys) {
  const mine = new Set((siteKeys || []).map(contribHexOf));
  const rows = [...(facts || [])].map((f) => ({ height: Number(f.height), identity: contribHexOf(f.identity), mineEntry: !!f.frontendPk && mine.has(contribHexOf(f.frontendPk)), grossMsat: BigInt(f.grossMsat || 0) }))
    .sort((a, b) => (a.height - b.height) || (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0));
  const first = new Map();   // identity -> { height, mine }
  const later = new Map();   // identity -> heights after the first, ascending
  for (const r of rows) {
    if (!first.has(r.identity)) { first.set(r.identity, { height: r.height, mine: r.mineEntry }); continue; }
    if (!later.has(r.identity)) later.set(r.identity, []);
    later.get(r.identity).push(r.height);
  }
  const news = [...first.values()].sort((a, b) => a.height - b.height);
  return { rows, first, later, news };
}

const contribCountIn = (sorted, lo, hi) => {   // how many of `sorted` (ascending numbers) lie in [lo, hi]
  const lower = (x) => { let a = 0, b = sorted.length; while (a < b) { const m = (a + b) >> 1; if (sorted[m] < x) a = m + 1; else b = m; } return a; };
  return Math.max(0, lower(hi + 1) - lower(lo));
};

function contribFloorHolds(F, a, h, windowBlocks) {
  const lo = Math.max(a.startHeight, h - windowBlocks + 1);
  const all = contribCountIn(F.newHeights, lo, h), his = contribCountIn(F.myNewHeights, lo, h);
  return all > 0 && his * CONTRIB_BPS_TOTAL >= all * a.attributionFloorBps;
}

function contribMilestoneHeight(F, a, t, network, main = network === 'mainnet') {
  const S = contributionScaleOf(network);
  const myFirsts = F.myNewHeights;   // first paid entries carrying his keys, since start, ascending
  if (t.milestone === 'first-paid') return myFirsts.length >= S.t1Identities ? myFirsts[S.t1Identities - 1] : null;
  if (t.milestone === 'retention') {
    const back = [];
    for (const [id, f] of F.first) {
      if (!f.mine || f.height < a.startHeight) continue;
      const again = (F.later.get(id) || []).find((h) => h >= f.height + S.retentionBlocks);
      if (again !== undefined) back.push(again);
    }
    back.sort((x, y) => x - y);
    return back.length >= S.t2Retained ? back[S.t2Retained - 1] : null;
  }
  if (t.milestone === 'gross-share') {
    if (!main) return null;
    const W = S.t3WindowBlocks || t.windowBlocks, sums = new Map();
    for (const r of F.rows) {
      if (r.height < a.startHeight) continue;
      const k = Math.floor((r.height - a.startHeight) / W);
      const s = sums.get(k) || { all: 0n, his: 0n };
      s.all += r.grossMsat; if (r.mineEntry) s.his += r.grossMsat;
      sums.set(k, s);
    }
    for (const k of [...sums.keys()].sort((x, y) => x - y)) {
      const s = sums.get(k);
      if (s.all > 0n && s.his * BigInt(CONTRIB_BPS_TOTAL) >= s.all * BigInt(S.t3GrossBps)) return a.startHeight + (k + 1) * W - 1;
    }
    return null;
  }
  if (t.milestone === 'new-share') {
    const W = S.t4WindowBlocks, per = new Map();
    for (const n of F.news) {
      if (n.height < a.startHeight) continue;
      const k = Math.floor((n.height - a.startHeight) / W);
      const s = per.get(k) || { all: 0, his: 0 };
      s.all += 1; if (n.mine) s.his += 1;
      per.set(k, s);
    }
    const last = per.size ? Math.max(...per.keys()) : -1;
    let run = 0;
    for (let k = 0; k <= last; k++) {
      const s = per.get(k);
      run = s && s.his * CONTRIB_BPS_TOTAL >= s.all * S.t4NewBps ? run + 1 : 0;
      if (run >= S.t4Windows) return a.startHeight + (k + 1) * W - 1;
    }
    return null;
  }
  return null;
}

function contribTrancheVestsAt(F, a, t, { network, until, main }) {
  const m = contribMilestoneHeight(F, a, t, network, main);
  if (m === null) return null;
  const end = Math.min(t.expiresHeight, until);
  if (m > end) return null;
  const candidates = new Set([m]);
  for (const h of F.newHeights) { if (h > m && h <= end) candidates.add(h); if (h + t.windowBlocks > m && h + t.windowBlocks <= end) candidates.add(h + t.windowBlocks); }
  for (const h of [...candidates].sort((x, y) => x - y)) if (contribFloorHolds(F, a, h, t.windowBlocks)) return h;
  return null;
}

function baseVestedBps(a, height) {
  const { targetBps, cliffBlocks, days } = a.base;
  if (height < a.startHeight + cliffBlocks) return 0;
  const elapsed = Math.min(days, Math.floor((height - a.startHeight) / CONTRIB_DAY_BLOCKS));
  return Math.trunc((targetBps * elapsed) / days);
}

function contributionShare(a, { facts = [], height, network, main = network === 'mainnet', leftAt = null, terminatedAt = null } = {}) {
  const h = Number(height);
  const stops = [leftAt, terminatedAt].filter((x) => x !== null && x !== undefined).map(Number);
  const until = stops.length ? Math.min(...stops) : Infinity;
  const base = contributionFacts(facts, a.siteKeys);
  const F = { ...base,
    newHeights: base.news.filter((n) => n.height >= a.startHeight).map((n) => n.height),
    myNewHeights: base.news.filter((n) => n.mine && n.height >= a.startHeight).map((n) => n.height) };
  const at = Math.min(h, until);
  const tranches = a.tranches.map((t) => {
    const metAt = contribMilestoneHeight(F, a, t, network, main);
    const vestedAt = contribTrancheVestsAt(F, a, t, { network, until, main });
    return { milestone: t.milestone, bps: t.bps, metAt, vestedAt, vested: vestedAt !== null && vestedAt <= at };
  });
  const baseBps = baseVestedBps(a, at);
  const vestedBps = baseBps + tranches.reduce((s, t) => s + (t.vested ? t.bps : 0), 0);
  let shareBps = vestedBps, state = 'active';
  if (terminatedAt !== null && terminatedAt !== undefined && h >= Number(terminatedAt)) { shareBps = 0; state = 'terminated'; }
  else if (leftAt !== null && leftAt !== undefined && h >= Number(leftAt)) {
    state = h < Number(leftAt) + a.tailBlocks ? 'tail' : 'ended';
    if (state === 'ended') shareBps = 0;
  }
  return { shareBps, vestedBps, baseBps, tranches, state };
}

function contributionShares(recipients, shareOf) {
  if (!Array.isArray(recipients) || !recipients.some((r) => r && r.contribution)) return recipients;
  const theirs = recipients.map((r) => (r.contribution ? Math.max(0, Math.min(CONTRIB_BPS_TOTAL, Number(shareOf(r)) || 0)) : null));
  const taken = theirs.reduce((t, x) => t + (x === null ? 0 : x), 0);
  const othersBase = recipients.reduce((t, r) => t + (r.contribution ? 0 : r.shareBps), 0);
  const rest = Math.max(0, CONTRIB_BPS_TOTAL - taken);
  const out = recipients.map((r, i) => ({ recipientPk: r.recipientPk, label: r.label,
    shareBps: r.contribution ? theirs[i] : (othersBase > 0 ? Math.floor((r.shareBps * rest) / othersBase) : 0) }));
  const short = CONTRIB_BPS_TOTAL - out.reduce((t, x) => t + x.shareBps, 0);
  const first = recipients.findIndex((r) => !r.contribution);
  if (short && first >= 0) out[first].shareBps += short;
  return out;
}

function factsFromSeasonRounds(rounds, heightOf) {
  const out = [];
  for (const r of rounds || []) {
    if (!r || r.void) continue;
    const h = heightOf(String(r.roundId).toLowerCase());
    if (!Number.isInteger(h)) continue;
    for (const e of r.entries || []) {
      if (!e || e.bot === true || !(BigInt(e.stakeMsat || 0n) > 0n)) continue;
      if (!e.roundKey || String(e.player).toLowerCase() === String(e.roundKey).toLowerCase()) continue;
      out.push({ height: h, identity: String(e.player).toLowerCase(), frontendPk: e.frontendPk || null, grossMsat: BigInt(e.stakeMsat) });
    }
  }
  return out;
}

function setSharesAt(recipients, height, shareOf = () => 0) {
  if (!Array.isArray(recipients) || !recipients.some((r) => r && (r.vesting || r.contribution))) return recipients;
  const h = Number(height) || 0;
  const now = recipients.map((r) => {
    if (r.contribution) return Math.max(0, Math.min(CONTRIB_BPS_TOTAL, Number(shareOf(r)) || 0));
    if (!r.vesting) return null;
    const { targetBps, startHeight, days } = r.vesting;
    const elapsed = h < startHeight ? 0 : Math.min(days, Math.floor((h - startHeight) / CONTRIB_DAY_BLOCKS));
    return r.shareBps + Math.trunc(((targetBps - r.shareBps) * elapsed) / days);
  });
  const fixed = now.reduce((t, x) => t + (x === null ? 0 : x), 0);
  const othersBase = recipients.reduce((t, r, i) => t + (now[i] === null ? r.shareBps : 0), 0);
  const rest = Math.max(0, CONTRIB_BPS_TOTAL - fixed);
  const out = recipients.map((r, i) => ({ recipientPk: r.recipientPk, label: r.label,
    shareBps: now[i] !== null ? now[i] : (othersBase > 0 ? Math.floor((r.shareBps * rest) / othersBase) : 0) }));
  const short = CONTRIB_BPS_TOTAL - out.reduce((t, x) => t + x.shareBps, 0);
  const first = now.findIndex((x) => x === null);
  if (short > 0 && first >= 0) out[first].shareBps += short;
  return out;
}

function contributionProgress(a, { facts = [], height, network } = {}) {
  const S = contributionScaleOf(network), h = Number(height);
  const F = contributionFacts((facts || []).filter((f) => Number(f.height) <= h), a.siteKeys);
  const mineFirsts = [...F.first.entries()].filter(([, f]) => f.mine && f.height >= a.startHeight);
  const retained = mineFirsts.filter(([id, f]) => (F.later.get(id) || []).some((x) => x >= f.height + S.retentionBlocks)).length;
  const W = a.tranches[0] ? a.tranches[0].windowBlocks : 12960;
  const news = F.news.filter((n) => n.height >= Math.max(a.startHeight, h - W + 1));
  const attributionBps = news.length ? Math.floor((news.filter((n) => n.mine).length * CONTRIB_BPS_TOTAL) / news.length) : 0;
  const firstOf = new Map(), grossOf = new Map();
  for (const r of [...(facts || [])].filter((f) => Number(f.height) <= h).sort((x, y) => Number(x.height) - Number(y.height))) {
    const id = contribHexOf(r.identity), fk = r.frontendPk ? contribHexOf(r.frontendPk) : null;
    if (!firstOf.has(id)) firstOf.set(id, fk);
    if (fk) grossOf.set(fk, (grossOf.get(fk) || 0n) + BigInt(r.grossMsat || 0));
  }
  const firstsOf = new Map();
  for (const fk of firstOf.values()) if (fk) firstsOf.set(fk, (firstsOf.get(fk) || 0) + 1);
  const sites = a.siteKeys.map((k) => {
    const kh = contribHexOf(k);
    return { siteKey: kh, identities: firstsOf.get(kh) || 0, grossMsat: String(grossOf.get(kh) || 0n) };
  });
  return { scale: S, t1: { have: mineFirsts.length, need: S.t1Identities }, t2: { have: retained, need: S.t2Retained, afterBlocks: S.retentionBlocks },
    attribution: { bps: attributionBps, floorBps: a.attributionFloorBps, windowBlocks: W }, sites };
}

return { CONTRIBUTION_SCALE, MILESTONES, REFERENCE_AGREEMENT, RETENTION_BLOCKS, T1_IDENTITIES, T2_RETAINED, T3_GROSS_BPS, T4_NEW_BPS, T4_WINDOWS, T4_WINDOW_BLOCKS, agreementStands, baseVestedBps, contributionAgreementId, contributionFacts, contributionLeaveDigest, contributionProgress, contributionScaleOf, contributionShare, contributionShares, contributionTerminationDigest, decodeContributionAgreement, decodeContributionLeave, decodeContributionTermination, encodeContributionAgreement, encodeContributionLeave, encodeContributionTermination, factsFromSeasonRounds, setSharesAt };
})();
__m["packages/arena-protocol/src/donation.js"] = (() => {
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash, toHex } = __m["packages/arena-protocol/src/hash.js"];
const { bytesEqual } = __m["packages/arena-protocol/src/bytes.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_DONATION_SET, TYPE_DONATION_SET_KEYS, TYPE_DONATION_SET_KEYS_VESTING, TAG } = __m["packages/arena-protocol/src/constants.js"];
const { isRefund } = __m["packages/arena-protocol/src/payout.js"];
const { encodeContributionAgreement, decodeContributionAgreement, agreementStands, setSharesAt } = __m["packages/arena-protocol/src/contribution.js"];
const { isCompressedPoint } = __m["packages/arena-protocol/src/point.js"];

const DONATION_BPS_TOTAL = 10000;

const upper = (c) => c >= 65 && c <= 90;
const lower = (c) => c >= 97 && c <= 122;

function canonicalLnurl(lnurl) {
  let out = '';
  for (let i = 0; i < lnurl.length; i++) {
    const c = lnurl.charCodeAt(i);
    out += upper(c) ? String.fromCharCode(c + 32) : lnurl[i];
  }
  return out;
}

function isMixedCase(lnurl) {
  let hasUpper = false;
  let hasLower = false;
  for (let i = 0; i < lnurl.length; i++) {
    const c = lnurl.charCodeAt(i);
    if (upper(c)) hasUpper = true;
    else if (lower(c)) hasLower = true;
  }
  return hasUpper && hasLower;
}

const RECIPIENT_KEY_BYTES = 33;
const RECIPIENT_LABEL_MAX = 48;
const isRecipientKey = (b) => b instanceof Uint8Array && b.length === RECIPIENT_KEY_BYTES && isCompressedPoint(b);
const paysKeys = (recipients) => Array.isArray(recipients) && recipients.length > 0
  && recipients.some((r) => r && r.recipientPk !== undefined);

const isTwoSets = (r) => !!r && !Array.isArray(r) && Array.isArray(r.network) && Array.isArray(r.game);

const donationSetPaysKeys = (recipients) => (isTwoSets(recipients)
  ? paysKeys(recipients.network) && paysKeys(recipients.game) : paysKeys(recipients));

function donationSetStands(recipients) {
  if (!Array.isArray(recipients) || !recipients.length)
    return { ok: false, why: 'a donation goes to a set, and this names nobody' };
  if (donationSetPaysKeys(recipients)) return keySetStands(recipients);

  let sum = 0;
  const seen = new Set();
  for (const [at, r] of recipients.entries()) {
    if (!r || typeof r.lnurl !== 'string' || !r.lnurl.length)
      return { ok: false, why: `recipient ${at} has no address to be paid at` };
    if (!Number.isInteger(r.shareBps) || r.shareBps < 0)
      return { ok: false, why: `recipient ${at} has no whole share in basis points` };

    if (isMixedCase(r.lnurl))
      return {
        ok: false,
        why: `recipient ${at} is mixed case, which bech32 does not allow in an address`,
      };

    const key = canonicalLnurl(r.lnurl);
    if (seen.has(key))
      return {
        ok: false,
        why: `${r.lnurl} is listed twice, which is one party with two shares`,
      };
    seen.add(key);
    sum += r.shareBps;
  }

  if (sum !== DONATION_BPS_TOTAL)
    return {
      ok: false,
      why: `those shares sum to ${sum} basis points and 22A says exactly `
        + `${DONATION_BPS_TOTAL}: the player's donation is not what that set hands out`,
    };
  return { ok: true, why: `${recipients.length} recipients sharing exactly ${sum} basis points` };
}

const DONATION_SET_MAX_RECIPIENTS = 2048;
function keySetStands(recipients) {
  if (recipients.length > DONATION_SET_MAX_RECIPIENTS) return { ok: false, why: `a set of keys names at most ${DONATION_SET_MAX_RECIPIENTS} recipients, this one ${recipients.length}` };
  let sum = 0;
  const seen = new Set();
  for (const [at, r] of recipients.entries()) {
    if (!r || r.lnurl !== undefined)
      return { ok: false, why: `recipient ${at} names an LNURL in a set of keys: a set pays keys or LNURLs, never both` };
    if (!isRecipientKey(r.recipientPk))
      return { ok: false, why: `recipient ${at} is no 33-byte compressed secp256k1 key` };
    if (!Number.isInteger(r.shareBps) || r.shareBps < 0)
      return { ok: false, why: `recipient ${at} has no whole share in basis points` };
    if (typeof r.label !== 'string' || r.label.length > RECIPIENT_LABEL_MAX)
      return { ok: false, why: `recipient ${at} has no label of at most ${RECIPIENT_LABEL_MAX} characters` };
    const key = toHex(r.recipientPk);
    if (seen.has(key)) return { ok: false, why: `key ${key.slice(0, 16)}… is listed twice, which is one party with two shares` };
    seen.add(key);
    sum += r.shareBps;
    if (r.contribution !== undefined && r.contribution !== null) {
      if (r.vesting) return { ok: false, why: `recipient ${at} vests and carries an agreement: one or the other` };
      if (r.shareBps !== 0) return { ok: false, why: `recipient ${at} carries an agreement and starts at share 0, not ${r.shareBps}` };
      const a = agreementStands(r.contribution.agreement);
      if (!a.ok) return { ok: false, why: `recipient ${at}'s agreement: ${a.why}` };
      if (toHex(r.contribution.agreement.recipientPk) !== toHex(r.recipientPk)) return { ok: false, why: `recipient ${at}'s agreement names another key` };
      if (!(r.contribution.signature instanceof Uint8Array) || r.contribution.signature.length !== 64) return { ok: false, why: `recipient ${at}'s agreement carries no 64-byte signature of the contributor` };
    }
    if (r.vesting !== undefined && r.vesting !== null) {
      const v = r.vesting;
      if (!Number.isInteger(v.targetBps) || v.targetBps < 0 || v.targetBps > DONATION_BPS_TOTAL) return { ok: false, why: `recipient ${at} vests to no share in basis points` };
      if (!Number.isInteger(v.startHeight) || v.startHeight < 0) return { ok: false, why: `recipient ${at} vests from no block height` };
      if (!Number.isInteger(v.days) || v.days < 1 || v.days > 65535) return { ok: false, why: `recipient ${at} vests over no whole number of days (1-65535)` };
    }
  }
  if (sum !== DONATION_BPS_TOTAL)
    return { ok: false, why: `those shares sum to ${sum} basis points and 22A says exactly ${DONATION_BPS_TOTAL}` };
  const vesting = recipients.filter((r) => r.vesting || r.contribution);
  if (vesting.length) {
    const target = vesting.reduce((t, r) => t + (r.vesting ? r.vesting.targetBps : agreementStands(r.contribution.agreement).targetBps), 0);
    const others = recipients.filter((r) => !r.vesting && !r.contribution).reduce((t, r) => t + r.shareBps, 0);
    if (target > DONATION_BPS_TOTAL) return { ok: false, why: `the vesting targets sum to ${target} basis points, more than ${DONATION_BPS_TOTAL}` };
    if (target < DONATION_BPS_TOTAL && others === 0) return { ok: false, why: 'the vesting targets leave a rest and no other recipient holds a share to scale into it' };
  }
  return { ok: true, why: `${recipients.length} keys sharing exactly ${sum} basis points` };
}

const payeeOf = (r) => (r && r.recipientPk !== undefined ? { recipientPk: r.recipientPk, label: r.label } : { lnurl: r && r.lnurl });

function splitDonation({ donationMsat, recipients }) {
  if (isTwoSets(recipients)) return splitTwoSets({ donationMsat, networkSet: recipients.network, gameSet: recipients.game });
  if (typeof donationMsat !== 'bigint')
    return { owed: false, why: 'a donation is BigInt millisatoshi' };
  if (donationMsat < 0n)
    return { owed: false, why: 'a donation cannot be negative' };

  if (donationMsat === 0n)
    return {
      owed: true,
      shares: (Array.isArray(recipients) ? recipients : []).map((r) => ({
        ...payeeOf(r), amountMsat: 0n,
      })),
      why: 'donations are off for this entry, and the set is irrelevant to it',
    };

  const stands = donationSetStands(recipients);
  if (!stands.ok) return { owed: false, why: stands.why };

  const shares = recipients.map((r) => ({
    ...payeeOf(r),
    amountMsat: (donationMsat * BigInt(r.shareBps)) / BigInt(DONATION_BPS_TOTAL),
  }));

  const handed = shares.reduce((sum, s) => sum + s.amountMsat, 0n);
  shares[0].amountMsat += donationMsat - handed;

  const total = shares.reduce((sum, s) => sum + s.amountMsat, 0n);
  if (total !== donationMsat)
    throw new Error(`donation split broken: ${total} of ${donationMsat}`);

  return { owed: true, shares, why: `${donationMsat} split over ${shares.length} recipients` };
}

function splitTwoSets({ donationMsat, networkSet, gameSet }) {
  if (typeof donationMsat !== 'bigint') return { owed: false, why: 'a donation is BigInt millisatoshi' };
  if (donationMsat < 0n) return { owed: false, why: 'a donation cannot be negative' };
  if (donationMsat > 0n && paysKeys(networkSet) !== paysKeys(gameSet))
    return { owed: false, why: 'a round\'s two donation sets pay keys or LNURLs alike, never one of each' };
  const protocolMsat = donationMsat / 2n;
  const protocol = splitDonation({ donationMsat: protocolMsat, recipients: networkSet });
  if (!protocol.owed) return { owed: false, why: `the protocol devs' set: ${protocol.why}` };
  const game = splitDonation({ donationMsat: donationMsat - protocolMsat, recipients: gameSet });
  if (!game.owed) return { owed: false, why: `the game dev's set: ${game.why}` };
  const keyOf = (sh) => (sh.recipientPk instanceof Uint8Array ? `k:${toHex(sh.recipientPk)}` : `l:${canonicalLnurl(sh.lnurl)}`);
  const merged = new Map();
  for (const sh of [...protocol.shares, ...game.shares]) {
    const k = keyOf(sh);
    if (merged.has(k)) merged.get(k).amountMsat += sh.amountMsat;
    else merged.set(k, { ...sh });
  }
  const shares = [...merged.values()];
  const total = shares.reduce((t, sh) => t + sh.amountMsat, 0n);
  if (total !== donationMsat) throw new Error(`two-set donation split broken: ${total} of ${donationMsat}`);
  return { owed: true, shares, protocol: protocol.shares, game: game.shares, protocolMsat, gameMsat: donationMsat - protocolMsat,
    why: `${donationMsat} msat: ${protocolMsat} to the protocol devs, ${donationMsat - protocolMsat} to the game dev, ${shares.length} recipient(s)` };
}

function donationOutputsExpected(entry, recipients) {
  const named = (entry && entry.donationOutpoints) || [];
  if (!entry || typeof entry.donationMsat !== 'bigint') return { ok: false, why: 'that entry names no donation' };
  if (!donationSetPaysKeys(recipients)) {
    if (named.length) return { ok: false, why: 'that round\'s donation set pays LNURLs, and the entry names donation outputs' };
    return { ok: true, outputs: [], why: 'the set pays LNURLs: no output in the federation' };
  }
  const split = splitDonation({ donationMsat: entry.donationMsat, recipients });
  if (!split.owed) return { ok: false, why: split.why };
  const owed = split.shares.filter((sh) => sh.amountMsat > 0n);
  if (named.length !== owed.length)
    return { ok: false, why: `that entry names ${named.length} donation output(s) and its donation of ${entry.donationMsat} msat owes ${owed.length}` };
  return { ok: true, outputs: owed.map((sh, i) => ({ outpoint: named[i], recipientPk: sh.recipientPk, amountMsat: sh.amountMsat })),
    why: `${owed.length} donation output(s), ${entry.donationMsat} msat` };
}

function donationAfterFailures({ shares, failed = [] }) {
  const out = new Set(failed);
  const paid = [];
  const unpaid = [];
  for (const s of shares) (out.has(s.lnurl) ? unpaid : paid).push({ ...s });

  return {
    paid,
    unpaid,
    paidMsat: paid.reduce((sum, s) => sum + s.amountMsat, 0n),
    unpaidMsat: unpaid.reduce((sum, s) => sum + s.amountMsat, 0n),
    entryStands: true,
    why: unpaid.length
      ? `${unpaid.length} recipient(s) unreachable; their share is not redistributed`
      : 'every recipient was paid its share',
  };
}

const donatedMsat = (entries) =>
  entries.filter((e) => !isRefund(e.outcome)).reduce((sum, e) => sum + e.donationMsat, 0n);

function encodeDonationSet(recipients) {
  const stands = donationSetStands(recipients);
  if (!stands.ok) throw new Error(`that set does not stand: ${stands.why}`);
  if (donationSetPaysKeys(recipients) && recipients.some((r) => r.vesting || r.contribution)) {
    const w = new Writer();
    w.u8(TYPE_DONATION_SET_KEYS_VESTING);
    w.u16(PROTOCOL_VERSION);
    w.vec(recipients, (r, ww) => { ww.bytes(r.recipientPk, RECIPIENT_KEY_BYTES); ww.u16(r.shareBps); ww.str(r.label);
      if (r.vesting) { ww.u8(1); ww.u16(r.vesting.targetBps); ww.u32(r.vesting.startHeight); ww.u16(r.vesting.days); }
      else if (r.contribution) { const ab = encodeContributionAgreement(r.contribution.agreement); ww.u8(2); ww.u16(ab.length); ww.bytes(ab, ab.length); ww.bytes(r.contribution.signature, 64); }
      else ww.u8(0); });
    return w.finish();
  }
  if (donationSetPaysKeys(recipients)) {
    const w = new Writer();
    w.u8(TYPE_DONATION_SET_KEYS);
    w.u16(PROTOCOL_VERSION);
    w.vec(recipients, (r, ww) => { ww.bytes(r.recipientPk, RECIPIENT_KEY_BYTES); ww.u16(r.shareBps); ww.str(r.label); });
    return w.finish();
  }

  const w = new Writer();
  w.u8(TYPE_DONATION_SET);
  w.u16(PROTOCOL_VERSION);
  w.vec(recipients, (r, ww) => {
    ww.str(canonicalLnurl(r.lnurl));
    ww.u16(r.shareBps);
  });
  return w.finish();
}

function decodeDonationSet(bytes) {
  const r = new Reader(bytes);
  const type = r.u8();
  if (type === TYPE_DONATION_SET_KEYS) {
    if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
    const recipients = r.vec((rr) => ({ recipientPk: rr.bytes(RECIPIENT_KEY_BYTES), shareBps: rr.u16(), label: rr.str() }));
    if (r.at !== bytes.length) throw new Error('trailing bytes after the donation set');
    const stands = donationSetStands(recipients);
    if (!stands.ok) throw new Error(`that set does not stand: ${stands.why}`);
    return recipients;
  }
  if (type === TYPE_DONATION_SET_KEYS_VESTING) {
    if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
    const recipients = r.vec((rr) => {
      const x = { recipientPk: rr.bytes(RECIPIENT_KEY_BYTES), shareBps: rr.u16(), label: rr.str() };
      const has = rr.u8();
      if (has > 2) throw new Error('an entry flag is 0, 1 (vesting) or 2 (a contribution agreement)');
      if (has === 1) x.vesting = { targetBps: rr.u16(), startHeight: rr.u32(), days: rr.u16() };
      if (has === 2) { const n = rr.u16(); x.contribution = { agreement: decodeContributionAgreement(rr.bytes(n)), signature: rr.bytes(64) }; }
      return x;
    });
    if (r.at !== bytes.length) throw new Error('trailing bytes after the donation set');
    if (!recipients.some((x) => x.vesting || x.contribution)) throw new Error('a vesting set names no vesting entry or agreement: it is the plain set');
    const stands = donationSetStands(recipients);
    if (!stands.ok) throw new Error(`that set does not stand: ${stands.why}`);
    return recipients;
  }
  if (type !== TYPE_DONATION_SET) throw new Error('not a donation set');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const recipients = r.vec((rr) => ({ lnurl: rr.str(), shareBps: rr.u16() }));
  if (r.at !== bytes.length) throw new Error('trailing bytes after the donation set');

  const stands = donationSetStands(recipients);
  if (!stands.ok) throw new Error(`that set does not stand: ${stands.why}`);

  for (const [at, r] of recipients.entries())
    if (r.lnurl !== canonicalLnurl(r.lnurl))
      throw new Error(
        `recipient ${at} is not canonical: a set has one encoding, and these `
        + 'bytes are not it');

  return recipients;
}

const donationSetId = (recipients) =>
  taggedHash(TAG.donationSet, encodeDonationSet(recipients));

function donationSetMatchesRound(contract, recipients) {
  if (!contract || !(contract.donationSetId instanceof Uint8Array)
      || contract.donationSetId.length !== 32)
    return { ok: false, why: 'that round names no donation set' };

  let id;
  try { id = donationSetId(recipients); }
  catch (e) { return { ok: false, why: e.message }; }

  const same = bytesEqual(id, contract.donationSetId);
  return same
    ? { ok: true, why: 'that is the set this round named' }
    : {
      ok: false,
      why: 'that set is not the one this round named, and 22A says it cannot '
        + 'change after entry',
    };
}

const VESTING_DAY_BLOCKS = 144;
const VESTING_STEPS_BACK = 2;
function vestedSetsNear(recipients, height, steps = VESTING_STEPS_BACK) {
  const out = [], seen = new Set(), h = Number(height) || 0;
  for (let k = 0; k <= steps; k++) {
    const set = vestedShares(recipients, Math.max(0, h - k * VESTING_DAY_BLOCKS));
    const key = Array.isArray(set) ? set.map((r) => r.shareBps).join(',') : String(k);
    if (!seen.has(key)) { seen.add(key); out.push(set); }
  }
  return out;
}
function vestedShares(recipients, height, shareOf = undefined) {
  if (Array.isArray(recipients) && recipients.some((r) => r && r.contribution)) return setSharesAt(recipients, height, shareOf || (() => 0));
  if (!Array.isArray(recipients) || !recipients.some((r) => r && r.vesting)) return recipients;
  const h = Number(height) || 0;
  const now = recipients.map((r) => {
    if (!r.vesting) return null;
    const { targetBps, startHeight, days } = r.vesting;
    const elapsed = h < startHeight ? 0 : Math.min(days, Math.floor((h - startHeight) / VESTING_DAY_BLOCKS));
    return r.shareBps + Math.trunc(((targetBps - r.shareBps) * elapsed) / days);
  });
  const vested = now.reduce((t, x) => t + (x === null ? 0 : x), 0);
  const othersBase = recipients.reduce((t, r) => t + (r.vesting ? 0 : r.shareBps), 0);
  const rest = DONATION_BPS_TOTAL - vested;
  const out = recipients.map((r, i) => ({ recipientPk: r.recipientPk, label: r.label,
    shareBps: r.vesting ? now[i] : (othersBase > 0 ? Math.max(0, Math.floor((r.shareBps * rest) / othersBase)) : 0) }));
  if (rest < 0) {
    let excess = -rest;
    for (let moved = true; excess > 0 && moved;) {
      moved = false;
      for (const [i, r] of recipients.entries()) {
        if (excess <= 0) break;
        if (!r.vesting || out[i].shareBps <= Math.max(0, r.vesting.targetBps)) continue;
        out[i].shareBps -= 1; excess -= 1; moved = true;
      }
    }
  }
  let short = DONATION_BPS_TOTAL - out.reduce((t, x) => t + x.shareBps, 0);
  for (let moved = true; short < 0 && moved;) {
    moved = false;
    for (const x of out) {
      if (short >= 0) break;
      if (x.shareBps > 0) { x.shareBps -= 1; short += 1; moved = true; }
    }
  }
  const first = recipients.findIndex((r) => !r.vesting);
  const to = first >= 0 ? first : 0;
  if (short > 0) out[to].shareBps += short;
  return out;
}

return { DONATION_BPS_TOTAL, DONATION_SET_MAX_RECIPIENTS, RECIPIENT_KEY_BYTES, RECIPIENT_LABEL_MAX, VESTING_DAY_BLOCKS, VESTING_STEPS_BACK, canonicalLnurl, decodeDonationSet, donatedMsat, donationAfterFailures, donationOutputsExpected, donationSetId, donationSetMatchesRound, donationSetPaysKeys, donationSetStands, encodeDonationSet, isMixedCase, isRecipientKey, isTwoSets, splitDonation, splitTwoSets, vestedSetsNear, vestedShares };
})();
__m["packages/arena-protocol/src/contracts.js"] = (() => {

const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { bytesEqual, compareBytes, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];
const { stakeExpiryFits } = __m["packages/arena-protocol/src/lock-expiry.js"];
const { utf8Encode } = __m["packages/arena-protocol/src/utf8.js"];
const { isCompressedPoint } = __m["packages/arena-protocol/src/point.js"];
const { DONATION_SET_MAX_RECIPIENTS } = __m["packages/arena-protocol/src/donation.js"];
const { TAG, PROTOCOL_VERSION, speaksVersion, SUPPORTED_PROTOCOL_VERSIONS, namesNoDraw, takesAnyFederation, TYPE_ROUND_CONTRACT, TYPE_ENTRY_CONTRACT, ROLES, GAME_MARKET_VERSION, SCALAR_TEMPLATE_VERSION, SOURCE_HOSTS_VERSION, runsTwoZeroRule, CUSTODY, custodyByte, custodyName, slashRemainderByte, slashRemainderOf, MIN_ENTRY_WINDOW_MS, STAKE_EXPIRY_BLOCKS, START_DEADLINE_TICKS, OBJECTION_WINDOW_MS, objectionWindowAllowed, SCORE_SCALE, TWO_ZERO_VERSION } = __m["packages/arena-protocol/src/constants.js"];

function encodeRoundContract(c) {
  return tailReadsBack(writeRoundContract(c), c);
}

function writeRoundContract(c) {
  custodyByte(c.custody);
  const named = federationIsNamed(c);
  if (!named.ok) throw new Error(named.why);
  const w = new Writer();
  w.u8(TYPE_ROUND_CONTRACT);
  const version = c.protocolVersion === undefined || c.protocolVersion === null ? PROTOCOL_VERSION : c.protocolVersion;
  if (!speaksVersion(version)) throw new Error(`protocol version ${version}, this build speaks ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`);
  w.u16(version);

  w.bytes32(c.networkId);
  if (!(c.gameId instanceof Uint8Array) || c.gameId.length !== 32) throw new Error('a round names the 32-byte id of the game it plays (game_id, §0A.3)');
  w.bytes32(c.gameId);
  w.bytes32(c.configHash);

  w.bytes32(c.simCoreHash);
  w.u64(c.startTimeMs);
  w.u64(c.entryCloseMs);

  w.u64(c.objectionWindowMs);

  w.u8(custodyByte(c.custody));

  w.bytes32(c.federationId);
  w.u32(c.stakeExpiryBlocks);

  w.u32(c.slashMinimumServed);

  w.u8(slashRemainderByte(c.slashRemainder));

  w.bytes32(c.donationSetId);

  w.u32(c.censusHeight);

  w.u32(c.censusConfirmations);

  w.bytes32(c.censusRoot);

  w.u64(c.committeeTimeMs);
  w.str(c.randomnessRule);

  if (!Array.isArray(c.publicationRelays))
    throw new Error('publicationRelays is a list of URLs, and it may be empty');
  w.vec(c.publicationRelays, (s, ww) => ww.str(s));

  w.u8(c.gameVerifySlots);
  w.u8(c.settlementSlots);

  w.u64(c.stakeMsat);
  w.u64(c.bondMinSats);
  w.u16(c.blockTicks);

  w.u32(c.exposureReference);
  w.u32(c.corridorHalfWidth);
  w.u32(c.spawnFreeRadius);
  w.u32(c.timeFloor);
  w.u32(c.timeCeil);
  w.u32(c.minScore);
  w.u8(c.rankNumerator);          // 3 of 4 = the 0.75 curve
  w.u8(c.rankDenominator);

  w.vec([...c.nodes].sort(compare32), (n, ww) => ww.bytes32(n), { sortedBy: compare32 });

  if (c.startDeadlineTicks !== undefined && c.startDeadlineTicks !== START_DEADLINE_TICKS) {
    if (!Number.isInteger(c.startDeadlineTicks) || c.startDeadlineTicks < 1 || c.startDeadlineTicks >= c.blockTicks)
      throw new Error(`startDeadlineTicks is a whole number of ticks from 1 to below the round's ${c.blockTicks}`);
    w.u32(c.startDeadlineTicks);
  }
  if (c.seriesId !== undefined && c.seriesId !== null) {
    if (!(c.seriesId instanceof Uint8Array) || c.seriesId.length !== 32) throw new Error('a round of a series names its 32-byte series id');
    if (!Number.isInteger(c.roundIndex) || c.roundIndex < 0 || c.roundIndex > 0xffffffff) throw new Error('a round of a series names its index');
    w.bytes32(c.seriesId);
    w.u32(c.roundIndex);
  } else if (c.roundIndex !== undefined && c.roundIndex !== null) throw new Error('a round index without its series');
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
  if (c.creatorPubkey !== undefined && c.creatorPubkey !== null) {
    if (!(c.creatorPubkey instanceof Uint8Array) || c.creatorPubkey.length !== 32 || c.creatorPubkey.every((b) => b === 0))
      throw new Error('a round names its creator by a 32-byte x-only key');
    if (!(version >= CREATOR_VERSION)) throw new Error(`a round names its creator from protocol version ${CREATOR_VERSION} on`);
    w.u8(CREATOR_MARKER);
    w.bytes32(c.creatorPubkey);
  }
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
  if (c.marketKind !== undefined && c.marketKind !== null) {
    if (!(version >= TWO_ZERO_VERSION)) throw new Error(`a round names its market kind from protocol version ${TWO_ZERO_VERSION} on`);
    const k = MARKET_KIND_BYTE[c.marketKind];
    if (!k) throw new Error('a market round\'s kind is "book" or "pool"');
    w.u8(MARKET_KIND_MARKER); w.u8(k); w.u8(MARKET_KIND_MARKER);
  }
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
    if (c.event.scalar !== undefined && c.event.scalar !== null) {
      if (!(version >= SCALAR_TEMPLATE_VERSION)) throw new Error(`a round names its own scalar bounds from protocol version ${SCALAR_TEMPLATE_VERSION} on`);
      w.i64(c.event.scalar.low); w.i64(c.event.scalar.high);
    }
    if (c.event.allBonded === true) {
      if (!runsTwoZeroRule(version, SOURCE_HOSTS_VERSION)) throw new Error(`a round opens to every bonded node from protocol version ${SOURCE_HOSTS_VERSION} on`);
      w.u8(1);
    }
    w.u16(w.len - start + 3);
    w.u8(EVENT_MARKER);
  }
  return w.finish();
}

const MARKET_KIND_MARKER = 0xc5;
const MARKET_KIND_BYTE = Object.freeze({ book: 1, pool: 2 });
const MARKET_KIND_OF = Object.freeze({ 1: 'book', 2: 'pool' });
function marketKindAt(b, tailEnd, left, version) {
  return version >= TWO_ZERO_VERSION && left >= 3 && b[tailEnd - 1] === MARKET_KIND_MARKER && b[tailEnd - 3] === MARKET_KIND_MARKER && MARKET_KIND_OF[b[tailEnd - 2]] ? tailEnd - 3 : -1;
}
const TAIL_FIELDS = Object.freeze({ startDeadlineTicks: 'start deadline', seriesId: 'series', roundIndex: 'series', rules: 'rules',
  creatorPubkey: 'creator key', sourceRoundId: 'source round', marketKind: 'market kind', event: 'question' });
const tailShow = (x) => JSON.stringify(x === undefined ? null : x, (k, v) => (v instanceof Uint8Array ? Array.from(v).join(',') : typeof v === 'bigint' ? String(v) : v));
function tailValue(c, f) {
  const x = c[f];
  if (f === 'startDeadlineTicks' && x === START_DEADLINE_TICKS) return 'null';                 // the default is written by omitting it
  if (f === 'event' && x) return tailShow({ q: x.question, o: x.outcomes, t: x.resolveAtMs, s: x.scalar ?? null, a: x.allBonded === true });
  if (f === 'rules' && x) return tailShow(['equivocation', 'noQuorum', 'finality', 'slashing', 'disconnect', 'claimWindowDays', 'bondMinGameVerifySats', 'bondMinSettlementSats'].map((k) => x[k]));
  return tailShow(x ?? null);
}
function tailMisread(bytes, c) {
  let back;
  try { back = decodeRoundContract(bytes); } catch { return null; }
  return Object.keys(TAIL_FIELDS).filter((f) => tailValue(back, f) !== tailValue(c, f));
}
const NEUTRAL = Object.freeze({
  creatorPubkey: () => new Uint8Array(32).fill(0x11),
  sourceRoundId: () => new Uint8Array(32).fill(0x11),
  startDeadlineTicks: (c) => (START_DEADLINE_TICKS === 1 ? 2 : 1),
  seriesId: () => new Uint8Array(32).fill(0x11),
  roundIndex: () => 0,
  rules: (c) => ({ ...c.rules, equivocation: new Uint8Array(32).fill(0x11), noQuorum: new Uint8Array(32).fill(0x11), finality: new Uint8Array(32).fill(0x11),
    slashing: new Uint8Array(32).fill(0x11), disconnect: 0, claimWindowDays: 0, bondMinGameVerifySats: 0x1111n, bondMinSettlementSats: 0x1111n }),
});
function endsLikeKind(out, c) {
  if ((c.marketKind ?? null) !== null || !(Number(c.protocolVersion ?? PROTOCOL_VERSION) >= TWO_ZERO_VERSION)) return false;
  let end = out.length;
  if (c.event) { try { end = writeRoundContract({ ...c, event: undefined }).length; } catch { return false; } }
  return marketKindAt(out, end, 3, TWO_ZERO_VERSION) >= 0;
}
function tailReadsBack(out, c) {
  const off = tailMisread(out, c);
  if (off && off.length === 0) return out;
  if (off === null) {
    const bare = { ...c };
    for (const f of Object.keys(TAIL_FIELDS)) delete bare[f];
    try { decodeRoundContract(writeRoundContract(bare)); } catch { return out; }
  }
  const blame = [];
  for (const f of ['creatorPubkey', 'startDeadlineTicks', 'seriesId', 'roundIndex', 'rules', 'sourceRoundId']) {
    if (c[f] === undefined || c[f] === null) continue;
    const name = TAIL_FIELDS[f];
    if (blame.includes(name)) continue;
    const fixed = { ...c, [f]: NEUTRAL[f](c) };
    let bytes;
    try { bytes = writeRoundContract(fixed); } catch { continue; }
    const left = tailMisread(bytes, fixed);
    if (left && left.length === 0) blame.push(name);
  }
  const what = off === null ? (endsLikeKind(out, c) ? 'another market kind' : 'bytes no node reads')
    : off.includes('marketKind') ? 'another market kind' : off.includes('event') ? 'a round that asks its own question'
      : 'another ' + [...new Set(off.map((f) => TAIL_FIELDS[f]))].join(' and ');
  const names = blame.length ? blame : ['creator key'];
  throw new Error(`these contract bytes would read back as another round than they name (${what}): `
    + `the round contract's optional tail is read from its end, and the ${names.join(' or the ')} ends in bytes it takes for another field - `
    + `choose another ${names.join(' or another ')} (kanban #5006)`);
}

const EVENT_MARKER = 0xc3;
const EVENT_VERSION = 4;
const EVENT_QUESTION_MAX_BYTES = 280;
const EVENT_LABEL_MAX_BYTES = 64;
const EVENT_OUTCOMES_MAX = 16;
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
const contractTailFitsBare = (n) => [0, 4, 36, 40].some((b) => n === b || n === b + RULES_BYTES || n === b + 33 || n === b + RULES_BYTES + 33);
const contractTailFits = (n) => contractTailFitsBare(n) || contractTailFitsBare(n - 3) || contractTailFitsBare(n - 3 - SOURCE_ROUND_BYTES);
function contractEventTail(bytes, left) {
  const end = bytes.length;
  if (left < EVENT_MIN_BYTES || bytes[end - 1] !== EVENT_MARKER) return null;
  const size = (bytes[end - 3] << 8) | bytes[end - 2];
  if (size < EVENT_MIN_BYTES || size > left || bytes[end - size] !== EVENT_MARKER) return null;
  if (!contractTailFits(left - size)) return null;
  try {
    const r = new Reader(bytes.subarray(end - size + 1, end - 3));
    const ev = { question: r.str(), outcomes: r.vec((rr) => rr.str()), resolveAtMs: r.u64() };
    if (r.b.length - r.at >= 16) ev.scalar = { low: r.i64(), high: r.i64() };
    if (r.b.length - r.at === 1) { if (r.u8() !== 1) return null; ev.allBonded = true; }
    r.end();
    if (!contractEventFits(ev).ok) return null;
    return { event: ev, size };
  } catch { return null; }
}

const SOURCE_ROUND_MARKER = 0xc4;
const SOURCE_ROUND_BYTES = 34;
const RULES_MARKER = 0xc2;
const RULES_BYTES = 148;
const CREATOR_MARKER = 0xc1;
const CREATOR_VERSION = 3;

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
  let left = r.b.length - r.at;
  const asked = contractEventTail(r.b, left);
  let tailEnd = asked ? r.b.length - asked.size : r.b.length;
  if (asked) left -= asked.size;
  const kindAt = marketKindAt(r.b, tailEnd, left, c.protocolVersion);
  if (kindAt >= 0) { c.marketKind = MARKET_KIND_OF[r.b[kindAt + 1]]; left -= 3; tailEnd = kindAt; }
  const sourceAt = c.protocolVersion >= GAME_MARKET_VERSION && left >= SOURCE_ROUND_BYTES && contractTailFits(left - SOURCE_ROUND_BYTES)
    && r.b[tailEnd - 1] === SOURCE_ROUND_MARKER && r.b[tailEnd - SOURCE_ROUND_BYTES] === SOURCE_ROUND_MARKER ? tailEnd - SOURCE_ROUND_BYTES : -1;
  if (sourceAt >= 0) left -= SOURCE_ROUND_BYTES;
  const beforeSource = sourceAt >= 0 ? sourceAt : tailEnd;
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
  const named = federationIsNamed(c);
  if (!named.ok) throw new Error(named.why);
  return c;
}

const roundId = (c) => {
  if (c && c.seriesId !== undefined && c.seriesId !== null) {
    encodeRoundContract(c);                                   // a contract that does not encode has no id
    return seriesRoundIdOf(c.seriesId, c.roundIndex);
  }
  return taggedHash(TAG.roundContract, encodeRoundContract(idBodyOf(c)));
};
function seriesRoundIdOf(seriesIdBytes, index) {
  const i = new Uint8Array(4); new DataView(i.buffer).setUint32(0, index, false);
  const body = new Uint8Array(36); body.set(seriesIdBytes, 0); body.set(i, 32);
  return taggedHash(TAG.seriesRound, body);
}
const idBodyOf = (c) => (namesNoDraw(c) ? { ...c, nodes: [] } : c);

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
  w.bytes32(e.worldSecret);
  w.bytes32(e.vssSharesRef);

  w.bytes(e.stakePoint, STAKE_POINT_BYTES);
  w.bytes32(e.feePreimage);
  writeOutpoint(w, e.stakeLockOutpoint, 'stakeLockOutpoint');
  writeOutpoint(w, e.feeLockOutpoint, 'feeLockOutpoint');
  w.bytes32(e.claimKeyAttestationRef);
  const donations = e.donationOutpoints || [];
  if (!Array.isArray(donations)) throw new Error('donationOutpoints is a list of federation outpoints');
  { const why = donationOutpointsRefusal(e.stakeMsat === 0n, donations.length); if (why) throw new Error(why); }
  if (donations.length) w.vec(donations, (o, ww) => writeOutpoint(ww, o, 'a donation outpoint'));
  if (e.pick !== undefined && e.pick !== null) {
    if (!Number.isInteger(e.pick) || e.pick < 0 || e.pick > 255) throw new Error('a pick is an outcome index, 0 to 255');
    w.u8(PICK_MARKER);
    w.u8(e.pick);
  }
  if (e.limitPrice !== undefined && e.limitPrice !== null) {
    if (e.pick === undefined || e.pick === null) throw new Error('an order buys an outcome: it names a pick');
    if (!Number.isInteger(e.limitPrice) || e.limitPrice < 1 || e.limitPrice > 0xffffffff) throw new Error('a limit price is a whole number of the price scale');
    if (typeof (e.orderExpiryMs ?? 0n) !== 'bigint') throw new Error('an order\'s expiry is BigInt ms');
    w.u8(ORDER_MARKER);
    w.u32(e.limitPrice);
    w.u64(e.orderExpiryMs ?? 0n);
  }
  if (e.commit !== undefined && e.commit !== null) {
    if (e.pick !== undefined && e.pick !== null) throw new Error('an entry backs an outcome or hides a move, not both');
    if (!(e.commit instanceof Uint8Array) || e.commit.length !== 32) throw new Error('a move commitment is 32 bytes');
    w.u8(COMMIT_MARKER);
    w.bytes32(e.commit);
  }
  if (e.federationId !== undefined && e.federationId !== null) {
    if (!(e.federationId instanceof Uint8Array) || e.federationId.length !== 32 || e.federationId.every((b) => b === 0))
      throw new Error('an entry names its federation in 32 bytes, not zero');
    w.u8(FEDERATION_MARKER);
    w.bytes32(e.federationId);
  }
  if (e.operatorId !== undefined && e.operatorId !== null) {
    if (!(e.operatorId instanceof Uint8Array) || e.operatorId.length !== 32 || e.operatorId.every((b) => b === 0))
      throw new Error('an entry declares its operator in 32 bytes, not zero ("none" is no declaration)');
    w.u8(OPERATOR_MARKER);
    w.bytes32(e.operatorId);
  }
  if (e.frontendPk !== undefined && e.frontendPk !== null) {
    if (!(e.frontendPk instanceof Uint8Array) || e.frontendPk.length !== 33 || !isCompressedPoint(e.frontendPk))
      throw new Error('an entry names the website that brought it by a 33-byte compressed payout key');
    w.u8(FRONTEND_MARKER);
    w.bytes(e.frontendPk, 33);
  }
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
  if (e.reserveOutpoint !== undefined && e.reserveOutpoint !== null) {
    w.u8(RESERVE_ENTRY_MARKER);
    writeOutpoint(w, e.reserveOutpoint, 'reserveOutpoint');
  }
  if (e.attempt !== undefined && e.attempt !== null) {
    if (!Number.isInteger(e.attempt) || e.attempt < 0 || e.attempt > 255) throw new Error('an attempt is an index, 0 to 255');
    w.u8(ATTEMPT_ENTRY_MARKER);
    w.u8(e.attempt);
  }
  if (e.copiedRunRule !== undefined && e.copiedRunRule !== null) {
    if (!(e.copiedRunRule instanceof Uint8Array) || e.copiedRunRule.length !== 32) throw new Error('an entry names the copied-run rule by its 32-byte hash');
    w.u8(COPIED_RUN_ENTRY_MARKER);
    w.bytes32(e.copiedRunRule);
  }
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

function entryItemDigest({ roundId, playerPubkey, purchaseId }) {
  for (const [n, b] of [['round id', roundId], ['player key', playerPubkey], ['purchase id', purchaseId]])
    if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error(`an entry item's proof names its ${n} in 32 bytes`);
  const m = new Uint8Array(96); m.set(roundId, 0); m.set(playerPubkey, 32); m.set(purchaseId, 64);
  return taggedHash(TAG.entryItem, m);
}

const ITEMS_ENTRY_MARKER = 0xad;
const RESERVE_ENTRY_MARKER = 0xae;
const ATTEMPT_ENTRY_MARKER = 0xb0;
const BOT_MARKER = 0xaf;
const COPIED_RUN_ENTRY_MARKER = 0xb1;
const IDENTITY_ENTRY_MARKER = 0xb2;
const ENTRY_ITEMS_MAX = 8;

const PICK_MARKER = 0xa7;
const COMMIT_MARKER = 0xa8;
const ORDER_MARKER = 0xa9;
const FEDERATION_MARKER = 0xaa;
const FRONTEND_MARKER = 0xac;
const OPERATOR_MARKER = 0xab;

const STAKE_POINT_BYTES = 33;

function writeOutpoint(w, o, name) {
  if (!o || typeof o !== 'object') throw new Error(`${name} is a federation outpoint { txid, outIdx }`);
  w.bytes32(o.txid);
  w.u64(o.outIdx);
}

const readOutpoint = (r) => ({ txid: r.bytes32(), outIdx: r.u64() });
const OUTPOINT_BYTES = 32 + 8;

const ENTRY_DONATION_OUTPOINTS_MAX = 2 * DONATION_SET_MAX_RECIPIENTS;
const donationOutpointsRefusal = (free, count) => (count > ENTRY_DONATION_OUTPOINTS_MAX ? `an entry names at most ${ENTRY_DONATION_OUTPOINTS_MAX} donation outpoints, this one ${count}`
  : free && count ? `a free entry names no donation outpoint, this one ${count}` : null);

const tail = (b) => b === FEDERATION_MARKER || b === OPERATOR_MARKER || b === FRONTEND_MARKER || b === ITEMS_ENTRY_MARKER || b === RESERVE_ENTRY_MARKER || b === ATTEMPT_ENTRY_MARKER || b === COPIED_RUN_ENTRY_MARKER || b === IDENTITY_ENTRY_MARKER || b === BOT_MARKER;
const ENTRY_STAKE_AT = 1 + 2 + 4 * 32;
const ENTRY_FIXED_BYTES = ENTRY_STAKE_AT + 3 * 8 + 4 + 2 * 32 + STAKE_POINT_BYTES + 32 + 2 * OUTPOINT_BYTES + 32;

function entryOutpointsRefusal(bytes) {
  const at = ENTRY_FIXED_BYTES;
  if (bytes.length < at + 2 || bytes[at] === PICK_MARKER || bytes[at] === COMMIT_MARKER || tail(bytes[at])) return null;
  const free = bytes.subarray(ENTRY_STAKE_AT, ENTRY_STAKE_AT + 8).every((b) => b === 0);
  return donationOutpointsRefusal(free, (bytes[at] << 8) | bytes[at + 1]);
}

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
  if (r.at < bytes.length && bytes[r.at] !== PICK_MARKER && bytes[r.at] !== COMMIT_MARKER && !tail(bytes[r.at])) {
    { const why = entryOutpointsRefusal(bytes); if (why) throw new Error(why); }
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

function lastTickOfRun(joinTick, blockTicks, ownClock = false) {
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

const LATE_JOIN_RUN_MS = 82000n;
const LATE_JOIN_LEFT_MS = 45000n;
const LATE_JOIN_LAST_ENTRY_MS = LATE_JOIN_RUN_MS - LATE_JOIN_LEFT_MS;   // 37 000 ms after the start

function runTicksForEntry(joinTick, blockTicks, ownClock = false) {
  return lastTickOfRun(joinTick, blockTicks, ownClock) - joinTick + 1;
}

function compare32(a, b) {
  return compareBytes(a, b);
}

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

  if (typeof c.entryCloseMs === 'bigint' && c.entryCloseMs < opensAt)
    return {
      ok: false,
      opensAt,
      why: `that round closes entry at ${c.entryCloseMs}, before its committee forms at ${opensAt}`,
    };

  if (typeof c.objectionWindowMs !== 'bigint')
    return { ok: false, opensAt, why: 'that round names no objection window, so nothing says when a result may become final' };
  if (!objectionWindowAllowed(c.objectionWindowMs))
    return {
      ok: false,
      opensAt,
      why: `that round's objection window is ${c.objectionWindowMs}ms: the objection window is exactly ${OBJECTION_WINDOW_MS}ms `
        + '(600 s of wall time from the round\'s end, §13A), so the contract is invalid',
    };

  return { ok: true, opensAt, earliestStart };
}

const RELAY_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'];

function custodyFieldsAreValid(c, { manifest = null } = {}) {
  if (!c) return { ok: false, why: 'no contract' };
  const span = stakeExpiryFits(c, { manifest });
  if (!span.ok) return span;
  if (!is32(c.federationId)) return { ok: false, why: 'that round names no 32-byte federation_id' };
  const named = federationIsNamed(c);
  if (!named.ok) return named;
  return publicationRelaysAreValid(c);
}

function federationIsNamed(c) {
  if (!c) return { ok: false, why: 'no contract' };
  if (!(typeof c.stakeMsat === 'bigint' && c.stakeMsat > 0n)) return { ok: true };
  if (takesAnyFederation(c)) return { ok: true };
  if (!is32(c.federationId) || c.federationId.every((b) => b === 0))
    return {
      ok: false,
      why: 'that round takes a stake into a FEDERATION and names no federation_id, '
        + 'so nothing says who holds its stake locks',
    };
  return { ok: true };
}

function sittingSeatsFitTheSlots(c) {
  if (!c) return { ok: false, why: 'no contract' };
  const seats = Array.isArray(c.nodes) ? c.nodes.length : 0;
  const gv = Number.isInteger(c.gameVerifySlots) ? c.gameVerifySlots : 0;
  const st = Number.isInteger(c.settlementSlots) ? c.settlementSlots : 0;
  const slots = Math.max(gv, st);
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

function contractWarnings(c, gameWarnings = null) {
  const out = [];
  if (c.rankDenominator > 0 && Math.imul(c.rankNumerator, 100) >= Math.imul(c.rankDenominator, 95))
    out.push('flat_rank_curve');
  if (c.minScore > 0 && c.minScore > 100 * SCORE_SCALE) out.push('minimum_score_is_a_danger_rule');
  if (typeof gameWarnings === 'function') out.push(...gameWarnings(c));
  return out;
}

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

return { ATTEMPT_ENTRY_MARKER, BOT_MARKER, COMMIT_MARKER, COPIED_RUN_ENTRY_MARKER, CREATOR_MARKER, CREATOR_VERSION, ENTRY_DONATION_OUTPOINTS_MAX, ENTRY_ITEMS_MAX, EVENT_LABEL_MAX_BYTES, EVENT_MARKER, EVENT_OUTCOMES_MAX, EVENT_QUESTION_MAX_BYTES, EVENT_VERSION, FEDERATION_MARKER, FRONTEND_MARKER, IDENTITY_ENTRY_MARKER, ITEMS_ENTRY_MARKER, LATE_JOIN_LAST_ENTRY_MS, LATE_JOIN_LEFT_MS, LATE_JOIN_RUN_MS, MARKET_KIND_BYTE, MARKET_KIND_MARKER, OPERATOR_MARKER, ORDER_MARKER, PICK_MARKER, RESERVE_ENTRY_MARKER, RULES_MARKER, SOURCE_ROUND_MARKER, STAKE_POINT_BYTES, contractEventFits, contractEventTail, contractIsForThisBuild, contractWarnings, custodyFieldsAreValid, decodeEntryContract, decodeRoundContract, encodeEntryContract, encodeRoundContract, entryFederation, entryId, entryItemDigest, entryOutpointsRefusal, federationIsNamed, idBodyOf, lastTickOfRun, publicationRelaysAreValid, roundId, roundWindowsAreValid, runLengthIsTheCores, runTicksForEntry, seriesRoundIdOf, sittingSeatsFitTheSlots, stakePointIsTheHandouts };
})();
__m["packages/arena-protocol/src/tick.js"] = (() => {
const TICK_DT = 1092;
const TICKS_PER_SECOND_NUM = 65536;
const TICKS_PER_SECOND_DEN = TICK_DT;

const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
const MS_NUM_RAW = BigInt(TICKS_PER_SECOND_DEN) * 1000n;
const MS_DEN_RAW = BigInt(TICKS_PER_SECOND_NUM);
const G = gcd(MS_NUM_RAW, MS_DEN_RAW);

const MS_PER_TICK_NUM = MS_NUM_RAW / G;
const MS_PER_TICK_DEN = MS_DEN_RAW / G;

const whole = (v, what) => {
  const n = typeof v === 'bigint' ? v : BigInt(v);
  if (n < 0n) throw new RangeError(`${what} cannot be negative: ${n}`);
  return n;
};

function secondsQ16ForTicks(ticks) {
  return whole(ticks, 'a tick count') * BigInt(TICK_DT);
}

function msForTicks(ticks) {
  const total = whole(ticks, 'a tick count') * MS_PER_TICK_NUM;
  const ms = total / MS_PER_TICK_DEN;
  const remainder = total - ms * MS_PER_TICK_DEN;
  return { ms, remainder, divisor: MS_PER_TICK_DEN, exact: remainder === 0n };
}

function ticksForMs(ms) {
  const total = whole(ms, 'a duration in milliseconds') * MS_PER_TICK_DEN;
  const ticks = total / MS_PER_TICK_NUM;
  const remainder = total - ticks * MS_PER_TICK_NUM;
  return { ticks, remainder, divisor: MS_PER_TICK_NUM, exact: remainder === 0n };
}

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
const { START_DEADLINE_TICKS } = __m["packages/arena-protocol/src/constants.js"];
const { FORFEIT, FAILED } = __m["packages/arena-protocol/src/payout.js"];
const { msForTicks } = __m["packages/arena-protocol/src/tick.js"];

const startDeadlineOf = (contract) =>
  (contract && contract.startDeadlineTicks !== undefined ? contract.startDeadlineTicks : START_DEADLINE_TICKS);

const firstMarkIsChainStart = (previousHash) =>
  previousHash === undefined || (previousHash instanceof Uint8Array && previousHash.length === 32 && previousHash.every((b) => b === 0));

function firstMarkOutcome({ joinTick, originTick, originName = 'join', deadlineTicks, firstMark } = {}) {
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

function roundEndMs(contract) {
  if (!contract || contract.entryCloseMs === undefined) throw new Error('a round\'s end is counted from its entry close, and it names none');
  if (!Number.isInteger(contract.blockTicks) || contract.blockTicks < 1) throw new Error('a round\'s end is counted from its run length, and it names none');
  const span = msForTicks(2 * startDeadlineOf(contract) + contract.blockTicks);
  return BigInt(contract.entryCloseMs) + span.ms + (span.exact ? 0n : 1n);
}

return { firstMarkOutcome, roundEndMs, startDeadlineOf, stoppedOutcome };
})();
__m["packages/arena-protocol/src/batch.js"] = (() => {
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_INPUT_BATCH, TYPE_SIGNED_INPUT_BATCH, SIGNED_INPUT_BATCH_WIRE_BYTE, TAG } = __m["packages/arena-protocol/src/constants.js"];

const TAPE_PRICES = 64;

const MAX_ATTEST_SIGS = 9;
const MAX_ATTESTED_SAMPLES = 256;
const INPUT_WORDS = 5;

function encodeInputBatch(b) {
  const w = new Writer();
  w.u8(TYPE_INPUT_BATCH);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(b.roundId);
  w.bytes32(b.entryId);
  w.bytes32(b.previousHash);
  w.u32(b.firstTick);

  w.vec(b.ticks, (t, ww) => {
    if (t.length !== INPUT_WORDS) throw new Error('a tick carries five words');
    for (const v of t) ww.i32(v);
  });

  const liq = [...(b.liquidations || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  w.vec(liq, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); });

  const loads = [...(b.loads || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  w.vec(loads, (l, ww) => { ww.u32(l[0]); ww.i32(l[1]); ww.i32(l[2]); });

  const samples = [...(b.samples || [])].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const tapes = [...(b.tapes || [])].sort((x, y) => x[0] - y[0]);
  if (tapes.length > 1) throw new Error('a batch carries at most one tape');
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
    else ww.vec(sigs, (sg, w3) => { w3.bytes32(sg[0]); if (kind === 2 || kind === 4) w3.i32(sg[1]); else for (const c of tapeOf(sg[1])) w3.i32(c); w3.bytes(sg[2], 64); });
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
  let loadAt = null;
  for (const [at, room] of rooms) {
    if (!loadAt) { loadAt = new Map(); for (const x of b.loads) loadAt.set(x[0], loadAt.has(x[0]) ? null : x); }
    const l = loadAt.get(at);
    if (!l || l.length > 3) throw new Error('a room names no single load at its tick');
    l.push(room);
  }
  if (b.tapes.length > 1) throw new Error('a batch carries at most one tape');
  if (r.at !== bytes.length) throw new Error('trailing bytes after the batch');
  const again = encodeInputBatch(b);
  if (again.length !== bytes.length) throw new Error('an empty optional vector is not canonical');
  for (let i = 0; i < again.length; i++) if (again[i] !== bytes[i]) throw new Error('a batch\'s vectors are not in canonical order');
  return b;
}

const batchId = (b) => taggedHash(TAG.inputBatch, encodeInputBatch(b));

const MAX_BATCH_TICKS = 0xffff;

const BATCH_HEADER_BYTES = 1 + 2 + 32 + 32 + 32 + 4;

const MAX_INPUT_BATCH_BYTES =
  BATCH_HEADER_BYTES + 2 + MAX_BATCH_TICKS * 20 + 2 + MAX_BATCH_TICKS * 8
  + 2 + MAX_BATCH_TICKS * 12 + 2 + MAX_BATCH_TICKS * 8 + 2 + (4 + 4 * TAPE_PRICES)
  + 2 + MAX_BATCH_TICKS * 8
  + 2 + MAX_ATTESTED_SAMPLES * (4 + 1 + 4 + 2 + MAX_ATTEST_SIGS * 100 + 2 + MAX_ATTEST_SIGS * 96)
  + (4 + 1 + 4 * TAPE_PRICES + 2 + MAX_ATTEST_SIGS * (32 + 4 * TAPE_PRICES + 64) + 2 + MAX_ATTEST_SIGS * 96);

const batchTicks = (b) =>
  Array.from({ length: b.ticks.length }, (_, i) => b.firstTick + i);

const SIGNED_BATCH_SIGNATURE_BYTES = 64;

const MAX_SIGNED_INPUT_BATCH_BYTES = 1 + MAX_INPUT_BATCH_BYTES + SIGNED_BATCH_SIGNATURE_BYTES;

const isSignedBatchFrame = (bytes) => !!bytes && (bytes[0] === TYPE_SIGNED_INPUT_BATCH || bytes[0] === SIGNED_INPUT_BATCH_WIRE_BYTE);
function signedBatchFrame(bytes) {
  if (!bytes || bytes[0] !== SIGNED_INPUT_BATCH_WIRE_BYTE) return bytes;
  const out = Uint8Array.from(bytes);
  out[0] = TYPE_SIGNED_INPUT_BATCH;
  return out;
}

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

function splitSignedBatch(bytes) {
  if (!isSignedBatchFrame(bytes)) throw new Error('not a signed input batch');
  if (bytes.length < 1 + BATCH_HEADER_BYTES + SIGNED_BATCH_SIGNATURE_BYTES) throw new Error('a signed input batch too short to hold a batch and its signature');
  const body = bytes.subarray(1, bytes.length - SIGNED_BATCH_SIGNATURE_BYTES);
  const signature = bytes.subarray(bytes.length - SIGNED_BATCH_SIGNATURE_BYTES);
  const batch = decodeInputBatch(body);
  return { body, batch, id: batchId(batch), signature };
}

async function signBatch(b, sign) {
  const bytes = encodeInputBatch(b);
  return joinSignedBatch(bytes, await sign(batchId(b)));
}

const signedBatchOf = (b, sign) => joinSignedBatch(encodeInputBatch(b), sign(batchId(b)));

return { INPUT_WORDS, MAX_ATTESTED_SAMPLES, MAX_ATTEST_SIGS, MAX_BATCH_TICKS, MAX_INPUT_BATCH_BYTES, MAX_SIGNED_INPUT_BATCH_BYTES, SIGNED_BATCH_SIGNATURE_BYTES, TAPE_PRICES, batchId, batchTicks, decodeInputBatch, encodeInputBatch, isSignedBatchFrame, joinSignedBatch, signBatch, signedBatchFrame, signedBatchOf, splitSignedBatch };
})();
__m["packages/arena-protocol/src/transcript.js"] = (() => {
const { Writer, Reader } = __m["packages/arena-protocol/src/encode.js"];
const { taggedHash, toHex } = __m["packages/arena-protocol/src/hash.js"];
const { PROTOCOL_VERSION, speaksVersion, TYPE_TRANSCRIPT, TAG, TWO_ZERO_VERSION } = __m["packages/arena-protocol/src/constants.js"];
const { encodeInputBatch, decodeInputBatch, batchId, batchTicks } = __m["packages/arena-protocol/src/batch.js"];
const { entryId, lastTickOfRun } = __m["packages/arena-protocol/src/contracts.js"];
const { decodeCheckpoint, checkpointId, splitSigned, NO_PREVIOUS, SIGNED_CHECKPOINT_BYTES } = __m["packages/arena-protocol/src/checkpoint.js"];

const GENESIS = new Uint8Array(32);

const RUN_MAX_BATCH_BYTES = 8 * 1024 * 1024;

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function encodeTranscript(t) {
  const w = new Writer();
  w.u8(TYPE_TRANSCRIPT);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(t.roundId);
  w.bytes32(t.entryId);
  w.vec(t.batches, (b, ww) => {
    const bytes = encodeInputBatch(b);
    ww.u16(bytes.length);
    ww.bytes(bytes, bytes.length);
  });

  w.vec(t.marks || [], (m, ww) => ww.bytes(m, SIGNED_CHECKPOINT_BYTES));
  return w.finish();
}

function decodeTranscript(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_TRANSCRIPT) throw new Error('not a transcript');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const t = { roundId: r.bytes32(), entryId: r.bytes32() };
  t.batches = r.vec((rr) => decodeInputBatch(rr.bytes(rr.u16())));
  t.marks = r.vec((rr) => rr.bytes(SIGNED_CHECKPOINT_BYTES));
  if (r.at !== bytes.length) throw new Error('trailing bytes after the transcript');
  return t;
}

const transcriptHash = (t) => taggedHash(TAG.transcript, encodeTranscript(t));
const transcriptHashCoversIds = (protocolVersion) => Number.isInteger(Number(protocolVersion)) && Number(protocolVersion) >= TWO_ZERO_VERSION;
const unsignedMark = (m) => { const out = new Uint8Array(SIGNED_CHECKPOINT_BYTES); out.set(splitSigned(m).body, 0); return out; };
const transcriptHashFor = (t, protocolVersion) => (transcriptHashCoversIds(protocolVersion)
  ? transcriptHash({ ...t, marks: (t.marks || []).map(unsignedMark) }) : transcriptHash(t));

function checkTranscript(t) {
  let previous = GENESIS;
  let expect = null;
  let ticks = 0;

  const heads = new Map([[toHex(GENESIS), 0]]);

  for (let i = 0; i < t.batches.length; i++) {
    const b = t.batches[i];
    if (!same(b.roundId, t.roundId))
      return { ok: false, in: 'batch', at: i, why: 'batch is for another round' };
    if (!same(b.entryId, t.entryId))
      return { ok: false, in: 'batch', at: i, why: 'batch is for another entry' };
    if (!same(b.previousHash, previous))
      return { ok: false, in: 'batch', at: i, why: 'the chain is broken here' };
    const at = batchTicks(b);
    if (expect !== null && at[0] !== expect)
      return { ok: false, in: 'batch', at: i, why: `expected tick ${expect}, got ${at[0]}` };
    expect = at.length ? at[at.length - 1] + 1 : expect;
    ticks += at.length;
    previous = batchId(b);
    heads.set(toHex(previous), i + 1);
  }

  const marks = t.marks || [];
  let parent = NO_PREVIOUS;
  let lastTick = null;
  let lastHead = 0;
  let body = null;

  for (let i = 0; i < marks.length; i++) {
    if (marks[i].length !== SIGNED_CHECKPOINT_BYTES)
      return {
        ok: false,
        in: 'mark',
        at: i,
        why: `${marks[i].length} bytes is not a ${SIGNED_CHECKPOINT_BYTES}-byte signed mark`,
      };
    try { body = decodeCheckpoint(splitSigned(marks[i]).body); }
    catch (e) { return { ok: false, in: 'mark', at: i, why: e.message }; }

    if (!same(body.roundId, t.roundId))
      return { ok: false, in: 'mark', at: i, why: 'mark is for another round' };
    if (!same(body.entryId, t.entryId))
      return { ok: false, in: 'mark', at: i, why: 'mark is for another entry' };
    if (!same(body.previousHash, parent))
      return { ok: false, in: 'mark', at: i, why: 'the mark chain is broken here' };
    if (lastTick !== null && body.tick <= lastTick)
      return {
        ok: false,
        in: 'mark',
        at: i,
        why: `tick ${body.tick} does not come after ${lastTick}`,
      };

    const head = heads.get(toHex(body.inputChainHash));
    if (head === undefined)
      return {
        ok: false,
        in: 'mark',
        at: i,
        why: 'the mark commits to inputs this transcript does not carry',
      };
    if (head < lastHead)
      return { ok: false, in: 'mark', at: i, why: 'the mark commits to earlier inputs than the one before it' };

    parent = checkpointId(body);
    lastTick = body.tick;
    lastHead = head;
  }

  if (marks.length && lastHead !== t.batches.length)
    return {
      ok: false,
      in: 'mark',
      at: marks.length - 1,
      why: `the last mark commits through batch ${lastHead} and the transcript carries ${t.batches.length}`,
    };

  return { ok: true, ticks, marks: marks.length, throughTick: lastTick };
}

function flatten(t) {
  const ticks = [];
  const liquidations = [];
  const loads = [];
  const samples = [];
  const tapes = [];
  for (const b of t.batches) {
    for (const row of b.ticks) ticks.push(row);
    for (const l of b.liquidations) liquidations.push(l);
    for (const l of (b.loads || [])) loads.push(l);
    for (const l of (b.samples || [])) samples.push(l);
    for (const l of (b.tapes || [])) tapes.push(l);
  }
  const firstTick = t.batches.length ? t.batches[0].firstTick : 0;
  liquidations.sort((a, c) => a[0] - c[0] || a[1] - c[1]);
  loads.sort((a, c) => a[0] - c[0] || a[1] - c[1] || a[2] - c[2]);
  samples.sort((a, c) => a[0] - c[0] || a[1] - c[1]);
  return {
    firstTick,
    ticks,
    liquidations: liquidations.map(([at, size]) => [at - firstTick, size]),
    loads: loads.map(([at, ...rest]) => [at - firstTick, ...rest]),   // [fee, btc] or [fee, btc, room]
    samples: samples.map(([at, price]) => [at - firstTick, price]),
    tapes: tapes.sort((a, c) => a[0] - c[0]).map(([at, ...prices]) => [at - firstTick, ...prices]),
  };
}

function transcriptBelongsToEntry(transcript, entry, blockTicks, ownClock = false) {
  if (!transcript || !Array.isArray(transcript.batches))
    return { ok: false, why: 'that is not a transcript' };
  if (!entry || !Number.isInteger(entry.joinTick))
    return { ok: false, why: 'that entry names no join tick' };

  const same = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array
    && a.length === b.length && a.every((v, i) => v === b[i]);

  if (!same(entryId(entry), transcript.entryId))
    return { ok: false, why: 'that is a different entry than the transcript names' };
  if (!same(entry.roundId, transcript.roundId))
    return { ok: false, why: 'that entry is for another round' };

  if (!transcript.batches.length)
    return {
      ok: false,
      why: 'that transcript carries no inputs, so there is nothing that began anywhere',
    };

  const first = batchTicks(transcript.batches[0]);
  if (!first.length)
    return { ok: false, why: 'that transcript begins with a batch carrying no ticks' };

  if (first[0] !== entry.joinTick)
    return {
      ok: false,
      why: `that transcript begins at tick ${first[0]} and that entry joined at `
        + `${entry.joinTick}`,
    };

  const last = batchTicks(transcript.batches[transcript.batches.length - 1]);
  const reaches = last.length ? last[last.length - 1] : first[0];
  if (!Number.isInteger(blockTicks) || blockTicks < 1)
    return { ok: false, why: 'that round names no run length to check the transcript against' };
  const ends = lastTickOfRun(entry.joinTick, blockTicks, ownClock);   // a day round's run: its own clock (kanban #3990)
  if (reaches > ends)
    return {
      ok: false,
      why: `that run ends at tick ${ends} - the round's last of ${blockTicks}, joined at `
        + `${entry.joinTick} - and that transcript reaches ${reaches}`,
    };

  return { ok: true, joinTick: entry.joinTick, endsAt: ends, reaches };
}

return { GENESIS, RUN_MAX_BATCH_BYTES, checkTranscript, decodeTranscript, encodeTranscript, flatten, transcriptBelongsToEntry, transcriptHash, transcriptHashCoversIds, transcriptHashFor };
})();
__m["packages/arena-protocol/src/inputs-read.js"] = (() => {
const { sha256, toHex } = __m["packages/arena-protocol/src/hash.js"];

const INPUTS_READ_HEADER = 'x-arena-inputs-read';
const INPUTS_READ_SKEW_MS = 5 * 60 * 1000;

const inputsHexOf = (b) => (b instanceof Uint8Array ? toHex(b) : String(b || '').toLowerCase());
const inputsReadDigest = (roundId, entryId, atMs) => sha256(new TextEncoder().encode(`ARENA/v1/InputsRead:${inputsHexOf(roundId)}:${inputsHexOf(entryId)}:${Math.floor(Number(atMs))}`));

async function inputsReadHeader({ roundId, entryId, signer, sign, atMs = Date.now() }) {
  const at = Math.floor(Number(atMs));
  const sig = await sign(inputsReadDigest(roundId, entryId, at));
  return `${inputsHexOf(signer)}:${at}:${toHex(sig)}`;
}

function parseInputsRead(value) {
  const m = /^([0-9a-f]{64}):(\d{1,16}):([0-9a-f]{128})$/.exec(String(value || '').trim().toLowerCase());
  return m ? { signer: m[1], atMs: Number(m[2]), signature: m[3] } : null;
}

return { INPUTS_READ_HEADER, INPUTS_READ_SKEW_MS, inputsReadDigest, inputsReadHeader, parseInputsRead };
})();
__m["packages/arena-protocol/src/entry-proof.js"] = (() => {
const { taggedHash, fromHex } = __m["packages/arena-protocol/src/hash.js"];
const { toHex, isBytes32 } = __m["packages/arena-protocol/src/bytes.js"];

const ENTRY_PROOF_VERSION = 40;   // kanban #3921: 37 is the 1.9 line's (late settlement, no publisher) and 1.9 has no entry proof - 2.0-only, so 40
const ENTRY_PROOF_TAG = 'ARENA/v1/EntryProof';
const ENTRY_PROOF_HEADER = 'x-arena-entry-proof';

const requiresEntryProof = (contract) => !!contract && Number.isInteger(contract.protocolVersion) && contract.protocolVersion >= ENTRY_PROOF_VERSION;

const entryProofDigest = (entryId) => {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  return taggedHash(ENTRY_PROOF_TAG, entryId);
};

function entryProofHolds({ entryId, sessionPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || (proof.length !== 64 && proof.length !== DAY_ENTRY_PROOF_BYTES)) return false;   // kanban #4601: or the day round's 128
  if (!(sessionPubkey instanceof Uint8Array) || sessionPubkey.length !== 32) return false;
  try { return !!verify(proof.subarray(0, 64), entryProofDigest(entryId), sessionPubkey); } catch { return false; }
}

function entryProofFromHeader(value) {
  const s = String(Array.isArray(value) ? value[0] : (value || '')).trim().toLowerCase();
  if (!/^(?:[0-9a-f]{128}|[0-9a-f]{256})$/.test(s)) return null;
  return fromHex(s);
}

const DAY_ENTRY_PLAYER_TAG = 'ARENA/v1/DayEntryPlayer';
const DAY_ENTRY_PROOF_BYTES = 128;
const dayEntryPlayerDigest = (entryId) => {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  return taggedHash(DAY_ENTRY_PLAYER_TAG, entryId);
};
function dayEntryPlayerHolds({ entryId, playerPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || proof.length !== DAY_ENTRY_PROOF_BYTES) return false;
  if (!(playerPubkey instanceof Uint8Array) || playerPubkey.length !== 32) return false;
  try { return !!verify(proof.subarray(64), dayEntryPlayerDigest(entryId), playerPubkey); } catch { return false; }
}

const REVEAL_PROOF_TAG = 'ARENA/v1/RevealProof';
const requiresRevealProof = requiresEntryProof;
const UNSIGNED_REVEAL_GAMES = Object.freeze(['8842175c7ff0a02d32f20686f50fc847f5d1dba2dd55729eca45c0d78f138ccf']);
const hexOf32 = (b) => (isBytes32(b) ? toHex(b) : '');
function revealProofNeeded(contract, proof, games = UNSIGNED_REVEAL_GAMES) {
  if (!requiresRevealProof(contract)) return false;
  if (proof != null) return true;
  const id = hexOf32(contract.gameId);
  return !(id && [...games].some((g) => String(g).toLowerCase() === id));
}
function revealProofDigest({ roundId, entryId, move, salt }) {
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32) throw new Error('a round id is 32 bytes');
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('an entry id is 32 bytes');
  if (!Number.isInteger(move) || move < 0 || move > 255) throw new Error('a move is a byte');
  if (!(salt instanceof Uint8Array) || salt.length !== 32) throw new Error('a salt is 32 bytes');
  const m = new Uint8Array(97);
  m.set(roundId, 0); m.set(entryId, 32); m[64] = move; m.set(salt, 65);
  return taggedHash(REVEAL_PROOF_TAG, m);
}
function revealProofHolds({ roundId, entryId, move, salt, sessionPubkey, proof, verify }) {
  if (!(proof instanceof Uint8Array) || proof.length !== 64) return false;
  if (!(sessionPubkey instanceof Uint8Array) || sessionPubkey.length !== 32) return false;
  try { return !!verify(proof, revealProofDigest({ roundId, entryId, move, salt }), sessionPubkey); } catch { return false; }
}

return { DAY_ENTRY_PLAYER_TAG, DAY_ENTRY_PROOF_BYTES, ENTRY_PROOF_HEADER, ENTRY_PROOF_TAG, ENTRY_PROOF_VERSION, REVEAL_PROOF_TAG, UNSIGNED_REVEAL_GAMES, dayEntryPlayerDigest, dayEntryPlayerHolds, entryProofDigest, entryProofFromHeader, entryProofHolds, requiresEntryProof, requiresRevealProof, revealProofDigest, revealProofHolds, revealProofNeeded };
})();
__m["packages/orange-pill-run/client/src/hosted-plan.js"] = (() => {
const { msForTicks } = __m["packages/arena-protocol/src/tick.js"];
const { signBatch, batchId, SIGNED_BATCH_SIGNATURE_BYTES } = __m["packages/arena-protocol/src/batch.js"];
const { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } = __m["packages/arena-protocol/src/checkpoint.js"];
const { GENESIS } = __m["packages/arena-protocol/src/transcript.js"];

const FIRST_MARK = 60;
const BATCH_TICKS = 600;
const LAG_MS = 400;
function cutsOf(steps) {
  const out = [];
  for (let from = 0; from < steps;) { const to = from === 0 ? Math.min(FIRST_MARK, steps) : Math.min(steps, from + BATCH_TICKS); out.push([from, to]); from = to; }
  return out;
}
const batchEnd = (from) => (from === 0 ? FIRST_MARK : from + BATCH_TICKS);
const marksAt = (to, steps, over) => to === FIRST_MARK || (over && to === steps);
function dueMs(startMs, joinTick, t) { return Number(BigInt(startMs) + msForTicks(BigInt(joinTick + t)).ms); }
function ticksDue(startMs, joinTick, nowMs, runTicks, lagMs = LAG_MS) {
  const since = Number(nowMs) - lagMs - dueMs(startMs, joinTick, 0);
  if (since < 0) return 0;
  let t = Math.floor(since / (34125 / 2048));
  while (t > 0 && dueMs(startMs, joinTick, t) + lagMs > Number(nowMs)) t--;
  while (t < runTicks && dueMs(startMs, joinTick, t + 1) + lagMs <= Number(nowMs)) t++;
  return Math.min(runTicks, t + 1);
}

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
const FIRST_PREVIOUS_MARK = NO_PREVIOUS;

const hexBytes = (h) => { const s = String(h); const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out; };
const hexOf = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, "0")).join("");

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
async function readAgreedLevel({ seats, ask, needed, passes = 24, pauseMs = 5000, wait = (ms) => new Promise((r) => setTimeout(r, ms)), onShort = () => {}, giveUp = async () => false, keyOf = (s) => s }) {
  const kept = new Map();
  const levelKey = (b) => (b && b.level && Array.isArray(b.level.candles) && Number.isSafeInteger(b.level.seed) ? JSON.stringify([b.level.seed, String(b.level.levelHash || ""), b.level.candles]) : null);
  const union = (from = kept) => {
    const nodes = new Set(), out = [];
    for (const s of seats) {
      const b = from.get(s) || null, n = String(keyOf(s)).toLowerCase();
      if (b) { if (nodes.has(n)) { out.push(null); continue; } nodes.add(n); }
      out.push(b);
    }
    return out;
  };
  let lv = { ok: false, why: "not read" }, bs = seats.map(() => null);
  for (let n = 0; n < passes; n++) {
    const leader = (() => { const c = new Map(); for (const b of union()) { const k = levelKey(b); if (k) c.set(k, (c.get(k) || 0) + 1); } return [...c].sort((a, b) => b[1] - a[1])[0]; })();
    const left = seats.filter((s) => !leader || levelKey(kept.get(s)) !== leader[0]);
    const enough = (partial) => {
      const by = new Map(kept); left.forEach((s, i) => { if (levelKey(partial[i])) by.set(s, partial[i]); });
      return agreedLevel(union(by), needed).ok;
    };
    const got = left.length ? await ask(left, enough) : [];
    left.forEach((s, i) => { const b = got[i]; if (b && (levelKey(b) || !kept.has(s))) kept.set(s, b); });
    bs = union();
    lv = agreedLevel(bs, needed);
    if (lv.ok) break;
    if (await giveUp(lv)) break;   // kanban #6084: no use waiting for a level once the run can no longer begin
    if (n + 1 < passes) { onShort(lv.why); await wait(pauseMs); }
  }
  return { ...lv, boards: bs };
}
function agreedBoard(boards, needed) {
  const rowKey = (r) => JSON.stringify([String(r.player || ""), String(r.entryId || ""), Number(r.score) || 0, r.outcome || null, Number(r.endTick) || 0]);
  const lists = (l) => [Array.isArray(l.players) ? l.players : [], Array.isArray(l.automated) ? l.automated : []];
  const said = (boards || []).filter((b) => b && b.boards && typeof b.boards === "object" && Array.isArray(b.boards.players || []))
    .map((b) => ({ final: b.final === true, lists: lists(b.boards).map((l) => new Map(l.filter((r) => r && typeof r === "object").map((r) => [rowKey(r), r]))) }));
  if (!said.length) return { ok: false, why: "no node of the round holds today's board yet" };
  if (said.length < needed) return { ok: false, why: `only ${said.length} of the round's nodes hold today's board, ${needed} are needed` };
  const agreed = [0, 1].map((i) => {
    const count = new Map();
    for (const b of said) for (const [k, r] of b.lists[i]) { const g = count.get(k) || { r, seats: 0 }; g.seats++; count.set(k, g); }
    return [...count].filter(([, g]) => g.seats >= needed);
  });
  const final = said.filter((b) => b.final).length >= needed;
  const seats = said.filter((b) => b.final === final && agreed.every((l, i) => b.lists[i].size === l.length && l.every(([k]) => b.lists[i].has(k)))).length;
  if (!agreed[0].length && !agreed[1].length && said.filter((b) => !b.lists[0].size && !b.lists[1].size).length < needed && said.some((b) => b.lists[0].size || b.lists[1].size))
    return { ok: false, why: "the round's nodes do not name the same runs yet" };
  const ranked = (l) => {
    const rows = l.map(([, g]) => g.r).map((r) => ({ player: String(r.player || ""), entryId: String(r.entryId || ""), score: Number(r.score) || 0, endTick: Number(r.endTick) || 0, outcome: r.outcome || null }))
      .sort((a, b) => b.score - a.score || a.endTick - b.endTick || (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0));
    const players = new Set();
    return rows.filter((r) => !players.has(r.player) && players.add(r.player)).map((r, i) => ({ rank: i + 1, ...r }));
  };
  return { ok: true, board: { final, boards: { players: ranked(agreed[0]), automated: ranked(agreed[1]) } }, seats, whole: seats >= needed };
}
const coreCandles = (cents) => cents.map(([t, ...p]) => [t, ...p.map((c) => c / 100)]);

function entryRefusal(entry, h, sessionPubHex, C) {
  if (!entry) return "no node of the round holds the entry your login page made";
  if (C.toHex(C.entryId(entry)) !== h.entry) return "the entry the nodes hold is not the one handed over";
  if (C.toHex(entry.roundId) !== h.round) return "that entry is for another round";
  if (C.toHex(entry.sessionPubkey) !== sessionPubHex) return "that entry names another session key than the one handed over";
  if (!Number.isInteger(entry.joinTick) || entry.joinTick < 0) return "that entry names no join tick";
  return null;
}

function boardRows(board, me, { top = 10, automated = false } = {}) {
  const raw = board && board.boards && (automated ? board.boards.automated : board.boards.players);
  const list = Array.isArray(raw) ? raw.filter((r) => r && typeof r === "object") : [];
  const mine = String(me || "").toLowerCase();
  const row = (r) => ({ rank: r.rank, player: String(r.player || ""), score: Number(r.score) || 0, outcome: r.outcome || null, me: String(r.player || "").toLowerCase() === mine });
  const rows = list.slice(0, top).map(row);
  const ownAt = list.findIndex((r) => String(r.player || "").toLowerCase() === mine);
  return { rows, own: ownAt >= top ? row(list[ownAt]) : null };
}
const runOf = (board, entryHex) => (board && Array.isArray(board.runs) ? board.runs : []).find((r) => r && typeof r === "object" && r.entryId === entryHex) || null;

function clock(ms) { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }

const PENDING_MAX = 256, PENDING_MSG_HEX_MAX = 2 * 256 * 1024;
function keptRun(presses, sentTo, prev, prevMark, receipts, pending = []) {
  return { v: 1, presses: presses.map(([a, b]) => [a, b]), sentTo, prev: hexOf(prev), prevMark: hexOf(prevMark), receipts: receipts | 0,
    pending: pending.map((p) => ({ from: p.from, to: p.to, mark: !!p.mark, msgs: p.msgs.map(hexOf) })) };
}
const heldAt = (presses, t) => presses.some(([a, b]) => a <= t && t < b);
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

function gather(asks, { enough = () => false, graceMs = 0, setTimer = (f, ms) => setTimeout(f, ms) } = {}) {
  return new Promise((ok) => {
    const got = asks.map(() => null); let left = asks.length, over = false, soon = false;
    const end = () => { if (!over) { over = true; ok(got.slice()); } };
    if (!left) { end(); return; }
    asks.forEach((a, i) => Promise.resolve(a).catch(() => null).then((x) => {
      if (over) return;
      got[i] = x === undefined ? null : x; left--;
      if (!left) { end(); return; }
      if (!soon && enough(got)) { soon = true; if (graceMs > 0) setTimer(end, graceMs); else end(); }
    }));
  });
}
const MARK_LAG = 600;
const markDeadMs = (startMs, joinTick, t, deadlineTicks) => dueMs(startMs, joinTick, t + MARK_LAG + deadlineTicks);

function heldUpTo(transcript, { joinTick, tape }) {
  let at = 0, prev = GENESIS;
  for (const b of (transcript && transcript.batches) || []) {
    if (hexOf(b.previousHash) !== hexOf(prev) || b.firstTick !== joinTick + at || !b.ticks.length || at + b.ticks.length > tape.length || !b.ticks.every((w, i) => (w[0] ? 1 : 0) === tape[at + i])) break;
    at += b.ticks.length; prev = batchId(b);
  }
  return at;
}
async function heldRunOf({ answers, nodes, needed, roundId, entryId, joinTick, runTicks, verify }) {
  const heard = new Set(), r = Math.max(1, Math.min(needed, nodes)), need = Math.max(r, nodes - r + 1);
  const held = [];
  for (const a of answers || []) {
    if (!a || !a.transcript) continue;
    const t = a.transcript;
    if (hexOf(t.roundId) !== hexOf(roundId) || hexOf(t.entryId) !== hexOf(entryId) || !Array.isArray(t.batches)) continue;
    heard.add(String(a.node).toLowerCase());
    const own = []; let prev = GENESIS, at = 0;
    for (const [i, b] of t.batches.entries()) {
      const id = batchId(b), sig = (a.sigs || new Uint8Array(0)).subarray(i * SIGNED_BATCH_SIGNATURE_BYTES, (i + 1) * SIGNED_BATCH_SIGNATURE_BYTES);
      if (hexOf(b.previousHash) !== hexOf(prev) || b.firstTick !== joinTick + at || !b.ticks.length || at + b.ticks.length > runTicks) break;
      if (sig.length !== SIGNED_BATCH_SIGNATURE_BYTES) break;
      let ok = false; try { ok = await verify(sig, id); } catch { ok = false; }
      if (!ok) break;
      own.push({ from: at, to: at + b.ticks.length, jumps: b.ticks.map((w) => (w[0] ? 1 : 0)), id: hexOf(id) });
      at += b.ticks.length; prev = id;
    }
    if (own.length) held.push(own);
  }
  const batches = [];
  for (let at = held; ;) {
    const next = new Map();
    for (const own of at) { const b = own[batches.length]; if (b) next.set(b.id, [...(next.get(b.id) || []), own]); }
    if (!next.size) break;
    const long = (g) => Math.max(...g.map((own) => own.length));
    at = [...next.values()].sort((x, y) => y.length - x.length || long(y) - long(x))[0];
    batches.push(at[0][batches.length]);
  }
  return { known: heard.size >= need, heard: heard.size, need, batches };
}

return { BATCH_TICKS, FIRST_MARK, FIRST_PREVIOUS_MARK, LAG_MS, MARK_LAG, agreedBoard, agreedLevel, batchEnd, batchMessages, boardRows, clock, coreCandles, cutsOf, dueMs, entryRefusal, gather, heldAt, heldRunOf, heldUpTo, keptRun, markDeadMs, marksAt, readAgreedLevel, readKept, runOf, ticksDue };
})();
__m["packages/orange-pill-run/client/src/hosted-run.js"] = (() => {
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
const { decodeEntryContract, entryId, runTicksForEntry } = __m["packages/arena-protocol/src/contracts.js"];
const { roundEndMs, startDeadlineOf } = __m["packages/arena-protocol/src/first-mark.js"];
const { decodeTranscript } = __m["packages/arena-protocol/src/transcript.js"];
const { INPUTS_READ_HEADER, inputsReadHeader } = __m["packages/arena-protocol/src/inputs-read.js"];
const { ENTRY_PROOF_HEADER } = __m["packages/arena-protocol/src/entry-proof.js"];
const { FIRST_MARK, LAG_MS, batchEnd, marksAt, dueMs, ticksDue, batchMessages, FIRST_PREVIOUS_MARK, agreedLevel, readAgreedLevel, agreedBoard, coreCandles, entryRefusal, boardRows, runOf, clock, keptRun, readKept, heldAt, heldUpTo, cutsOf, gather, heldRunOf, markDeadMs } = __m["packages/orange-pill-run/client/src/hosted-plan.js"];

const W0 = window;
W0.ARENA_OPR_HOSTED = { cutsOf, batchEnd, marksAt, dueMs, ticksDue, agreedLevel, agreedBoard, coreCandles, entryRefusal, boardRows, runOf, clock, keptRun, readKept, heldAt, gather, heldRunOf, markDeadMs, FIRST_MARK, LAG_MS };
const C = W0.ARENACLIENT, A = W0.ARENA_HOSTED;
const O = W0.ARENA_OPR_HOSTED;
const $ = (id) => document.getElementById(id);
const say = (t, bad) => { const el = $("say"); if (el) { el.textContent = t; el.className = "why" + (bad ? " bad" : ""); } };
const sheet = (id) => { for (const s of ["intro", "result", "rules"]) $(s).hidden = s !== id; };
const store = (() => { try { return W0.sessionStorage; } catch (e) { return null; } })();
const finePointer = () => { try { return matchMedia("(pointer: fine)").matches; } catch (_) { return false; } };
const step = (s, extra) => { if (A && A.step) A.step(s, extra); };
const bar = (at) => { if (W0.arenaBar) W0.arenaBar(at); };   // the page's loading bar (client.mjs, kanban #6259): a step done; no step: ready
const stop = (why) => { asking = false; step("stopped", { why }); sheet("intro"); say("Not played: " + why, true); O.stopped = why; };
let asking = false;
addEventListener("beforeunload", (ev) => { if (!asking) return undefined; ev.preventDefault(); ev.returnValue = ""; return ""; });
const mono = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
let sure = null;
const goBack = () => {
  if (asking && !(sure !== null && mono() - sure < 5000)) { sure = mono(); pill("bad", (O.result ? "Your run is not with all the round's nodes yet" : "Your run is on") + ": press Back again to leave it"); return; }
  asking = false; if (A && A.back) A.back("the player");
};
const G = W0.ARENA_OPR_GUARD || null;   // opr-guard.js: the way to the next node
if (G) G.up();   // every script of the client is here
const short = (h) => String(h || "").slice(0, 8);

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
$("back").onclick = goBack;
$("againBtn").onclick = goBack;
if (A && A.framedBy && A.framedBy(W0)) $("back").hidden = true;
$("rulesLink").onclick = (e) => { e.preventDefault(); const ol = $("rulesList"); $("rulesTitle").textContent = RULES_TITLE; if (!ol.childElementCount) for (const [k, v] of RULES) { const li = document.createElement("li"), b = document.createElement("b"); b.textContent = k + ". "; li.append(b, v); ol.append(li); } sheet("rules"); };
$("rulesBack").onclick = () => sheet(O.result ? "result" : "intro");

const pill = (kind, text) => { const p = $("pill"); p.hidden = !text; p.className = kind || ""; p.textContent = text || ""; };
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
    ws.onclose = () => { clearTimeout(t); no(new Error("the node closed the socket")); };   // kanban #6084: a seat that dies here was waited for 20 s
  });
}
const DAY_BOARD_ANSWER_MAX = 4 * 1024 * 1024, ENTRY_ANSWER_MAX = 64 * 1024, PLAY_ANSWER_MAX = 64 * 1024;
const getJson = (u, ms = 6000, max = DAY_BOARD_ANSWER_MAX) => fetch(u, { signal: AbortSignal.timeout(ms), cache: "no-store" })
  .then((r) => (r.ok ? bytesUpTo(r, max).then((b) => new Response(b).json()) : null)).catch(() => null);
const boards = (seats, rid, enough) => gather(seats.map((s) => getJson(s + "/day-board?round=" + rid)), { enough, graceMs: 400 });
async function entryAt(seats, eid, forMs) {
  for (const since = mono(); ;) {
    const got = await gather(seats.map((s) => fetch(s + "/entry?id=" + eid, { signal: AbortSignal.timeout(6000), cache: "no-store" })
      .then((r) => (r.ok ? bytesUpTo(r, ENTRY_ANSWER_MAX).then((b) => decodeEntryContract(b)) : null))
      .then((e) => (e && C.toHex(entryId(e)) === String(eid).toLowerCase() ? e : null))), { enough: (l) => l.some(Boolean) });
    const e = got.find(Boolean);
    if (e || mono() - since >= forMs) return e || null;
    await wait(1000);
  }
}
const HELD_ANSWER_MAX = 2 * 1024 * 1024;
async function heldAtSeat(s, node, rid, eid, signed) {
  const q = "?round=" + rid + "&entry=" + eid, get = (p, headers) => fetch(s + p + q, { headers, signal: AbortSignal.timeout(6000), cache: "no-store" });
  const r = await get("/transcript", signed);
  if (r.status === 403) {   // a seat that does not hold the entry knows no key to check the read with, and holds nothing of its run
    const e = await fetch(s + "/entry?id=" + eid, { signal: AbortSignal.timeout(6000), cache: "no-store" });
    return e.status === 404 ? { node, transcript: { roundId: C.fromHex(rid), entryId: C.fromHex(eid), batches: [] }, sigs: null } : null;
  }
  if (!r.ok) return null;
  const transcript = decodeTranscript(await bytesUpTo(r, HELD_ANSWER_MAX));
  if (!transcript.batches.length) return { node, transcript, sigs: null };
  const g = await get("/batch-signatures", {});
  return { node, transcript, sigs: g.ok ? await bytesUpTo(g, HELD_ANSWER_MAX) : null };
}
async function onlyTab(eid) {
  const locks = typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function" ? navigator.locks : null;
  if (!locks) return true;
  for (let n = 0; n < 6; n++) {
    const mine = await new Promise((ok) => { locks.request("arena.opr." + eid, { ifAvailable: true }, (l) => { ok(!!l); return l ? new Promise(() => {}) : undefined; }).catch(() => ok(true)); });
    if (mine) return true;
    await wait(500);
  }
  return false;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function again(e) {
  const why = (e && e.message) || String(e), h = A && A.handoff;
  if (!h || !G) return stop(why);
  const slot = "arena.opr.again." + h.round + "." + h.entry; let n = 3;
  try { n = Number(store.getItem(slot)) || 0; if (n < 3) store.setItem(slot, String(n + 1)); } catch (x) { n = 3; }
  if (n >= 3) return stop(why);
  step("again", { why, n: n + 1 }); say("A node of the round did not answer: going on with the next one …");
  return G.startOver(why).then((r) => { if (!r.ok) stop(why + " - " + r.why); });
}
if (!A || !A.ready || !C) { if (G && G.leaving()) say("The node that hosts your game went away: going on with the next one …"); else stop("this page lacks the client library"); }
else A.ready.then(() => play().catch((e) => stop((e && e.message) || String(e))), again);
async function play() {
  const h = A.handoff, seats = A.seats, rid = h.round;
  $("who").textContent = "Round " + short(rid) + " · hosted by node " + short(h.hoster) + " at " + location.host + " (rank " + h.rank + ") · run by " + h.committee.length + " nodes";
  if (!h.entry) return stop("an Orange Pill Run entry is made on your login page before it hands you over, and this hand-over carries none");
  say("Reading your entry from the round's nodes …");
  const entry = await entryAt(seats, h.entry, 25000);
  const bad = entryRefusal(entry, h, A.sessionPubHex, { toHex: C.toHex, entryId });
  if (bad) return stop(bad);
  bar(6);
  if (!(await onlyTab(h.entry))) return stop("this run is open in another tab");
  const round = A.round, startMs = Number(round.startTimeMs), join = entry.joinTick;
  const needed = receiptsNeeded(round.gameVerifySlots);
  const store0 = (() => { try { return JSON.parse(store.getItem("arena.hosted.opr." + h.entry) || "null"); } catch (e) { return null; } })();
  const sign = async (bytes) => new Uint8Array(await crypto.subtle.sign("Ed25519", A.sessionKey, bytes));
  const sessionPubkey = A.sessionPub, roundId = C.fromHex(rid), entryIdBytes = C.fromHex(h.entry), deadline = startDeadlineOf(round);
  let runTicks = 0, endMs = NaN;
  try { runTicks = Math.min(CORE.RUN_TICKS, runTicksForEntry(join, round.blockTicks, true)); endMs = Number(roundEndMs(round)); } catch (e) { return stop("the round names no run length: " + e.message); }
  const doors = seats.map((s) => { const c = (h.committee || []).find((x) => A.httpOf && A.httpOf(x.endpoint) === s); return { s, node: c ? c.node : s }; });
  const nodes = new Set(doors.map((d) => d.node)).size, keyAt = new Map(doors.map((d) => [d.s, d.node]));
  let pubKey = null, answered = [];   // each seat's copy of the run as last asked, in the order of `doors`
  const verify = async (sig, id) => (pubKey ? crypto.subtle.verify("Ed25519", pubKey, sig, id) : C.toHex(await sign(id)) === C.toHex(sig));
  const askHeld = async () => {
    if (!pubKey && crypto.subtle.importKey) pubKey = await crypto.subtle.importKey("raw", sessionPubkey, { name: "Ed25519" }, false, ["verify"]).catch(() => null);
    const signed = { [INPUTS_READ_HEADER]: await inputsReadHeader({ roundId: rid, entryId: h.entry, signer: sessionPubkey, sign }) };
    const answers = await gather(doors.map((d) => heldAtSeat(d.s, d.node, rid, h.entry, signed)), { graceMs: 2000, enough: (l) => new Set(l.filter(Boolean).map((x) => x.node)).size >= Math.max(needed, nodes - needed + 1) });
    answered = answers;
    return heldRunOf({ answers, nodes, needed, roundId, entryId: entryIdBytes, joinTick: join, runTicks, verify });
  };
  const tooLate = () => Date.now() > markDeadMs(startMs, join, FIRST_MARK, deadline);
  const saidLate = async (late) => { if (A.seatTimeBy) await A.seatTimeBy(late); return late(); };
  const NEXT = "Go back to the lobby for your next attempt";
  const spreadEntry = async () => {
    for (let n = 0; n < 40; n++) {   // (ended by the run's first tick)
      const has = await Promise.all(seats.map((s) => fetch(s + "/entry?id=" + h.entry, { signal: AbortSignal.timeout(5000), cache: "no-store" }).then((r) => (r.body && r.body.cancel && r.body.cancel().catch(() => {}), r.ok ? 1 : r.status === 404 ? 0 : null)).catch(() => null)));
      const held = has.filter((x) => x === 1).length;
      O.entryHeld = held;
      if (held >= needed && !has.includes(0)) return;
      if (Date.now() >= dueMs(startMs, join, 0)) { if (held < needed) { step("entry short", { held }); pill("bad", "Only " + held + " of the " + needed + " nodes your run needs hold your entry: this run may not count"); } return; }
      const r = await fetch("/entry?id=" + h.entry, { signal: AbortSignal.timeout(5000), cache: "no-store" }).catch(() => null), proof = r && r.ok && r.headers && r.headers.get(ENTRY_PROOF_HEADER);
      if (proof) {
        const body = await bytesUpTo(r, ENTRY_ANSWER_MAX).catch(() => null);
        if (body) await Promise.all(seats.filter((_, i) => has[i] === 0).map((s) => fetch(s + "/entry", { method: "POST", body, headers: { [ENTRY_PROOF_HEADER]: proof }, signal: AbortSignal.timeout(5000) }).catch(() => null)));
      }
      await wait(3000);
    }
  };
  spreadEntry().catch(() => {});
  say("Reading today's level from the round's nodes …");
  const lv = await readAgreedLevel({ seats, ask: (some, enough) => boards(some, rid, enough), keyOf: (s) => keyAt.get(s), needed, passes: 60, pauseMs: 2000, wait, onShort: (why) => say(why + " - asking again …"),
    giveUp: async () => { if (store0 || !tooLate()) return false; const r = await askHeld().catch(() => null); return !!r && r.known && !r.batches.length; } });
  const bs = lv.boards;
  if (!lv.ok) return stop(lv.why + (tooLate() ? ": this attempt could not begin in time. " + NEXT : ""));
  bar(7);
  const named = new Map(); for (const b of bs) { const n = b && b.day ? Number(b.day.attempts) : NaN; if (Number.isInteger(n) && n > 0) named.set(n, (named.get(n) || 0) + 1); }
  const attempts = ([...named].find(([, c]) => c >= needed) || [0])[0];
  const candles = coreCandles(lv.level.candles);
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
    for (const [k, v] of [["Attempt", attempts ? (Number(entry.attempt) + 1) + " of " + attempts : String(Number(entry.attempt) + 1)], ["Run", Math.round(runTicks / 60) + " s at most"], ["Board until", Number.isFinite(endMs) ? new Date(endMs).toISOString().slice(11, 16) + " UTC" : "-"]]) {
      const d = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd"); dt.textContent = k; dd.textContent = v; d.append(dt, dd); dl.append(d);
    }
  }
  fit(); drawWorld(W, []);

  const keptKey = "arena.hosted.opr." + h.entry;
  try { for (let i = store.length - 1; i >= 0; i--) { const key = store.key(i); if (key && key !== keptKey && key.startsWith("arena.hosted.opr.")) store.removeItem(key); } } catch (e) { /* no storage */ }
  const tape = [];
  let steps = 0, from = 0, prev = C.GENESIS, prevMark = FIRST_PREVIOUS_MARK, receipts = 0, sentTo = 0, signedTo = 0, over = false;
  let marked = 0;   // the tick of the mark `receipts` counts
  let lastAtAll = false;   // every seat took the run's last cut
  const pending = [];
  let k = readKept(store0);
  let ended = false;
  if (k) { const p = CORE.start(0, { version: GAME_VERSION }, { runTicks, level: { candles, seed: own.seed } }); for (let t = 0; t < k.sentTo; t++) CORE.step(p, [heldAt(k.presses, t) ? 1 : 0, 0, 0, 0, 0]); ended = p.W.done || p.ticks >= p.length || p.W.f >= MAX_STEPS; }
  let rebuilt = [];
  if (Date.now() >= dueMs(startMs, join, 0)) {
    say("Asking the round's nodes how far your run is …");
    let held;
    for (;;) {
      held = await askHeld();
      if (held.known || ended) break;
      if (await saidLate(() => Date.now() >= markDeadMs(startMs, join, runTicks, deadline))) return stop("too few of the round's nodes answered to say " + (k ? "how far your run is" : "whether your run had begun") + " (" + held.heard + " of " + held.need + ")");
      say("Asking the round's nodes how far your run is: " + held.heard + " of " + held.need + " answered … it goes on as soon as they do");
      await wait(1000);
    }
    if (!held.known) held = { ...held, batches: [] };   // the run is over and too few answered: what was kept stands
    const heldTo = held.batches.length ? held.batches[held.batches.length - 1].to : 0;
    const kept = k, same = !!kept && held.batches.every((b) => b.jumps.every((j, i) => j === (heldAt(kept.presses, b.from + i) ? 1 : 0)));
    if (k && same && heldTo <= k.sentTo) held = { ...held, batches: [] }; else if (k) { step("kept run is old", { kept: k.sentTo, held: heldTo }); k = null; }
    for (const b of held.batches) {
      for (const j of b.jumps) { tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); }
      steps = b.to; over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
      const mark = marksAt(b.to, steps, over);
      const r = await batchMessages({ roundId, entryId: entryIdBytes, joinTick: join, from: b.from, to: b.to, ticks: b.jumps, prev, prevMark, stateHash: mark ? CORE.stateHash(st) : null, sessionPubkey, sign });
      if (C.toHex(r.prev) !== b.id) return stop("the run the round's nodes hold is not one this game made");
      prev = r.prev; prevMark = r.prevMark; from = signedTo = b.to;
      rebuilt.push({ from: b.from, to: b.to, mark, msgs: r.msgs });
    }
    if (held.batches.length) step("resumed", { sentTo: steps, over, seats: held.heard });
    else if (!k && await saidLate(tooLate)) return stop("the game came up too late: this attempt's run began " + clock(Date.now() - dueMs(startMs, join, 0))
      + " ago and no node takes its first mark any more. " + NEXT);
  }
  if (k) {
    for (let t = 0; t < k.sentTo; t++) { const j = heldAt(k.presses, t) ? 1 : 0; tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); }
    steps = from = sentTo = signedTo = k.sentTo; prev = k.prev; prevMark = k.prevMark; receipts = k.receipts;
    over = st.W.done || st.ticks >= st.length || st.W.f >= MAX_STEPS;
    marked = over ? steps : 0;
    lastAtAll = over && !k.pending.some((p) => p.to === steps);   // kept until every seat had it
    step("resumed", { sentTo, over });
  }
  const presses = (n) => { const out = []; let down = -1; for (let t = 0; t < n; t++) { if (tape[t] && down < 0) down = t; else if (!tape[t] && down >= 0) { out.push([down, t]); down = -1; } } if (down >= 0) out.push([down, n]); return out; };
  const keep = () => { try { store.setItem(keptKey, JSON.stringify(keptRun(presses(signedTo), signedTo, prev, prevMark, receipts, Date.now() >= endMs ? [] : pending))); } catch (e) { /* no storage: a reload starts over */ } };

  const sent = O.sent = [];
  const queues = new Map(seats.map((s) => [s, Promise.resolve()]));
  let built = Promise.resolve(), chain = Promise.resolve();
  const originOf = (e) => (A.httpOf ? A.httpOf(e) : ((m) => (m ? m[1].toLowerCase().replace(/^ws/, "http") + "://" + m[2].toLowerCase() + m[3].replace(/\/+$/, "") : null))(/^(wss?|https?):\/\/([^/?#]+)([^?#]*)/i.exec(String(e))));
  const seatKeys = new Map();
  for (const c of h.committee || []) { const o = originOf(c && c.endpoint); if (!o) continue; if (!seatKeys.has(o)) seatKeys.set(o, new Set()); seatKeys.get(o).add(String(c.node).toLowerCase()); }
  const curve = A.verify || (W0.ARENA_CURVE && W0.ARENA_CURVE.verify ? (sig, msg, key) => { try { return !!W0.ARENA_CURVE.verify(sig, msg, key); } catch (e) { return false; } } : null);
  const markIdOf = (msgs) => { try { return msgs.length === 2 ? C.toHex(checkpointId(decodeCheckpoint(splitSigned(msgs[1]).body))) : null; } catch (e) { return null; } };
  const receiptBy = (s, bytes, markId) => {
    try {
      const { body, signature } = splitSignedReceipt(bytes), r = decodeCheckpointReceipt(body), key = C.toHex(r.nodePubkey);
      if (!curve || !markId || C.toHex(r.checkpointId) !== markId || !(seatKeys.get(s) || new Set()).has(key)) return null;
      return curve(signature, receiptId(r), r.nodePubkey) ? key : null;
    } catch (e) { return null; }
  };
  const tryOn = () => !over || Date.now() < markDeadMs(startMs, join, steps, deadline);
  const givenUp = new Set();   // seats that did not answer until then: nothing more is sent to them
  const toSeat = async (s, msgs, row, mark, holds) => {
    let whole = true;
    for (const [i, m] of msgs.entries()) {
      if (i === 0 && holds) { row.batches++; continue; }   // the seat said it holds this part: only its mark goes, if it has one
      let got = givenUp.has(s) ? "error no answer" : null;
      for (let tries = 1; got === null; tries++) {
        try {
          const a = await sayAt(s, m);
          if (typeof a === "string" && /no such entry/i.test(a) && tryOn()) throw new Error("the entry has not reached the node yet");
          got = a;
        } catch (e) {
          if (tries >= 3 && !tryOn()) { givenUp.add(s); got = "error " + e.message; } else await wait(Math.min(5000, 1500 * tries));
        }
      }
      const by = i === 1 && got instanceof Uint8Array && got.length === SIGNED_RECEIPT_BYTES ? receiptBy(s, got, mark.id) : null;
      if (by) { if (!mark.held.has(by)) { mark.held.add(by); row.receipts++; } }
      else if (i === 0 && typeof got === "string" && /^\d+$/.test(got)) row.batches++;
      else { whole = false; if (row.refusals.length < 3) row.refusals.push(s.replace(/^https?:\/\//, "") + ": " + (got instanceof Uint8Array ? got.length + " bytes" + (got.length === SIGNED_RECEIPT_BYTES ? ", not its receipt of this mark" : "") : String(got).slice(0, 120))); }
    }
    return whole;
  };
  const deliver = (msgs, cut, has) => new Promise((done) => {
    const row = { from: cut[0], to: cut[1], batches: 0, receipts: 0, refusals: [] };
    const mark = { id: markIdOf(msgs), held: new Set() };   // kanban #4569: the mark's id, and the nodes whose receipt of it counted
    let whole = 0, settled = 0, everyDone;
    let shown = false;
    row.every = new Promise((ok) => { everyDone = ok; });
    const slow = setTimeout(() => { shown = true; pill("bad", "Only " + whole + " of the " + needed + " nodes your run needs answer: trying on, keep this tab open"); }, 10000);
    const one = (ok) => { whole += ok ? 1 : 0; settled++; if (whole >= needed || settled === seats.length) { clearTimeout(slow); if (shown && whole >= needed) pill("ok", whole + " nodes hold your run so far"); done(row); } if (settled === seats.length) everyDone(whole === seats.length); };
    for (const s of seats) {
      const q = queues.get(s).then(() => toSeat(s, msgs, row, mark, !!has && has.get(s) >= cut[1])).then(one, () => one(false));
      queues.set(s, q);
    }
  });
  const report = (r, a, b, mark) => {
    chain = chain.then(async () => {
      const { p, row: rowOf } = await r;
      const row = await rowOf;
      sent.push(row);
      if (mark && b >= marked) { marked = b; receipts = row.receipts; }
      sentTo = b; keep();
      row.every.then((all) => {
        if (mark && b === marked) receipts = row.receipts;
        if (all) { const at = pending.indexOf(p); if (at >= 0) pending.splice(at, 1); }
        if (all && over && b === steps) { lastAtAll = true; asking = false; }
        keep();
      });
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
      const p = { from: a, to: b, mark: !!stateHash, msgs: r.msgs };
      pending.push(p); signedTo = b; keep();
      return { p, row: deliver(r.msgs, [a, b]) };
    });
    built = r.catch(() => {});   // a cut that failed to build does not stop the cuts after it from being built (as the one chain did)
    report(r, a, b, !!stateHash);
  };
  const has = new Map(doors.map((d, i) => [d.s, heldUpTo(answered[i] && answered[i].transcript, { joinTick: join, tape })]));
  for (const p of k ? k.pending : rebuilt) { pending.push(p); report(Promise.resolve({ p, row: deliver(p.msgs, [p.from, p.to], has) }), p.from, p.to, p.mark); }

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
      asking = true;
      if (steps < due - 5) step("late", { behindTicks: due - steps });
      if (steps < due - 120) pill("bad", "The game came up " + Math.round((due - steps) / 60) + " s late: your runner ran on alone until now");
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

  let finished = false;
  async function finish() {
    if (finished) return; finished = true;
    playing = false; document.body.classList.remove("playing"); if (audio) audio.stopMusic(); $("hint").hidden = true;
    if (!lastAtAll) { const left = markDeadMs(startMs, join, steps, deadline) - Date.now(); asking = left > 0; if (asking) setTimeout(() => { if (!lastAtAll) asking = false; }, left); }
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
    const end = sent.find((r) => r.to === steps);   // after a reload an earlier cut a seat lacked may be offered when the run's last one is long kept
    O.result.receipts = end ? end.receipts : marked === steps ? receipts : 0;
    rEntry.className = "entry " + (O.result.receipts >= needed ? "ok" : "bad");
    rEntry.textContent = O.result.receipts >= needed ? "Your run is held by " + O.result.receipts + " of the round's " + seats.length + " nodes."
      : "Only " + O.result.receipts + " of the round's nodes took your run's last mark (" + needed + " needed).";
    const paintBoard = (b) => {
      const tb = $("bTable"); tb.textContent = "";
      const { rows, own } = boardRows(b, h.entry ? C.toHex(entry.playerPubkey) : "", { top: 10 });
      const add = (x, gap) => { const tr = tb.insertRow(); tr.className = [x.me ? "me" : "", gap ? "gap" : ""].join(" ").trim(); for (const v of [x.rank, short(x.player), x.score.toLocaleString("en-US"), String(x.outcome || "").toLowerCase()]) { const td = tr.insertCell(); td.textContent = String(v); } };
      for (const x of rows) add(x);
      if (own) add(own, true);
      if (!rows.length) { const tr = tb.insertRow(); const td = tr.insertCell(); td.textContent = "No ranked run yet"; }
      $("bLine").textContent = (b.final === true ? "Today's board, final" : "Today's board, provisional until " + new Date(endMs).toISOString().slice(11, 16) + " UTC") + " · " + (b.boards && b.boards.players ? b.boards.players.length : 0) + " players";
    };
    const showBoard = (got) => {
      const ab = agreedBoard(got, needed);
      if (!ab.ok) { if (!O.board) $("bLine").textContent = "Today's board: " + ab.why; return; }
      const b = ab.board; paintBoard(b);
      O.board = { final: b.final === true, players: (b.boards.players || []).length, rank: ((b.boards.players || []).find((r) => r.entryId === h.entry) || {}).rank || null };
    };
    let mine = null, agreeing = 0;
    const agreed = (got) => { const by = new Map(); for (const b of got) { const r = runOf(b, h.entry); if (r && r.outcome) { const key = r.outcome + "/" + r.score; by.set(key, (by.get(key) || 0) + 1); } } return Math.max(0, ...by.values()) >= needed; };
    for (let n = 0; n < 40 && !(mine && agreeing >= needed); n++) {
      const got = await boards(seats, rid, (l) => agreed(l) && agreedBoard(l, needed).whole);   // a dead seat is not waited for (kanban #6084)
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
    const left = endMs - Date.now();
    if (!(left < 20 * 60000)) { rSay.textContent += " The round's nodes sign the day's results at " + new Date(endMs).toISOString().slice(11, 16) + " UTC; your login page shows them then."; step("shown", { signedLater: true }); return; }
    rSay.textContent += " The day ends in " + clock(left) + ": its signed result follows then.";
    await wait(Math.max(0, left));
    for (const since = mono(); mono() - since < 15 * 60000;) {
      const sr = await C.handoffSignedResult({ roundId: rid, entryId: h.entry, committee: h.committee, verify: A.verify });
      if (sr.ok) { O.result.signed = { outcome: sr.outcome, score: Number(sr.score), signers: sr.signers.length, final: !!sr.final }; rSay.textContent = "Result signed by " + sr.signers.length + " nodes: " + String(sr.outcome).toLowerCase() + ", " + Number(sr.score).toLocaleString("en-US") + (sr.final ? "." : " (" + sr.needed + " needed) …"); }
      if (sr.ok && sr.final) break;
      await wait(5000);
    }
    showBoard(await boards(seats, rid));
    step("signed", O.result.signed || null);
  }
  bar();
  if (over) { finish(); return; }
  sheet("intro"); countdown();
  requestAnimationFrame(loop);
}

paintSound();
addEventListener("resize", () => { try { fit(); } catch (_) { /* not laid out yet */ } });

return {  };
})();
})();
