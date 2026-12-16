// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// test-tmp-stall.test.mjs: a healthy file - each test takes most of the test's quiet time, together they take longer than it.
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';

const ms = Number(process.env.ARENA_TEST_STALL_MS) * 0.6;
for (const n of [1, 2, 3]) test(`healthy ${n}`, () => sleep(ms));
