// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4712 (wf20 d1-outsider-gossip-1): GET /egress-relay checks a stranger's x-arena-relay-proof signature (a BIP-340 verify) on every upgrade ask,
// BEFORE the per-asker limits (429) and the unproven pool (503) are looked at, and a refused ask is never counted in the asker's opens.
// SAFE: once the asker is over its limit (or the unproven pool is full), its further asks cost no signature check - a stranger cannot make the
// relay seat run an unbounded number of Schnorr verifies from one address by naming a public census key with a junk signature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createEgressRelay, RELAY_OPENS_PER_MINUTE } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const SEAT = new Uint8Array(32).fill(7), SEAT_HEX = Buffer.from(schnorr.getPublicKey(SEAT)).toString('hex');
const RELAY_HEX = Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(9))).toString('hex');   // kanban #4868: the door's own key

test('a stranger over its limits costs the relay seat no more signature checks', async () => {
  const target = net.createServer((c) => { c.on('error', () => {}); });
  const tPort = await listen(target);
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const wss = new WebSocketServer({ noServer: true });
  let verifies = 0, verifyMs = 0;
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === 443,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }),
    askerOf: () => '203.0.113.1', provenKey: (k) => k === SEAT_HEX,
    verify: (s, m, k) => { verifies++; const t0 = performance.now(); try { return schnorr.verify(s, m, k); } catch { return false; } finally { verifyMs += performance.now() - t0; } }, relayKey: RELAY_HEX });
  relaySrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) door.handle(q, s, h, wss); else s.destroy(); });
  const rPort = await listen(relaySrv);
  const held = [];
  const ask = (proof) => new Promise((ok) => {
    const r = http.get({ host: '127.0.0.1', port: rPort, path: '/egress-relay?host=peer.example&port=443', agent: false,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'x-arena-relay-proof': proof } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { held.push(sock); sock.on('error', () => {}); ok(101); }); r.on('error', () => ok(0));
  });
  try {
    // the census key is public (the explorer lists it); the signature is junk, a fresh nonce each time
    const junk = (i) => `${SEAT_HEX}.${Date.now()}.${i.toString(16).padStart(32, '0')}.${'11'.repeat(64)}`;
    const said = [];
    const ASKS = 200;
    for (let i = 0; i < ASKS; i++) said.push(await ask(junk(i)));
    const carried = said.filter((s) => s === 101).length, refused = said.filter((s) => s === 429 || s === 503).length;
    console.log(`asks ${ASKS}: carried ${carried}, refused 429/503 ${refused}; signature checks ${verifies} (${verifyMs.toFixed(1)} ms of verify)`);
    assert.ok(refused > 0, 'the stranger was refused by the limits');
    assert.ok(verifies <= carried + RELAY_OPENS_PER_MINUTE,
      `the relay seat ran ${verifies} Schnorr verifies for one stranger address whose ${refused} asks were refused by its limits (carried ${carried})`);
  } finally { for (const x of held) x.destroy(); relaySrv.closeAllConnections(); relaySrv.close(); target.close(); }
});
