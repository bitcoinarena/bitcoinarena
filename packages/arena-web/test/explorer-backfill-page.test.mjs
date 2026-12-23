// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALK BACK TAKES A BUSY WINDOW WHOLE: it read 200 orders a seat per 3 h window, and a busy day's window holds more - the rest was never
// stored, as the walk goes over each window once
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  return { db, env: { UMAMI_SEND: 'off', DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} } } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
const H = 3600000;

/** `n` orders, a second apart, five hours old: past the minute's own read, inside the walk's first window. Two seats list them. */
function seats(t, n) {
  const at = Date.now() - 5 * H;
  const rows = Array.from({ length: n }, (_, i) => ({ id: hex(i + 1), storedMs: at + i * 1000,
    detail: { known: true, storedAt: new Date(at + i * 1000).toISOString(), entry: { round: hex(100000 + i), app: 'btc-updown-15m', federation: 'fe', player: hex(50), stakeMsat: '100000' } } }));
  // as a seat pages: oldest first from `since`, at most `limit`
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(String(url));
    if (!/\/guardian-[12]\/txs$/.test(u.pathname)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ txs: rows.filter((r) => r.storedMs >= Number(u.searchParams.get('since'))).slice(0, Number(u.searchParams.get('limit'))) }));
  });
}

test('one run of the walk stores all 300 orders of a 3 h window', async (t) => {
  const { db, env } = store();
  seats(t, 300);
  t.mock.method(console, 'log', () => {});
  const waits = [];
  await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM txs').get().n, 300);
  assert.ok(Number(db.prepare("SELECT v FROM state WHERE k = 'backfill'").get().v) < Date.now() - 5 * H, 'the walk went on past the window');
});
