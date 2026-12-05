// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91-seat-faucet-3 (explorer Worker, role: ONE seat of fourteen): the Metrics page's figures (reserve, websites' referral fees)
// and the reserve history are kept readings, rebuilt by byQuorum / medians so that one seat cannot set them (#1534 ... #2059, #2286). But a
// seat's rows are still read with Number() / Date.parse() on their own fields: JSON can carry an object whose own "toString" and "valueOf"
// are numbers - {"toString":1,"valueOf":1} - and Number()/Date.parse() of it throws "Cannot convert object to primitive value".
//   (a) one seat's GET /referral-fees programs: [{ site, name, atMs: <that object> }] -> programOf throws, readMetrics throws (metricsError),
//       the kept Metrics figures are never replaced while that seat answers so;
//   (b) one history seat's GET /reserves?all=1 paidIn: [{ at: <that object> }] -> readReserveHistory throws, the reserve history is frozen.
// Safe: one seat's odd row is skipped; the figures every other seat agrees on are read and stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../src/website/explorer/worker.js';

const JUNK = { toString: 1, valueOf: 1 };
const FED = 'fe'.repeat(32);
function fakeDb() {
  const state = new Map();
  const stmt = (sql) => {
    let args = [];
    const s = {
      bind: (...a) => { args = a; return s; },
      all: async () => ({ results: [] }),
      first: async () => (/SELECT v FROM state WHERE k = \?/.test(sql) ? (state.has(args[0]) ? { v: state.get(args[0]) } : null) : null),
      run: async () => { if (/^INSERT INTO state \(k, v\)/.test(sql) && !/-claim/.test(String(args[0]))) state.set(args[0], args[1]); return { meta: { changes: 1 } }; },
    };
    return s;
  };
  return { state, prepare: stmt, batch: async (list) => Promise.all(list.map((x) => x.run())) };
}
function seats(evil) {
  return async (url) => {
    const u = String(url);
    const g1 = u.includes('/guardian-1/');
    if (/\/reserves\?all=1$/.test(u)) return new Response(JSON.stringify({ federations: [{ federationId: FED, heldMsat: '5000', paidIn: [{ at: new Date(Date.now() - 86400000).toISOString(), amountMsat: '5000' }, ...(g1 && evil === 'history' ? [{ at: JUNK, amountMsat: '1' }] : [])] }] }));
    if (/\/reserves$/.test(u)) return new Response(JSON.stringify({ federations: [{ federationId: FED, heldMsat: '5000' }] }));
    if (/\/referral-fees$/.test(u)) return new Response(JSON.stringify({ sites: [{ site: 'example.org', msat: '1000', payouts: 1 }],
      programs: [{ site: 'example.org', name: 'Example', atMs: 1 }, ...(g1 && evil === 'metrics' ? [{ site: 'other.org', name: 'x', atMs: JUNK }] : [])] }));
    return new Response(JSON.stringify({ why: 'no such door here' }), { status: 404 });
  };
}
async function runPoll(evil) {
  const real = globalThis.fetch, log = console.log;
  globalThis.fetch = seats(evil); console.log = () => {};
  const env = { DB: fakeDb(), UMAMI_SEND: 'off' };
  try {
    const waits = [];
    await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  } finally { globalThis.fetch = real; console.log = log; }
  return env.DB.state;
}

for (const [name, evil, key] of [['control', null, 'metrics'], ['(a) a program atMs {"toString":1,"valueOf":1}', 'metrics', 'metrics'],
  ['control', null, 'reserve-history'], ['(b) a paidIn at {"toString":1,"valueOf":1}', 'history', 'reserve-history']]) {
  test(`#1489 q91-seat-faucet-3 ${name}: the explorer's ${key} reading is still stored`, async () => {
    const state = await runPoll(evil);
    const v = state.has(key) ? JSON.parse(state.get(key)) : null;
    console.error(`  MEASURED (${name}): state '${key}' ${v ? 'stored' : 'NOT stored'}${v && v.reserve ? ` reserve ${v.reserve.msat}` : ''}${v && v.days ? ` days ${v.days.length}` : ''}`);
    assert.ok(v, `one seat's row stopped the explorer's ${key} reading from being stored`);
  });
}
