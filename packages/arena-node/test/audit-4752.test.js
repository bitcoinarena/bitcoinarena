// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4752 (audit wf20 d1-pat-gossip-2; the door is wired as server.js wires it now, noFallback: true)
// wf20 d1-pat-gossip-2 (P4/P5, one stranger blocks the seat's own fallback): GET /egress-relay dials through the seat's own peer dialer (noRelay: true),
// and on a seat with a local WARP/Tor (fallback_proxies auto finds one) a census endpoint the seat cannot reach directly is carried through that
// proxy - each such dial spends the seat's own fallback budget (peer-dial.js mayFallBack: FALLBACK_HOST_PER_MINUTE = 30 per host, FALLBACK_PER_MINUTE
// = 120 in all). The door lets ONE unproven address open RELAY_OPENS_PER_MINUTE = 30 carries a minute - exactly the per-host budget. So one stranger
// address, asking 30 times a minute, leaves the seat no fallback dial to that peer: its own dials (through the honest relay nodes too) fail with the
// direct error, and the peer is out of reach for this seat (4 addresses do it for every peer at once). Safe: a stranger's asks do not spend the
// budget the seat's own dials to its peers need.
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
import { createEgressRelay, RELAY_OPENS_PER_MINUTE } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const closedPort = async () => { const s = net.createServer(); const p = await listen(s); await new Promise((ok) => s.close(ok)); return p; };
function makeCert() {
  const dir = mkdtempSync(join(tmpdir(), 'wf20pg2-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { return null; }
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}
// a SOCKS5 server (no auth) carrying every CONNECT to `target` (stands in for a local Tor)
function fakeSocks(target) {
  return net.createServer((c) => {
    let buf = Buffer.alloc(0), stage = 0;
    c.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 3) { buf = buf.subarray(2 + buf[1]); c.write(Buffer.from([5, 0])); stage = 1; }
      if (stage === 1 && buf.length >= 5) {
        const atyp = buf[3]; const len = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buf[4];
        if (buf.length < 4 + len + 2) return;
        const rest = buf.subarray(4 + len + 2);
        c.removeListener('data', onData); stage = 2;
        const up = net.connect(target, '127.0.0.1', () => { c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])); if (rest.length) up.write(rest); c.pipe(up); up.pipe(c); });
        up.on('error', () => c.destroy()); c.on('error', () => up.destroy());
      }
    });
  });
}
async function httpOver(sock) {
  sock.write('GET /who HTTP/1.1\r\nHost: peer.example\r\nConnection: close\r\n\r\n');
  let out = ''; for await (const d of sock) out += d; return out;
}

test('wf20-d1-pat-gossip-2: one stranger address at the egress door does not use up the seat\'s own fallback dials to a peer', async (t) => {
  const c = makeCert(); if (!c) { t.skip('no openssl'); return; }
  const tsrv = tls.createServer({ ...c }, (s) => { s.on('error', () => {}); s.once('data', () => s.end('HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\nsigned')); });
  tsrv.on('tlsClientError', () => {});
  const tPort = await listen(tsrv);
  const dead = await closedPort();   // the peer's announced port: S's direct connect is refused there (S cannot reach it directly)
  // an honest relay node R of another operator
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const rWss = new WebSocketServer({ noServer: true });
  const rDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead,
    dial: () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }), askerOf: () => '198.51.100.7', ports: null, requireProof: false });   // kanban #4868: the open door
  relaySrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) rDoor.handle(q, s, h, rWss); else s.destroy(); });
  const rPort = await listen(relaySrv);
  const socks = fakeSocks(tPort); const socksPort = await listen(socks);
  // seat S: relays first, a local Tor after them (what fallback_proxies "relay,auto" gives on a host running Tor)
  const lookup = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } if (opts && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4); };
  const d = createPeerDialer({ proxies: `relay,tor://127.0.0.1:${socksPort}`, lookup, relays: (h) => (h === 'peer.example' ? [`http://127.0.0.1:${rPort}`] : []), log: () => {} });
  // S's egress door, as server.js builds it
  const sSrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const sWss = new WebSocketServer({ noServer: true });
  const sDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead,
    dial: ({ host, port }) => d.dial({ host, port, tls: false, noRelay: true, noFallback: true }), askerOf: () => '203.0.113.9', ports: null, requireProof: false });   // kanban #4868: the open door
  sSrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) sDoor.handle(q, s, h, sWss).catch(() => s.destroy()); else s.destroy(); });
  const sPort = await listen(sSrv);
  const strangerAsks = () => new Promise((ok) => { const r = http.get({ host: '127.0.0.1', port: sPort, path: `/egress-relay?host=peer.example&port=${dead}`,
    headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
    r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { sock.on('error', () => {}); sock.destroy(); ok(101); }); r.on('error', () => ok(0)); });
  try {
    // before: S reaches the peer through the honest relay
    const s0 = await d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
    s0.destroy();
    // one stranger address (no proof), within the door's own per-address limit
    const said = [];
    for (let i = 0; i < RELAY_OPENS_PER_MINUTE; i++) { said.push(await strangerAsks()); await new Promise((r) => setTimeout(r, 20)); }
    const carried = said.filter((x) => x === 101).length;
    // kanban #4752: the door dials direct only - the stranger's asks are not carried through S's own Tor, and spend none of S's fallback budget
    assert.equal(carried, 0, `the stranger's asks were carried through S's own Tor: ${said.join(' ')}`);
    // SAFE: the seat's own next dial to its peer still falls back (the honest relay is there)
    let got = null, err = null;
    try { const s = await d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } }); got = await httpOver(s); }
    catch (e) { err = e; }
    assert.equal(err, null, `after ${carried} carries for one stranger address the seat's own dial to its peer failed: ${err && (err.code || err.message)} (fallback budget spent: ${JSON.stringify(d.status().counts)})`);
    assert.match(got, /signed$/);
  } finally { for (const s of [tsrv, relaySrv, sSrv]) { try { s.closeAllConnections?.(); } catch { /* gone */ } s.close(); } socks.close(); rWss.close(); sWss.close(); }
});
