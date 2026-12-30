// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DRIVEN NEXT BLOCK RUN (kanban #7004). The play test pressed single keys and never the panel's ROLL OUT, which holds the truck: in all 21 paid runs whose
// inputs were still kept the throttle was 0 and the truck never left its door, so no check said whether a player can win. This one plays as he does: AUTO,
// ROLL OUT, the arrow keys held down, by what the screen shows (where the truck is and points to). steerRun() is the hands; the rest is pure, or reads the seats.
import { SEATS } from './money-read.mjs';
import { decodeTranscript } from '../../packages/arena-protocol/src/transcript.js';
import { sampleTick } from '../../packages/arena-protocol/src/price-sample.js';
import { snapIn } from './ahead.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const SEATS_HOLD = 5;   // of the committee's seven: as many as sign a result
const GAS = 65536;

/** Where AUTO and ROLL OUT are, in the canvas's own pixels (pure): LoadoutPanel.cs BottomBarRect and Bar. */
export function panelButtons(w, h) {
  const min = Math.min(w, h), clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const pad = Math.max(10, h * 0.022), lh = Math.round(clamp(min * 0.034, 15, 26)) * 1.6, barW = Math.min(w * 0.94, 1040), bh = h > w ? lh * 2.2 : lh;
  const x = (w - barW) / 2, bottom = h - pad, inner = pad * 1.2, bw = (barW - inner * 3) * 0.34, y = bottom - bh / 2 - lh * 0.25;
  return { auto: { x: x + inner + bw / 2, y }, rollOut: { x: x + inner * 2 + bw * 1.5, y } };
}

/**
 * THE DRIVER (pure): full gas along the edge of the map on the side the truck starts on, then in to the miner's door. `s` { x, z, heading (degrees, 90 is
 * straight on) }, `side` -1 or 1. -> the arrow keys to hold. Replayed with the core of v15 and v16 (the same one) over the seeds and prices of 21 past
 * rounds it won 4 and delivered 11; straight down the middle won 1.
 */
export const WAY_A = Object.freeze({ lane: 70, inZ: 0, max: 60, turnX: 60 }), WAY_B = Object.freeze({ lane: 70, inZ: 0, max: 60, turnX: 75 });   // best and second best of the settings tried
export function keysFor(s, side, way = WAY_A) {
  // kanban #7004: along its own side at 70 m, then to the middle, turning at 60 degrees at most: of the settings tried in the game's core this one
  // arrived with the least points most often (41 runs of 112 with 100000 or more, the way at 78 m: 28), points come from being near the army
  const aim = s.x > way.turnX ? side * way.inZ : side * way.lane;
  let d = 90 + Math.max(-way.max, Math.min(way.max, (s.z - aim) * 2.5)) - s.heading;
  d = ((d + 540) % 360) - 180;
  // full throttle: in the game's own core (kanban #7004) a slowed truck touched a tank more often, 39 runs of 56 against 31
  return ['ArrowUp', ...(d > 5 ? ['ArrowRight'] : d < -5 ? ['ArrowLeft'] : [])];
}

// kanban #7581 (2026-12-25): our own second player who loses by plan, so that a delivering first one is paid: a little way out, then back into the army.
// He drives away from the miner's door from then on, so he cannot deliver.
export const WAY_LOSE = Object.freeze({ ...WAY_B, backAfter: 20 });
export function keysBack(s) {
  const d = ((270 - s.heading + 540) % 360) - 180;
  return ['ArrowUp', ...(d > 5 ? ['ArrowRight'] : d < -5 ? ['ArrowLeft'] : [])];
}

/**
 * The truck as the running core has it, read in the play frame; it writes nothing. Words: the core's state.js (O_TRUCK 5, O_SCORE 18). The builds of v15
 * and v16 keep the core at Module.arenaCore. A frame with the game and no such core answers { noCore, tick, names }: what there was to read.
 */
