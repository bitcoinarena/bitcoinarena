// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of close-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): closes that fail for good, and a shutdown.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  // two seats, a close every 0.4 s: each is said, and the round is left after 2 s
  for (const place of ['before its watch', 'in its watch'])
    check(`a close that fails for good, ${place}`, ({ tries, said, ...got }) => {
      assert.deepEqual({ said, ...got }, { exit: 0, after: 0, said: tries - 2, left: 2 });
      assert.ok(tries >= 8 && tries <= 16, `${tries} closes`);
    });
  check('a shutdown while a close waits to run again', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));
});
