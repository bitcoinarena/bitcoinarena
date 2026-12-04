// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4086 r60-faucet-2 (explorer Worker, role: ONE malicious seat operator of the fourteen): merge() copies each answering seat's own
// `steps`, `book`, `locks` and `processed.mine` into the order's record as they were sent - no bound on their size - and keep() writes that
// record as ONE D1 row. D1 refuses a string or row over 2,000,000 bytes (SQLITE_TOOBIG), and the minute's writes go in batches of 50 that
// D1 runs as one transaction. So one seat that lists the honest orders of the last 3 h with a 2.1 MB `steps` array on one of them (its /txs
// answer stays far below the 12 MB cap) makes the batch throw: no order of that minute is stored, every minute, and /api/played,
// /api/totals, the volume and Umami count nothing new (P5 + P4). Safe: one seat's per-seat extras do not stop the orders the other
// thirteen agree on from being stored - the stored row stays under D1's limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const D1_MOST = 2000000;   // Cloudflare D1: maximum string, BLOB or table row size
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const tooBig = (b) => b.some((v) => typeof v === 'string' && Buffer.byteLength(v) > D1_MOST);
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null,
    run: async () => { if (tooBig(st.b)) throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG'); return db.prepare(sql).run(...st.b); } }; return st; };
  // D1's batch is one transaction: a statement that fails rolls back the whole batch
  const batch = async (l) => { db.exec('BEGIN'); try { for (const s of l) await s.run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
  return { db, env: { DB: { prepare, batch }, EXPLORER: { get: async () => null, put: async () => {} }, UMAMI_SEND: 'off' } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
const call = (env, path) => worker.fetch(new Request('https://explorer.bitcoinarena.io' + path), env, { waitUntil: () => {} });
const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const now = Date.now(), at = new Date(now - 60000).toISOString();
const orderOf = (id, round) => ({ id, storedMs: now - 60000, detail: { known: true, seat: 'aa'.repeat(32), storedAt: at,
  entry: { round, app: 'rock-paper-scissors', player: 'cc'.repeat(32), stakeMsat: '100000' }, result: { state: 'lost', netMsat: '-100000', payoutMsat: '0' } } });
const A = orderOf(hex(0xbeef), hex(0x2222)), B = orderOf(hex(0xbeef2), hex(0x3333));

async function minute(env, answer) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url), seat = u.pathname.split('/')[1];
    const a = answer(seat, u); if (a) return a;
    if (u.pathname.endsWith('/txs')) return ok({ txs: [A, B] });
    if (u.pathname.endsWith('/payments')) return ok({ seat: hex(1), gifts: [], items: [] });
    return ok({});
  };
  try { let done; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => { done = p; } }); await done; } finally { globalThis.fetch = real; }
}

test('#4086 r60-faucet-2: one seat\'s oversized per-seat steps do not stop the minute\'s orders being stored', async () => {
  const { db, env } = store();
  // fed2-7 holds both honest orders byte for byte, and adds 2.1 MB of `steps` to its view of B (its whole /txs answer: ~2.1 MB of the 12 MB cap)
  const fat = { ...B, detail: { ...B.detail, steps: Array.from({ length: 30000 }, (_, i) => ({ step: 'lock', at, n: i, why: 'x'.repeat(16) })) } };
  await minute(env, (seat, u) => (seat === 'fed2-7' && u.pathname.endsWith('/txs') ? ok({ txs: [A, fat] }) : null));
  const stored = db.prepare("SELECT COUNT(*) AS n FROM txs WHERE kind = 'order'").get().n;
  const p = await (await call(env, '/api/played')).json();
  const today = p.day && p.day[0] ? p.day[0].all.rounds : 0;
  console.log('  MEASURED one seat 2.1 MB steps:', JSON.stringify({ ordersStored: stored, playedRoundsToday: today }));
  assert.equal(stored, 2, 'both orders thirteen seats agree on are stored');
  assert.equal(today, 2, 'both rounds count as played');
});
