// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r100 (find-only): GET /hosting/probe answers one probe at a time (PROBE_AT_ONCE_KEYED = 1) and streams with backpressure, but
// nothing ends a probe whose reader stopped reading: Node's requestTimeout covers the request, not the answer, and the server sets no socket
// timeout. ONE census key (any bonded node: a single seat) asks once and never reads - the line stays held for good, and every drawn prober of
// the day gets 429 "sending another probe now" at every retry, so the node fails its daily hosting test (§25B.6) and loses hosting standing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { signHostingProbeAsk } from '../../arena-protocol/src/hosting-standing.js';
import { createHostingDoors } from '../src/hosting-doors.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (i) => new Uint8Array(32).fill(i);
const keyOf = (i) => toHex(schnorr.getPublicKey(secretOf(i)));
const signer = (i) => (d) => schnorr.sign(d, secretOf(i));
const MiB = 1024 * 1024;

test('r100-h2h-2: a probe reader that never reads does not hold the probe line past the bandwidth test\'s own time', async () => {
  const node = schnorr.getPublicKey(secretOf(0x31));
  const census = new Set([keyOf(0x32), keyOf(0x33)]);
  const now = Date.now();
  const doors = createHostingDoors({ roundOf: () => null, hosted: new Map(), committeeOf: () => null, nodePubkey: node, sign: signer(0x31), nowMs: () => now,
    verify, isCensusKey: (k) => census.has(k) });
  const srv = createServer((req, res) => { const u = new URL(req.url, 'http://x'); doors.probe(req, res, Object.fromEntries(u.searchParams)); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = srv.address().port, base = `http://127.0.0.1:${port}`;
  const q = (i, n) => new URLSearchParams(signHostingProbeAsk({ subject: node, seed: '5e'.repeat(32), n, prober: keyOf(i), atMs: now }, signer(i)));
  let holder;
  try {
    // the holder: asks for 16 MiB, takes the headers, then never reads another byte (socket paused), never closes
    await new Promise((ok, no) => {
      holder = httpRequest({ host: '127.0.0.1', port, path: `/hosting/probe?${q(0x33, 16 * MiB)}` }, (res) => { res.pause(); res.socket.pause(); ok(); });
      holder.on('error', no); holder.end();
    });
    // 16 MiB at the 20 Mbit/s floor is 6.4 s; wait well past it (and past the 20 s retry-after the door tells the honest prober)
    await new Promise((ok) => setTimeout(ok, 25000));
    const honest = await fetch(`${base}/hosting/probe?${q(0x32, 1000)}`);
    console.log(`honest prober after 25 s: ${honest.status} ${honest.status === 200 ? '' : await honest.text()}`);
    assert.equal(honest.status, 200, 'a reader stalled for 25 s must not still hold the only probe line');
  } finally { try { holder && holder.destroy(); } catch { /* gone */ } srv.closeAllConnections(); srv.close(); }
});
