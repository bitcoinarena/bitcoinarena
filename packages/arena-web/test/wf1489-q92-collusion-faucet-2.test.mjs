// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q92-collusion-faucet-2 (the payments side of q92-collusion-faucet-1): readPayments counts a seat that answered GET /payments and
// did not list a payment as "does not keep it" - but the minute's read asks each seat only for what it kept since now-3h. After that, two
// colluding seats of fourteen list a stored gift's id (public: /api/recent) with their own row - another donor, another federation txid and
// amount - the twelve honest seats answered without it, paymentTx sees only the two copies, AGREE=2 is met, and keep() overwrites the gift D1 held.
// Safe: a stored payment the honest seats agreed on is not replaced by what two seats alone send while the others merely did not list it.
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

test('#1489 q92-collusion-faucet-2: two colluding seats do not rewrite a stored gift the other seats no longer list', async () => {
  const { env } = store();
  const now = Date.now();
  const gift = { id: hex(0xa1), kind: 'donation', item: 'donation · protocol + rock-paper-scissors · from app:rock-paper-scissors', target: 3, donor: 'd0'.repeat(32), gameDev: 'de'.repeat(32),
    gameName: 'rock-paper-scissors', origin: 'app:rock-paper-scissors', federation: 'fe'.repeat(32), txid: 'aa'.repeat(32), totalMsat: '1000000',
    outputs: [{ outIdx: 0, pk: '02' + '11'.repeat(32), msat: '500000' }, { outIdx: 1, pk: '02' + '12'.repeat(32), msat: '500000' }], atMs: now - 70000 };
  const forged = { ...gift, donor: 'd9'.repeat(32), txid: 'a9'.repeat(32), totalMsat: '2100000000000000000', outputs: [{ outIdx: 0, pk: '02' + '99'.repeat(32), msat: '2100000000000000000' }] };
  const real = globalThis.fetch;
  const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
  try {
    globalThis.fetch = async (url) => { const u = new URL(url), seat = Number(/-(\d)$/.exec(u.pathname.split('/')[1])[1]);
      if (u.pathname.endsWith('/payments')) return ok({ seat: hex(seat), gifts: [{ ...gift, keptMs: now - 60000 }], items: [] });
      return u.pathname.endsWith('/txs') ? ok({ txs: [] }) : ok({}); };
    await runMinute(env);
    const before = await (await call(env, '/api/tx/' + hex(0xa1))).json();
    assert.equal(before.payment.donor, 'd0'.repeat(32), 'stored honestly first');
    // later: the honest seats list no gift (none kept in the last 3 h); guardian-1 and guardian-2 list a forged row under the gift's id
    globalThis.fetch = async (url) => { const u = new URL(url), name = u.pathname.split('/')[1], seat = Number(/-(\d)$/.exec(name)[1]);
      if (u.pathname.endsWith('/payments')) return ok({ seat: hex(seat), gifts: name === 'guardian-1' || name === 'guardian-2' ? [{ ...forged, keptMs: now - 60000 }] : [], items: [] });
      return u.pathname.endsWith('/txs') ? ok({ txs: [] }) : ok({}); };
    await runMinute(env);
  } finally { globalThis.fetch = real; }
  const tx = await (await call(env, '/api/tx/' + hex(0xa1))).json();
  const facts = { donor: tx.payment && tx.payment.donor, txid: tx.payment && tx.payment.txid, totalMsat: tx.payment && tx.payment.totalMsat, seatsKnown: (tx.seats || []).filter((s) => s.known).length };
  console.log('  FACTS q92-collusion-faucet-2:', JSON.stringify(facts));
  assert.equal(facts.donor, 'd0'.repeat(32), 'two seats replaced the stored gift\'s donor');
  assert.equal(facts.totalMsat, '1000000', 'two seats replaced the stored gift\'s amount');
});
