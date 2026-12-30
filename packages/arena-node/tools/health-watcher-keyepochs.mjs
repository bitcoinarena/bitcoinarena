// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLOCK A TABLE'S KEY EPOCHS COUNT BY (kanban #6202, ruling 22024). The number and the start of a table's next key epoch come from the clock
// alone (src/key-epochs.js), so two things can stop a new key without any seat being down, and both are said here:
//   key-epochs-used    three quarters of the numbers are used (past the last one, 65535, no epoch can be opened)
//   seat-clock:<seat>  a seat's clock is over 10 s away from this machine's: it opens and joins at other times than its fellows
// A seat's clock is the Date header of its GET /identity (whole seconds); what the way there and back took is on the seat's side. Read only.
//
//   HW_CLOCK_MAX_S=10   0 turns the clocks off      HW_KEY_EPOCHS_USED=0.75
import { keyEpochRange, KEY_EPOCH_SLOTS_FROM_MS } from '../src/key-epochs.js';

export const keyEpochConfig = (env = process.env) => {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  return { clockMs: n('HW_CLOCK_MAX_S', 10) * 1000, used: n('HW_KEY_EPOCHS_USED', 0.75) };
};

/** How far a seat's clock is surely away: `dateMs` its Date header (that second's start), asked at `sentMs`, had at `gotMs`. Below 0: behind. Null: not said. */
export function clockOff({ dateMs, sentMs, gotMs }) {
  if (![dateMs, sentMs, gotMs].every(Number.isFinite)) return null;
  if (dateMs > gotMs) return dateMs - gotMs;                       // it says a second that has not begun here
  return dateMs + 1000 < sentMs ? dateMs + 1000 - sentMs : 0;      // it says one that was over before it was asked
}

/** `seats` [{ base, name, offMs }] of this pass, offMs null where the seat gave none. */
export function assessKeyEpochs(seats, c, problems, streak, nowMs, confirm) {
  if (c.clockMs > 0) for (const { base, name, offMs } of seats || []) {
    const off = offMs !== null && offMs !== undefined && Math.abs(offMs) > c.clockMs, count = streak(`seat-clock:${base}`, off);
    if (off) problems.push({ key: `seat-clock:${base}`, ticket: '6202', title: `${name}: its clock is ${Math.round(Math.abs(offMs) / 1000)} s ${offMs > 0 ? 'ahead' : 'behind'}`,
      lines: ['a new table key opens at the seats\' own clocks: this one opens and joins at another time than its fellows'],
      tried: ['nothing (read-only)'], needs: 'that machine\'s time service checked', alert: count >= confirm });
  }
  if (nowMs < KEY_EPOCH_SLOTS_FROM_MS) return;
  const r = keyEpochRange(nowMs);
  if (r.used >= c.used) problems.push({ key: 'key-epochs-used', ticket: '6202', title: `${Math.floor(r.used * 100)} % of the numbers of a table's key epochs are used (${r.keyEpoch} of ${r.most})`,
    lines: [`the last one is over on ${new Date(r.lastsUntilMs).toISOString().slice(0, 10)}: after it no table gets a new key`],
    tried: ['nothing (read-only)'], needs: 'a wider number, with a protocol version', alert: true });
}
