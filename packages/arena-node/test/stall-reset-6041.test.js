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
import { setImmediate as turn, setTimeout as after } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { cappedFetch } from '../src/fetch-routes.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

const HOLD_MS = 10000;
const SHORT_HOLD_MS = 2100;   // about the shortest that can lose a request
const hold = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
    seat.http.keepAliveTimeout = 5000; seat.http.keepAliveTimeoutBuffer = 1000;   // Node's defaults, which a seat keeps; a test harness must not lengthen them here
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

// A connection whose far end the test closes; `read()` says whether this end has seen the close
async function connection(t) {
  let theirs;
  const server = createServer((s) => { theirs = s; });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const mine = connect(server.address().port, '127.0.0.1');
  t.after(() => { mine.destroy(); server.close(); });
  await Promise.all([once(server, 'connection'), once(mine, 'connect')]);
  let read = false;
  mine.on('end', () => { read = true; }).resume();
  return { close: () => theirs.destroy(), read: () => read };
}

test('#6041 a request goes out only after a close that arrived during a hold is read', async (t) => {
  const peer = await connection(t);
  const f = cappedFetch(async () => peer.read());
  await stat('.');
  peer.close();
  hold(SHORT_HOLD_MS);
  assert.equal(peer.read(), false, 'the close is still unread when the request is made');
  assert.equal(await f('http://peer.example/'), true);
});

test('#6041 a request already waiting also waits out a second hold', async (t) => {
  const peer = await connection(t);
  const f = cappedFetch(async () => peer.read());
  await stat('.');
  const second = stat('.').then(() => { peer.close(); hold(SHORT_HOLD_MS); });   // runs between the two turns of the first wait
  hold(SHORT_HOLD_MS);
  const read = await f('http://peer.example/');
  await second;
  assert.equal(read, true);
});

test('#6041 a busy loop that was not held does not delay a request: a short deadline holds on a warm connection', async (t) => {
  const peer = new Worker(`
    const { parentPort } = require('node:worker_threads');
    let connections = 0;
    const server = require('node:http').createServer((req, res) => res.end(String(connections)));
    server.on('connection', () => { connections++; });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true });
  t.after(() => peer.terminate());
  const [port] = await once(peer, 'message');
  const f = cappedFetch(fetch);
  const ask = () => f(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }).then((r) => r.text(), (e) => e.name);
  assert.equal(await ask(), '1');
  // two long turns in a row: a timer's, then the check phase after the next poll. No timer phase is between, so no look falls there
  await after(10); hold(800); await turn(); hold(800);
  const busy = (async () => {
    for (let i = 0; i < 8; i++) await null;   // the first long turn is queued behind whatever the request queued
    await turn(); hold(800);
    await turn(); hold(800);
  })();
  assert.equal(await ask(), '1', 'answered in time, on the warm connection');
  await busy;
});
