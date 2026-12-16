// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// test-tmp-stall.test.mjs: a file whose test passes but leaves a seat's poll loop running in its own process (it logs on, so the output never
// goes quiet) and a child process holding its stdout - the file never ends, as the CI shards of kanban #5132 did.
import { spawn } from 'node:child_process';
import { test } from 'node:test';

test('leak: a seat outlives its test', () => {
  setInterval(() => console.log('[reserves] no reserve key - 0 of 1 guardian seats asked'), 100);
  const seat = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  console.log(`leaked child ${seat.pid}`);
});
