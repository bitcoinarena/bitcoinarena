// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91-seat-faucet-1 (site Worker, role: ONE of the three season seats): GET /api/night (Testnet Night's live count) reads every
// seat's GET /rounds?next=1 and takes the middle count (#2698). Each seat's `rounds` array is checked to be an array, but its elements are not:
// counts are computed OUTSIDE the per-seat allSettled, so one seat's `rounds: [null]` throws at r.phase and the whole count answers 503
// "no seat answered" while the two honest seats answered.
// Safe: one seat's junk element drops that seat (or that element); the two honest seats' count is shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../src/website/worker.js';

test('#1489 q91-seat-faucet-1: one seat\'s null round row does not take the Testnet Night count down', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/guardian-1/rounds')) return new Response(JSON.stringify({ rounds: [null] }));
    return new Response(JSON.stringify({ rounds: [{ phase: 'open', joined: 3, playing: 0 }, { phase: 'playing', joined: 2, playing: 2 }] }));
  };
  const env = { CHAIN: { get: async () => null, put: async () => {} }, ASSETS: { fetch: async () => new Response('x') } };
  let r, body;
  try {
    r = await worker.fetch(new Request('https://bitcoinarena.io/api/night'), env, { waitUntil: () => {} });
    body = await r.json();
  } finally { globalThis.fetch = real; }
  console.log('  MEASURED /api/night:', r.status, JSON.stringify(body));
  assert.equal(r.status, 200, 'one seat\'s [null] row made the live count answer 503 although two seats answered');
  assert.equal(body.ok, true);
  assert.equal(body.joined, 5);
});
