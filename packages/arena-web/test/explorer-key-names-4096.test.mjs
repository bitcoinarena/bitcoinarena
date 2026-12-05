// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
function store() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const writes = { n: 0 };
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => { if (/^INSERT INTO txs/.test(sql)) writes.n++; return db.prepare(sql).run(...st.b); } }; return st; };
  return { db, writes, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} }, UMAMI_SEND: 'off' } };
}
const hex = (n) => n.toString(16).padStart(64, '0');
// kanban #4086 r60-faucet-1 (gap in #2090): #2090 names a key only from seats that hold the agreed entry, but still lets the LAST such seat
// win a key two seats claim. A malicious seat operator on the round's committee (it holds the honest entry and result, as every committee
// seat does) answers /tx with body.seat = the honest asker's key: the stored record and the explorer page then name that operator's seat as
// the asker and attestor of a round the honest seat processed. Safe: one seat cannot take another seat's key - a key two seats claim
// stays unnamed (or keeps its own seat's name).
test('#4096 (r60-faucet-1): a seat holding the entry does not take another seat\'s key name', async () => {
  const { db, env } = store();
  const ID = hex(0xbeef1), at = new Date(Date.now() - 60000).toISOString();
  const entry = { round: hex(0x2223), app: 'rock-paper-scissors', player: 'cc'.repeat(32), stakeMsat: '100000' };
  const K1 = 'a1'.repeat(32);
  const processed = { game: [K1], settlement: [K1], asker: K1, outcomes: [{ attestors: [K1], observedAt: at }], settledAt: at };
  const own = (seat) => Buffer.from(seat.padEnd(32, '.')).toString('hex');
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const seat = new URL(url).pathname.split('/')[1];
    // guardian-1 is the honest asker (key K1); fed2-7 (SEATS[13]) holds the same honest entry but claims K1 as its own key
    const key = seat === 'guardian-1' || seat === 'fed2-7' ? K1 : own(seat);
    const body = { known: true, seat: key, storedAt: at, entry, result: { state: 'lost' }, processed };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
  let tx;
  try { const waits = []; tx = await (await worker.fetch(new Request('https://explorer.bitcoinarena.io/api/tx/' + ID), env, { waitUntil: (p) => waits.push(p) })).json(); await Promise.all(waits); }
  finally { globalThis.fetch = real; }
  const kept = JSON.parse(db.prepare('SELECT json FROM txs WHERE id = ?').get(ID).json);
  console.log('  MEASURED r60-faucet-1:', JSON.stringify({ askerNamedStored: kept.processed.names[K1], askerNamedServed: tx.processed.names[K1] }));
  assert.notEqual(kept.processed.names[K1], 'fed2-7', 'a committee seat claimed the honest asker key: the stored record names fed2-7 as asker and attestor');
  assert.notEqual(tx.processed.names[K1], 'fed2-7', 'the served page names fed2-7 as asker and attestor');
  // every other seat's own key keeps its own seat's name
  const named = Object.entries(tx.processed.names);
  assert.ok(named.length > 5, `the seats' own keys are named (${named.length})`);
  for (const [k, seat] of named) assert.equal(k, own(seat), `${seat} is named only for its own key`);
});
