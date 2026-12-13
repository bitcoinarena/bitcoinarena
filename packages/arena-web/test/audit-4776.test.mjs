// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4776 (wf20 c2-pat-faucet-1) (P5, gap in #2758 left by #4377): GET /api/recent walks a `q` substring anywhere (instr over every row) only while
// totalRoom() says the minute's 'recent-totals' row has room (< 32 kept filters). #4377 moved the COUNT bound to 32 slot rows, but a count
// that finds no free slot answers total: null and writes nothing into 'recent-totals'; and a burst of parallel counts all read the same old
// row and the last write wins, so the row keeps only a few keys. One burst of fresh ?since= filters takes all 32 slots and leaves the row
// nearly empty; for the rest of the minute every fresh ?q=<hex> sees "room", walks the whole txs table with instr(), and is never written
// to the row (no slot) - so the room never fills and each request walks again.
// Safe: within one minute, however the requests arrive, fresh non-matching q substrings walk the whole table at most RECENT_TOTAL_KEYS times.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const ROWS = 1000;
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const seen = { instr: 0 };
  db.function('instr', { deterministic: true }, (a, b) => { seen.instr++; return a === null || b === null ? null : String(a).indexOf(String(b)) + 1; });
  const later = (f) => new Promise((ok, no) => setTimeout(() => { try { ok(f()); } catch (e) { no(e); } }, 1));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; },
    all: () => later(() => ({ results: db.prepare(sql).all(...st.b) })), first: () => later(() => db.prepare(sql).get(...st.b) ?? null),
    run: () => later(() => db.prepare(sql).run(...st.b)) }; return st; };
  const kv = new Map();
  const put = db.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms) VALUES (?, ?, 'nextblock', 'fe', ?, 'ACCEPTED', 'h', ?, 0)`);
  for (let i = 1; i <= ROWS; i++) put.run((0xa000000 + i).toString(16).padStart(64, 'a'), (0xb000000 + (i >> 1)).toString(16).padStart(64, 'b'), Date.UTC(2026, 10, 2) + i,
    JSON.stringify({ entry: { player: (0xc000000 + i).toString(16).padStart(64, 'c'), stakeMsat: '100000' } }));
  return { seen, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } },
    ASSETS: { fetch: async () => new Response('<html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) },
    EXPLORER: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } } };
}

test('wf20 c2-pat-faucet-1: after one burst takes the count slots, fresh q substrings do not each walk the whole table', async () => {
  const { env, seen } = store();
  const get = (qs) => worker.fetch(new Request(`https://explorer.bitcoinarena.io/api/recent?${qs}`), env, { waitUntil: () => {} });
  // one parallel burst of fresh filters (no q, no instr): it takes the 32 count slots of the minute
  const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => get(`since=${1e12 + i}`)));
  for (const r of burst) assert.equal(r.status, 200);
  seen.instr = 0;
  const N = 100;
  let walked = 0;
  for (let i = 0; i < N; i++) {
    const before = seen.instr;
    const r = await get(`q=${(0xe000 + i).toString(16)}${'f'.repeat(20)}`);   // hex, matches nothing
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.txs.length, 0);
    if (seen.instr - before >= ROWS) walked++;
  }
  console.log('  MEASURED:', JSON.stringify({ rows: ROWS, sequentialRequests: N, wholeTableInstrWalks: walked, instrCalls: seen.instr, bound: 32 }));
  assert.ok(walked <= 32, `${N} sequential requests with fresh non-matching q ran ${walked} whole-table instr() walks in one minute (bound 32)`);
});