export const stateIn = () => {
  const M = window.unityInstance && window.unityInstance.Module; if (!M) return null;
  const n = M.arenaRunNet || M.arenaNet, b = M.arenaCore || M.arena || M.blwp, s = b && b.st && b.st.i32, tick = n && n.client ? n.client.nextTick : 0;
  if (!s) return { noCore: true, tick, names: Object.keys(M).filter((k) => /^arena/i.test(k)).join(',') };
  const c = document.getElementById('canvas');
  return { x: s[5] / 65536, z: s[6] / 65536, heading: ((s[7] & 65535) * 360) / 65536, hp: s[11] / 65536, cargo: s[21], score: s[22], state: s[23], tick, w: c.width, h: c.height };
};
export const STILL_MS = 20000;   // a truck that has not moved this long after ROLL OUT is the kit's fault, not a missed round
const readWords = (s) => (!s ? 'nothing was read in the play page' : s.noCore ? `no core state at tick ${s.tick}, Module names: ${s.names || 'none'}`
  : `x ${s.x.toFixed(1)} z ${s.z.toFixed(1)} heading ${s.heading.toFixed(0)} load ${(s.cargo / 65536).toFixed(2)} state ${s.state} tick ${s.tick}`);

/**
 * Play the run in frame `f` of page `pg` until the core ends it. -> { rolledOut, moved, end: DELIVERED | WRECKED | MISSED | null, screenScore, why }
 * A `why` that starts with KIT RED says the truck was never driven: no verdict on the game.
 */
export async function steerRun({ pg, f, log, limitMs = 240000, everyMs = 100, onDoor = null, stillMs = STILL_MS, way = WAY_A, onNoCore = null, noCoreMs = 45000, ahead = null }) {
  const out = { rolledOut: 0, moved: false, end: null, screenScore: null, why: null, ...(way.backAfter === undefined ? {} : { byPlan: true }), ...(ahead ? { ahead: { answers: 0, lag: [] } } : {}) }, until = Date.now() + limitMs, held = new Set(), canvas = f.locator('#canvas');
  const look = () => f.evaluate(stateIn).catch(() => null);
  const click = async (name, s) => { const b = await canvas.boundingBox(), at = panelButtons(s.w, s.h)[name]; if (b) await pg.mouse.click(b.x + (at.x * b.width) / s.w, b.y + (at.y * b.height) / s.h, { delay: 120 }); };
  const hold = async (keys) => {
    for (const k of [...held]) if (!keys.includes(k)) { held.delete(k); await pg.keyboard.up(k); }
    for (const k of keys) if (!held.has(k)) { held.add(k); await pg.keyboard.down(k); }
  };
  let asking = null, said = null, lag = 30, planned = null, planAsked = false;
  let s = null, x0 = null, side = 1, clicked = 0, began = 0, rollAt = 0, noCoreSince = 0, back = false;
  try {
    for (; Date.now() < until; await sleep(everyMs)) {
      s = await look(); if (!s) continue;
      // the run is under way and the truck stands: counted from the first ROLL OUT, or from the run's first tick when it never came to that
      if (s.tick && !out.moved) {
        began ||= Date.now();
        if (Date.now() - (rollAt || began) >= stillMs) { out.why = `KIT RED: the truck has not moved ${Math.round(stillMs / 1000)} s after ${rollAt ? 'ROLL OUT' : 'the run began, ROLL OUT never clicked'}: ${readWords(s)}`; break; }
      }
      // kanban #7581: a game that is there with no core is said at once, once
      if (s.noCore) { noCoreSince ||= Date.now(); if (onNoCore && Date.now() - noCoreSince >= noCoreMs) { onNoCore(s); onNoCore = null; } continue; }
      noCoreSince = 0;
      if (s.state) { out.end = ['', 'DELIVERED', 'WRECKED', 'MISSED'][s.state] || null; out.screenScore = s.score; break; }
      // kanban #7581: the first seconds are planned as soon as the world is there, before the first tick
      if (ahead && ahead.plan && !planAsked) { const snap = await f.evaluate(snapIn).catch(() => null); if (snap) { planAsked = true; ahead.plan(snap).then((p) => { planned = p; if (p) out.ahead.planned = p.length; }).catch(() => {}); } }
      if (!s.tick) continue;   // the round has not begun
      if (x0 === null) { x0 = s.x; side = s.z < 0 ? -1 : 1; await canvas.focus().catch(() => {}); }
      if (!out.moved) {
        // the panel: AUTO until the bed has something on it, then ROLL OUT until the truck drives
        if (Date.now() - clicked > 700) { clicked = Date.now(); if (s.cargo > 0) { out.rolledOut ||= s.tick; rollAt ||= clicked; } await click(s.cargo > 0 ? 'rollOut' : 'auto', s); }
        if (s.cargo > 0) await hold(planned && planned[0] && planned[0].includes('ArrowUp') ? planned[0] : ['ArrowUp']);
        if (s.x - x0 > 1) { out.moved = true; log('STEER', 'rolled out at tick', out.rolledOut, 'driving at tick', s.tick, 'load', (s.cargo / 65536).toFixed(2)); }
        continue;
      }
      // kanban #7010: a sixth of a second before the miner's door (x 168.6 at some 16 m/s), so that the cut is there when the core says DELIVERED
      if (onDoor && s.x > 166 && Math.abs(s.z) < 34) { onDoor(); onDoor = null; }
      if (out.byPlan && !back && s.x - x0 >= way.backAfter) { back = true; log('STEER', 'turns back on purpose at tick', s.tick, 'x', s.x.toFixed(1)); }
      // kanban #7581: the pilot that looks ahead is asked beside the loop; its answer is held until the next one, the old rule before the first
      if (ahead) {
        if (said && said.fresh) { said.fresh = false; lag = Math.min(90, Math.max(6, s.tick - said.at)); out.ahead.lag.push(lag); }
        if (!asking) { const snap = await f.evaluate(snapIn).catch(() => null); if (snap) asking = ahead(snap, [...held], lag).then((keys) => { if (keys) { said = { keys, at: snap.tick, fresh: true }; out.ahead.answers++; } }).catch(() => {}).finally(() => { asking = null; }); }
      }
      await hold(back ? keysBack(s) : said ? said.keys : (planned && planned[s.tick - out.rolledOut]) || keysFor(s, side, way));
    }
  } finally { await hold([]).catch(() => {}); }
  if (out.ahead) out.ahead = { answers: out.ahead.answers, planned: out.ahead.planned || 0, lagTicks: out.ahead.lag.sort((a, b) => a - b)[Math.floor(out.ahead.lag.length / 2)] ?? null };
  if (!out.moved) out.why ||= `KIT RED: the truck never moved, ${!out.rolledOut ? 'ROLL OUT never clicked' : 'ROLL OUT clicked'}: ${readWords(s)}`;
  else if (!out.end) out.why = 'the run did not end in time';
  log('STEER', JSON.stringify(out), readWords(s));
  return out;
}

