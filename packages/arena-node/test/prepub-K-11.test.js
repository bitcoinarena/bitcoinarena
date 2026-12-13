// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-11 (kanban #4868): the egress relay carried raw TCP for unproven askers to any port a census member announced, and its proof named
// no relay, so a relay that was asked could replay the proof at another relay. Now: port 443 only, proven census keys only, and the proof
// names the relay's own key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createEgressRelay, relayProofFor } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const keyOf = (n) => { const s = new Uint8Array(32).fill(n); return { s, hex: Buffer.from(schnorr.getPublicKey(s)).toString('hex') }; };
const SEAT = keyOf(7), RELAY_A = keyOf(11), RELAY_B = keyOf(12);
const sign = (secret) => (d) => schnorr.sign(d, secret);

async function door(relayKey) {
  const target = net.createServer((c) => { c.on('error', () => {}); });
  const tPort = await listen(target);
  const srv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const wss = new WebSocketServer({ noServer: true });
  const d = createEgressRelay({ heldTarget: (h) => h === 'peer.example', relayKey,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }),
    askerOf: () => '198.51.100.7', provenKey: (k) => k === SEAT.hex, verify: (s, m, k) => schnorr.verify(s, m, k) });
  srv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) d.handle(q, s, h, wss).catch(() => s.destroy()); else s.destroy(); });
  const port = await listen(srv);
  const held = [];
  const ask = (proof, tPortAsked = 443) => new Promise((ok) => {
    const r = http.get({ host: '127.0.0.1', port, path: `/egress-relay?host=peer.example&port=${tPortAsked}`,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...(proof ? { 'x-arena-relay-proof': proof } : {}) } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { held.push(sock); sock.on('error', () => {}); ok(101); }); r.on('error', () => ok(0));
  });
  return { ask, close: () => { for (const x of held) x.destroy(); srv.closeAllConnections(); srv.close(); target.close(); } };
}
const proofAt = (relayKeyHex, port = 443) => relayProofFor({ host: 'peer.example', port, keyHex: SEAT.hex, relayKeyHex, sign: sign(SEAT.s) });

test('prepub K-11: an asker without a proof gets no carry', async () => {
  const a = await door(RELAY_A.hex);
  try { assert.notEqual(await a.ask(null), 101, 'an unproven asker was carried'); } finally { a.close(); }
});

test('prepub K-11: no carry to a port other than 443, even for a proven seat', async () => {
  const a = await door(RELAY_A.hex);
  try { assert.notEqual(await a.ask(proofAt(RELAY_A.hex, 22), 22), 101, 'carried to port 22'); } finally { a.close(); }
});

test('prepub K-11: a proof made for relay A is no proof at relay B; at A it is', async () => {
  const a = await door(RELAY_A.hex), b = await door(RELAY_B.hex);
  try {
    const proof = proofAt(RELAY_A.hex);
    assert.notEqual(await b.ask(proof), 101, 'relay B took a proof made for relay A');
    assert.equal(await a.ask(proof), 101, 'relay A refused its own proof');
  } finally { a.close(); b.close(); }
});
