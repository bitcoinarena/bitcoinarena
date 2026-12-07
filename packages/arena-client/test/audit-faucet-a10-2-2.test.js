// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit faucet a10 round 2 #2 (P4 + P5, gap in #3323 / #3752 / #3043): #3752 reshapes one census node's GET /dashboard.json so that `settlements`
// is a list of objects, and #3043 bounds the answer to LIVE_BYTES (2 MiB). Inside that bound a list of 200,000 empty objects is 600 kB and
// passes both. The health read then takes the newest settlement over every node with Math.max(0, ...list) (network.js:805, and keepable at :132)
// - a spread of 200,000 arguments, past V8's argument stack: RangeError "Maximum call stack size exceeded". read() returns false, readHealth
// throws "the health read failed on the kept answers", and the explorer's /api/health copy is never written again while that one bonded node
// answers so (the live health page says it could not read the network).
// Safe: one node's long settlements list is that node's own answer only; the health copy is still built and stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHealth, HEALTH_DAILY } from '../../../src/website/explorer/health.js';
import { LIVE_BYTES } from '../../../src/arena-ui/health/network.js';

const K = (i) => String(i).padStart(2, '0').repeat(32);
const DAILY = { testnet: { node: ['https://s1.example/a'] } };
const NODES = [{ node: K(1), endpoint: 'wss://n1.example', roles: ['signer'] }, { node: K(3), endpoint: 'https://evil.example', roles: [] }];
const DOORS = {
  'https://s1.example/a/roles': { censusHeight: 120, nodes: NODES },
  'https://s1.example/a/fees': { tip: 157000 },
  'https://s1.example/a/federations': { federations: [{ federation: K(9), height: 5, status: 'OPEN', signers: [K(1)] }] },
  'https://n1.example/owner/version': { version: '2026.1.9', protocols: [16], machine: { id: 'm1' } },
  'https://n1.example/dashboard.json': { settlements: [{ madeMs: Date.now() - 60000 }] },
  'https://evil.example/owner/version': { version: '2026.1.9', protocols: [16], machine: { id: 'm3' } },
};
function network(evilDash) {
  return async (url) => {
    const u = String(url), path = u.replace(/\?(?!members=1$).*$/, '');
    if (u === HEALTH_DAILY) return new Response(JSON.stringify(DAILY));
    if (path === 'https://evil.example/dashboard.json') return new Response(evilDash);
    const b = DOORS[path];
    return b ? new Response(JSON.stringify(b)) : new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
const kv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

test('control: an ordinary /dashboard.json stores the health copy', async (t) => {
  t.mock.method(console, 'log', () => {});
  const EXPLORER = kv();
  await readHealth({ EXPLORER }, network(JSON.stringify({ settlements: [{ madeMs: Date.now() }] })));
  assert.ok(EXPLORER.m.has('health'));
});

test('one census node whose /dashboard.json lists 200,000 empty settlements (600 kB) does not stop the health copy', async (t) => {
  t.mock.method(console, 'log', () => {});
  const body = JSON.stringify({ settlements: new Array(200000).fill({}) });
  assert.ok(body.length < LIVE_BYTES, 'inside the #3043 answer bound');
  const EXPLORER = kv();
  let err = null;
  try { await readHealth({ EXPLORER }, network(body)); } catch (e) { err = e; }
  console.error(`  MEASURED: answer ${body.length} bytes (bound ${LIVE_BYTES}); readHealth ${err ? `threw: ${err.message}` : 'ok'}; copy stored: ${EXPLORER.m.has('health')}`);
  assert.equal(err, null, `one node's /dashboard.json stopped the health copy: ${err && err.message}`);
  assert.ok(EXPLORER.m.has('health'), 'no health copy was stored');
});