/** What one seat holds of a run (pure): the ticks with gas in them, the first and last tick, the ticks of its price samples. */
export function inputsOf(t) {
  const o = { ticks: 0, gas: 0, first: null, last: -1, samples: [] };
  for (const b of t.batches) {
    b.ticks.forEach((w) => { o.ticks++; if (w[0] === GAS) o.gas++; });
    if (o.first === null) o.first = b.firstTick;
    if (b.ticks.length) o.last = b.firstTick + b.ticks.length - 1;
    o.samples.push(...(b.samples || []).map((x) => x[0]));
  }
  return o;
}
/** The due price samples a run lacks (pure): every sample tick after its first tick and up to its last (its first one too when it began with the round). */
export function missingSamples({ first, last, samples }) {
  const got = new Set(samples), miss = [];
  for (let k = 0; sampleTick(k) <= last; k++) { const t = sampleTick(k); if ((t > first || (t === 0 && first === 0)) && !got.has(t)) miss.push(t); }
  return miss;
}
/** Every seat's copy of the run, as GET /transcript hands it out: [{ seat, ...inputsOf }] of the seats that hold it. */
// TODO kanban #7581: a node that did not answer is counted as one that does not hold the run; on a stalled line that reads "0 seats hold the inputs"
// for a run all seven held (2026-12-25). Say "not asked" apart from "not held".
export async function seatsInputs(round, entry, { seats = SEATS, fetchFn = fetch } = {}) {
  const all = await Promise.all(seats.map(async (at) => {
    try {
      const r = await fetchFn(`${at}/transcript?round=${round}&entry=${entry}`, { signal: AbortSignal.timeout(20000) });
      return r.ok ? { seat: new URL(at).host.split('.')[0], ...inputsOf(decodeTranscript(new Uint8Array(await r.arrayBuffer()))) } : null;
    } catch { return null; }
  }));
  return all.filter((x) => x && x.ticks);
}

/**
 * THE VERDICT ON A DRIVEN RUN (pure): everything that is wrong, not the first thing only. `steer` steerRun's answer, `got` the signed result, `held`
 * seatsInputs, `says` what the lobby tells the player. A lost run is no fault: whether a player can win is noWinWhy's, over several runs.
 */
