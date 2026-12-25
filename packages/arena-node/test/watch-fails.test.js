// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED STORE READ ENDS NO FINALITY WATCH (kanban #6124). Measured before: one read that threw inside a pass ended the watch, and the seat's
// process with it. close-fails*.test.js have the closes that fail. The cases are in watch-fails*.test.js, so that each file ends well inside the
// runner's limit on two cores (kanban #7025).
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('the finality watch outlives a pass that fails', (check) => {
  for (const name of ['watchNoQuorum', 'decidedHere, the runs short of a quorum', 'notFinalYet', 'moved, on a round that is FINAL',
    'a quorum gathered in the pass that fails'])
    check(name, (got) => assert.deepEqual(got, { exit: 0, goesOn: true, paid: true, said: 1 }));
});
