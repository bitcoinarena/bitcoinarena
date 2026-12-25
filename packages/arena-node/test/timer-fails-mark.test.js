// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of timer-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): a first mark offered again, at two real seats.
import assert from 'node:assert/strict';
import { seatOutlives, once, forEver } from './timer-fails-run.js';

// `marked`: the waits before each try - twice the last one after each throw, up to a minute
seatOutlives((check) => {
  check('first-mark re-offer, once', (got) => assert.deepEqual(got, { ...once, marked: [2500, 5000] }));
  check('first-mark re-offer, for ever', (got) => assert.deepEqual(got, { ...forEver, marked: [2500, 5000, 10000, 20000, 40000, 60000, 60000] }));
});
