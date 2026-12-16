// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3934: a peer not reached directly is dialed through a SOCKS5 fallback (WARP by IP, Tor by name), remembered per host, re-tried
// direct, rate-limited; only connect-level failures fall back. A fake SOCKS5 server stands in for WARP / Tor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { createPeerDialer, parseFallbackProxies, fallbackEligible, connectFailure, dialerAgent, detectProxies } from '../src/peer-dial.js';
import { createEgressRelay } from '../src/egress-relay.js';

const listen = (srv) => new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
const closedPort = async () => { const s = net.createServer(); const p = await listen(s); await new Promise((ok) => s.close(ok)); return p; };

// a SOCKS5 server (no auth) that records each CONNECT and carries it to `to()` (a local port)
function fakeSocks(to) {
  const seen = [];
  const srv = net.createServer((c) => {
    let buf = Buffer.alloc(0), stage = 0;
    c.on('data', function onData(d) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 3) { buf = buf.subarray(2 + buf[1]); c.write(Buffer.from([5, 0])); stage = 1; }
      if (stage === 1 && buf.length >= 5) {
        const atyp = buf[3]; const len = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buf[4];
        if (buf.length < 4 + len + 2) return;
        const a = buf.subarray(4, 4 + len);
        const dest = atyp === 1 ? [...a].join('.') : atyp === 3 ? a.subarray(1).toString() : a.toString('hex');
        const port = buf.readUInt16BE(4 + len);
        const rest = buf.subarray(4 + len + 2);
        seen.push({ atyp, dest, port });
        c.removeListener('data', onData); stage = 2;
        const target = to(dest, port);
        if (!target) { c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const up = net.connect(target, '127.0.0.1', () => { c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])); if (rest.length) up.write(rest); c.pipe(up); up.pipe(c); });
        up.on('error', () => c.destroy()); c.on('error', () => up.destroy());
      }
    });
  });
  return { srv, seen };
}

const lookupTo = (addr) => { const f = (host, opts, cb) => { if (typeof opts === 'function') { cb = opts; opts = {}; } f.calls++; if (opts && opts.all) cb(null, [{ address: addr(), family: 4 }]); else cb(null, addr(), 4); }; f.calls = 0; return f; };

