// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6041: a seat whose loop was held past a peer's 5 s keep-alive sent its next GET and POST on the connections that peer had
// closed meanwhile (UND_ERR_SOCKET), since the peer's close was still unread
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { createServer, connect } from 'node:net';
import { cappedFetch } from '../src/fetch-routes.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

const HOLD_MS = 10000;
const CALLER = `
import { stat } from 'node:fs/promises';
import { installFetchRoutes } from ${JSON.stringify(new URL('../src/fetch-routes.js', import.meta.url).href)};
installFetchRoutes({});
const peer = process.argv[1];
const status = async (path, init) => {
  try { const r = await fetch(peer + path, init); await r.arrayBuffer(); return r.status; } catch (e) { return e.cause?.code || e.message; }
};
const ask = () => Promise.all([status('/identity'), status('/present', { method: 'POST', body: 'x' })]);
const before = await ask();
await stat('.');   // the hold starts in an I/O callback, as in a request handler
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${HOLD_MS});
console.log(JSON.stringify({ before, after: await ask() }));
`;

test('#6041 the first GET and POST to a seat after a 10 s hold are answered', async () => {
  const seat = await serve(openStore(':memory:'), { port: 0 });
  try {
    seat.http.keepAliveTimeout = 5000;   // Node's default, which a seat keeps; a test harness must not lengthen it here
    let connections = 0;
    seat.http.on('connection', () => { connections++; });
    const caller = spawn(process.execPath, ['--input-type=module', '-e', CALLER, `http://127.0.0.1:${seat.port}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    caller.stdout.on('data', (d) => { out += d; });
    const [code] = await once(caller, 'close');
    assert.equal(code, 0);
    const { before, after } = JSON.parse(out.trim().split('\n').at(-1));
    assert.deepEqual(after, before);
    assert.equal(connections, 4, 'the seat closed both held connections, so each request after the hold opened its own');
  } finally { await seat.close(); }
});

test('#6041 a request goes out only after a close that already arrived is read', async () => {
  let theirs;
  const server = createServer((s) => { theirs = s; });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const mine = connect(server.address().port, '127.0.0.1');
  try {
    await Promise.all([once(server, 'connection'), once(mine, 'connect')]);
    let read = false;
    mine.on('end', () => { read = true; }).resume();
    const f = cappedFetch(async () => read);
    await stat('.');
    theirs.destroy();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.equal(read, false, 'the close is still unread when the request is made');
    assert.equal(await f('http://peer.example/'), true);
  } finally { mine.destroy(); server.close(); }
});
