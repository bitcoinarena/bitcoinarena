// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3391 (owner playtest 2026-11-23): the board's replay button said "wrong game version" for every opr-3 run once the
// page knew opr-4 - the client checked the log against its newest version, not the round's. The client must pass L.version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLog } from '../src/sim/replay.js';
import { GAME_VERSION } from '../src/sim/constants.js';

test('#3391 an opr-3 log is valid against opr-3 and refused only against another version', () => {
  const log = { v: 'opr-3', presses: [[10, 20]] };
  assert.equal(validateLog(log, 'opr-3'), null);
  if (GAME_VERSION !== 'opr-3') assert.equal(validateLog(log), 'wrong game version');   // the old call without the round's version
});
