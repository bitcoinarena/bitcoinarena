// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4172 (ruling #4443, audit #4138 q90-outsider-gossip-1): the egress relay carries proven census keys first. 8 stranger addresses hold at most
// RELAY_UNPROVEN (4) carries; an honest seat's signed ask gets a carry (closing the oldest unproven one if the pool is full); a signature over another
// host or an old time is no proof (counted as unproven); an asker on old code (no proof) still gets a carry from the unproven share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WebSocketServer } from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createEgressRelay, relayProofFor, RELAY_UNPROVEN } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const SEAT = new Uint8Array(32).fill(7), SEAT_HEX = Buffer.from(schnorr.getPublicKey(SEAT)).toString('hex');
const STRANGER = new Uint8Array(32).fill(9), STRANGER_HEX = Buffer.from(schnorr.getPublicKey(STRANGER)).toString('hex');
const sign = (secret) => (d) => schnorr.sign(d, secret);
// kanban #4868: the door knows its own census key and proofs name it; the unproven share is tested with requireProof off (the open door)
const RELAY_HEX = Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(11))).toString('hex');

async function world(limits = {}) {
  const target = net.createServer((c) => { c.on('error', () => {}); });
  const tPort = await listen(target);
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const wss = new WebSocketServer({ noServer: true });
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === 443, limits,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }),
    askerOf: (req) => String(req.headers['x-test-src'] || '?'), provenKey: (k) => k === SEAT_HEX, verify: (s, m, k) => schnorr.verify(s, m, k), relayKey: RELAY_HEX, requireProof: false });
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
  return { ask, door, close };
}

test('#4172 eight stranger addresses hold at most the unproven share; a seat that proves its census key is carried', async () => {
  const w = await world();
  try {
    const strangers = [];
    for (let a = 0; a < 8; a++) for (let i = 0; i < 4; i++) strangers.push(await w.ask(`203.0.113.${a + 1}`));
    assert.equal(strangers.filter((s) => s === 101).length, RELAY_UNPROVEN, `the stranger holds ${strangers.filter((s) => s === 101).length} carries`);
    const honest = await w.ask('198.51.100.77', relayProofFor({ host: 'peer.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_HEX, sign: sign(SEAT) }));
    assert.equal(honest, 101, `the seat's signed ask was answered ${honest}`);
  } finally { w.close(); }
});

test('#4172 a proven ask closes the oldest unproven carry when the pool is full', async () => {
  const w = await world({ all: 4, unproven: 4 });
  try {
    for (let i = 0; i < 4; i++) assert.equal(await w.ask(`203.0.113.${i + 1}`), 101);
    assert.equal(await w.ask('203.0.113.9'), 503, 'the pool is full for another unproven ask');
    assert.equal(await w.ask('198.51.100.77', relayProofFor({ host: 'peer.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_HEX, sign: sign(SEAT) })), 101);
    assert.equal(w.door.status().open, 4);
  } finally { w.close(); }
});

test('#4172 a proof over another host, an old time, a reused nonce or a key not in the census is no proof', async () => {
  const w = await world({ unproven: 0 });
  try {
    const p = (o) => relayProofFor({ host: 'peer.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_HEX, sign: sign(SEAT), ...o });
    assert.equal(await w.ask('198.51.100.1', relayProofFor({ host: 'other.example', port: 443, keyHex: SEAT_HEX, relayKeyHex: RELAY_HEX, sign: sign(SEAT) })), 503, 'another host');
    assert.equal(await w.ask('198.51.100.2', p({ nowMs: Date.now() - 5 * 60000 })), 503, 'an old time');
    assert.equal(await w.ask('198.51.100.3', relayProofFor({ host: 'peer.example', port: 443, keyHex: STRANGER_HEX, relayKeyHex: RELAY_HEX, sign: sign(STRANGER) })), 503, 'a key not in the census');
    const once = p({ nonce: 'ab'.repeat(16) });
    assert.equal(await w.ask('198.51.100.4', once), 101, 'a fresh proof');
    assert.equal(await w.ask('198.51.100.5', once), 503, 'the same proof again');
  } finally { w.close(); }
});

test('#4172 an asker on old code (no proof) still gets a carry from the unproven share', async () => {
  const w = await world();
  try { assert.equal(await w.ask('198.51.100.9'), 101); } finally { w.close(); }
});
