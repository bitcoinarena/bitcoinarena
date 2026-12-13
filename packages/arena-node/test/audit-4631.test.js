// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4631 (wf20 d0-update-installer 1): the seat's newest-release reader (release-latest.js, kanban #3971 `more`) asks two census nodes drawn at random
// for GET /release/latest.json and .sig on every read. ONE census node (any seat in the census) answers both with an endless body. SAFE:
// a latest.json (and its one-line signature) is small; the reader stops reading a node's answer past a small bound (as auto-update.js does
// for SHA256SUMS since #4194), and never hashes/verifies a body of many MiB on the seat's thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { latestReleaseReader } from '../src/release-latest.js';
import { sumsSigned } from '../../arena-installer/src/release-verify.js';

const MiB = 2 ** 20;

test('one census node answering GET /release/latest.json with an endless body is not buffered whole by the seat', async () => {
  const keys = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const hex = keys.map((k) => k.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex'));
  const keyset = { seq: 0, threshold: 2, keys: hex };
  const body = Buffer.from(JSON.stringify({ network: 'testnet4', version: '2026.2.1', tag: 'v2026.2.1', commit: 'ab'.repeat(20) }));
  const sig = sign(null, body, keys[0].privateKey).toString('base64');
  let pulled = 0;
  const HOSTILE_TOTAL = 160 * MiB;   // the test's own stop (a real peer streams until the 8 s timeout)
  const endless = () => {
    let sent = 0;
    return new Response(new ReadableStream({
      pull(c) { if (sent >= HOSTILE_TOTAL) { c.close(); return; } const n = MiB; sent += n; pulled += n; c.enqueue(new Uint8Array(n)); },
    }), { status: 200 });
  };
  const fetcher = async (u) => {
    if (u.startsWith('https://hostile.example/')) return endless();
    return new Response(u.endsWith('.sig') ? sig : body, { status: 200 });
  };
  let verifiedBytes = 0;
  const verify = (b, s) => { verifiedBytes = Math.max(verifiedBytes, b.length); return sumsSigned(b, s, null, keyset); };
  const r = latestReleaseReader({ url: 'https://site.example/release/latest.json', more: async () => ['https://hostile.example/release/latest.json'], fetcher, verify, random: () => 0 });
  const t0 = performance.now();
  const a = await r.read('2026.2.0');
  const ms = performance.now() - t0;
  assert.equal(a.latest && a.latest.version, '2026.2.1', 'the honest site\'s release is still offered');
  console.log(`hostile census node: ${Math.round(pulled / MiB)} MiB read from it, ${Math.round(verifiedBytes / MiB)} MiB handed to the signature check, read took ${Math.round(ms)} ms`);
  assert.ok(pulled <= 4 * MiB, `the seat read ${Math.round(pulled / MiB)} MiB of one census node's latest.json/.sig answers (a latest.json is a few KiB)`);
  assert.ok(verifiedBytes <= MiB, `the seat verified a ${Math.round(verifiedBytes / MiB)} MiB body against every release key on its thread`);
});
