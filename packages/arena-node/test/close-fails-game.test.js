// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of close-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): the game, the members, and a first close that always fails.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  // `replays`, over both seats: a close that failed after them does not run them again
  for (const [name, replays] of [['close: the look for its game', 2], ['close: who is in the round', 2]])
    check(name, (got) => assert.deepEqual(got, { exit: 0, threw: 2, replays, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, ownResults: [[1, 1], [1, 1]] }));

  check('who is in the round, never learned', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));

  // at 0 and 0.1 s, and then a minute later: the next start is sooner
  check('a first close that fails every time', (got) => assert.deepEqual(got, { exit: 0, tries: 2, said: 2, paid: true }));
});