export function steerProblems({ steer, got, held, says }) {
  const bad = [];
  if (!steer) return ['the run was never driven'];
  if (steer.why) bad.push(steer.why);
  const dry = held.filter((h) => !h.gas);
  if (held.length < SEATS_HOLD) bad.push(`only ${held.length} seats hold the inputs`);
  if (dry.length) bad.push(`no throttle at ${dry.map((h) => h.seat).join(', ')}: the keys did not reach the seats`);
  const signed = got && got.outcome, want = steer.end === 'DELIVERED' ? 'DELIVERED' : steer.end ? 'FAILED' : null;
  if (want && signed !== want) bad.push(`the screen ended ${steer.end} and the seats signed ${signed}`);
  // only a delivered run has a score; the core's own word is what the arrival card shows
  if (steer.end === 'DELIVERED' && String(got && got.score) !== String(steer.screenScore)) bad.push(`the score on the screen is ${steer.screenScore} and the seats signed ${got && got.score}`);
  const most = [...held].sort((a, b) => a.samples.length - b.samples.length).pop(), miss = most ? missingSamples(most) : [];
  if (miss.length) bad.push(`${miss.length} due price samples are not in the run (ticks ${miss.join(', ')})`);
  if (!says) bad.push('the lobby told the player nothing about the round');
  else if (won({ got }) && /You lost/i.test(says)) bad.push(`the winner reads: ${says}`);
  return bad;
}
export const MIN_SCORE = 100000;   // the round's minScore: a delivery below it wins nothing, its stake comes back
export const won = ({ got }) => !!got && got.outcome === 'DELIVERED' && Number(got.score) >= MIN_SCORE;
/** What the lobby says of the round (pure): the sentence with its money, or null. */
export const saysOf = (text) => { const m = /(You won|You lost|Nobody won|No payout|Round called off|Your stake (is|came|went))[^\n]{0,160}/i.exec(String(text || '')); return m ? m[0].trim() : null; };

/** NOBODY WINS ANY MORE (pure): the driver wins about 1 run in 5, so 14 driven runs in a row without a win are a fault of the game (1 in 19 by chance). */
export const NO_WIN_MAX = 14;
export function noWinWhy(history, max = NO_WIN_MAX) {
  let n = 0; for (const h of [...history].reverse()) { if (h.won) break; n++; }
  return n >= max ? `${n} driven runs in a row without a win` : null;
}

// ------------------------------------------------------------ two bad moments (kanban #7010), run by hand: NBCASE=late | cut
/** Does the player read that his start is over (pure)? The lobby's card, or the game's own word. */
export const saysLate = (text) => { const m = /(not opened in time|last moment to start is over|too late to start|start is over|not started in time)[^\n]{0,120}/i.exec(String(text || '')); return m ? m[0].trim() : null; };
/**
 * THE GAME'S FILES COME 25 S AFTER THE START (pure): the seats take no first mark that late and the stake is lost - that is the rule. The fault is a player who is not
 * told and drives a whole run for nothing. `drove`: ticks after the start door, `outcome`: signed, `told`: saysLate's words, `heldMs`: how long the files were held.
 */
export function lateProblems({ heldMs, drove, outcome, told }) {
  if (!heldMs) return ['the case was not reached: none of the game\'s files was held'];
  if (told || (outcome && outcome !== 'FORFEIT')) return [];   // told, or the seats took the late start
  return [drove > 0 ? `he drove ${drove} ticks of a run that was forfeit already and nothing told him` : 'his start was over and nothing told him'];
}
/** THE LINE BREAKS AS THE TRUCK DELIVERS (pure): what the screen said must be what the seats sign, once the line is back. */
export function cutProblems({ steer, cuts, got }) {
  if (!cuts.length) return ['the case was not reached: the truck never came to the door, run it again'];
  if (!steer || steer.end !== 'DELIVERED') return [`the case was not reached: the line was cut and the run ended ${steer && steer.end}, run it again`];
  if (!got || !got.ok || !got.final) return ['delivered on the screen, and no final result from the seats'];
  if (got.outcome !== 'DELIVERED') return [`delivered on the screen, and the seats signed ${got.outcome}: the winner loses his run`];
  return String(got.score) === String(steer.screenScore) ? [] : [`the score on the screen is ${steer.screenScore} and the seats signed ${got.score}`];
}
