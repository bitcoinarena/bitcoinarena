// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A file whose test awaits forever, with a child process of its own that listens on a port and ignores SIGTERM (a seat that will not stop).
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { record } from './record.mjs';
test('awaits forever', async () => {
  const seat = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:net').createServer().listen(0, '127.0.0.1', function () { console.log(this.address().port); }) // inline-source-marker.js"],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const [port] = await once(seat.stdout, 'data');
  record('awaits-forever', { pid: process.pid, seat: seat.pid, ports: [Number(port)], tmp: tmpdir() });
  await new Promise(() => setInterval(() => {}, 1000));
});
