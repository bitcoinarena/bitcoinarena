// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92-seat-faucet-1 (angle: one malicious seat). merge() takes storedFirst as the AGREE-th (2nd) earliest storedAt of the
// seats that hold the agreed entry. An order of a round whose committee has exactly two of the explorer's seats is held by two: the honest
// one and the malicious one. The malicious seat copies the entry byte for byte (so it is "known") and answers storedAt in the future; sorted,
// its time is the 2nd earliest and becomes stored_ms. The comment's promise "no one seat moves it to another day" (#1510) does not hold.
// Safe: one seat cannot move a real order's time later than an honest holder's storedAt - the round counts on the day it was played.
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
  return { db, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} }, UMAMI_SEND: 'off' } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
const call = (env, path) => worker.fetch(new Request('https://explorer.bitcoinarena.io' + path), env, { waitUntil: () => {} });
const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const REAL = hex(0xbeef), ROUND = hex(0x2222);
const now = Date.now(), honestAt = new Date(now - 60000).toISOString();
const FUTURE = '2099-01-01T00:00:00.000Z';
const orderAt = (storedAt) => ({ id: REAL, storedMs: now - 60000, detail: { known: true, seat: 'aa'.repeat(32), storedAt,
  entry: { round: ROUND, app: 'rock-paper-scissors', player: 'cc'.repeat(32), stakeMsat: '100000' }, result: { state: 'pending' } } });

test('#1489 q92-seat-faucet-1: one of the two seats holding an order cannot move its stored time (and its played day) into the future', async () => {
  const { db, env } = store();
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url), seat = u.pathname.split('/')[1];
    if (u.pathname.endsWith('/txs')) {
      if (seat === 'guardian-3') return ok({ txs: [orderAt(honestAt)] });     // the honest committee seat
      if (seat === 'guardian-5') return ok({ txs: [orderAt(FUTURE)] });       // the malicious committee seat: same entry, its own storedAt
      return ok({ txs: [] });                                                 // the other explorer seats were not on this round's committee
    }
    if (u.pathname.endsWith('/payments')) return ok({ seat: hex(1), gifts: [], items: [] });
    return ok({});
  };
  try { let done; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => { done = p; } }); await done; } finally { globalThis.fetch = real; }
  const row = db.prepare('SELECT stored_ms FROM txs WHERE id = ?').get(REAL);
  assert.ok(row, 'the order two seats hold is stored');
  const p = await (await call(env, '/api/played')).json();
  console.log('  MEASURED stored_ms =', new Date(Number(row.stored_ms)).toISOString(), ' played days =', JSON.stringify(p.day.map((d) => d.period)));
  assert.ok(Number(row.stored_ms) <= now, `stored_ms is not after the honest seat's time (got ${new Date(Number(row.stored_ms)).toISOString()})`);
  assert.equal(p.day[0] && p.day[0].period, new Date(now - 60000).toISOString().slice(0, 10), 'the round counts on the day it was played');
});
