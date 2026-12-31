// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY INTO A DAY ROUND, AS THE LOGIN PAGE MAKES IT (kanban #3991, #3926 step 6, spec §25A.8; the day round of #3990, ruling 12010 item 3): each entry
// is one attempt with its own index (0 .. attempts-1, once per player) and its own run clock from its join tick, one run at a time. The page reads the
// day from the round's seats (GET /day-board: the day's times, its attempts and run length, and every entry with its player, attempt and end tick) and
// picks:
//
//   attempt    the lowest index this player has no entry of (the seats refuse one taken: "once per player")
//   joinTick   the round's clock now plus DAY_JOIN_LEAD_MS (the time to hand the player to the hoster and load the game) - and never before the end of
//              the player's own last run (one run at a time)
//
// Nothing here is trusted by a seat: each checks the entry by the day round's rules itself. This only keeps the page from making entries the seats
// refuse, and says why in words.
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { peerAnswer } from '../../arena-protocol/src/peer-answer.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';

/** A game whose signed manifest names a DAY duty shape plays day rounds (arena-protocol day-round.js dayShapeOf; manifest-info.js DUTY_KIND.DAY = 4). */
export const dayGameOf = (manifest) => !!manifest && Array.isArray(manifest.duty) && manifest.duty.some((x) => x && Number(x.kind) === 4);
/** When a day round takes its first entry (arena-protocol day-round.js: its start + the template's entry open, in seconds); 0 for any other round, or with no manifest at hand. */
export function dayEntriesOpenMs(contract, manifest) {
  const shape = manifest && Array.isArray(manifest.duty) ? manifest.duty.find((x) => x && Number(x.kind) === 4) : null;
  return shape && contract ? Number(contract.startTimeMs) + Number(shape.entryOpenAfterS || 0) * 1000 : 0;
}
/** How many seats must hold the day's level for a run to start (kanban #6092): the game's own rule (receiptsNeeded, 5 of 7), a majority for a count it does not know. */
export function dayLevelNeed(slots) {
  try { return receiptsNeeded(slots); } catch { return Math.floor(slots / 2) + 1; }
}
/** How far ahead of now a day round entry's run starts: the hand-over and the game's load. */
export const DAY_JOIN_LEAD_MS = 20000;

/**
 * `boards` the seats' GET /day-board answers (each its `day` and `runs`; `board` alone is one seat's), `seats` how many seats were asked (default
 * the answers' count), `playerHex` this page's player key for the round, `startMs` the round's start (contract.startTimeMs), `nowMs`.
 * -> { ok: true, attempt, joinTick, attempts, runTicks } or { ok: false, why }
 *
 * NOT ONE SEAT'S WORD (kanban #4678): a /day-board answer is unsigned, and the page used to take the first seat's - its day and its rows of this
 * player - so one seat listed first moved the player's run to the day's last entry tick (an invented run row) or said every attempt was played.
 * Now the day (attempts, run length, entry times) counts only when a majority of the seats asked name the same, and a run row of this player only
 * when a majority list it; a join tick further than every attempt's run from now is refused in words rather than sent.
 * THE LEVEL NEEDS MORE (kanban #6092): the boards that hold it must reach dayLevelNeed, as the game waits for that many before a run starts.
 */
