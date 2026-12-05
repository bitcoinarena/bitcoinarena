// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90 fix-bypass 1 (P5, a way round #2758 / #2985): those fixes gave every single filter of GET /api/recent (q, fed, app, kind) an index, so a
// filter that matches nothing reads nothing. Two filters together still walk: SQLite takes ONE index, and with ?kind=order&app=<no such app> it reads
// txs through txs_kind_stored (kind = 'order' - nearly every row) and compares app on each, newest first, looking for 201 matches that never come.
// The same with ?fed=<the live federation id, public on every row>&app=<no such app> (txs_fed_stored). Each fresh app value is a fresh URL; past the
// minute's 32 kept totals (#2540) only this page query runs - one walk over every order per request, from a stranger, no key.
// Safe: a fresh non-matching filter does not make the page query read (far) more rows than it can answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const ROWS = 2000, FED = 'f'.repeat(64);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const seen = { sql: [] };
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; },
    all: async () => { seen.sql.push({ sql, b: st.b }); return { results: db.prepare(sql).all(...st.b) }; }, first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  const kv = new Map();
  const put = db.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms, kind) VALUES (?, ?, 'nextblock', ?, ?, 'ACCEPTED', 'h', ?, 0, 'order')`);
  for (let i = 1; i <= ROWS; i++) put.run((0xa000000 + i).toString(16).padStart(64, 'a'), (0xb000000 + (i >> 1)).toString(16).padStart(64, 'b'), FED, Date.UTC(2026, 10, 2) + i,
    JSON.stringify({ entry: { player: (0xc000000 + i).toString(16).padStart(64, 'c'), stakeMsat: '100000' } }));
  return { db, seen, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } },
    ASSETS: { fetch: async () => new Response('<html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) },
    EXPLORER: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } } };
}

for (const [name, extra] of [['kind=order', 'kind=order'], [`fed=<live federation>`, `fed=${FED}`]]) test(`n90-fixbypass-1: /api/recent?${name}&app=<fresh> does not walk every order per request`, async () => {
  const { db, env, seen } = store();
  const get = (app) => worker.fetch(new Request(`https://explorer.bitcoinarena.io/api/recent?${extra}&app=${app}`), env, { waitUntil: () => {} });
  for (let i = 0; i < 32; i++) assert.equal((await get(`fill${i}`)).status, 200);   // the minute's 32 totals (#2540)
  seen.sql.length = 0;
  for (let i = 0; i < 10; i++) { const r = await get(`nosuchapp${i}`); assert.equal(r.status, 200); const j = await r.json(); assert.equal(j.txs.length, 0); assert.equal(j.total, null); }
  const page = seen.sql.filter((x) => /^SELECT id, round, app/.test(x.sql)).at(-1);
  assert.ok(page, 'the page query ran');
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + page.sql).all(...page.b).map((r) => r.detail);
  // the rows the chosen index hands over: those with its equality column = the bound value
  const m = plan.map((d) => /^SEARCH txs USING (?:COVERING )?INDEX (\w+) \((\w+)=\?/.exec(d)).find(Boolean);
  const col = m ? m[2] : null;
  const val = col === 'kind' ? 'order' : col === 'federation' ? FED : col === 'app' ? 'nosuchapp9' : null;
  const walked = col ? db.prepare(`SELECT COUNT(*) AS n FROM txs WHERE ${col} = ?`).get(val).n : ROWS;
  console.log('  MEASURED:', JSON.stringify({ rows: ROWS, plan, rowsWalkedPerRequest: walked, answered: 0 }));
  assert.ok(walked <= 201, `each request walks ${walked} of ${ROWS} rows (${plan.join(' | ')}) to answer nothing`);
});
