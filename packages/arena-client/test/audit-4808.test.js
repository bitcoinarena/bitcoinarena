// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4808 (wf20 c2-page-faucet #1) (P4/P8, gap in #3323 / #3752 / #4218 / #4366 for the SEATS' OWN doors): #3752 reshapes each census node's own doors
// (NODE_DOORS), but the doors the health read asks of the listed seats (daily.json's node list) - /census-key, /fees, /federations, /reserves,
// /funding, /capacity, /network-games - go through best(), whose score functions run Number() / .map on the seat's raw body, and the winning
// answer is painted as sent. ONE listed seat answering
//   GET /census-key { failing: { epochs: 9, since: {"toString":1,"valueOf":1} } }   -> censusKeyFact's `${f.since}` throws (its 9 epochs win best())
//   GET /fees       { tip: {"toString":1,"valueOf":1} }                              -> best()'s score Number(b.tip) throws
//   GET /federations { federations: "x" }                                             -> best()'s score ("x").map throws
// makes read() return false; readHealth throws "the health read failed on the kept answers" and the explorer's /api/health copy is never
// written again while that one seat answers so (the live Network health page says "could not read the network").
// Safe: one seat's malformed answer is that seat's own bad answer; the copy is still built and stored from the other seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHealth, HEALTH_DAILY } from '../../../src/website/explorer/health.js';

const K = (i) => String(i).padStart(2, '0').repeat(32);
const DAILY = { testnet: { node: ['https://s1.example/a', 'https://s2.example/b'] } };
const NODES = [{ node: K(1), endpoint: 'wss://n1.example', roles: ['signer'] }];
const HONEST = {
  '/roles': { censusHeight: 120, nodes: NODES },
  '/fees': { tip: 157000 },
  '/federations': { federations: [{ federation: K(9), height: 5, status: 'OPEN', signers: [K(1)] }] },
  '/census-key': { failing: { epochs: 0 } },
};
const NODE = {
  'https://n1.example/owner/version': { version: '2026.2.0', protocols: [16], machine: { id: 'm1' } },
  'https://n1.example/dashboard.json': { settlements: [{ madeMs: Date.now() - 60000 }] },
};
function network(evil) {
  return async (url) => {
    const u = String(url), path = u.replace(/\?(?!members=1$).*$/, '');
    if (u === HEALTH_DAILY) return new Response(JSON.stringify(DAILY));
    for (const [base, doors] of [['https://s1.example/a', HONEST], ['https://s2.example/b', { ...HONEST, ...evil }]]) {
      if (path.startsWith(base + '/')) { const b = doors[path.slice(base.length)]; return b ? new Response(JSON.stringify(b)) : new Response('{"why":"no"}', { status: 404 }); }
    }
    const b = NODE[path];
    return b ? new Response(JSON.stringify(b)) : new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
const kv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };
const BROKEN = { toString: 1, valueOf: 1 };

async function run(evil) {
  const EXPLORER = kv();
  let err = null;
  try { await readHealth({ EXPLORER }, network(evil)); } catch (e) { err = e; }
  return { err, stored: EXPLORER.m.has('health') };
}

test('control: two honest seats store the health copy', async (t) => {
  t.mock.method(console, 'log', () => {});
  const r = await run({});
  assert.equal(r.err, null); assert.ok(r.stored);
});

for (const [name, evil] of [
  ['/census-key failing.since an object with a broken toString', { '/census-key': { failing: { epochs: 9, since: BROKEN } } }],
  ['/fees tip an object with a broken toString', { '/fees': { tip: BROKEN } }],
  ['/federations federations a string', { '/federations': { federations: 'x' } }],
]) {
  test(`one listed seat's ${name} does not stop the health copy`, async (t) => {
    t.mock.method(console, 'log', () => {});
    const r = await run(evil);
    console.error(`  MEASURED (${name}): readHealth ${r.err ? `threw: ${r.err.message}` : 'ok'}; copy stored: ${r.stored}`);
    assert.equal(r.err, null, `one seat's ${name} stopped the health copy: ${r.err && r.err.message}`);
    assert.ok(r.stored, 'no health copy was stored');
  });
}
