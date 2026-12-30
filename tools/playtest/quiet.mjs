// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO UNIT TEST STARTS WHILE OUR PLAYER DRIVES (kanban #7581): the test machine's queue leaves a browser case less room while the case mark is fresh;
// for the minute of the drive the room is 9. The mark is only touched, never moved: other cases rely on it.
import { readFileSync, writeFileSync, renameSync, utimesSync, existsSync } from 'node:fs';

export const USUAL = 'min(below, 16 if first else 13)', QUIET = 'min(below, 9)';
/** `slots` the queue's script, `mark` its case mark; `on` true for the drive, false after it. -> whether the script was changed */
export function quiet({ slots, mark }, on) {
  try {
    if (mark) { if (!existsSync(mark)) writeFileSync(mark, ''); const now = new Date(); utimesSync(mark, now, now); }
    if (!slots) return false;
    const s = readFileSync(slots, 'utf8'), [from, to] = on ? [USUAL, QUIET] : [QUIET, USUAL];
    if (!s.includes(from)) return false;
    writeFileSync(`${slots}.new`, s.replace(from, to)); renameSync(`${slots}.new`, slots);
    return true;
  } catch { return false; }
}