async function httpOver(sock, host) {
  sock.write(`GET /who HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  let out = ''; for await (const d of sock) out += d; return out;
}

test('#3934 the settings and the rules: which failures, which hosts', () => {
  assert.equal(parseFallbackProxies('').auto, true, 'a local proxy when one runs here (after the relays)');
  assert.equal(parseFallbackProxies('relay').auto, false);
  assert.equal(parseFallbackProxies('').relay, true, 'relay nodes by default');
  assert.equal(parseFallbackProxies('norelay').relay, false); assert.equal(parseFallbackProxies('off').relay, false);
  assert.equal(parseFallbackProxies('off').list.length, 0);
  assert.equal(parseFallbackProxies('off').off, true);
  const p = parseFallbackProxies('warp://127.0.0.1:40123, tor://127.0.0.1:9050,socks5ip://10.0.0.2:1080,bogus');
  assert.deepEqual(p.list.map((x) => [x.kind, x.port, x.byName]), [['warp', 40123, false], ['tor', 9050, true], ['socks5ip', 1080, false]]);
  assert.equal(p.errors.length, 1);
  assert.equal(fallbackEligible('vm-24-130-ubuntu.tail0000aa.ts.net'), true);
  assert.equal(fallbackEligible('8.8.8.8'), true);
  for (const h of ['127.0.0.1', '192.168.1.5', 'localhost', 'seat.local', 'x.onion']) assert.equal(fallbackEligible(h), false, h);
  assert.equal(fallbackEligible('mine.example', { operator: new Set(['mine.example']) }), false);
  for (const c of ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'EARENA_CONNECT_TIMEOUT']) assert.equal(connectFailure(Object.assign(new Error('x'), { code: c })), true, c);
  for (const c of ['ENOTFOUND', 'EAI_AGAIN', 'EARENA_INTERNAL_ADDRESS', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT']) assert.equal(connectFailure(Object.assign(new Error('x'), { code: c })), false, c);
  assert.equal(connectFailure(Object.assign(new TypeError('fetch failed'), { cause: new AggregateError([Object.assign(new Error('a'), { code: 'ETIMEDOUT' })]) })), true);
});

test('#3934 direct first; refused -> Tor by host name, remembered, listed; re-tried direct and back', async () => {
  const web = http.createServer((q, r) => r.end(`hello ${q.headers.host}`)); const webPort = await listen(web);
  const { srv, seen } = fakeSocks(() => webPort); const socksPort = await listen(srv);
  const dead = await closedPort();
  let addr = '127.0.0.1'; const lookup = lookupTo(() => addr);
  let now = 1_000_000;
  const d = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup, nowMs: () => now, log: () => {} });
  try {
    // reachable directly: no proxy touched
    const s0 = await d.dial({ host: 'ok.example', port: webPort });
    assert.match(await httpOver(s0, 'ok.example'), /hello ok\.example/);
    assert.equal(seen.length, 0); assert.equal(d.pathOf('ok.example', webPort), 'direct');
    // refused directly: through the proxy, by name
    const s1 = await d.dial({ host: 'peer.example', port: dead });
    assert.match(await httpOver(s1, 'peer.example'), /hello peer\.example/);
    assert.deepEqual(seen[0], { atyp: 3, dest: 'peer.example', port: dead });
    assert.equal(d.pathOf('peer.example', dead), `tor://127.0.0.1:${socksPort}`);
    const st = d.status();
    assert.equal(st.viaFallback.length, 1); assert.equal(st.viaFallback[0].peer, `peer.example:${dead}`); assert.equal(st.viaFallback[0].kind, 'tor'); assert.equal(st.viaFallback[0].directError, 'ECONNREFUSED');
    // remembered: the next dial goes straight through it, no direct attempt
    const calls = lookup.calls;
    const s2 = await d.dial({ host: 'peer.example', port: dead }); s2.destroy();
    assert.equal(lookup.calls, calls, 'no direct dial while remembered'); assert.equal(seen.length, 2);
    // DIRECT_RETRY_MS later the direct path is tried beside it; once it answers, the host goes direct again
    now += 5 * 60000 + 1;
    const back = net.createServer((c) => c.end()); const backPort = await listen(back);
    // the "peer" becomes reachable: point the direct dial at a live port by re-keying the same host:port through a forwarder
    const fwd = net.createServer((c) => { const u = net.connect(webPort, '127.0.0.1'); c.pipe(u); u.pipe(c); u.on('error', () => c.destroy()); c.on('error', () => u.destroy()); });
    await new Promise((ok) => fwd.listen(dead, '127.0.0.1', ok));
    const s3 = await d.dial({ host: 'peer.example', port: dead }); s3.destroy();
    for (let i = 0; i < 50 && d.pathOf('peer.example', dead) !== 'direct'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(d.pathOf('peer.example', dead), 'direct');
    assert.equal(d.status().counts.backDirect, 1);
    fwd.close(); back.close();
    // after FALLBACK_REMEMBER_MS a remembered path is forgotten and direct comes first again (covered by untilMs)
  } finally { srv.close(); web.close(); }
});

test('#3934 WARP takes IPs: the host resolved (a private answer asked of a public resolver), TLS end to end with SNI = host', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pd3934-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { t.skip('no openssl'); return; }
  let sni = null;
  const tsrv = tls.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')), SNICallback: (n, cb) => { sni = n; cb(null, null); } }, (c) => c.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok'));
  const tPort = await listen(tsrv);
  const { srv, seen } = fakeSocks(() => tPort); const socksPort = await listen(srv);
  const dead = await closedPort();
  const d = createPeerDialer({ proxies: `warp://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), publicResolve: async () => ['93.184.216.34'], log: () => {} });
  try {
    const s = await d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: readFileSync(join(dir, 'c.pem')) } });
    assert.equal(s.authorized, true, 'the certificate is checked against the host name');
    assert.match(await httpOver(s, 'peer.example'), /ok$/);
    assert.deepEqual(seen[0], { atyp: 1, dest: '93.184.216.34', port: dead });
    assert.equal(sni, 'peer.example');
    // no public address at all: WARP is not used (nothing private is dialed through a proxy)
    const d2 = createPeerDialer({ proxies: `warp://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), publicResolve: async () => ['10.1.2.3'], log: () => {} });
    await assert.rejects(d2.dial({ host: 'peer.example', port: dead }), (e) => e.code === 'ECONNREFUSED');
    assert.equal(seen.length, 1);
  } finally { srv.close(); tsrv.close(); }
});

