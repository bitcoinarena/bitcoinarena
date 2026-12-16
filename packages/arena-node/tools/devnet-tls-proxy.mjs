#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HTTPS AND WSS IN FRONT OF A DEVNET'S SEATS (kanban #5126): the login page and the page bundle allow `connect-src 'self' https: wss:` only, so
// a browser on a devnet whose seats answer plain http://127.0.0.1 stops at the login page's first step ("Finding nodes": every /bootstrap
// refused by the policy). With DEVNET_TLS_DIR set, devnet.mjs advertises each seat at wss://127.0.0.1:<port + DEVNET_TLS_OFFSET> (default 100)
// and starts this proxy: TLS there, plain HTTP and WebSocket to the seat. The certificate is the devnet's own (a CA made here, never a
// public one); every devnet process trusts it by NODE_EXTRA_CA_CERTS, a test browser by ignoring certificate errors in its own context.
//
//   node tools/devnet-tls-proxy.mjs cert <dir>                       makes <dir>/ca.pem, <dir>/cert.pem, <dir>/key.pem (kept if present)
//   node tools/devnet-tls-proxy.mjs serve <dir> <offset> <port,...>  serves https+wss on port+offset for each seat port (or port>front)
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [cmd, dir, a3, a4] = process.argv.slice(2);
const say = (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o }));

if (cmd === 'cert') {
  mkdirSync(dir, { recursive: true });
  const f = (n) => join(dir, n);
  if (existsSync(f('cert.pem')) && existsSync(f('key.pem')) && existsSync(f('ca.pem'))) { say({ step: 'cert', kept: dir }); process.exit(0); }
  const ssl = (...a) => execFileSync('openssl', a, { stdio: ['ignore', 'pipe', 'pipe'] });
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=Bitcoin Arena devnet CA (test only)', '-keyout', f('ca-key.pem'), '-out', f('ca.pem'),
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-keyout', f('key.pem'), '-out', f('cert.csr'));
  writeFileSync(f('cert.ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
  ssl('x509', '-req', '-in', f('cert.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca-key.pem'), '-CAcreateserial', '-days', '30', '-extfile', f('cert.ext'), '-out', f('cert.pem'));
  say({ step: 'cert', made: dir });
  process.exit(0);
}
if (cmd !== 'serve') { console.error('devnet-tls-proxy.mjs cert <dir> | serve <dir> <offset> <port,...>'); process.exit(2); }

// each item: a seat port (its front at port + offset) or "port>front" (a gateway's API, kanban #5126: the page asks no http:// gateway either)
const offset = Number(a3), pairs = String(a4 || '').split(',').filter(Boolean).map((x) => (x.includes('>') ? x.split('>').map(Number) : [Number(x), Number(x) + offset]));
// THE WHOLE CHAIN, LEAF THEN CA (measured on macOS: a client that trusts the CA through the user's trust settings finds no issuer for
// a lone leaf - Security framework answered CSSMERR_TP_NOT_TRUSTED for the leaf alone and "verification successful" for leaf + CA)
const tls = { cert: Buffer.concat([readFileSync(join(dir, 'cert.pem')), readFileSync(join(dir, 'ca.pem'))]), key: readFileSync(join(dir, 'key.pem')) };
for (const [port, front] of pairs) {
  const s = https.createServer(tls, (rq, rs) => {
    const up = http.request({ host: '127.0.0.1', port, method: rq.method, path: rq.url, headers: { ...rq.headers, 'x-forwarded-proto': 'https' } }, (r) => {
      rs.writeHead(r.statusCode, r.statusMessage, r.rawHeaders.reduce((o, v, i, a) => { if (i % 2 === 0) (o[v] = o[v] === undefined ? a[i + 1] : [].concat(o[v], a[i + 1])); return o; }, {}));
      r.pipe(rs);
    });
    up.on('error', (e) => { if (!rs.headersSent) rs.writeHead(502, { 'content-type': 'text/plain' }); rs.end(`devnet tls proxy: seat ${port}: ${e.message}`); });
    // DEVNET_TLS_DUMP=<dir> (kanban #5126): each POST to a path matching DEVNET_TLS_DUMP_PATHS (default /handout) kept as a file there, for a refusal
    // the seat logs without its body
    if (process.env.DEVNET_TLS_DUMP && rq.method === 'POST' && new RegExp(process.env.DEVNET_TLS_DUMP_PATHS || '^/handout').test(rq.url)) {
      const parts = []; rq.on('data', (c) => parts.push(c));
      rq.on('end', () => { try { const f = join(process.env.DEVNET_TLS_DUMP, `${Date.now()}-${port}${rq.url.replace(/[^\w.-]/g, '_').slice(0, 60)}`);
        writeFileSync(`${f}.bin`, Buffer.concat(parts)); writeFileSync(`${f}.headers.json`, JSON.stringify(rq.headers, null, 1)); } catch { /* a dump only */ } });
    }
    rq.pipe(up);
  });
  // A WEBSOCKET: the upgrade request written to the seat as it came, then both directions piped
  s.on('upgrade', (rq, sock, head) => {
    const c = net.connect(port, '127.0.0.1', () => {
      c.write(`${rq.method} ${rq.url} HTTP/1.1\r\n` + rq.rawHeaders.reduce((t, v, i, a) => (i % 2 === 0 ? `${t}${v}: ${a[i + 1]}\r\n` : t), '') + '\r\n');
      if (head && head.length) c.write(head);
      c.pipe(sock); sock.pipe(c);
    });
    c.on('error', () => sock.destroy()); sock.on('error', () => c.destroy());
  });
  s.listen(front, '127.0.0.1', () => say({ step: 'serving', seat: port, at: `https://127.0.0.1:${front}` }));
}
