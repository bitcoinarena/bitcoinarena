// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of timer-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): a first mark offered again, at two real seats.
import { seatOutlives, failsOnceAndForEver } from './timer-fails-run.js';

seatOutlives((check) => failsOnceAndForEver(check, ['first-mark re-offer']));
