// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4928 (review 1214, 01_node-server passing bug 2): a door that throws after its head was written (the JSON helper wrote the head
// before JSON.stringify, so a BigInt or a cycle in a body threw there) reached the request catch, which wrote a head again: ERR_HTTP_HEADERS_SENT
// thrown inside the async listener, an unhandled rejection, and the node process exited. The catch now cuts that one answer off and the seat
// goes on answering; the shared JSON helper stringifies before it writes a head.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';

const SUBJECT = 'ab'.repeat(32);

test('a door whose body cannot be written as JSON is refused whole and the seat keeps answering (no ERR_HTTP_HEADERS_SENT crash)', async () => {
  const stray = [];
  const onStray = (e) => stray.push(e);
  process.on('unhandledRejection', onStray);
  process.on('uncaughtException', onStray);
  const seat = await serve(openStore(':memory:'), { port: 0 });
  const real = JSON.stringify;
  try {
    // the /page-checks?node= answer, made unwritable the way a BigInt in it would be
    JSON.stringify = function (v, ...rest) {
      if (v && typeof v === 'object' && v.node === SUBJECT && 'checks' in v) throw new TypeError('Do not know how to serialize a BigInt');
      return real.call(this, v, ...rest);
    };
    let status = null;
    try { const r = await fetch(`http://127.0.0.1:${seat.port}/page-checks?node=${SUBJECT}`); status = r.status; await r.text(); } catch { status = 'cut'; }
    JSON.stringify = real;
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(stray.map((e) => e && e.code), [], 'no throw escaped the request listener');
    assert.equal(typeof status, 'number', 'the JSON helper writes no head before its body is made: the refusal is a whole answer');
    const after = await fetch(`http://127.0.0.1:${seat.port}/page-checks?node=${SUBJECT}`);
    assert.equal(after.status, 200, 'the seat still answers');
    assert.equal((await after.json()).node, SUBJECT);
  } finally {
    JSON.stringify = real;
    process.off('unhandledRejection', onStray);
    process.off('uncaughtException', onStray);
    await seat.close();
  }
});

test('a door that writes its head itself and then throws: that answer is cut off, nothing escapes, the seat keeps answering', async () => {
  const stray = [];
  const onStray = (e) => stray.push(e);
  process.on('unhandledRejection', onStray);
  process.on('uncaughtException', onStray);
  const seat = await serve(openStore(':memory:'), { port: 0 });
  const real = JSON.stringify;
  try {
    // GET /badge-definitions writes its head, then JSON.stringify (one of ~120 doors written that way)
    JSON.stringify = function (v, ...rest) {
      if (v && typeof v === 'object' && 'definitions' in v && 'on' in v) throw new TypeError('Do not know how to serialize a BigInt');
      return real.call(this, v, ...rest);
    };
    try { const r = await fetch(`http://127.0.0.1:${seat.port}/badge-definitions`); await r.text(); } catch { /* cut off: the head was out */ }
    JSON.stringify = real;
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(stray.map((e) => (e && e.code) || String(e)), [], 'no ERR_HTTP_HEADERS_SENT escaped the request listener');
    const after = await fetch(`http://127.0.0.1:${seat.port}/badge-definitions`);
    assert.equal(after.status, 200, 'the seat still answers');
  } finally {
    JSON.stringify = real;
    process.off('unhandledRejection', onStray);
    process.off('uncaughtException', onStray);
    await seat.close();
  }
});
