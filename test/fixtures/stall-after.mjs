// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// test-tmp-stall.test.mjs: a file run after the others; its result is reported only once the file before it has ended.
import { test } from 'node:test';

test('after: a later file still reports', () => {});
