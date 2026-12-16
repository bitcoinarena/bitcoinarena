// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit gossip a10-2-2 (find, never fix): peer-dial.js (kanban #3934) remembers the relay node that carried a TLS handshake to a peer this seat
// cannot dial directly, and every later dial to that peer goes through that relay FIRST (throughFallback with `first` = the remembered relay);
// each such dial that again completes a handshake renews the memory for FALLBACK_REMEMBER_MS (30 min). A relay node is just another operator's
// census node. One such node - picked once by the random relay pick - carries the handshake bytes honestly (it cannot read or change them) and
// then drops everything the seat sends after its ClientHello: the TLS handshake completes on the seat's side, the request never arrives, the call
// times out at the HTTP layer, and the next dial is handed to the same relay again. The honest relay beside it is never tried while the peer
// stays out of direct reach: the one relay alone decides that this seat never hears that peer again (P8/P4).
// Safe behaviour asserted here: a relay whose carried connection never brought one byte of the peer's answer does not keep the peer for good -
// later dials reach the peer through the honest relay.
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
const lookupTo = (addr) => (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } if (opts && opts.all) cb(null, [{ address: addr, family: 4 }]); else cb(null, addr, 4); };
function makeCert() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-a10-2-2-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { return null; }
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}
// one HTTP request over a dialed socket; the answer, or null when none came within `ms`
const askOver = (sock, ms) => new Promise((ok) => {
  let out = ''; const t = setTimeout(() => { sock.destroy(); ok(out || null); }, ms);
  sock.on('data', (d) => { out += d; }); sock.on('error', () => {}); sock.on('close', () => { clearTimeout(t); ok(out || null); });
  sock.write('GET /final-sig HTTP/1.1\r\nHost: peer.example\r\nConnection: close\r\n\r\n');
});

test('audit gossip a10-2-2: one relay node that passes the handshake and drops the request does not keep a peer out of reach for good', async (t) => {
  const c = makeCert(); if (!c) { t.skip('no openssl'); return; }
  // the peer seat (its census endpoint peer.example:<dead>): answers every request, signed
  const target = tls.createServer({ ...c }, (s) => { s.on('error', () => {}); s.once('data', () => s.end('HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\nsigned')); });
  target.on('tlsClientError', () => {});
  const tPort = await listen(target);
  const dead = await closedPort();   // this seat's direct dial to the peer fails at connect (the network #3934 is for)
  const toTarget = () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); });
  // the honest relay node: the stock door
  const goodWss = new WebSocketServer({ noServer: true });
  const goodDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead, dial: () => toTarget(), askerOf: () => '198.51.100.7', limits: { perAsker: 64, opensPerMinute: 1000 }, ports: null, requireProof: false });   // kanban #4868: the open door
  const good = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  good.on('upgrade', (q, s, h) => { s.on('error', () => {}); goodDoor.handle(q, s, h, goodWss).catch(() => s.destroy()); });
  const goodPort = await listen(good);
  // the attacker's census node as a relay: carries the peer's bytes and the seat's FIRST message (its ClientHello), drops the rest
  const badWss = new WebSocketServer({ noServer: true });
  let badCarried = 0;
  const bad = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  bad.on('upgrade', (q, s, h) => { s.on('error', () => {}); badWss.handleUpgrade(q, s, h, async (ws) => {
    badCarried++;
    const up = await toTarget(); up.on('error', () => {});
    let n = 0;
    ws.on('message', (m) => { if (n++ < 1) up.write(m); });
    up.on('data', (d) => { try { ws.send(d); } catch { /* gone */ } });
    ws.on('close', () => up.destroy()); ws.on('error', () => up.destroy());
  }); });
  const badPort = await listen(bad);
  const goodUrl = `http://127.0.0.1:${goodPort}`, badUrl = `http://127.0.0.1:${badPort}`;
  const d = createPeerDialer({ proxies: 'relay', lookup: lookupTo('127.0.0.1'), relays: (h) => (h === 'peer.example' ? [badUrl, goodUrl] : []), log: () => {} });
  const dialOnce = () => d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
  const realRandom = Math.random;
  try {
    // the first dial: the random relay pick lands on the attacker's node (1 in 2 here; m in k for an operator with m of k census nodes)
    Math.random = () => 0.999;
    let first; try { first = await dialOnce(); } finally { Math.random = realRandom; }
    assert.equal(first.authorized, true, 'the peer\'s own certificate: the relay cannot read or forge an answer');
    const a0 = await askOver(first, 1500);
    assert.equal(a0, null, 'through the attacker\'s relay the request never reaches the peer');
    // the seat goes on calling that peer (its pulls, forwards, close repairs) - with the honest relay present the whole time
    const answers = [];
    for (let i = 0; i < 8; i++) {
      let s = null; try { s = await dialOnce(); } catch { s = null; }
      answers.push(s ? await askOver(s, 700) : null);
    }
    // control: the honest relay alone carries the very same call within the same time
    const ctl = createPeerDialer({ proxies: 'relay', lookup: lookupTo('127.0.0.1'), relays: () => [goodUrl], log: () => {} });
    const cs = await ctl.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
    const ca = await askOver(cs, 700);
    assert.ok(ca && ca.includes('signed'), 'control: the honest relay carries the call');
    // (kanban #4371: the path the dialer remembers is printed below; with the fix it is never the relay that dropped every request)
    const reached = answers.filter((x) => x && x.includes('signed')).length;
    console.log('  FACTS a10-2-2:', JSON.stringify({ laterDials: answers.length, answered: reached, carriedByAttackerRelay: badCarried, remembered: d.pathOf('peer.example', dead), goodRelayCarried: goodDoor.status().carried }));
    assert.ok(reached > 0, `0 of ${answers.length} later calls reached the peer: every one went first to the remembered relay (${d.pathOf('peer.example', dead)}), `
      + `which passes the handshake and drops the request, and the memory was renewed each time - the honest relay carried ${goodDoor.status().carried}`);
  } finally {
    Math.random = realRandom;
    for (const w of [goodWss, badWss]) for (const x of w.clients) x.terminate();
    good.closeAllConnections(); good.close(); bad.closeAllConnections(); bad.close(); target.close();
  }
});
