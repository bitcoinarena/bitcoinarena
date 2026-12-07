// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit faucet a10 round 2 #1 (P5 + P3, gap in #2540): recentTotal keeps at most RECENT_TOTAL_KEYS (32) whole-table COUNTs a minute in the
// state row 'recent-totals', but it reads the row, counts and writes it back with nothing claimed in between (the #2164 hole keptRead closed
// for /api/played). Requests that arrive together all read the same old row, all see room, and each runs its own COUNT over every row with
// json_extract (the marked-hidden filter); each then writes its own copy, the last write wins, and the row holds only one new key - so the
// 32-a-minute bound never fills and the next burst counts again. `since` takes any positive number and is part of the filter key, so a
// stranger's since=1e12, 1e12+1, ... are fresh filters that match every row.
// Safe: within one minute, however the requests arrive, at most RECENT_TOTAL_KEYS whole-table counts run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const counts = [];
  const isCount = (sql) => /SELECT COUNT\(\*\) AS n FROM txs/.test(sql) && /json_extract/.test(sql);
  // every D1 call answers on a later turn, as a real D1 round trip does
  const later = (f) => new Promise((ok, no) => setTimeout(() => { try { ok(f()); } catch (e) { no(e); } }, 1));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; },
    all: () => later(() => { if (isCount(sql)) counts.push(st.b); return { results: db.prepare(sql).all(...st.b) }; }),
    first: () => later(() => { if (isCount(sql)) counts.push(st.b); return db.prepare(sql).get(...st.b) ?? null; }),
    run: () => later(() => db.prepare(sql).run(...st.b)) }; return st; };
  const kv = new Map();
  const put = db.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms) VALUES (?, ?, 'nextblock', 'fe', ?, 'ACCEPTED', 'h', ?, 0)`);
  for (let i = 1; i <= 200; i++) put.run(i.toString(16).padStart(64, '0'), (1000 + (i >> 1)).toString(16).padStart(64, '0'), Date.UTC(2026, 10, 2) + i, JSON.stringify({ entry: { player: (5000 + i).toString(16).padStart(64, '0'), stakeMsat: '100000' } }));
  return { counts, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } },
    ASSETS: { fetch: async () => new Response('<html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) },
    EXPLORER: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } } };
}

test('audit faucet-a10-2-1: parallel GET /api/recent with fresh filters run at most RECENT_TOTAL_KEYS whole-table counts a minute', async () => {
  const { env, counts } = store();
  const get = (i) => worker.fetch(new Request(`https://explorer.bitcoinarena.io/api/recent?since=${1e12 + i}`), env, { waitUntil: () => {} });
  const BURST = 100;
  let n = 0;
  for (let burst = 0; burst < 3; burst++) {
    const got = await Promise.all(Array.from({ length: BURST }, () => get(n++)));
    for (const r of got) assert.equal(r.status, 200);
  }
  console.log('  MEASURED:', JSON.stringify({ requests: n, wholeTableCounts: counts.length, bound: 32 }));
  assert.ok(counts.length <= 32, `${n} requests in three bursts ran ${counts.length} whole-table counts with json_extract (the bound is 32 a minute)`);
});