export function dayEntryOf({ board, boards, seats, playerHex, startMs, nowMs = Date.now(), leadMs = DAY_JOIN_LEAD_MS }) {
  // A BOARD WITHOUT THE LEVEL IS NOT THE ROUND'S (kanban #4898, measured 2026-12-14): seats not drawn for the round answered its day without a level,
  // and counted among the asked they outvoted the seats that hold it - every entry refused. Once any board names the level, only those count.
  // kanban #6739: types checked
  const raw = (Array.isArray(boards) ? boards : [board]).map(peerAnswer).filter((b) => b && b.day && Array.isArray(b.runs));
  const all = raw.some((b) => b.level) ? raw.filter((b) => b.level) : raw;
  const asked = Math.max(Number.isInteger(seats) ? seats : 0, all.length);
  const need = Math.floor(asked / 2) + 1;
  if (all.length < need) return { ok: false, why: 'too few of the round\'s nodes said its day: try again in a minute' };
  const dayKey = (x) => JSON.stringify([Number(x.attempts), Number(x.runTicks), String(x.entryOpen), String(x.entryClose)]);
  const dayVotes = new Map();
  for (const b of all) { const k = dayKey(b.day); dayVotes.set(k, (dayVotes.get(k) || 0) + 1); }
  const agreed = all.find((b) => dayVotes.get(dayKey(b.day)) >= need);
  if (!agreed) return { ok: false, why: 'the round\'s nodes do not agree on its day: try again in a minute' };
  const d = agreed.day, attempts = Number(d.attempts), runTicks = Number(d.runTicks);
  if (!Number.isInteger(attempts) || attempts < 1 || !Number.isInteger(runTicks) || runTicks < 1) return { ok: false, why: 'the round\'s nodes named no attempts or run length' };
  const now = Number(nowMs), open = Date.parse(d.entryOpen), close = Date.parse(d.entryClose);
  if (Number.isFinite(open) && now < open) return { ok: false, why: `the day's entries open at ${new Date(open).toISOString().slice(11, 16)} UTC` };
  if (Number.isFinite(close) && now + Number(leadMs) >= close) return { ok: false, why: 'the day\'s entries are closed: the next day\'s round opens at midnight UTC' };
  if (all.filter((b) => b.level).length < dayLevelNeed(asked)) return { ok: false, why: 'the round\'s nodes do not hold the day\'s level yet: try again in a minute' };
  const me = String(playerHex || '').toLowerCase();
  // a row of this player counts only when a majority of the seats asked list it (kanban #4678); one seat's invented row is not counted
  const rowVotes = new Map();
  for (const b of all) {
    const keys = new Set(b.runs.filter((r) => r && String(r.player || '').toLowerCase() === me && Number.isInteger(Number(r.attempt)) && Number.isFinite(Number(r.joinTick)))
      .map((r) => Number(r.attempt) + ':' + Number(r.joinTick)));
    for (const k of keys) rowVotes.set(k, (rowVotes.get(k) || 0) + 1);
  }
  const mine = [...rowVotes].filter(([, n]) => n >= need).map(([k]) => ({ attempt: Number(k.split(':')[0]), joinTick: Number(k.split(':')[1]) }));
  const taken = new Set(mine.map((r) => Number(r.attempt)).filter(Number.isInteger));
  let attempt = 0;
  while (taken.has(attempt)) attempt++;
  if (attempt >= attempts) return { ok: false, why: `you played all ${attempts} attempts of today's round` };
  const sinceStart = BigInt(now) + BigInt(leadMs) - BigInt(startMs);
  let joinTick = sinceStart > 0n ? Number(ticksForMs(sinceStart).ticks) : 0;
  const lastEnd = mine.reduce((m, r) => Math.max(m, Number(r.joinTick) + runTicks), 0);
  if (joinTick < lastEnd) joinTick = lastEnd;
  // bounded (kanban #4678): no honest queue of this player's runs reaches further than every attempt's run from now - refuse, never send it
  if (joinTick > (sinceStart > 0n ? Number(ticksForMs(sinceStart).ticks) : 0) + attempts * runTicks) return { ok: false, why: 'the round\'s nodes name a run of yours far ahead: try again in a minute' };
  return { ok: true, attempt, joinTick, attempts, runTicks };
}

/**
 * THE JOIN TICK AS THE ENTRY GOES OUT (kanban #5539, daily play test 2026-12-18: "that entry joins at tick 2565970, and the round's clock is at
 * 2566536"): dayEntryOf plans it at the /day-board read, and the client, the round, the session key and the round key's consent come before the
 * post - 40 s measured, past the lead and a seat's slack. Taken again from the round's clock at `nowMs` plus the lead, never before the plan's
 * (the end of the player's last run). -> the join tick
 */
