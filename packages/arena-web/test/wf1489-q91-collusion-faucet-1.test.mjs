// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91-collusion-faucet-1: the explorer's merge prefers ANY agreed non-pending result over the pending one: two colluding seats of
// fourteen listed (below every threshold) that copy an honest order's entry and send result 'won' plus a made-up ACCEPTED settlement outvote the twelve
// honest seats that all send 'pending' byte for byte. The rule merge states ("the value at least AGREE seats send ... and more of them than
// any other value") is broken, the row is stored as won and settled, and recheckPending never reads it again (it only re-reads state 'pending').
// Safe: a result or settlement that fewer seats send than send another value is not shown.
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

test('#1489 q91-collusion-faucet-1: two colluding seats do not outvote twelve honest seats on an order\'s result', async () => {
  const { env, db } = store();
  const now = Date.now(), at = new Date(now - 60000).toISOString();
  const REAL = hex(0xbeef), ROUND = hex(0x2222);
  const entry = { round: ROUND, app: 'rock-paper-scissors', player: 'cc'.repeat(32), stakeMsat: '100000' };
  const order = (result, settlement) => ({ id: REAL, storedMs: now - 60000, detail: { known: true, seat: 'aa'.repeat(32), storedAt: at, entry, result, settlement } });
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url), seat = u.pathname.split('/')[1];
    const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (u.pathname.endsWith('/txs')) {
      if (seat === 'guardian-1' || seat === 'guardian-2')
        return ok({ txs: [order({ state: 'won', stakeMsat: '100000', feeMsat: '0', payoutMsat: '190000', netMsat: '90000', settlementTxid: 'dd'.repeat(32) },
          { txid: 'dd'.repeat(32), state: 'ACCEPTED', why: null })] });
      return ok({ txs: [order({ state: 'pending', stakeMsat: '100000', feeMsat: '0' }, null)] });
    }
    return ok({});
  };
  try { let done; await worker.scheduled({ cron: '* * * * *' }, env, { waitUntil: (p) => { done = p; } }); await done; } finally { globalThis.fetch = real; }
  const tx = await (await call(env, '/api/tx/' + REAL)).json();
  const row = db.prepare('SELECT settled FROM txs WHERE id = ?').get(REAL);
  const facts = { result: tx.result && tx.result.state, settlement: tx.settlement, seatsKnown: (tx.seats || []).filter((s) => s.known).length, settledCol: row && row.settled };
  console.log('  FACTS q91-collusion-faucet-1:', JSON.stringify(facts));
  assert.equal(facts.seatsKnown, 14, 'all fourteen seats hold the agreed entry');
  assert.equal(tx.result.state, 'pending', 'two seats\' "won" outvoted twelve honest seats\' byte-identical "pending"');
  assert.equal(tx.settlement, null, 'two seats\' made-up ACCEPTED settlement is shown although five seats hold none');
});
