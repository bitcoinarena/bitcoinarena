// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of watch-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): past the window, every place of a pass, and a shutdown.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('the finality watch outlives a pass that fails', (check) => {
  // five passes inside the window of 500 ms, then 200, 400, 800 and 800 ms apart; 30 at the pace of the window
  check('a read that fails every time, past the window', ({ exit, tries }) => {
    assert.equal(exit, 0);
    assert.ok(tries >= 6 && tries <= 14, `${tries} passes in 3 s`);
  });
  check('every place of a pass, one after the other', (got) =>
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, reached: [true, true, true] }));
  check('a shutdown inside a pass', (got) => assert.deepEqual(got, { exit: 0, passesAfter: 0, reads: 0, said: 0 }));
});
