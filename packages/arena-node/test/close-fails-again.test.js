// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of close-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): a second close of a round.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  check('another close comes before the one that waits', (got) => assert.deepEqual(got, { exit: 0, failed: 2, replays: 4 }));
  check('a second close beside the watch that stands', (got) => assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, goesOn: true, after: 0 }));
});
