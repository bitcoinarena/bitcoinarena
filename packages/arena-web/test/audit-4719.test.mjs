// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4719 (wf20 c1-page-faucet-1): ONE SEAT DOES NOT SAY WHAT A LIQUIDATION OR A SLASH IS ON THE EXPLORER (gap in #1510/#1599 for kanban #723's events).
// The arbitration set signs each event with k of its members; honest seats keep only events that stand. The explorer's readEvents()
// takes every event ANY one asked seat lists, checks no signature, and keeps the one with the largest atMs. Safe behaviour:
// (1) one seat's forged later version of a real liquidation (its payouts to the attacker) does not replace the version the others hold;
// (2) one seat's made-up liquidation of a federation no other seat lists is not shown as a liquidation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';
import { liquidationEvent } from '../../arena-node/src/arbitration-events.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  const kv = new Map();
  return { env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } },
    EXPLORER: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); } } } };
}
const ask = async (env, path) => (await worker.fetch(new Request('https://explorer.bitcoinarena.io' + path), env, { waitUntil: () => {} })).json();
const T2 = JSON.parse(readFileSync(new URL('../../arena-node/test/fixtures/t2-liquidation-723.json', import.meta.url), 'utf8'));
const t2 = (atMs, v = T2.state, fid = T2.federation) => ({ ...liquidationEvent({ network: 'testnet4', fid, v, claims: T2.claims, escrowAt: T2.escrowAt, into: T2.into }), firstMs: T2.firstMs, atMs });
const ATTACKER_TXID = 'ee'.repeat(32);

async function runMinute(env, eventsOf) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const seat = u.pathname.split('/')[1];
    const ok = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (u.pathname.endsWith('/liquidations')) return ok({ liquidations: [], events: eventsOf(seat) });
    if (u.pathname.endsWith('/txs')) return ok({ txs: [] });
    if (u.pathname.endsWith('/payments')) return ok({ gifts: [], items: [] });
    return ok({});
  };
  try { let done; await worker.scheduled({}, env, { waitUntil: (p) => { done = p; } }); await done; } finally { globalThis.fetch = real; }
}

test('one seat\'s forged later version of a real liquidation does not replace the version the other seats hold', async () => {
  const { env } = store();
  // the attacker's version: same federation, a far later atMs, its remainder paid by the attacker's transaction, no valid signatures
  const forged = { ...t2(9e15), status: 'paid out', remainder: { txid: ATTACKER_TXID, payouts: [{ payoutPk: '02' + 'ab'.repeat(32), msat: '15994608', outIdx: 0 }] } };
  // guardian-1 is the attacker; at least one honest seat is asked every minute alongside it (3 seats in turn)
  const hostile = new Set(['guardian-1', 'guardian-2', 'guardian-3', 'guardian-4', 'guardian-5', 'guardian-6', 'guardian-7', 'fed2-1', 'fed2-2', 'fed2-3', 'fed2-4', 'fed2-5', 'fed2-6', 'fed2-7'].slice(0, 1));
  for (let i = 0; i < 14; i++) {
    const realNow = Date.now; const at = Date.now() + i * 60000; Date.now = () => at;
    try { await runMinute(env, (seat) => (hostile.has(seat) ? [{ event: forged, signatures: [] }] : [{ event: t2(2000), signatures: [] }])); } finally { Date.now = realNow; }
    // after every minute: a player looking up the liquidation (or the attacker's transaction) sees the honest version only
    const tx = await ask(env, '/api/tx/' + T2.federation);
    assert.equal(tx.kind, 'liquidation');
    assert.notEqual(tx.event.remainder && tx.event.remainder.txid, ATTACKER_TXID, `minute ${i}: the explorer shows the one seat's forged remainder payout of a real liquidation`);
    assert.equal(String(tx.event.atMs), '2000', `minute ${i}: the honest version (atMs 2000) the other 13 seats hold is shown`);
  }
});

test('one seat\'s made-up liquidation of a federation no other seat lists is not shown on the explorer', async () => {
  const { env } = store();
  const victimFed = 'ab'.repeat(32);   // a running federation players hold their stakes in; nobody liquidated it
  for (let i = 0; i < 14; i++) {
    const realNow = Date.now; const at = Date.now() + i * 60000; Date.now = () => at;
    try { await runMinute(env, (seat) => (seat === 'guardian-1' ? [{ event: t2(5000, T2.state, victimFed), signatures: [] }] : [])); } finally { Date.now = realNow; }
  }
  const page = await ask(env, '/api/recent?kind=liquidation');
  assert.deepEqual(page.txs.map((t) => t.id), [], 'one seat\'s unsigned event shows the federation as liquidated and paid out');
});
