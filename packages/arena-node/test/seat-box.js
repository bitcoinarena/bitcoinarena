// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE MORE ADDRESS OF A ROUND, IN FRONT OF A SEAT DAEMON (kanban #6091): every door is the daemon's behind it, GET /identity?nonce= is signed
// with `secret` (none: the box has no /identity; `relay`: the daemon is asked, so the box passes for it, kanban #3585), and `rows` may rewrite
// the entries of its GET /audit-run.
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { identityProofDigest } from '../src/server.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

export async function seatBox(port, { secret = null, relay = false, rows = null } = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://box');
    if (url.pathname === '/identity' && !relay) {
      if (!secret) { res.writeHead(404); return res.end(); }
      return res.end(JSON.stringify({ node: toHex(schnorr.getPublicKey(secret)),
        sig: toHex(schnorr.sign(identityProofDigest(fromHex(url.searchParams.get('nonce'))), secret)) }));
    }
    const parts = [];
    for await (const d of req) parts.push(d);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('x-') || k === 'content-type'));
    const r = await fetch(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers, ...(parts.length ? { body: Buffer.concat(parts) } : {}) });
    let body = Buffer.from(await r.arrayBuffer());
    if (rows && r.ok && url.pathname === '/audit-run') { const j = JSON.parse(body); body = JSON.stringify({ ...j, entries: rows(j.entries) }); }
    res.writeHead(r.status);
    res.end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { at: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) };
}
