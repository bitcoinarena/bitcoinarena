// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED STORE READ ENDS NO FINALITY WATCH (kanban #6124). Measured before: one read that threw inside a pass ended the watch, and the seat's
// process with it. close-fails.test.js has the closes that fail.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('the finality watch outlives a pass that fails', (check) => {
  for (const name of ['watchNoQuorum', 'decidedHere, the runs short of a quorum', 'notFinalYet', 'moved, on a round that is FINAL',
    'decidedHere, one run after the other', 'moved, before the close', 'postingShort', 'moved, after the peers were asked',
    'the hold of a run signed late', 'a quorum gathered in the pass that fails'])
    check(name, (got) => assert.deepEqual(got, { exit: 0, goesOn: true, paid: true, said: 1 }));

  check('the start of an entry\'s re-run watch', (got) => assert.deepEqual(got, { exit: 0, goesOn: true, asks: true, said: 1 }));
  // a pass every 200 ms: about ten in the two seconds each count takes
  check('a read that fails every time', ({ exit, quiet, failing, threw, said }) => {
    assert.deepEqual({ exit, said, closes: [quiet.closes, failing.closes] }, { exit: 0, said: 1, closes: [0, 0] });
    assert.ok(failing.passes >= 5 && failing.passes <= 11, `${failing.passes} passes, ${quiet.passes} before it failed`);
    assert.ok(threw >= failing.passes, 'each of them failed');
  });
  // five passes inside the window of 500 ms, then 200, 400, 800 and 800 ms apart; 30 at the pace of the window
  check('a read that fails every time, past the window', ({ exit, tries }) => {
    assert.equal(exit, 0);
    assert.ok(tries >= 6 && tries <= 14, `${tries} passes in 3 s`);
  });
  check('every place of a pass, one after the other', (got) =>
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, reached: [true, true, true] }));
  check('a shutdown inside a pass', (got) => assert.deepEqual(got, { exit: 0, passesAfter: 0, reads: 0, said: 0 }));
});
