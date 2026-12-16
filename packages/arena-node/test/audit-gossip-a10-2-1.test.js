// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit gossip a10-2-1 (find, never fix): GET /egress-relay (kanban #3934) dials the census target BEFORE the websocket handshake is
// checked. When wss.handleUpgrade refuses the handshake (a bad Sec-WebSocket-Key, a wrong version, a POST) ws answers 400 itself and never
// calls back - so egress-relay.js never calls release() and never listens on the upstream socket. Each such request keeps one of the
// door's RELAY_ALL slots (and RELAY_PER_ASKER of its asker) for good, and the upstream TCP socket stays open with no 'error' listener: a
// reset from the target then throws an unhandled 'error' in the seat's process.
// Safe behaviour asserted here: a refused handshake gives its slot back and closes the upstream socket; the relay keeps carrying for others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createEgressRelay } from '../src/egress-relay.js';
import { createPeerDialer } from '../src/peer-dial.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const lookupTo = (addr) => (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } if (opts && opts.all) cb(null, [{ address: addr, family: 4 }]); else cb(null, addr, 4); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// one upgrade request at the relay; `key` the Sec-WebSocket-Key sent, `asker` the address the door counts it under
function ask(port, { key, asker }) {
  return new Promise((ok) => {
    const r = http.get({ host: '127.0.0.1', port, path: '/egress-relay?host=peer.example&port=443',
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': key, 'x-asker': asker } });
    r.on('response', (x) => { x.resume(); ok({ status: x.statusCode }); });
    r.on('upgrade', (x, sock) => ok({ status: 101, sock }));
    r.on('error', () => ok({ status: 0 }));
  });
}

test('audit gossip a10-2-1: a refused websocket handshake at /egress-relay gives its relay slot back and closes the dialed target', async () => {
  // the census target: a plain TCP server that only counts the connections the relay opens to it
  const upstream = new Set();
  const target = net.createServer((c) => { upstream.add(c); c.on('close', () => upstream.delete(c)); c.on('error', () => {}); });
  const tPort = await listen(target);
  // the relay seat's own dialer, as server.js builds the door's dial (tls: false, noRelay: true)
  const dialer = createPeerDialer({ proxies: 'off', lookup: lookupTo('127.0.0.1'), log: () => {} });
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === 443,
    dial: ({ host }) => dialer.dial({ host, port: tPort, tls: false, noRelay: true }),
    askerOf: (req) => String(req.headers['x-asker'] || '?'), limits: { all: 4, perAsker: 2 }, log: () => {}, requireProof: false });   // kanban #4868: unproven askers, the open door's slots
  const wss = new WebSocketServer({ noServer: true });
  const relay = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  relay.on('upgrade', (q, s, h) => { s.on('error', () => {}); door.handle(q, s, h, wss).catch(() => s.destroy()); });
  const rPort = await listen(relay);
  const good = 'dGhlIHNhbXBsZSBub25jZQ==';
  const held = [];
  try {
    // two strangers, two requests each, every one with a Sec-WebSocket-Key ws refuses (400 from ws itself)
    for (const asker of ['203.0.113.1', '203.0.113.2']) for (let i = 0; i < 2; i++) {
      const got = await ask(rPort, { key: 'not-a-key', asker });
      assert.equal(got.status, 400, 'ws refuses the handshake');
    }
    await sleep(300);
    const st = door.status();
    const upstreamBefore = upstream.size;   // kanban #4370: counted before the honest carry opens its own upstream connection
    console.log('  FACTS a10-2-1:', JSON.stringify({ refusedHandshakes: 4, relayOpenAfter: st.open, upstreamSocketsOpenAfter: upstream.size }));
    // an honest node behind a blocked network now asks this relay to carry its call to the census target
    const honest = await ask(rPort, { key: good, asker: '198.51.100.9' });
    if (honest.sock) held.push(honest.sock);
    assert.equal(st.open, 0, `a refused handshake carries nothing, yet ${st.open} relay slot(s) stay taken for good (release() never runs)`);
    assert.equal(upstreamBefore, 0, `${upstreamBefore} upstream connection(s) to the census target stay open with no listener on them`);
    assert.equal(honest.status, 101, `an honest asker is refused (${honest.status}) - the relay's slots are all held by refused handshakes`);
  } finally {
    for (const s of held) s.destroy();
    for (const c of upstream) c.destroy();
    relay.closeAllConnections(); relay.close(); target.close();
  }
});

test('audit gossip a10-2-1b: the dialed target resetting after a refused handshake does not throw in the relay seat\'s process', async () => {
  const upstream = new Set();
  const target = net.createServer((c) => { upstream.add(c); c.on('error', () => {}); });
  const tPort = await listen(target);
  const dialer = createPeerDialer({ proxies: 'off', lookup: lookupTo('127.0.0.1'), log: () => {} });
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === 443,
    dial: ({ host }) => dialer.dial({ host, port: tPort, tls: false, noRelay: true }),
    askerOf: () => '203.0.113.5', log: () => {}, requireProof: false });   // kanban #4868: an unproven asker, the open door's slots
  const wss = new WebSocketServer({ noServer: true });
  const relay = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  relay.on('upgrade', (q, s, h) => { s.on('error', () => {}); door.handle(q, s, h, wss).catch(() => s.destroy()); });
  const rPort = await listen(relay);
  const thrown = [];
  const catcher = (e) => thrown.push(String((e && e.code) || (e && e.message) || e));
  // node:test's own handler is swapped out for the moment, so a throw is counted, as a seat without one would end on it
  const before = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', catcher);
  try {
    const got = await ask(rPort, { key: 'not-a-key', asker: 'x' });
    assert.equal(got.status, 400);
    await sleep(200);
    // a census node the attacker runs (or any target) resets the connection the relay left open
    for (const c of upstream) c.resetAndDestroy();
    await sleep(300);
    console.log('  FACTS a10-2-1b:', JSON.stringify({ uncaught: thrown }));
    assert.deepEqual(thrown, [], `the relay seat's process threw an unhandled socket error (${thrown.join(', ')}): without a handler the seat ends`);
  } finally {
    process.off('uncaughtException', catcher);
    for (const l of before) process.on('uncaughtException', l);
    relay.closeAllConnections(); relay.close(); target.close();
  }
});
