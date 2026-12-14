// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3776: xSessionFromChrome ws.onmessage wraps JSON.parse(m.data) in try/catch and guards non-object frames so a non-JSON or
// malformed frame from the local debug port never throws an uncaught error or stalls the session read before the real answer arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { xSessionFromChrome } from '../src/bounty-verify.js';

async function startFakeDebugPort(onRequest) {
  const srv = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      const { port } = srv.address();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: srv });
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      onRequest(ws, msg);
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const { port } = srv.address();
  return {
    port,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise((ok) => wss.close(ok));
      await new Promise((ok) => srv.close(ok));
    },
  };
}

const VALID_COOKIES = {
  id: 1,
  result: {
    cookies: [
      { domain: '.x.com', name: 'ct0', value: 'csrf_abc' },
      { domain: '.x.com', name: 'auth_token', value: 'tok_xyz' },
      { domain: '.example.com', name: 'other', value: 'skip' },
    ],
  },
};

test('#3776 xSessionFromChrome ignores a non-JSON debug-port frame and resolves on the subsequent valid answer', async () => {
  const uncaught = [];
  const onUncaught = (err) => { uncaught.push(err); };
  process.on('uncaughtException', onUncaught);

  const dbg = await startFakeDebugPort((ws, msg) => {
    assert.equal(msg.id, 1);
    assert.equal(msg.method, 'Storage.getCookies');
    ws.send('not-json-at-all');
    ws.send('{broken json');
    ws.send(JSON.stringify(VALID_COOKIES));
  });

  try {
    const session = await xSessionFromChrome({ port: dbg.port, timeoutMs: 1000 });
    assert.deepEqual(session, { ct0: 'csrf_abc', cookie: 'ct0=csrf_abc; auth_token=tok_xyz' });
    assert.equal(uncaught.length, 0, `unexpected uncaught exceptions: ${uncaught.map((e) => e.message).join('; ')}`);
  } finally {
    process.off('uncaughtException', onUncaught);
    await dbg.close();
  }
});

test('#3776 xSessionFromChrome ignores null, primitive, binary, and unrelated frames before the real answer', async () => {
  const uncaught = [];
  const onUncaught = (err) => { uncaught.push(err); };
  process.on('uncaughtException', onUncaught);

  const dbg = await startFakeDebugPort((ws) => {
    ws.send('null');
    ws.send('123');
    ws.send('"hello"');
    ws.send('true');
    ws.send('[1, 2, 3]');
    ws.send(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
    ws.send(JSON.stringify({ method: 'Target.attachedToTarget', params: {} }));
    ws.send(JSON.stringify({ id: 2, result: { cookies: [] } }));
    ws.send(JSON.stringify(VALID_COOKIES));
  });

  try {
    const session = await xSessionFromChrome({ port: dbg.port, timeoutMs: 1000 });
    assert.deepEqual(session, { ct0: 'csrf_abc', cookie: 'ct0=csrf_abc; auth_token=tok_xyz' });
    assert.equal(uncaught.length, 0, `unexpected uncaught exceptions: ${uncaught.map((e) => e.message).join('; ')}`);
  } finally {
    process.off('uncaughtException', onUncaught);
    await dbg.close();
  }
});

test('#3776 xSessionFromChrome rejects cleanly on timeout when only malformed frames arrive', async () => {
  const uncaught = [];
  const onUncaught = (err) => { uncaught.push(err); };
  process.on('uncaughtException', onUncaught);

  const dbg = await startFakeDebugPort((ws) => {
    ws.send('not-json');
    ws.send('null');
  });

  try {
    await assert.rejects(
      () => xSessionFromChrome({ port: dbg.port, timeoutMs: 250 }),
      /the X browser did not answer/,
    );
    assert.equal(uncaught.length, 0, `unexpected uncaught exceptions: ${uncaught.map((e) => e.message).join('; ')}`);
  } finally {
    process.off('uncaughtException', onUncaught);
    await dbg.close();
  }
});
