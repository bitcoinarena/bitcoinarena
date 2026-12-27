// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN AUTOMATIC UPDATE WHOSE TRIAL WAS CUT OFF IS WAITED FOR (kanban #7753): the seat itself asks such a version again, but only after a pause of
// a minute to a day (late-games.js LATE_PAUSES_MS, server.js AUTO_FAMILY_MS). updateTaken moves this process's clock past that pause, only when
// the seat's own line says that time alone refused the version: one refused for what it is stays refused for a day.
import { LATE_PAUSES_MS } from '../src/late-games.js';
import { askedAgain } from './asked-again.js';

const HOUR_MS = 3600000;
// the seat's pause after its nth refusal for time in a row: at least the family's hour, a day once LATE_PAUSES_MS is used up
const pauseMs = (nth) => (nth <= LATE_PAUSES_MS.length ? HOUR_MS : 24 * HOUR_MS) + 1000;
const FOR_TIME = /did not (?:stop|finish|compile|all pass) within \d+ ms|stopped by the machine|thread is still ending/;

const said = [], log = console.log, now = Date.now;
let ahead = 0;
console.log = (...line) => { said.push(line.join(' ')); log(...line); };
Date.now = () => now() + ahead;

/** What this process's seats said of game `id` when they refused it, oldest first. */
export const refusalsOf = (id) => said.filter((line) => line.startsWith(`[plugins] refused ${id.slice(0, 16)} from `));

/** Waits until the seat at `url` hosts game `id`, at most `ms` after each trial the machine cut off: { ok, why }. */
export function updateTaken(id, url, ms) {
  let read = refusalsOf(id).length, cuts = 0;
  return askedAgain(async () => {
    for (const until = performance.now() + ms; performance.now() < until;) {
      const { games } = await (await fetch(`${url}/games`)).json();
      if (games.some((g) => g.id === id)) return { ok: true };
      const refusals = refusalsOf(id), why = refusals.slice(read).findLast((line) => FOR_TIME.test(line));
      read = refusals.length;
      if (why) { ahead += pauseMs(++cuts); return { ok: false, outOfTime: true, why }; }
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return { ok: false, why: `not taken within ${ms} ms` };
  });
}
