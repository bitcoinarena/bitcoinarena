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
// kanban #3987: the rules read from the run itself live in the game's core tree (src/sim/botscore.js), the one copy the nodes replay
import { HOLD_ABOVE, GRID_SHARE, runFeatures, gridOf, scoreRun, topReasons, logSignals } from '../src/sim/botscore.js';
export { HOLD_ABOVE, GRID_SHARE, runFeatures, gridOf, scoreRun, topReasons, logSignals };

// SUSPICIOUSLY STRONG (kanban #3332, audit 2 #3330; owner 2026-11-22 "Ja"): the day's level is public data, so a search with the game's own sim
// finds runs no human plays (test-5: 954 points; the best human 413), and every page-reported trait can be faked. Two measures, either holds:
//  - THE LEVEL'S CEILING: at or above CEILING_SHARE of what the service's own search reaches on the round's level (src/level-ceiling.mjs). The
//    stage's real players (2026-11-22, best runs): at most 77 % (test-4: 797 of 1034; test-5: 413 of 939 = 44 %); the audit's search: 102 %.
//  - THE FIELD: above STRONG_RATIO times the best unflagged finished run of another player that ranks below it, and STRONG_MARGIN points more.
//    The widest real gap from one player's best to the next one down: 1.71x (test-4: 602 over 351; test-5: 337 over 198 1.70x); the search 2.31x.
//    Earlier rounds are not the field: levels differ from day to day. Keys are free, so a ladder of searched runs could lift the field; the
//    ceiling does not move.
export const STRONG_RATIO = 2, STRONG_MARGIN = 150, CEILING_SHARE = 0.85;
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

