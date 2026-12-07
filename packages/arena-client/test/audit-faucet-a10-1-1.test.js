// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Audit faucet a10 r1-1 (gap in #3752, after #3323 / #126 / #233): #3752 reshapes each census node's own doors by type, but the /founding
// answer keeps `seated` entries that are objects and `codes` (and members `nodes`) entries whose `node` field is any value.
// paintFounding then runs String(x.node || x) and String(c.node) (String(m.node) for members) on them. A JSON object with its own
// "toString": 1 (no callable toString, the inherited valueOf gives no primitive) makes String() throw a TypeError inside read(): read()
// returns false and readHealth throws "the health read failed on the kept answers", so the explorer's /api/health copy is never written
// again while that one bonded node answers so (the live health page says "could not read the network").
// Safe: one node's odd /founding answer is that node's only; the copy is still built and stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHealth, HEALTH_DAILY } from '../../../src/website/explorer/health.js';

const K = (i) => String(i).padStart(2, '0').repeat(32);
const DAILY = { testnet: { node: ['https://s1.example/a'] } };
const NODES = [{ node: K(1), endpoint: 'wss://n1.example', roles: ['signer'] }, { node: K(3), endpoint: 'https://evil.example', roles: [] }];
const DOORS = {
  'https://s1.example/a/roles': { censusHeight: 120, nodes: NODES },
  'https://s1.example/a/fees': { tip: 157000 },
  'https://s1.example/a/federations': { federations: [{ federation: K(9), height: 5, status: 'OPEN', signers: [K(1)] }] },
  'https://n1.example/owner/version': { version: '2026.1.9', protocols: [16], machine: { id: 'm1' } },
  'https://evil.example/owner/version': { version: '2026.1.9', protocols: [16], machine: { id: 'm3' } },
};
// an object whose own toString is no function: String() of it throws (as #1671's { "toString": 0, "valueOf": 0 })
const ODD = { toString: 1 };
const CASES = [
  ['/founding seated [{ node: {toString:1} }]', { id: 'f1', seated: [{ node: ODD, position: 0 }], codes: [], ready: { cohort: { height: 3 } } }],
  ['/founding seated [{toString:1}]', { id: 'f1', seated: [ODD], codes: [] }],
  ['/founding codes [{ node: {toString:1} }]', { id: 'f1', seated: [K(3)], codes: [{ node: ODD }] }],
];
function network(body) {
  return async (url) => {
    const u = String(url), path = u.replace(/\?(?!members=1$).*$/, '');
    if (u === HEALTH_DAILY) return new Response(JSON.stringify(DAILY));
    if (path === 'https://evil.example/founding') return new Response(JSON.stringify(body));
    const b = DOORS[path];
    return b ? new Response(JSON.stringify(b)) : new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
const kv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

test('control: an ordinary /founding answer stores the health copy', async (t) => {
  t.mock.method(console, 'log', () => {});
  const EXPLORER = kv();
  await readHealth({ EXPLORER }, network({ id: 'f1', seated: [K(3)], codes: [{ node: K(3) }] }));
  assert.ok(EXPLORER.m.has('health'));
});
for (const [name, body] of CASES) {
  test(`one census node answering ${name} does not stop the health copy`, async (t) => {
    t.mock.method(console, 'log', () => {});
    const EXPLORER = kv();
    let err = null;
    try { await readHealth({ EXPLORER }, network(body)); } catch (e) { err = e; }
    console.error(`  MEASURED (${name}): readHealth ${err ? `threw: ${err.message}` : 'ok'}; copy stored: ${EXPLORER.m.has('health')}`);
    assert.equal(err, null, `one node's /founding answer stopped the health copy: ${err && err.message}`);
    assert.ok(EXPLORER.m.has('health'), 'no health copy was stored');
  });
}
