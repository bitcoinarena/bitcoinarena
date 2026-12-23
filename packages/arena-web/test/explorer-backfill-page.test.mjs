// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALK BACK TAKES A BUSY WINDOW WHOLE: it read 200 orders a seat per 3 h window, and a busy day's window holds more - the rest was never
// stored, as the walk goes over each window once
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  // as D1: at most 100 bound parameters a query. SQLite takes thousands, so the stand-in has to refuse them itself
  const bound = (b) => { if (b.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${b.length} bound)`); return b; };
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...bound(st.b)) }),
    first: async () => db.prepare(sql).get(...bound(st.b)) ?? null, run: async () => db.prepare(sql).run(...bound(st.b)) }; return st; };
  return { db, env: { UMAMI_SEND: 'off', DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} } } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
const H = 3600000;

/** `n` orders, a second apart, five hours old unless said: past the minute's own read, inside the walk's first window. Two seats list them. */
function seats(t, n, age = 5 * H) {
  const at = Date.now() - age;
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

// the read binds each id twice to look for a payment at it: with more than 50 orders in one read D1 refused the query, the run stored nothing
// and the walk stood on that window for good
test('the minute\'s own read stores 60 orders: no query binds more than D1 takes', async (t) => {
  const { db, env } = store();
  seats(t, 60, H);
  t.mock.method(console, 'log', () => {});
  const waits = [];
  await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM txs').get().n, 60);
});

test('the marking routes take 500 keys under the same limit: both codes, taking marks back, marking by address', async (t) => {
  const { db, env } = store();
  const sha = (x) => createHash('sha256').update(x).digest('hex');
  Object.assign(env, { ADMIN_SHA256: sha('admin'), MARK_SHA256: sha('mark') });
  const post = (path, body, headers = {}) => worker.fetch(new Request(`https://x.example${path}`, { method: 'POST', headers, body: JSON.stringify(body) }), env, { waitUntil() {} });
  const keys = (from) => Array.from({ length: 500 }, (_, i) => hex(from + i));
  const marked = () => db.prepare('SELECT COUNT(*) AS n FROM marked').get().n;
  assert.equal((await post('/api/mark', { code: 'mark', kind: 'bot', keys: keys(1) })).status, 200);
  assert.equal((await post('/api/mark', { code: 'admin', kind: 'bot', keys: keys(1001) })).status, 200);
  assert.equal(marked(), 1000);
  assert.equal((await post('/api/mark', { code: 'admin', kind: 'none', keys: keys(1) })).status, 200);
  assert.equal(marked(), 500);
  db.prepare('INSERT INTO admin_ips (ip, at_ms) VALUES (?, ?)').run('192.0.2.7', Date.now());
  assert.equal((await post('/api/mark-ip', { kind: 'bot', keys: keys(2001) }, { 'cf-connecting-ip': '192.0.2.7' })).status, 200);
});

const run = async (env) => { const waits = []; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
const cursor = (db) => Number(db.prepare("SELECT v FROM state WHERE k = 'backfill'").get()?.v);

test('700 orders of one window: the walk stays on it until every seat\'s page is through, then goes on', async (t) => {
  const { db, env } = store();
  seats(t, 700);
  t.mock.method(console, 'log', () => {});
  await run(env);
  const held = cursor(db);
  await run(env);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM txs').get().n, 700);
  assert.equal(cursor(db), held - 3 * H);
});

test('a seat whose page is always full and never gets further holds the walk for 18 runs, not for good', async (t) => {
  const { db, env } = store();
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(String(url));
    if (!/\/guardian-3\/txs$/.test(u.pathname)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ txs: Array.from({ length: Number(u.searchParams.get('limit')) }, () => ({ storedMs: Number(u.searchParams.get('since')) + 1 })) }));
  });
  t.mock.method(console, 'log', () => {});
  await run(env);
  const held = cursor(db);
  for (let i = 2; i <= 17; i++) await run(env);
  assert.equal(cursor(db), held);
  await run(env);
  assert.equal(cursor(db), held - 3 * H);
});