test('#3934 not retried: a name that does not resolve, a private host; capped: no storm, a failed host held', async () => {
  let socksHits = 0;
  const { srv } = fakeSocks(() => { socksHits++; return null; }); const socksPort = await listen(srv);   // the proxy cannot reach it either
  const dead = await closedPort();
  const nx = (host, opts, cb) => { if (typeof opts === 'function') cb = opts; cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })); };
  try {
    const a = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: nx, log: () => {} });
    await assert.rejects(a.dial({ host: 'gone.example', port: 443 }), (e) => e.code === 'ENOTFOUND');
    const b = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, log: () => {} });
    await assert.rejects(b.dial({ host: '127.0.0.1', port: dead }), (e) => e.code === 'ECONNREFUSED');
    assert.equal(socksHits, 0);
    let now = 5_000_000;
    const c = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), nowMs: () => now, log: () => {}, limits: { hostPerMinute: 2, holdMs: 60000 } });
    await assert.rejects(c.dial({ host: 'far.example', port: dead }), (e) => e.code === 'ECONNREFUSED');
    assert.equal(socksHits, 1);
    await assert.rejects(c.dial({ host: 'far.example', port: dead }));
    assert.equal(socksHits, 1, 'held: not through the proxy again within FALLBACK_HOLD_MS');
    assert.deepEqual(c.status().unreachable.map((x) => x.peer), [`far.example:${dead}`]);
    now += 60001;
    await assert.rejects(c.dial({ host: 'far.example', port: dead })); assert.equal(socksHits, 2);
    now += 60001 - 1000;   // within the same minute window as the second try? per-host cap of 2 a minute
    const before = socksHits;
    now += 1000; await assert.rejects(c.dial({ host: 'far.example', port: dead }));
    assert.ok(socksHits - before <= 1);
    // a global cap: one fallback dial a minute in all
    const g = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), nowMs: () => now, log: () => {}, limits: { perMinute: 1 } });
    const h0 = socksHits;
    await assert.rejects(g.dial({ host: 'one.example', port: dead })); await assert.rejects(g.dial({ host: 'two.example', port: dead }));
    assert.equal(socksHits - h0, 1); assert.equal(g.status().counts.limited, 1);
    // off: never
    const o = createPeerDialer({ proxies: 'off', lookup: lookupTo(() => '127.0.0.1'), log: () => {} });
    const h1 = socksHits; await assert.rejects(o.dial({ host: 'x.example', port: dead })); assert.equal(socksHits, h1);
  } finally { srv.close(); }
});

test('#3934 the process path: fetch (undici connector) and the ws package both fall back', async () => {
  const web = http.createServer((q, r) => r.end(`via ${q.url}`));
  const wss = new WebSocketServer({ server: web }); wss.on('connection', (s) => s.send('hi'));
  const webPort = await listen(web);
  const { srv, seen } = fakeSocks(() => webPort); const socksPort = await listen(srv);
  const dead = await closedPort();
  const d = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), log: () => {} });
  try {
    void globalThis.fetch;
    const Agent = globalThis[Symbol.for('undici.globalDispatcher.1')].constructor;
    const r = await fetch(`http://peer.example:${dead}/identity`, { dispatcher: new Agent({ connect: d.connect }) });
    assert.equal(await r.text(), 'via /identity');
    assert.equal(seen.length, 1);
    const ws = new WebSocket(`ws://peer.example:${dead}/play`, { agent: dialerAgent(d, false) });
    const got = await new Promise((ok, no) => { ws.once('message', (m) => ok(String(m))); ws.once('error', no); });
    assert.equal(got, 'hi'); ws.close();
    assert.equal(seen.length, 2);
  } finally { srv.close(); wss.close(); web.closeAllConnections(); web.close(); }
});

test('#3934 auto: the local proxies that answer a SOCKS5 greeting, WARP from warp-cli first', async () => {
  const { srv } = fakeSocks(() => null); const p = await listen(srv);
  try {
    const found = await detectProxies({ env: {}, warpPort: async () => p, answers: async (h, port) => port === p || port === 9050 });
    assert.deepEqual(found.map((x) => x.id), [`warp://127.0.0.1:${p}`, 'tor://127.0.0.1:9050']);
    assert.equal(found[0].byName, false); assert.equal(found[1].byName, true);
  } finally { srv.close(); }
});

