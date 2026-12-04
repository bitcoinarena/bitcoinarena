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

/** A game whose signed manifest names a DAY duty shape plays day rounds (arena-protocol day-round.js dayShapeOf; manifest-info.js DUTY_KIND.DAY = 4). */
export const dayGameOf = (manifest) => !!manifest && Array.isArray(manifest.duty) && manifest.duty.some((x) => x && Number(x.kind) === 4);
/** How far ahead of now a day round entry's run starts: the hand-over and the game's load. */
export const DAY_JOIN_LEAD_MS = 20000;

/**
 * `board` a seat's GET /day-board answer (its `day` and `runs`), `playerHex` this page's player key for the round, `startMs` the round's start
 * (contract.startTimeMs), `nowMs`. -> { ok: true, attempt, joinTick, attempts, runTicks } or { ok: false, why }
 */
export function dayEntryOf({ board, playerHex, startMs, nowMs = Date.now(), leadMs = DAY_JOIN_LEAD_MS }) {
  if (!board || !board.day || !Array.isArray(board.runs)) return { ok: false, why: 'the round\'s nodes did not say its day' };
  const d = board.day, attempts = Number(d.attempts), runTicks = Number(d.runTicks);
  if (!Number.isInteger(attempts) || attempts < 1 || !Number.isInteger(runTicks) || runTicks < 1) return { ok: false, why: 'the round\'s nodes named no attempts or run length' };
  const now = Number(nowMs), open = Date.parse(d.entryOpen), close = Date.parse(d.entryClose);
  if (Number.isFinite(open) && now < open) return { ok: false, why: `the day's entries open at ${new Date(open).toISOString().slice(11, 16)} UTC` };
  if (Number.isFinite(close) && now + Number(leadMs) >= close) return { ok: false, why: 'the day\'s entries are closed: the next day\'s round opens at midnight UTC' };
  if (!board.level) return { ok: false, why: 'the round\'s nodes do not hold the day\'s level yet: try again in a minute' };
  const me = String(playerHex || '').toLowerCase();
  const mine = board.runs.filter((r) => String(r.player || '').toLowerCase() === me);
  const taken = new Set(mine.map((r) => Number(r.attempt)).filter(Number.isInteger));
  let attempt = 0;
  while (taken.has(attempt)) attempt++;
  if (attempt >= attempts) return { ok: false, why: `you played all ${attempts} attempts of today's round` };
  const sinceStart = BigInt(now) + BigInt(leadMs) - BigInt(startMs);
  let joinTick = sinceStart > 0n ? Number(ticksForMs(sinceStart).ticks) : 0;
  const lastEnd = mine.reduce((m, r) => Math.max(m, Number(r.joinTick) + runTicks), 0);
  if (joinTick < lastEnd) joinTick = lastEnd;
  return { ok: true, attempt, joinTick, attempts, runTicks };
}
