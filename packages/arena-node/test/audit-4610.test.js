// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4610 (audit wf20 d0-collusion-gossip-1): a relay proof an honest seat handed to census node X, replayed by X at relay Y within the skew
// window, must not use up the seat's per-key share at Y (RELAY_PER_ASKER) so that the seat's own fallback dial through Y gets 429.
// Closed by kanban #4868: the v2 proof digest names the relay's census key and a door takes only proofs for its own key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createEgressRelay, relayProofFor } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const hex = (s) => Buffer.from(schnorr.getPublicKey(s)).toString('hex');
const SEAT = new Uint8Array(32).fill(7), SEAT_HEX = hex(SEAT);
const RELAY_X_HEX = hex(new Uint8Array(32).fill(11)), RELAY_Y_HEX = hex(new Uint8Array(32).fill(12));
const sign = (secret) => (d) => schnorr.sign(d, secret);

async function world(relayKey) {
  const target = net.createServer((c) => { c.on('error', () => {}); });
  const tPort = await listen(target);
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const wss = new WebSocketServer({ noServer: true });
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === 443, relayKey,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }),
    askerOf: (req) => String(req.headers['x-test-src'] || '?'), provenKey: (k) => k === SEAT_HEX, verify: (s, m, k) => schnorr.verify(s, m, k) });
  relaySrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) door.handle(q, s, h, wss); else s.destroy(); });
  const rPort = await listen(relaySrv);
  const held = [];
  const ask = (src, proof = null) => new Promise((ok) => {
    const r = http.get({ host: '127.0.0.1', port: rPort, path: '/egress-relay?host=peer.example&port=443',
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'x-test-src': src,
        ...(proof ? { 'x-arena-relay-proof': proof } : {}) } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { held.push(sock); sock.on('error', () => {}); ok(101); }); r.on('error', () => ok(0));
  });
  const close = () => { for (const x of held) x.destroy(); relaySrv.closeAllConnections(); relaySrv.close(); target.close(); };
  return { ask, close };
}

test('audit-4610 proofs the seat made for relay X and replayed by X at relay Y are not carried and leave the seat\'s share at Y free', async () => {
  const y = await world(RELAY_Y_HEX);
  try {
    const harvested = [];
    for (let i = 0; i < 4; i++) harvested.push(relayProofFor({ host: 'peer.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_X_HEX, sign: sign(SEAT) }));
    const replays = [];
    for (const p of harvested) replays.push(await y.ask('203.0.113.66', p));
    assert.deepEqual(replays, [403, 403, 403, 403], `relay Y carried proofs made for relay X: ${replays.join(',')}`);
    const own = await y.ask('198.51.100.77', relayProofFor({ host: 'peer.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_Y_HEX, sign: sign(SEAT) }));
    assert.equal(own, 101, `the honest seat's own ask at relay Y was answered ${own} after X's replays (${replays.join(',')})`);
  } finally { y.close(); }
});
