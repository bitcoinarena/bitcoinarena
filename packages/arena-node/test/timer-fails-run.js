// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// What the timer-fails*.test.js share: each case is a process of its own (timer-fails-child.js), and what a seat owes when a timer's read fails.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

const lives = { exit: 0, others: 1, said: 1, alive: true, afterClose: 0 };
export const once = { ...lives, threw: 1, done: 1 }, forEver = { ...lives, threw: true, done: 0 };

export const seatOutlives = (list) => eachInItsProcess('a seat outlives a timer\'s pass that fails', list, './timer-fails-child.js');

/** At each place the read fails once, and for ever. */
export const failsOnceAndForEver = (check, places) => {
  for (const place of places) {
    check(`${place}, once`, (got) => assert.deepEqual(got, once));
    check(`${place}, for ever`, (got) => assert.deepEqual(got, forEver));
  }
};