export function freshJoinTick({ joinTick, startMs, nowMs = Date.now(), leadMs = DAY_JOIN_LEAD_MS }) {
  const since = BigInt(nowMs) + BigInt(leadMs) - BigInt(startMs);
  const t = since > 0n ? Number(ticksForMs(since).ticks) : 0;
  return Math.max(Number(joinTick) || 0, t);
}
/** A seat's refusal of a day entry for its join tick behind the round's clock (arena-protocol day-round.js dayEntryFits): asked again with a fresh one. */
export const dayClockRefusal = (why) => /the round's clock is at \d+/.test(String(why || ''));

/** A seat's refusal of a day entry because the player's runs moved on since the board was read (day-round.js dayEntryFits): another tab or device of his played. */
export const dayBoardStale = (why) => /already holds attempt \d|holds all \d+ attempts|one run at a time/.test(String(why || ''));
/** How long a board read before the tap may be used (kanban #5990): the day does not change, only this player's own runs do, and a seat refuses what does not fit. */
export const DAY_BOARD_KEPT_MS = 1800000;
/**
 * The board for a tap to come, in the idle lobby (kanban #5990, the critic of 2026-12-23: every listed node each five minutes was up to 14 MB an hour): the round's own `seats` alone,
 * one after the other, until as many as dayEntryOf needs named the day's level (`need`, else dayLevelNeed of the round's `slots`). `read(url)` answers the JSON or null. -> as readDayBoards, or null when too few did: the tap asks all.
 */
export async function dayBoardsAhead({ seats, roundIdHex, slots, need = dayLevelNeed(slots), read, nowMs = () => Date.now() }) {
  const t0 = nowMs(), boards = [], answered = [], keys = new Set();
  for (const seat of seats) {
    if (keys.size >= need) break;
    const url = String(seat).replace(/^ws/, 'http').replace(/\/+$/, '') + '/day-board?round=' + roundIdHex, b = await read(url);
    if (!b || !b.level || !/^[0-9a-f]{64}$/.test(String(b.node || '')) || keys.has(b.node)) continue;
    keys.add(b.node); boards.push(b); answered.push({ url, ms: nowMs() - t0, level: true });
  }
  return keys.size >= need ? { boards, answered, ms: nowMs() - t0 } : null;
}

/** How long the page waits for the round's seats' GET /day-board (kanban #5121: 10 s missed seats answering in 14.7 s under load). */
export const DAY_BOARD_WAIT_MS = 30000;
/**
 * THE DAY FROM EVERY SEAT AT ONCE, FIRST MAJORITY WINS (kanban #5121): each of `nodes` is asked GET /day-board?round=<roundIdHex> (`fetchJson(url,
 * waitMs)` -> the answer or null); the read ends once needBoards + 1 distinct nodes answered with the day's level, or every node answered, or
 * after `waitMs`. -> { boards, answered: [{ url, ms, level }] (every node that answered, and how fast), ms }
 */
export function readDayBoards({ nodes, roundIdHex, needBoards, fetchJson, waitMs = DAY_BOARD_WAIT_MS, nowMs = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (h) => clearTimeout(h) }) {
  const t0 = nowMs();
  return new Promise((resolve) => {
    const got = [], answered = [], keys = new Set(); let left = (nodes || []).length, done = false, timer = null;
    const end = () => { if (!done) { done = true; if (timer) clearTimer(timer); resolve({ boards: got.slice(), answered: answered.slice(), ms: nowMs() - t0 }); } };
    if (!left) { end(); return; }
    timer = setTimer(end, waitMs);
    for (const n of nodes) {
      const url = String(n).replace(/^ws/, 'http').replace(/\/+$/, '') + '/day-board?round=' + roundIdHex;
      Promise.resolve().then(() => fetchJson(url, waitMs)).then(peerAnswer).catch(() => null).then((b) => {   // kanban #6167
        if (done) return;
        if (b) {
          const level = !!(b.level && /^[0-9a-f]{64}$/.test(String(b.node || '')));
          got.push(b); answered.push({ url, ms: nowMs() - t0, level });
          if (level) keys.add(String(b.node));
        }
        if (--left <= 0 || keys.size >= needBoards + 1) end();
      });
    }
  });
}