function makeCert() {
  const dir = mkdtempSync(join(tmpdir(), 'pd3934-'));
  try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=peer.example'], { stdio: 'ignore' }); }
  catch { return null; }
  return { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) };
}

test('#3934 nothing installed: another census node relays, TLS end to end; relays come before a local proxy; the door carries census endpoints only', async (t) => {
  const c = makeCert(); if (!c) { t.skip('no openssl'); return; }
  let sni = null;
  const tsrv = tls.createServer({ ...c, SNICallback: (n, cb) => { sni = n; cb(null, null); } }, (s) => { s.once('data', () => s.end('HTTP/1.1 200 OK\r\ncontent-length: 6\r\nconnection: close\r\n\r\nsigned')); });
  const tPort = await listen(tsrv);
  const dead = await closedPort();
  // the relay node: its door, carrying only peer.example:<dead> (a census endpoint), dialing it at the TLS server
  const relaySrv = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const wss = new WebSocketServer({ noServer: true });
  let carried = [];
  const door = createEgressRelay({ heldTarget: (h, p) => h === 'peer.example' && p === dead,
    dial: ({ host, port }) => new Promise((ok, no) => { carried.push(`${host}:${port}`); const s = net.connect(tPort, '127.0.0.1', () => ok(s)); s.once('error', no); }),
    askerOf: () => '198.51.100.7', limits: { perAsker: 2 }, ports: null, requireProof: false });   // kanban #4868: the open door's limits
  relaySrv.on('upgrade', (q, s, h) => { if (q.url.startsWith('/egress-relay')) door.handle(q, s, h, wss); else s.destroy(); });
  const rPort = await listen(relaySrv);
  const { srv: socks, seen } = fakeSocks(() => tPort); const socksPort = await listen(socks);
  try {
    const d = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), relays: (h, p) => (h === 'peer.example' ? [`http://127.0.0.1:${rPort}`] : []), log: () => {} });
    const s = await d.dial({ host: 'peer.example', port: dead, tls: true, tlsOptions: { ca: c.cert } });
    assert.equal(s.authorized, true, 'the target\'s own certificate, checked through the relay');
    assert.match(await httpOver(s, 'peer.example'), /signed$/);
    assert.equal(sni, 'peer.example'); assert.deepEqual(carried, [`peer.example:${dead}`]);
    assert.equal(seen.length, 0, 'the relay node first; the local proxy not touched');
    assert.equal(d.pathOf('peer.example', dead), `relay:127.0.0.1:${rPort}`);
    assert.equal(d.status().viaFallback[0].kind, 'relay');
    // a relay that cannot carry it (an older seat: 404) -> the next way, here the local proxy
    const d2 = createPeerDialer({ proxies: `tor://127.0.0.1:${socksPort}`, lookup: lookupTo(() => '127.0.0.1'), relays: () => [`http://127.0.0.1:${rPort}`], log: () => {} });
    const s2 = await d2.dial({ host: 'other.example', port: dead, tls: true, tlsOptions: { rejectUnauthorized: false } });
    // kanban #4371: the way is remembered only once an answer came back over it - this one was closed unread, so nothing is remembered
    s2.destroy(); assert.equal(seen.length, 1); assert.equal(d2.pathOf('other.example', dead), 'direct');
    // the door itself: not a census endpoint -> 404; a private host -> 400; over the per-asker cap -> 429
    const ask = (q) => new Promise((ok) => { const r = http.get({ host: '127.0.0.1', port: rPort, path: `/egress-relay?${q}`, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
      r.on('response', (x) => { x.resume(); ok(x.statusCode); }); r.on('upgrade', (x, sock) => { held.push(sock); ok(101); }); r.on('error', () => ok(0)); });
    const held = [];
    assert.equal(await ask('host=evil.example&port=443'), 404);
    assert.equal(await ask('host=127.0.0.1&port=22'), 400);
    assert.equal(await ask('host=192.168.1.1&port=443'), 400);
    assert.equal(await ask(`host=peer.example&port=${dead}`), 101);
    assert.equal(await ask(`host=peer.example&port=${dead}`), 101);
    assert.equal(await ask(`host=peer.example&port=${dead}`), 429);
    for (const x of held) x.destroy();
  } finally { tsrv.close(); socks.close(); relaySrv.closeAllConnections(); relaySrv.close(); }
});
