// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STEPPING OUT BY ITSELF, ONLY WHEN THE OPERATOR SWITCHED IT ON (kanban #3932, spec ruling 2026-11-28 on the card, point 3): arena.conf
// auto_step_out=1 (default off). The node publishes serving = false (the existing advertisement update, §5A.3) only when at least
// OUT_PEERS census peers of at least OUT_OPERATORS operators have failed to reach it without a break for OUT_AFTER_MS, while its own outbound
// (the peers answered it) and its chain access work; serving = true once the probes have passed for BACK_AFTER_MS. At most one step out and
// one return in DAY_MS, and never without coins for both fees. Off: nothing is sent - the owner page's banner and its button are all.
// A probe is one seat's own look and never evidence a draw uses: this only decides the node's own transaction.
export const OUT_PEERS = 3;
export const OUT_OPERATORS = 2;
export const OUT_AFTER_MS = 6 * 3600000;
export const BACK_AFTER_MS = 3600000;
export const DAY_MS = 24 * 3600000;

/**
 * `reach` reach-self.js view(); `serving` the node's state (false: stepped out); `by` who stepped it out; `log` [{ serving, atMs }] the node's
 * own serving changes; `chainOk` its chain answered lately; `haveSats` / `feeSats` the node wallet and one update's fee. Answers
 * { act: 'out' | 'back' | null, why }.
 */
export function stepDecision({ reach, serving = true, by = null, log = [], nowMs = Date.now(), chainOk = false, haveSats = 0n, feeSats = null }) {
  const no = (why) => ({ act: null, why });
  if (!reach) return no('no outside check yet');
  const within = (want) => (log || []).filter((x) => x && x.serving === want && nowMs - Number(x.atMs) < DAY_MS).length;
  if (serving) {
    if (reach.failingSinceMs === null || reach.failingSinceMs === undefined) return no('reached from outside');
    const peers = reach.failedPeers || [];
    const ops = new Set(peers.map((p) => p.operator));
    if (peers.length < OUT_PEERS || ops.size < OUT_OPERATORS) return no(`failed from ${peers.length} peers of ${ops.size} operators: ${OUT_PEERS} of ${OUT_OPERATORS} needed`);
    // kanban #4782: failing time is the time between the streak's first and newest FAILED check (reach-self.js breaks the streak at a longer
    // silence), never wall-clock time since the first failure: one failed check and 6 h without answers (own outbound down, asleep, VM paused)
    // is no 6 h failure. The newest failure must be recent too (within the streak gap): a view without it (older reach-self) steps nothing out
    const lastFailed = Number(reach.lastFailedMs), gap = Number(reach.gapMs) > 0 ? Number(reach.gapMs) : 30 * 60000;
    if (!Number.isFinite(lastFailed) || reach.lastFailedMs === null) return no('no failed check on record');
    if (nowMs - lastFailed > gap) return no(`no seat answered for ${Math.round((nowMs - lastFailed) / 60000)} min: the failing streak is not current`);
    if (lastFailed - reach.failingSinceMs < OUT_AFTER_MS) return no(`failing for ${Math.round((lastFailed - reach.failingSinceMs) / 60000)} min: ${OUT_AFTER_MS / 3600000} h needed`);
    if (!chainOk) return no('its own chain access does not work: not stepped out on that');
    if (within(false) >= 1) return no('stepped out once in the last 24 hours already');
    if (feeSats === null || BigInt(haveSats) < 2n * BigInt(feeSats)) return no(`the node wallet holds ${haveSats} sat: not enough for the step out and the return (${feeSats === null ? '?' : 2n * BigInt(feeSats)} sat)`);
    return { act: 'out', why: `${peers.length} peers of ${ops.size} operators could not reach this node for ${Math.round((lastFailed - reach.failingSinceMs) / 3600000 * 10) / 10} h` };
  }
  if (by !== 'auto') return no('stepped out by its owner: back only by the owner');
  if (reach.passingSinceMs === null || reach.passingSinceMs === undefined) return no('not reached from outside yet');
  if (nowMs - reach.passingSinceMs < BACK_AFTER_MS) return no(`reached for ${Math.round((nowMs - reach.passingSinceMs) / 60000)} min: ${BACK_AFTER_MS / 60000} min needed`);
  if (within(true) >= 1) return no('returned once in the last 24 hours already');
  if (feeSats === null || BigInt(haveSats) < BigInt(feeSats)) return no(`the node wallet holds ${haveSats} sat: not enough for the return`);
  return { act: 'back', why: `reached from outside for ${Math.round((nowMs - reach.passingSinceMs) / 60000)} min` };
}
