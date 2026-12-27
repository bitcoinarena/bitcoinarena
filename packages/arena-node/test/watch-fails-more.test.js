// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of watch-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): the other single reads, and a read that fails every time.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('the finality watch outlives a pass that fails', (check) => {
  for (const name of ['decidedHere, one run after the other', 'moved, before the close', 'postingShort', 'moved, after the peers were asked',
    'the hold of a run signed late'])
    check(name, (got) => assert.deepEqual(got, { exit: 0, goesOn: true, paid: true, said: 1 }));

  check('the start of an entry\'s re-run watch', (got) => assert.deepEqual(got, { exit: 0, goesOn: true, asks: true, said: 1 }));
  // a pass every 200 ms: about ten in the two seconds each count takes
  check('a read that fails every time', ({ exit, quiet, failing, threw, said }) => {
    assert.deepEqual({ exit, said, closes: [quiet.closes, failing.closes] }, { exit: 0, said: 1, closes: [0, 0] });
    assert.ok(failing.passes >= 5 && failing.passes <= 11, `${failing.passes} passes, ${quiet.passes} before it failed`);
    assert.ok(threw >= failing.passes, 'each of them failed');
  });
});
