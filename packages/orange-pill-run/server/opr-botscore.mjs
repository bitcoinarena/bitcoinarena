// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOW LIKELY A RUN IS A BOT (kanban #3274, owner 2026-11-22: "how likely it is that a bot plays - we want to see that"). Server only: these
// rules are never sent to a page or a public route. A likelihood 0-100 per run and per player with its top reasons, for the admin's runs view
// and the payout lists; a row above HOLD_ABOVE is held for review (never banned automatically). Pure: the service hands in the sim, the level,
// the log, the page's telemetry and what it knows across runs.
//
//   runFeatures(sim, L, log)        once per run, at submit (stored): press timing, and the reactions to hazards measured on the replayed world
//   nearLogs(a, b)                  two press lists within a step or two of each other (a replayed or shared run)
//   scoreRun({ feat, flags, client, cross })  -> { score, reasons: [{ points, why }] }, reasons strongest first
//   strongRuns(board, { flagged, cleared })   -> Map player -> { attempt, total, ref, ratio, cleared, why }: SUSPICIOUSLY STRONG runs (kanban #3332)
import { createHash } from 'node:crypto';

export const HOLD_ABOVE = 70;
// SUSPICIOUSLY STRONG (kanban #3332, audit 2 #3330; owner 2026-11-22 "Ja"): the day's level is public data, so a search with the game's own sim
// finds runs no human plays (test-5: 954 points; the best human 413), and every page-reported trait can be faked. Two measures, either holds:
//  - THE LEVEL'S CEILING: at or above CEILING_SHARE of what the service's own search reaches on the round's level (src/level-ceiling.mjs). The
//    stage's real players (2026-11-22, best runs): at most 77 % (test-4: 797 of 1034; test-5: 413 of 939 = 44 %); the audit's search: 102 %.
//  - THE FIELD: above STRONG_RATIO times the best unflagged finished run of another player that ranks below it, and STRONG_MARGIN points more.
//    The widest real gap from one player's best to the next one down: 1.71x (test-4: 602 over 351; test-5: 337 over 198 1.70x); the search 2.31x.
//    Earlier rounds are not the field: levels differ from day to day. Keys are free, so a ladder of searched runs could lift the field; the
//    ceiling does not move.
export const STRONG_RATIO = 2, STRONG_MARGIN = 150, CEILING_SHARE = 0.85;
// INHUMANLY PRECISE (kanban #3332): presses that go down and up on a fixed step grid (every k-th step, k 3-8) - a search or a script that acts
// every k steps. The real players' runs on test-1..5: at most 45 % of their press steps on one grid (k 3-8); the beam search's raw output: 100 %
export const GRID_SHARE = 0.8;
const REACT_BEFORE = 30, REACT_AFTER = 40;   // a press belongs to a hazard when it goes down from 30 steps before to 40 after it showed

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length); };
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const r3 = (x) => Math.round(x * 1000) / 1000;

/**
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

/** The step grid the presses sit on most (kanban #3332): of every down and up step, the largest share in one residue class mod k (k 3-8), by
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

/**
 * SUSPICIOUSLY STRONG runs of a ranked board (best first; rows { player, attempt, total, finished }). ceiling: the level's (null: the field only).
 * The field of a run: the best finished run below it that is not flagged (flagged(player): held as a likely bot; a strong run is flagged too
 * unless cleared(player) - the owner approved it, and then counts as the field above it). A cleared one is still named (cleared: true).
 */
export function strongRuns(board, { flagged = () => false, cleared = () => false, ceiling = null, ratio = STRONG_RATIO, margin = STRONG_MARGIN, share = CEILING_SHARE } = {}) {
  const out = new Map();
  let ref = null;
  for (let i = (board || []).length - 1; i >= 0; i--) {
    const b = board[i], total = Number(b.total) || 0;
    const nearTop = Number(ceiling) > 0 && total >= share * ceiling;
    const far = ref !== null && ref > 0 && total > ratio * ref && total - ref >= margin;
    const ok = cleared(b.player);
    if (nearTop || far) {
      const parts = [nearTop ? `${Math.round((total / ceiling) * 100)} % of what a search of this level reaches (${ceiling})` : null,
        far ? `${(Math.floor((total / ref) * 10) / 10).toFixed(1)}x the best unflagged run below it (${ref})` : null].filter(Boolean);
      out.set(b.player, { attempt: b.attempt, total, ref, ceiling: Number(ceiling) > 0 ? ceiling : null, cleared: ok, why: `suspiciously strong: ${total} points - ${parts.join(', ')}` });
    }
    if ((!(nearTop || far) || ok) && (ok || !flagged(b.player)) && b.finished !== false && (ref === null || total > ref)) ref = total;
  }
  return out;
}

/** Two press lists that are the same run within a step or two: about as many presses, nearly every one aligned within 2 steps. */
export function nearLogs(a, b) {
  const x = (a && a.presses) || [], y = (b && b.presses) || [];
  if (x.length < 10 || y.length < 10) return false;
  const minLen = Math.min(x.length, y.length);
  if (Math.abs(x.length - y.length) > Math.max(1, Math.floor(minLen * 0.05))) return false;
  // ALIGNED, NOT BY INDEX (kanban #3955, audit opr a9-2-2): comparing x[i] against y[i] let one extra press near the start shift every later
  // press by one index and evade nearLogs completely. Compute the maximum order-preserving 1-to-1 matching of presses within 2 steps in start
  // and hold (exact via sparse LIS on candidate y-indices; valid presses satisfy d[k+1] >= d[k] + 2, so each x[i] matches at most 3 y[j]s).
  const need = Math.ceil(minLen * 0.9 - 1e-9);
  const tails = [];
  let lo = 0;
  for (let i = 0; i < x.length; i++) {
    const xd = x[i][0], xh = x[i][1] - xd;
    while (lo < y.length && y[lo][0] < xd - 2) lo++;
    const js = [];
    for (let j = lo; j < y.length && y[j][0] <= xd + 2; j++) {
      if (Math.abs(xh - (y[j][1] - y[j][0])) <= 2) js.push(j);
    }
    for (let k = js.length - 1; k >= 0; k--) {
      const j = js[k];
      if (!tails.length || j > tails[tails.length - 1]) { tails.push(j); continue; }
      let l = 0, r = tails.length;
      while (l < r) { const m = (l + r) >> 1; if (tails[m] < j) l = m + 1; else r = m; }
      tails[l] = j;
    }
    // early exit (kanban #3282): even if every remaining press in x matched, we could not reach need
    if (tails.length + (x.length - 1 - i) < need) return false;
  }
  return tails.length >= need;
}

/** The page's device as one short hash (no personal data: browser line, viewport, device class) - players per device. */
export function deviceOf(client) {
  if (!client || typeof client !== 'object') return null;
  const t = client.t && typeof client.t === 'object' ? client.t : {};
  const key = [String(client.ua || '').slice(0, 160), client.w | 0, client.h | 0, String(t.dc || ''), t.dpr || ''].join('|');
  return key.length > 6 ? createHash('sha256').update(key).digest('hex').slice(0, 16) : null;
}

/**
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

/** The top three reasons as text. */
export const topReasons = (s, n = 3) => (s && s.reasons ? s.reasons.slice(0, n).map((r) => r.why) : []);
