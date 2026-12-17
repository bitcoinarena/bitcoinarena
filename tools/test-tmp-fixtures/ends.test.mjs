// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A file that ends normally.
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { record } from './record.mjs';
test('ends normally', () => { record('ends', { pid: process.pid, tmp: tmpdir() }); });
