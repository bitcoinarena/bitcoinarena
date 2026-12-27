// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of close-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): an honest round among failing ones.
import { eachInItsProcess, paidBesideBroken } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  check('an honest round beside 43 that never close', paidBesideBroken);
});
