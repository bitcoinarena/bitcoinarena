// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A file whose test runs a helper for 4 s whose inline source ends in .test.js: with --test-isolation=none the helper is the runner's child.
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
test('a helper with inline source runs 4 s and ends', async () => {
  const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000) // inline-helper.test.js'], { stdio: 'ignore' });
  await once(helper, 'exit');
});
