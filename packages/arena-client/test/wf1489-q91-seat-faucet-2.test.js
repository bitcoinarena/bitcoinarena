// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 q91-seat-faucet-2 (explorer Worker /api/health copy, role: ONE seat of daily.json): #3323/#3752 reshape each node's answer by
// field type, but a seat's GET /rounds?next=8 rows are read with String() / Number() on their own fields. JSON can carry an object whose own
// "toString" (and "valueOf") is a number - {"toString":1,"valueOf":1} - and String()/Number() of it throws "Cannot convert object to primitive
// value". One seat that lists one round in the hour with id {"toString":1,"valueOf":1} makes readHealth throw (keepable runs outside read()'s
// catch), so the explorer's /api/health copy is not written again while that seat answers so.
// Safe: one seat's odd round row is that row only; the copy is still built and stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHealth, HEALTH_DAILY } from '../../../src/website/explorer/health.js';

const K = (i) => String(i).padStart(2, '0').repeat(32);
const DAILY = { testnet: { node: ['https://s1.example/a', 'https://s2.example/b'] } };
const NODES = [{ node: K(1), endpoint: 'wss://n1.example', roles: ['signer'] }];
const DOORS = {
  'https://s1.example/a/roles': { censusHeight: 120, nodes: NODES },
  'https://s2.example/b/roles': { censusHeight: 120, nodes: NODES },
  'https://s1.example/a/fees': { tip: 157000 },
  'https://s2.example/b/fees': { tip: 157000 },
  'https://n1.example/owner/version': { version: '2026.1.9', protocols: [16], machine: { id: 'm1' } },
};
const JUNK = { toString: 1, valueOf: 1 };
function network(evil) {
  return async (url) => {
    const u = String(url), path = u.replace(/\?.*/, '');
    if (u === HEALTH_DAILY) return new Response(JSON.stringify(DAILY));
    if (evil && u === 'https://s2.example/b/rounds?next=8') {
      const now = Date.now();
      return new Response(JSON.stringify({ nowMs: now, rounds: [{ id: JUNK, game: { id: 'ab'.repeat(32), name: 'x' }, entryOpen: true, startTimeMs: now, entryCloseMs: now + 600000, committeeTimeMs: now, federation: K(9) }] }));
    }
    const body = DOORS[path];
    return body ? new Response(JSON.stringify(body)) : new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
const kv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

for (const [name, evil] of [['no odd answer (control)', false], ['a round id {"toString":1,"valueOf":1}', true]]) {
  test(`one seat answering ${name} does not stop the health copy`, async (t) => {
    t.mock.method(console, 'log', () => {});
    const EXPLORER = kv();
    let err = null;
    try { await readHealth({ EXPLORER }, network(evil)); } catch (e) { err = e; }
    console.error(`  MEASURED (${name}): readHealth ${err ? `threw: ${err.message}` : 'ok'}; copy stored: ${EXPLORER.m.has('health')}`);
    assert.equal(err, null, `one seat's /rounds?next=8 row stopped the health copy: ${err && err.message}`);
    assert.ok(EXPLORER.m.has('health'), 'no health copy was stored');
  });
}
