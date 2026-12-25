// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALK BACK STOOD ON ONE WINDOW FOR AN HOUR AND NOBODY WAS TOLD (kanban #7021): only the Worker's own log said why. GET /api/reads says what each
// read last failed with, in how many runs in a row, and where the walk is
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const H = 3600000, DAY = 24 * H;
/** `broken.why` set: the look-up of a payment at an order's id fails with it, as D1 failed it. */
function store() {
  const db = new DatabaseSync(':memory:'), broken = { why: null };
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, go: (how) => { if (broken.why && /fed_txid IN/.test(sql)) throw new Error(broken.why); return db.prepare(sql)[how](...st.b); },
    all: async () => ({ results: st.go('all') }), first: async () => st.go('get') ?? null, run: async () => st.go('run') }; return st; };
  return { db, broken, env: { UMAMI_SEND: 'off', DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} } } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
/** Two seats list an order an hour old (the minute's read takes it) and one five hours old (the walk's first window). */
function seats(t) {
  const rows = [5 * H, H].map((age, i) => ({ id: hex(i + 1), storedMs: Date.now() - age,
    detail: { known: true, storedAt: new Date(Date.now() - age).toISOString(), entry: { round: hex(900 + i), app: 'btc-updown-15m', federation: 'fe', player: hex(50), stakeMsat: '100000' } } }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(String(url));
    if (!/\/guardian-[12]\/txs$/.test(u.pathname)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ txs: rows.filter((r) => r.storedMs >= Number(u.searchParams.get('since'))) }));
  });
  t.mock.method(console, 'log', () => {});
}
const run = async (env) => { const waits = []; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
const reads = async (env) => (await worker.fetch(new Request('https://x.example/api/reads'), env, { waitUntil() {} })).json();

test('a failing minute read and walk are said with their text and the runs in a row, and 0 once they work again', async (t) => {
  const { env, broken } = store();
  seats(t);
  broken.why = 'D1_ERROR: too many SQL variables';
  for (let i = 0; i < 3; i++) await run(env);
  const bad = await reads(env);
  for (const what of ['orders', 'walk']) {
    assert.equal(bad.reads[what].runs, 3, what);
    assert.equal(bad.reads[what].why, 'D1_ERROR: too many SQL variables', what);
    assert.ok(bad.now - bad.reads[what].at < 60000, what);
  }
  assert.deepEqual(bad.walk, { at: null, lo: null, done: false });
  broken.why = null;
  await run(env);
  const good = await reads(env);
  assert.deepEqual([good.reads.orders.runs, good.reads.walk.runs], [0, 0]);
  assert.equal(good.reads.orders.why, 'D1_ERROR: too many SQL variables', 'the last failure stays to be read');
  assert.ok(good.walk.at < Date.now() - 5 * H && good.walk.done === false, 'the walk went on past its window');
});

test('the walk that reached its 14 days says done; nothing failed: nothing said', async (t) => {
  const { env, db } = store();
  seats(t);
  db.prepare("INSERT INTO state (k, v) VALUES ('backfill', ?)").run(String(Date.now() - 15 * DAY));
  await run(env);
  const r = await reads(env);
  assert.equal(r.walk.done, true);
  assert.deepEqual(r.reads, {});
});
