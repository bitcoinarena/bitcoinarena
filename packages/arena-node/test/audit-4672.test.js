// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4672: regression test, copied from the attack audit (wf20 d0-seat-gossip-1); fixed in src/peer-dial.js (answerWatch).
// wf20 d0-seat-gossip-1 (find, never fix): a way around the #4371 fix. peer-dial.js remembers a relay path once "the first bytes of an
// answer come back over it" (throughFallback: s.push wrapped, remember() on the first decrypted chunk) and then tries that relay FIRST on every
// later dial to the peer for 30 min, renewed each time. One malicious census node chosen as relay (it cannot read the TLS, but sees record
// boundaries) carries the handshake and the request, lets the FIRST application record of the answer through (the status line, headers and
// the first 16 KiB of the body) and drops every record after it. The seat's TLS socket pushes that first record -> the path is remembered and
// renewed; the answer never completes; the call times out at the HTTP layer; the next dial goes to the same relay first again. Every peer answer
// longer than one TLS record (an /api/round-result, /served, /season-rounds list, a transcript) never reaches this seat from that peer, while
// an honest relay is there the whole time.
// Safe behaviour asserted: a relay that truncates every answer does not keep the peer for good - later calls reach the peer's full answer.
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
  const dir = mkdtempSync(join(tmpdir(), 'wf20-d0-1-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { return null; }
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}
const BODY = 'x'.repeat(48 * 1024) + 'END';
const askOver = (sock, ms) => new Promise((ok) => {
  let out = ''; const t = setTimeout(() => { sock.destroy(); ok(out || null); }, ms);
  sock.on('data', (d) => { out += d; }); sock.on('error', () => {}); sock.on('close', () => { clearTimeout(t); ok(out || null); });
  sock.write('GET /api/round-result?round=ab HTTP/1.1\r\nHost: peer.example\r\nConnection: close\r\n\r\n');
});
// TLS record framing, as any on-path relay sees it (5-byte header: type, version, length)
function records(onRecord) {
  let buf = Buffer.alloc(0);
  return (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 5) { const len = buf.readUInt16BE(3); if (buf.length < 5 + len) break; onRecord(buf.subarray(0, 5 + len)); buf = buf.subarray(5 + len); }
  };
}

test('wf20 d0-seat-gossip-1: a relay that lets the first record of each answer through and drops the rest keeps a peer out of reach (gap in #4371)', async (t) => {
  const c = makeCert(); if (!c) { t.skip('no openssl'); return; }
  // the honest peer seat: answers a round's result, longer than one TLS record (16 KiB)
  const target = tls.createServer({ ...c }, (s) => { s.on('error', () => {}); s.once('data', () => s.end(`HTTP/1.1 200 OK\r\ncontent-length: ${BODY.length}\r\nconnection: close\r\n\r\n${BODY}`)); });
  target.on('tlsClientError', () => {});
  const tPort = await listen(target);
  const dead = await closedPort();
  const toTarget = () => new Promise((ok, no) => { const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); });
  const goodWss = new WebSocketServer({ noServer: true });
  const goodDoor = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead, dial: () => toTarget(), askerOf: () => '198.51.100.7', limits: { perAsker: 64, opensPerMinute: 1000 }, ports: null, requireProof: false });   // kanban #4868: the open door
  const good = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  good.on('upgrade', (q, s, h) => { s.on('error', () => {}); goodDoor.handle(q, s, h, goodWss).catch(() => s.destroy()); });
  const goodPort = await listen(good);
  // the attacker's census node as relay: everything upstream; downstream every record until the seat's request went up (its 2nd
  // application record: TLS 1.3 Finished, then the request), then ONE large application record more, then nothing
  const badWss = new WebSocketServer({ noServer: true });
  let badCarried = 0;
  const bad = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  bad.on('upgrade', (q, s, h) => { s.on('error', () => {}); badWss.handleUpgrade(q, s, h, async (ws) => {
    badCarried++;
    const up = await toTarget(); up.on('error', () => {});
    let appUp = 0, cut = false;
    const upRec = records((r) => { if (r[0] === 23) appUp++; up.write(r); });
    ws.on('message', (m) => upRec(Buffer.from(m)));
    const downRec = records((r) => {
      if (cut) return;
      if (appUp >= 2 && r[0] === 23 && r.length > 1024) cut = true;   // this one goes through, nothing after it
      try { ws.send(r); } catch { /* gone */ }
    });
    up.on('data', downRec);
    ws.on('close', () => up.destroy()); ws.on('error', () => up.destroy());
  }); });
  const badPort = await listen(bad);
  const goodUrl = `http://127.0.0.1:${goodPort}`, badUrl = `http://127.0.0.1:${badPort}`;
  const d = createPeerDialer({ proxies: 'relay', lookup: lookupTo('127.0.0.1'), relays: (h) => (h === 'peer.example' ? [badUrl, goodUrl] : []), log: () => {} });
  const dialOnce = () => d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
  const realRandom = Math.random;
  try {
    Math.random = () => 0.999;   // the random relay pick lands on the attacker's node once
    let first; try { first = await dialOnce(); } finally { Math.random = realRandom; }
    const a0 = await askOver(first, 1500);
    assert.ok(a0 && a0.startsWith('HTTP/1.1 200') && !a0.endsWith('END'), 'through the attacker\'s relay the answer begins and never ends');
    const answers = [];
    for (let i = 0; i < 8; i++) {
      let s = null; try { s = await dialOnce(); } catch { s = null; }
      answers.push(s ? await askOver(s, 700) : null);
    }
    const ctl = createPeerDialer({ proxies: 'relay', lookup: lookupTo('127.0.0.1'), relays: () => [goodUrl], log: () => {} });
    const ca = await askOver(await ctl.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } }), 700);
    assert.ok(ca && ca.endsWith('END'), 'control: the honest relay carries the whole answer within the same time');
    const whole = answers.filter((x) => x && x.endsWith('END')).length;
    console.log('  FACTS wf20-d0-1:', JSON.stringify({ laterDials: answers.length, wholeAnswers: whole, truncated: answers.filter((x) => x && !x.endsWith('END')).length,
      carriedByAttackerRelay: badCarried, remembered: d.pathOf('peer.example', dead), goodRelayCarried: goodDoor.status().carried }));
    assert.ok(whole > 0, `0 of ${answers.length} later calls got the peer's whole answer: each went first to the remembered relay (${d.pathOf('peer.example', dead)}), `
      + `which passed the answer's first record (renewing the memory, #4371) and dropped the rest - the honest relay carried ${goodDoor.status().carried}`);
  } finally {
    Math.random = realRandom;
    for (const w of [goodWss, badWss]) for (const x of w.clients) x.terminate();
    good.closeAllConnections(); good.close(); bad.closeAllConnections(); bad.close(); target.close();
  }
});
