// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of timer-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): the start's walk.
import assert from 'node:assert/strict';
import { seatOutlives, once, forEver } from './timer-fails-run.js';

seatOutlives((check) => {
  // `marked`: the round it threw at is kept for the next start too, and a list not read through keeps no mark
  check('the start\'s walk, once', (got) => assert.deepEqual(got, { ...once, marked: 2 }));
  check('the start\'s walk, for ever', (got) => assert.deepEqual(got, { ...forEver, marked: 2 }));
  check('the start\'s walk its list, once', (got) => assert.deepEqual(got, { ...once, marked: 2 }));
  check('the start\'s walk its list, for ever', (got) => assert.deepEqual(got, { ...forEver, marked: 0 }));
  // here `others` counts how often the close logic of the round closed meanwhile ran, `marked` how often the walk ran it again
  check('the start\'s walk a round closed meanwhile, once', (got) => assert.deepEqual(got, { ...once, marked: 0 }));
  check('the start\'s walk a close that threw meanwhile, once', (got) => assert.deepEqual(got, { ...once, others: 2, marked: 1 }));
});
