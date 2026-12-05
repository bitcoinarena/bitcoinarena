// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92-collusion-faucet-1: readWindow counts a seat that answered GET /txs and did not list an id as "does not hold it" - but an
// honest seat lists only the ids it stored since now-3h (oldest first, at most 500). Two colluding seats of fourteen list an honest order that
// is older than the read-back window - its id is public on the explorer - with their own entry (another player key), result and storedAt. The
// twelve honest seats answered and did not list it (it is outside their window), so merge() sees only the two forged copies, AGREE=2 is met, and
// keep()'s ON CONFLICT DO UPDATE overwrites the row D1 held for good. recheckPending never reads it again (only result 'pending').
// Safe: a stored order that the honest seats agreed on is not replaced by what two seats alone send while the others merely did not list it.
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
const runMinute = async (env) => { let done; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => { done = p; } }); await done; };

test('#1489 q92-collusion-faucet-1: two colluding seats do not rewrite an honest stored order the other seats no longer list', async () => {
  const { env, db } = store();
  const now = Date.now(), at = new Date(now - 60000).toISOString();
  const REAL = hex(0xbeef), ROUND = hex(0x2222);
  const honestEntry = { round: ROUND, app: 'rock-paper-scissors', player: 'cc'.repeat(32), stakeMsat: '100000' };
  const honest = { id: REAL, storedMs: now - 60000, detail: { known: true, seat: 'aa'.repeat(32), storedAt: at,
    entry: honestEntry, result: { state: 'lost', stakeMsat: '100000', feeMsat: '0' }, settlement: { txid: 'ee'.repeat(32), state: 'ACCEPTED', why: null } } };
  const forgedEntry = { ...honestEntry, player: 'dd'.repeat(32) };   // e.g. a key the owner marked as a bot: the round leaves /api/played
  const forged = { id: REAL, storedMs: now - 60000, detail: { known: true, seat: 'bb'.repeat(32), storedAt: new Date(now - 30 * 86400000).toISOString(),
    entry: forgedEntry, result: { state: 'won', stakeMsat: '100000', feeMsat: '0', payoutMsat: '190000' }, settlement: { txid: 'ff'.repeat(32), state: 'ACCEPTED', why: null } } };
  const real = globalThis.fetch;
  const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
  try {
    // minute 1: the order is fresh, all fourteen seats list it - stored as the honest seats agree
    globalThis.fetch = async (url) => { const u = new URL(url); return u.pathname.endsWith('/txs') ? ok({ txs: [honest] }) : ok({}); };
    await runMinute(env);
    const before = await (await call(env, '/api/tx/' + REAL)).json();
    assert.equal(before.entry.player, 'cc'.repeat(32), 'stored honestly first');
    // later (past the 3 h read-back window): the twelve honest seats answer /txs without it; guardian-1 and guardian-2 list a forged copy
    globalThis.fetch = async (url) => {
      const u = new URL(url), seat = u.pathname.split('/')[1];
      if (u.pathname.endsWith('/txs')) return ok({ txs: seat === 'guardian-1' || seat === 'guardian-2' ? [forged] : [] });
      return ok({});
    };
    await runMinute(env);
  } finally { globalThis.fetch = real; }
  const tx = await (await call(env, '/api/tx/' + REAL)).json();
  const row = db.prepare('SELECT stored_ms FROM txs WHERE id = ?').get(REAL);
  const facts = { player: tx.entry && tx.entry.player, result: tx.result && tx.result.state, settlement: tx.settlement && tx.settlement.txid,
    seatsKnown: (tx.seats || []).filter((s) => s.known).length, storedDaysBack: Math.round((now - Number(row.stored_ms)) / 86400000) };
  console.log('  FACTS q92-collusion-faucet-1:', JSON.stringify(facts));
  assert.equal(facts.player, 'cc'.repeat(32), 'two seats replaced the stored order\'s player key with their own');
  assert.equal(facts.result, 'lost', 'two seats turned the stored lost order into won');
  assert.equal(facts.storedDaysBack, 0, 'two seats moved the stored order 30 days back');
});
