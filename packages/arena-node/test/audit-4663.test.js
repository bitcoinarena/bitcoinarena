// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4663 (audit wf20 d0-seat-hosting 1): a drawn prober (and a /hosting/test runner) reads the tested node's answers whole.
// SAFE BEHAVIOUR: runHostingTest reads a subject's /identity answer only up to a small cap, and its /hosting/client (and /asset/) answers
// only up to MAX_ASSET_BYTES (64 MiB, the most a seat hosts for one file) - a bonded seat that is the subject of the daily hosting test (or any
// node key asking GET /hosting/test) cannot make an honest prober buffer an unbounded body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { signHostingReady } from '../../arena-protocol/src/hosting.js';
import { servedHeader, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';
import { runHostingTest } from '../src/hosting-test.js';
import { probeBytes } from '../src/hosting-doors.js';

const MiB = 1024 * 1024;
// the fixture's stream reads one 1 MiB chunk ahead of the reader, so `pulled` may pass a cap by that one chunk (kanban #4663)
const AHEAD = MiB;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const nodeSecret = new Uint8Array(32).fill(0x31), proberSecret = new Uint8Array(32).fill(0x32);
const node = toHex(schnorr.getPublicKey(nodeSecret)), prober = toHex(schnorr.getPublicKey(proberSecret));
const signNode = (d) => schnorr.sign(d, nodeSecret), signProber = (d) => schnorr.sign(d, proberSecret);
const client = Buffer.from('<!doctype html><title>x</title>');
const clientHash = createHash('sha256').update(client).digest('hex');
const game = { id: 'ab'.repeat(32), clients: [clientHash] };

// a body of `total` bytes, counted as the reader pulls it
function endless(total, counter) {
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= total) { c.close(); return; }
      const b = new Uint8Array(MiB).fill(0x20); sent += b.length; counter.pulled = sent; c.enqueue(b);
    },
  });
}

function hostileNode({ identityBytes = 0, clientBytes = 0 }, counters) {
  return async (url) => {
    const u = new URL(url);
    if (u.pathname === '/identity') {
      if (identityBytes) return new Response(endless(identityBytes, counters.identity), { status: 200, headers: { 'content-type': 'application/json' } });
      const nonce = fromHex(u.searchParams.get('nonce'));
      const sig = signNode(taggedHash('ARENA/v1/NodeIdentityProof', nonce));
      return Response.json({ node, sig: toHex(sig) });
    }
    if (u.pathname === '/hosting/ready') {
      return Response.json(signHostingReady({ node, round: '00'.repeat(32), game: game.id, client: clientHash, nonce: u.searchParams.get('nonce'), time: Math.floor(Date.now() / 1000) }, signNode));
    }
    if (u.pathname === '/hosting/probe') {
      return new Response(probeBytes(fromHex(u.searchParams.get('seed')), Number(u.searchParams.get('n'))), { status: 200 });
    }
    if (u.pathname === '/hosting/client') {
      const h = fromHex(clientHash);
      const sh = servedHeader({ kind: SERVED_KIND.ASSET, subject: h, bodyHash: h, time: Math.floor(Date.now() / 1000), nodeKey: fromHex(node), sign: signNode });
      return new Response(endless(clientBytes, counters.client), { status: 200, headers: { [SERVED_HEADER]: sh } });
    }
    return new Response('no', { status: 404 });
  };
}

test('a tested node\'s /identity answer is read only up to a small cap', async () => {
  const counters = { identity: { pulled: 0 }, client: { pulled: 0 } };
  const r = await runHostingTest({ base: 'http://127.0.0.1:1', subject: node, prober, sign: signProber, verify, game, allowHttp: true, n: 64 * 1024,
    fetchFn: hostileNode({ identityBytes: 48 * MiB }, counters) });
  console.log(`identity: step ${r.step}, the prober pulled ${counters.identity.pulled / MiB} MiB of the node's /identity answer`);
  assert.equal(r.passed, false);
  assert.ok(counters.identity.pulled <= MiB + AHEAD, `the prober read ${counters.identity.pulled / MiB} MiB of one /identity answer`);
});

test('a tested node\'s /hosting/client answer is read only up to MAX_ASSET_BYTES', async () => {
  const counters = { identity: { pulled: 0 }, client: { pulled: 0 } };
  const r = await runHostingTest({ base: 'http://127.0.0.1:1', subject: node, prober, sign: signProber, verify, game, allowHttp: true, n: 64 * 1024,
    fetchFn: hostileNode({ clientBytes: 160 * MiB }, counters) });
  console.log(`client: step ${r.step} (${r.why}), the prober pulled ${counters.client.pulled / MiB} MiB of the node's /hosting/client answer`);
  assert.equal(r.passed, false);
  assert.equal(r.step, 4);
  assert.ok(counters.client.pulled <= 64 * MiB + MiB + AHEAD, `the prober read ${counters.client.pulled / MiB} MiB of one /hosting/client answer`);
});
