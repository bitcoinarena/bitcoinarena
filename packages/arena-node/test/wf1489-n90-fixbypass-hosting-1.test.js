// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 n90 fix-bypass hosting-1: THE #3830 FIX (GET /plugin: one buffer per version for every ask) HOLDS ONE DOOR ONLY.
// GET /replay/client.js (public, no auth, no round needed) still runs readFileSync of arena-client/dist/arena-client.js (2.9 MB) on
// the seat's thread for EVERY ask and res.end()s that fresh copy: a stranger who opens N sockets, asks, and never reads keeps N copies
// in the seat - the same unread-socket pile-up #3830 fixed for /plugin, through the replay page's client door.
// SAFE: N concurrent unread asks for the same static bundle do not hold N copies of it in the seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

test('n90-hosting-1: unread GET /replay/client.js answers pile up in the seat, one fresh 2.9 MB copy each (bypass of #3830)', async () => {
  const s = await serve(openStore(), { port: 0 });
  const N = 60;
  const sockets = [];
  const answers = [];
  const onAsk = ({ request, response, server }) => { if (server.address()?.port === s.port && request.url === '/replay/client.js') answers.push(response); };
  try {
    const one = Buffer.from(await (await fetch(`http://127.0.0.1:${s.port}/replay/client.js`)).arrayBuffer());
    global.gc && global.gc();
    await new Promise((ok) => setTimeout(ok, 200));
    const m0 = process.memoryUsage();
    subscribe('http.server.request.start', onAsk);
    await Promise.all(Array.from({ length: N }, () => new Promise((ok, no) => {
      const k = connect(s.port, '127.0.0.1', () => { k.write('GET /replay/client.js HTTP/1.1\r\nHost: x\r\n\r\n'); k.pause(); ok(); });
      k.on('error', no); sockets.push(k);
    })));
    for (let i = 0; i < 30; i++) await new Promise((ok) => setTimeout(ok, 50));
    const m1 = process.memoryUsage();
    const grewMb = Math.round((m1.rss - m0.rss) / 1048576);
    const extMb = Math.round(((m1.external + m1.arrayBuffers) - (m0.external + m0.arrayBuffers)) / 2 / 1048576);
    const fileMb = +(one.length / 1048576).toFixed(1);
    console.log('  FACTS:', JSON.stringify({ fileMb, unreadAsks: N, rssGrewMb: grewMb, externalGrewMb: extMb }));
    // no empty pass: every ask reached the door and was handed the file
    assert.equal(answers.filter((r) => r.statusCode === 200 && r.writableEnded).length, N, `not all ${N} unread asks were answered by the door`);
    // the buffers, not the RSS of the whole process: RSS also moves where no copy of the file is held (kanban #7884)
    assert.ok(extMb < 4 * fileMb, `${N} unread GET /replay/client.js asks of one ${fileMb} MB file grew the seat's buffers by ${extMb} MB (RSS by ${grewMb} MB): every ask read and kept its own copy`);
  } finally { unsubscribe('http.server.request.start', onAsk); for (const k of sockets) k.destroy(); await s.close(); }
});
