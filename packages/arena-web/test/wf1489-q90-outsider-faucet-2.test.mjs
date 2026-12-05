// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-outsider-faucet-2 (site Worker, role: a stranger who only knows https://bitcoinarena.io/api/night): GET /api/night (Testnet Night's
// live count; on unless the KV key `night` says off) asks all three season seats GET /rounds?next=1 on EVERY request. Its `cache-control: public,
// max-age=30` is only a header - a Worker's own answer is not kept by Cloudflare's cache, nothing is kept in the isolate, and there is no per-caller
// bound - so one stranger's loop (any query string, any address) is multiplied 3x onto guardian-1..3 without limit (P5; the mirror of #2697 / #1680,
// where the explorer's and the season board's reads were bounded and kept, #1703/#1768).
// Safe: 50 requests within a few seconds make a bounded number of seat reads - here at most a few rounds of the three seats (9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../src/website/worker.js';

test('#1489 q90-outsider-faucet-2: a stranger\'s GET /api/night loop is not multiplied onto the seats without bound', async () => {
  const real = globalThis.fetch;
  let seatReads = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/rounds?next=1')) { seatReads++; return new Response(JSON.stringify({ rounds: [{ phase: 'open', joined: 2, playing: 0 }] })); }
    return new Response('{}', { status: 404 });
  };
  const env = { CHAIN: { get: async () => null, put: async () => {} }, ASSETS: { fetch: async () => new Response('x') } };
  const statuses = [];
  try {
    for (let i = 0; i < 50; i++) {
      const r = await worker.fetch(new Request(`https://bitcoinarena.io/api/night?x=${i}`, { headers: { 'cf-connecting-ip': '203.0.113.7' } }), env, { waitUntil: () => {} });
      statuses.push(r.status);
    }
  } finally { globalThis.fetch = real; }
  console.log('  MEASURED: 50 GET /api/night from one address ->', seatReads, 'seat reads; statuses', JSON.stringify([...new Set(statuses)]));
  assert.ok(seatReads <= 9, `one caller's 50 requests made ${seatReads} reads of the seats`);
});
