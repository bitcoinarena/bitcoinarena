// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 n90-privacy-faucet-2 (explorer Worker, role: a stranger's web page, privacy angle): GET /api/admin-ip answers
// { admin: true|false } for the caller's address with access-control-allow-origin: *, and POST /api/mark-ip takes any body (request.json()
// ignores the content type, so a no-preflight text/plain POST works) from any origin with no code - only the address decides.
// So any page the owner (or anyone on his address/CGNAT/hotel Wi-Fi within 48 h) opens can (a) read whether this visitor is the Arena's
// admin - de-anonymising the owner on a third-party site - and (b) mark real players' entries as the owner's, so they drop out of
// /api/played, the list and the Umami played events.
// Safe: neither door serves a foreign origin - no wildcard CORS on the admin flag, and a cross-site mark-ip is refused.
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
const ADMIN_IP = '203.0.113.7', EVIL = 'https://evil.example';

test('#1489 n90-privacy-faucet-2: a cross-site no-preflight POST /api/mark-ip from the admin\'s address marks nothing', async () => {
  const { db, env } = store();
  db.prepare('INSERT INTO admin_ips (ip, at_ms) VALUES (?, ?)').run(ADMIN_IP, Date.now());
  const victim = 'ab'.repeat(32);
  db.prepare('INSERT INTO txs (id, stored_ms, hash, json, updated_ms) VALUES (?, ?, ?, ?, ?)').run(victim, Date.now(), 'h', JSON.stringify({ found: true, id: victim }), Date.now());
  const r = await worker.fetch(new Request('https://explorer.bitcoinarena.io/api/mark-ip', { method: 'POST',
    headers: { origin: EVIL, 'content-type': 'text/plain', 'cf-connecting-ip': ADMIN_IP }, body: JSON.stringify({ keys: [victim] }) }), env, { waitUntil() {} });
  const row = db.prepare('SELECT kind, by_ip FROM marked WHERE key = ?').get(victim) ?? null;
  console.log(`  MEASURED cross-site text/plain POST /api/mark-ip: status ${r.status}, marked row ${JSON.stringify(row)}`);
  assert.equal(row, null, `a page on ${EVIL} marked a real player's entry as the owner's: ${JSON.stringify(row)}`);
});
