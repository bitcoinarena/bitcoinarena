// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r41-faucet-1 (explorer Worker, role: ONE seat operator of the fourteen): readMetrics() stores the whole minute's figures as ONE D1
// state row ('metrics'), and that row carries readContributions()' agreements, built from every seat's GET /contribution-shares rows as sent -
// no size bound, no quorum (unlike byQuorum for the reserve and referral figures and SEAT_FIELD_MOST for an order's per-seat fields, #4097).
// One seat answering a share row with a 2.1 MB field (its answer far below SEAT_ANSWER_MAX) makes the row larger than D1 takes: statePut
// throws, readMetrics throws, and the reserve, the referral fees and the reserve figures of /metrics and /api/metrics are never stored again
// (on a fresh store: null; with a kept copy: frozen) for as long as that seat answers so (P5 + P4).
// Safe: one seat's oversized contribution row does not stop the metrics the seats agree on from being stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const D1_MOST = 2000000;   // Cloudflare D1: maximum string, BLOB or row size
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const tooBig = (b) => b.some((v) => typeof v === 'string' && Buffer.byteLength(v) > D1_MOST);
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null,
    run: async () => { if (tooBig(st.b)) throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG'); return db.prepare(sql).run(...st.b); } }; return st; };
  const batch = async (l) => { db.exec('BEGIN'); try { for (const s of l) await s.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
  return { db, env: { DB: { prepare, batch }, EXPLORER: { get: async () => null, put: async () => {} }, UMAMI_SEND: 'off' } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const FED = hex(0xfed), HONEST = hex(0xaa01), MINE = hex(0xbad1);
const honestShare = { recipient: HONEST, shareBps: 250, milestone: 'T1' };

async function minute(env, answer) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url), seat = u.pathname.split('/')[1];
    const a = answer(seat, u); if (a) return a;
    if (u.pathname.endsWith('/contribution-shares')) return ok({ height: 120000, shares: [honestShare] });
    if (u.pathname.endsWith('/reserves')) return ok({ federations: [{ federationId: FED, heldMsat: '5000000' }] });
    if (u.pathname.endsWith('/referral-fees')) return ok({ sites: [], programs: [] });
    if (u.pathname.endsWith('/txs')) return ok({ txs: [] });
    if (u.pathname.endsWith('/payments')) return ok({ seat: hex(1), gifts: [], items: [] });
    return ok({});
  };
  try { let done; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => { done = p; } }); await done; } finally { globalThis.fetch = real; }
}
const metricsOf = async (env) => (await worker.fetch(new Request('https://explorer.bitcoinarena.io/api/metrics'), env, { waitUntil: () => {} })).json();

test('r41-faucet-1 (3): one seat\'s oversized share row does not stop the metrics being stored', async () => {
  const { env, db } = store();
  await minute(env, (seat, u) => (seat === 'fed2-7' && u.pathname.endsWith('/contribution-shares')
    ? ok({ height: 120000, shares: [honestShare, { recipient: MINE, shareBps: 1, note: 'x'.repeat(2100000) }] }) : null));
  const kept = db.prepare("SELECT length(v) AS n FROM state WHERE k = 'metrics'").get();
  const m = await metricsOf(env);
  console.log('  MEASURED metrics row after one seat sent a 2.1 MB share row:', JSON.stringify({ stored: kept ? kept.n : null, reserve: m.reserve }));
  assert.ok(kept, 'the minute\'s metrics are stored');
  assert.equal(m.reserve && m.reserve.msat, '5000000', 'the reserve all seats agree on is shown');
});
