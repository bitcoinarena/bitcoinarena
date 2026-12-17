// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A file whose test passes but leaves a listening server open, so its process never ends (the #5164 shape).
import { test } from 'node:test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { record } from './record.mjs';
test('passes and leaves a listening server open', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  record('server-left-open', { pid: process.pid, ports: [server.address().port], tmp: tmpdir() });
});
