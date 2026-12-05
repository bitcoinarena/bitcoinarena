// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 n90-race-faucet-1: a mark drops the kept /api/played copy, and a reading that was already running in ANOTHER isolate must not
// write its pre-mark answer over the drop (the comment on keptRead promises "a drop ... makes a reading already running not write its now-old
// answer"; the guard is slot.gen, which lives in one isolate only).
// SAFE: after the owner's mark is answered, /api/played never again counts the marked entry as a real player's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../../../src/website/explorer/worker.js';

const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const hex = (n) => n.toString(16).padStart(64, '0');
const NOV2 = Date.UTC(2026, 10, 2);

// one D1 database, two isolates: each has its own env.DB binding object (keptByDb is a WeakMap on it), the rows are shared
function binding(db, gate = null) {
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; },
    all: async () => { const results = db.prepare(sql).all(...st.b); if (gate && /FROM txs WHERE kind = 'order' AND stored_ms/.test(sql)) await gate.wait(); return { results }; },
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  return { prepare, batch: async (l) => { for (const s of l) await s.run(); } };
}
const call = (env, path, init) => worker.fetch(new Request('https://explorer.bitcoinarena.io' + path, init), env, { waitUntil: () => {} });

test('a reading running in another isolate does not put back the counts from before a mark', async () => {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  db.prepare(`INSERT INTO txs (id, round, app, federation, stored_ms, settled, hash, json, updated_ms) VALUES (?, ?, 'rock-paper-scissors', 'fe', ?, 'ACCEPTED', 'h', ?, 0)`)
    .run(hex(1), hex(900), NOV2, JSON.stringify({ entry: { player: hex(77), stakeMsat: '100000' } }));
  const code = 'a test admin code', sha = createHash('sha256').update(code).digest('hex');
  let open; const gate = { p: new Promise((ok) => { open = ok; }), wait() { return this.p; } };
  const kv = { get: async () => null, put: async () => {} };
  const envA = { DB: binding(db, gate), EXPLORER: kv, ADMIN_SHA256: sha };   // isolate A: a stranger's GET whose whole-table scan is slow
  const envB = { DB: binding(db), EXPLORER: kv, ADMIN_SHA256: sha };         // isolate B: the owner's mark, then the page's reads

  const slow = call(envA, '/api/played');                 // A has read the rows (entry 1 unmarked) and is still working
  await new Promise((ok) => setTimeout(ok, 20));
  const m = await call(envB, '/api/mark', { method: 'POST', body: JSON.stringify({ kind: 'owner', keys: [hex(1)], code }) });
  assert.equal((await m.json()).ok, true);
  open();                                                  // A finishes and writes what it read before the mark
  await (await slow).json();

  const p = await (await call(envB, '/api/played')).json();
  const day = p.day.find((d) => d.period === '2026-11-02');
  assert.equal(day.all.realEntries, 0, `the owner's marked entry is still counted as a real player's after the mark: ${JSON.stringify(day.all)}`);
  assert.equal(day.all.owner, 1);
});
