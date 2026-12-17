// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A file whose test runs two helpers for 4 s, one whose inline source ends in .test.js and one given a real test file's name: with
// --test-isolation=none both are the runner's own children.
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
test('two helpers run 4 s and end', async () => {
  const helpers = [['-e', 'setTimeout(() => {}, 4000) // inline-helper.test.js'], ['-e', 'setTimeout(() => {}, 4000)', 'ends.test.mjs']]
    .map((args) => spawn(process.execPath, args, { stdio: 'ignore' }));
  await Promise.all(helpers.map((h) => once(h, 'exit')));
});
