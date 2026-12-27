// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED CLOSE IS RUN AGAIN (kanban #6116). Measured before: the first close of a round threw "database is locked" once, nothing closed it again
// and its winner was not paid. watch-fails*.test.js have the passes that fail. The cases are in close-fails*.test.js, so that each file ends well
// inside the runner's limit on two cores (kanban #7025).
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  // `replays`, over both seats: a close that failed after them does not run them again
  for (const [name, replays] of [['close: its first read', 2], ['close: its last read', 2], ['close: the replays', 4], ['close: the watch\'s own start', 4]])
    check(name, (got) => assert.deepEqual(got, { exit: 0, threw: 2, replays, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, ownResults: [[1, 1], [1, 1]] }));

  check('a close that fails for three seconds', ({ tries, said, ...got }) => {
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1 });
    assert.equal(said, tries);
    assert.ok(tries >= 8 && tries <= 36, `${tries} closes at two seats in 3 s`);
  });
});
