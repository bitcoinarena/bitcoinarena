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
import { sqrtD } from "./trig.js";

// a run above this is held for review by the old service (never banned automatically)
export const HOLD_ABOVE = 70;
// INHUMANLY PRECISE (kanban #3332): presses that go down and up on a fixed step grid (every k-th step, k 3-8) - a search or a script that acts
// every k steps. The real players' runs on test-1..5: at most 45 % of their press steps on one grid (k 3-8); the beam search's raw output: 100 %
export const GRID_SHARE = 0.8;
const REACT_BEFORE = 30, REACT_AFTER = 40;   // a press belongs to a hazard when it goes down from 30 steps before to 40 after it showed

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => { if (xs.length < 2) return 0; const m = mean(xs); return sqrtD(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / xs.length); };
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const r3 = (x) => Math.round(x * 1000) / 1000;

/*
 * The run's own features. Hazard onsets: the steps where the world first puts a gap, a wall, spikes, a foe or a bill in the runner's way
 * (the scripted player's own look-ahead, sim.botInput, asked fresh each step), replayed with the run's presses.
 */
export function runFeatures(sim, L, log) {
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
export function gridOf(ps) {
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
export function logSignals(ps) {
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
export function scoreRun({ feat = {}, flags = {}, client = {}, cross = {} } = {}) {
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
export const topReasons = (s, n = 3) => (s && s.reasons ? s.reasons.slice(0, n).map((r) => r.why) : []);
