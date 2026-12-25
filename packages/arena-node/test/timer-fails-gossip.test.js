// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Part of timer-fails.test.js, a file of its own so that each ends well inside the runner's limit on two cores (kanban #7025): what a seat tells the others, and its series.
import { seatOutlives, failsOnceAndForEver } from './timer-fails-run.js';

seatOutlives((check) => failsOnceAndForEver(check, ['served-file gossip', 'pocket-ticket gossip', 'return to the census', 'series file', 'one posting a day']));
