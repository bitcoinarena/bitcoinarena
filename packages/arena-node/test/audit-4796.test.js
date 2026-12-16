// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4796 (audit wf20 d1-pat-gossip-1, P3 later overwrites earlier): a STRANGER's GET /egress-relay?host=<peer>&port=<p> makes the seat's own dialer forget the relay
// path it learned for that peer (peer-dial.js dial(): `if (t.noRelay) { ... via.delete(key) }`, the door dials with noRelay: true). The seat's next
// connection to a peer it can reach only through a relay (kanban #3934's case) then tries direct first and waits DIRECT_CONNECT_MS (10 s live)
// before the relay - past every 3 s peer pull (views, lock-set windows). Safe: a stranger's ask at the door does not change how this seat reaches its peers.
// The door is wired as server.js wires it since kanban #4752 (noRelay + noFallback: direct only, no remembered path used or forgotten).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createPeerDialer } from '../src/peer-dial.js';
import { createEgressRelay } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const closedPort = async () => { const s = net.createServer(); const p = await listen(s); await new Promise((ok) => s.close(ok)); return p; };
function makeCert() {
  const dir = mkdtempSync(join(tmpdir(), 'audit4796-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { return null; }
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}
async function httpOver(sock) {
  sock.write('GET /who HTTP/1.1\r\nHost: peer.example\r\nConnection: close\r\n\r\n');
  let out = ''; for await (const d of sock) out += d; return out;
}

test('kanban #4796: a stranger\'s egress-relay ask does not erase the seat\'s remembered relay path to a peer', async (t) => {
  const c = makeCert(); if (!c) { t.skip('no openssl'); return; }
  const tsrv = tls.createServer({ ...c }, (s) => { s.once('data', () => s.end('HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\nsigned')); });
  const tPort = await listen(tsrv);
  const dead = await closedPort();
  // an honest relay node R (another operator's census node) that carries peer.example:<dead> to the peer
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const rWss = new WebSocketServer({ noServer: true });
  const rDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }), askerOf: () => '198.51.100.7', ports: null, requireProof: false });   // kanban #4868: the open door
  relaySrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) rDoor.handle(q, s, h, rWss); else s.destroy(); });
  const rPort = await listen(relaySrv);
  // seat S: its direct connect to peer.example never completes (the Funnel case of #3932): the lookup never answers, so the dial times out
  const lookup = (host, opts, cb) => { lookup.calls = (lookup.calls || 0) + 1; /* no answer: a connect that hangs */ };
  const DIRECT_MS = 1500;
  const d = createPeerDialer({ proxies: 'relay', lookup, directMs: DIRECT_MS, relays: (h) => (h === 'peer.example' ? [`http://127.0.0.1:${rPort}`] : []), log: () => {} });
  // S's own egress door, as server.js builds it: the door dials through S's dialer with noRelay: true, noFallback: true
  const sSrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const sWss = new WebSocketServer({ noServer: true });
  const sDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead,
    dial: ({ host, port }) => d.dial({ host, port, tls: false, noRelay: true, noFallback: true }), askerOf: () => '203.0.113.9', ports: null, requireProof: false });   // kanban #4868: the open door
  sSrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) sDoor.handle(q, s, h, sWss).catch(() => s.destroy()); else s.destroy(); });
  const sPort = await listen(sSrv);
  const strangerAsks = () => new Promise((ok) => { const r = http.get({ host: '127.0.0.1', port: sPort, path: `/egress-relay?host=peer.example&port=${dead}`,
    headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { sock.destroy(); ok(101); }); r.on('error', () => ok(0)); });
  const seatDial = async () => { const t0 = Date.now(); const s = await d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
    const body = await httpOver(s); return { ms: Date.now() - t0, body }; };
  try {
    const first = await seatDial();   // direct times out, then the relay answers: remembered
    assert.match(first.body, /signed$/);
    assert.equal(d.pathOf('peer.example', dead), `relay:127.0.0.1:${rPort}`);
    const second = await seatDial();
    assert.ok(second.ms < DIRECT_MS, `remembered: straight through the relay (${second.ms} ms)`);
    // a stranger (any address, no proof) asks S's egress door for that census endpoint
    const st = await strangerAsks();
    assert.notEqual(st, 101, 'the door could not carry it (S itself does not reach it directly)');
    // SAFE: S still reaches the peer at once through the relay it learned
    const third = await seatDial();
    assert.ok(third.ms < DIRECT_MS, `after a stranger's ask the seat's own dial waited ${third.ms} ms for a direct connect first (10 s live: past every 3 s peer pull)`);
    assert.equal(d.pathOf('peer.example', dead), `relay:127.0.0.1:${rPort}`, 'a stranger\'s door ask erased the seat\'s remembered relay path for the peer');
  } finally { for (const s of [tsrv, relaySrv, sSrv]) { try { s.closeAllConnections?.(); } catch { /* gone */ } s.close(); } rWss.close(); sWss.close(); }
});
