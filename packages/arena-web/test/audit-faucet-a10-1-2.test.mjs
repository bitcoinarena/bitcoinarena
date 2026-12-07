// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit faucet a10 r1-2 (P5, a gap in #2540 / #2758 / #2985): GET /api/recent (and /, which builds the same page) hides marked rows by default
// (filterSql: NOT EXISTS (marked m WHERE m.key = txs.id OR m.key = lower(json_extract(txs.json, '$.entry.player')))). #2985 gave every filter an
// index and #2540 bounds the TOTAL to 32 filters a minute, but the page query itself still walks the filter's index newest first until it has
// limit + 1 UNMARKED rows, a json_extract over each row's whole stored json (14.5 KB on average, #1459) on the way. Our bots' orders are the
// marked ones and most of the orders held; an app (or the whole list) whose newer rows are bot rows is walked to its end on every request,
// uncached (each query string a new URL, max-age only a header). A stranger's loop of GET /api/recent?app=<bot-heavy app>&limit=1000&n=<i>
// costs the table's whole bot partition per request, and that cost grows with every bot order kept.
// Safe: one page request's work does not grow with the number of marked rows the table holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store(botRows) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  // json_extract counted: each call is one row's stored json parsed by the page query
  const count = { n: 0 };
  db.function('json_extract', { deterministic: true }, (j, p) => { count.n++; try { let v = JSON.parse(j); for (const k of String(p).replace(/^\$\./, '').split('.')) v = v == null ? null : v[k];
    return v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v; } catch { return null; } });
  const seen = { sql: [] };
  const prepare = (sql) => { seen.sql.push(sql); const st = { b: [], bind: (...b) => { st.b = b; return st; },
    all: async () => ({ results: db.prepare(sql).all(...st.b) }), first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  const kv = new Map();
  const put = db.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms, kind) VALUES (?, ?, 'btc-updown', ?, ?, 'ACCEPTED', 'h', ?, 0, 'order')`);
  const mark = db.prepare("INSERT INTO marked (key, kind, at_ms) VALUES (?, 'bot', 0)");
  const bots = Array.from({ length: 10 }, (_, i) => (0xb07 * 16 + i).toString(16).padStart(64, '0'));
  for (const k of bots) mark.run(k);   // the bots' player keys are marked (mark-entries / mark-bot)
  const fed = 'f'.repeat(64);
  for (let i = 1; i <= botRows; i++) put.run((0xa000000 + i).toString(16).padStart(64, 'a'), (0xb000000 + (i >> 3)).toString(16).padStart(64, 'b'), fed, Date.UTC(2026, 10, 2) + i * 1000,
    JSON.stringify({ entry: { player: bots[i % bots.length], stakeMsat: '100000' }, pad: 'x'.repeat(200) }));
  // the facets are kept (the minute's read), so only the page query and its total read txs
  db.prepare("INSERT INTO state (k, v) VALUES ('facets', ?)").run(JSON.stringify({ apps: [], kinds: [], feds: [], total: botRows }));
  return { count, seen, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } },
    ASSETS: { fetch: async () => new Response('<html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) },
    EXPLORER: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } } };
}

async function pageCost(botRows) {
  const { env, count } = store(botRows);
  const get = (qs) => worker.fetch(new Request(`https://explorer.bitcoinarena.io/api/recent?${qs}`), env, { waitUntil: () => {} });
  // the minute's 32 kept totals filled first (#2540 allows that), so the requests below run only the page query
  for (let i = 0; i < 32; i++) assert.equal((await get(`app=other-${i}`)).status, 200);
  count.n = 0;
  const N = 5;
  for (let i = 0; i < N; i++) {
    const r = await get(`app=btc-updown&limit=1000&n=${i}`);   // a fresh URL each time
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.txs.length, 0, 'every row is a bot row: the page is empty');
    assert.equal(j.total, null, 'the total is past its budget (#2540): only the page query reads txs');
  }
  return count.n / N;
}

test('audit faucet a10-1-2: a page of /api/recent does not walk every marked (bot) row of its filter on each request', async () => {
  const small = await pageCost(2000), big = await pageCost(8000);
  console.log('  MEASURED:', JSON.stringify({ jsonExtractPerRequest: { botRows2000: small, botRows8000: big } }));
  // the work of one request must not grow with the bot rows kept: 4x the marked rows, about 4x the stored json parsed per request on BASE
  assert.ok(big === 0 || big < small * 2, `one /api/recent request parses ${small} stored rows at 2,000 bot rows and ${big} at 8,000: it walks every marked row`);
  assert.ok(big <= 2 * 1001, `one /api/recent request parsed ${big} stored rows for a page of at most 1,001`);
});
