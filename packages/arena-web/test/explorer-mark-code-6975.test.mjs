// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6975: the jobs that tell the explorer our bots' entries hold a code that can ONLY mark. Every door of the explorer's own worker on an in-memory
// D1, asked with both codes: the mark code marks bots at /api/mark and does nothing else anywhere; the admin code does all it did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../../src/website/explorer/worker.js';

const SRC = readFileSync(new URL('../../../src/website/explorer/worker.js', import.meta.url), 'utf8');
const MIG = new URL('../../../src/website/explorer/migrations/', import.meta.url);
const sha = (t) => createHash('sha256').update(t).digest('hex');
const ADMIN = 'a test admin code', MARK = 'a test mark code', hex = (n) => n.toString(16).padStart(64, '0');
function store(more = {}) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).sort()) db.exec(readFileSync(new URL(f, MIG), 'utf8'));
  const prepare = (sql) => { const st = { b: [], bind: (...b) => { st.b = b; return st; }, all: async () => ({ results: db.prepare(sql).all(...st.b) }),
    first: async () => db.prepare(sql).get(...st.b) ?? null, run: async () => db.prepare(sql).run(...st.b) }; return st; };
  return { db, env: { DB: { prepare, batch: async (l) => { for (const s of l) await s.run(); } }, EXPLORER: { get: async () => null, put: async () => {} },
    ASSETS: { fetch: async () => new Response('asset') }, ADMIN_SHA256: sha(ADMIN), MARK_SHA256: sha(MARK), ...more } };
}
const IP = '203.0.113.9';
const ask = async (env, path, { method = 'GET', body } = {}) => {
  const r = await worker.fetch(new Request(`https://explorer.bitcoinarena.io${path}`, { method, headers: { 'cf-connecting-ip': IP, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), env, { waitUntil: () => {} });
  return { status: r.status, json: await r.clone().json().catch(() => null) };
};
const mark = (env, code, kind, keys = [hex(1)]) => ask(env, '/api/mark', { method: 'POST', body: { code, kind, keys } });
const marks = (db) => db.prepare('SELECT key, kind, by_ip FROM marked ORDER BY key').all().map((r) => [r.key, r.kind, r.by_ip]);
const admins = (db) => db.prepare('SELECT COUNT(*) AS n FROM admin_ips').get().n;

test('#6975 the mark code marks a bot, and nothing of the admin\'s: no owner mark, no address kept, no mark by address, no admin flag', async () => {
  const { db, env } = store();
  assert.deepEqual((await mark(env, ` ${MARK}\n`, 'bot', [hex(1), hex(2)])).json, { ok: true, marked: 2, kind: 'bot' });
  for (const kind of ['owner', 'admin', '', undefined]) assert.equal((await mark(env, MARK, kind, [hex(3)])).status, 403, String(kind));
  assert.deepEqual(marks(db), [[hex(1), 'bot', null], [hex(2), 'bot', null]]);
  assert.equal(admins(db), 0, 'the caller\'s address is not kept as the admin\'s');
  assert.equal((await ask(env, '/api/mark-ip', { method: 'POST', body: { keys: [hex(4)], code: MARK } })).status, 403);
  assert.deepEqual((await ask(env, '/api/admin-ip')).json, { ok: true, admin: false });
  assert.equal(marks(db).length, 2);
});

test('#6975 the mark code changes no mark that stands', async () => {
  const { db, env } = store();
  await mark(env, ADMIN, 'owner', [hex(1)]);
  assert.equal((await mark(env, MARK, 'bot', [hex(1), hex(2)])).status, 200);
  assert.deepEqual(marks(db).map(([k, kind]) => [k, kind]), [[hex(1), 'owner'], [hex(2), 'bot']]);
});

test('#6975 the admin code does all it did: owner and bot, over a mark, and its address is the admin\'s', async () => {
  const { db, env } = store();
  await mark(env, MARK, 'bot', [hex(1)]);
  assert.equal((await mark(env, ADMIN, 'owner', [hex(1)])).status, 200);
  assert.equal((await mark(env, ADMIN, 'bot', [hex(2)])).status, 200);
  assert.deepEqual(marks(db).map(([k, kind]) => [k, kind]), [[hex(1), 'owner'], [hex(2), 'bot']]);
  assert.equal(admins(db), 1);
  assert.deepEqual((await ask(env, '/api/admin-ip')).json, { ok: true, admin: true });
  assert.equal((await ask(env, '/api/mark-ip', { method: 'POST', body: { keys: [hex(5)] } })).status, 200);
});

test('#6975 no setting, an empty or a broken one: there is no mark code; a wrong code and none are refused', async () => {
  for (const MARK_SHA256 of [undefined, '', 'x', sha(MARK).slice(0, 63), `${sha(MARK)}0`]) {
    const { db, env } = store({ MARK_SHA256 });
    assert.equal((await mark(env, MARK, 'bot')).status, 403, String(MARK_SHA256));
    assert.equal(marks(db).length, 0);
  }
  const { db, env } = store();
  for (const code of ['', 'wrong', sha(MARK), undefined, 7, null]) assert.equal((await mark(env, code, 'bot')).status, 403, String(code));
  assert.equal(marks(db).length, 0);
  assert.equal((await mark(store({ MARK_SHA256: sha(MARK).toUpperCase() }).env, MARK, 'bot')).status, 200, 'the hash as pasted');
});

test('#6975 every other door answers the same with either code and without one', async () => {
  for (const path of ['/api/recent', '/api/metrics', '/api/played', '/api/totals', '/api/health', `/api/tx/${hex(9)}`, '/robots.txt', '/api/admin-ip']) {
    const got = [];
    for (const q of ['', `code=${encodeURIComponent(MARK)}`, `code=${encodeURIComponent(ADMIN)}`]) {
      const { env, db } = store();
      const a = await ask(env, path + (q ? `?${q}` : ''));
      got.push([a.status, admins(db), marks(db).length]);
    }
    assert.deepEqual(got[1], got[0], path); assert.deepEqual(got[2], got[0], path);
  }
});

test('#6975 one door reads a code: the two hashes are named in one function, and only /api/mark asks it', () => {
  const body = SRC.replace(/^\s*\/\/.*$/gm, '');
  assert.equal(body.split('codeOf(env,').length - 1, 2, 'declared once, asked once');
  assert.equal(body.split('env.ADMIN_SHA256').length - 1, 1); assert.equal(body.split('env.MARK_SHA256').length - 1, 1);
  assert.equal(body.split(/\bb\.code\b|b && b\.code/).length - 1, 1);
  assert.doesNotMatch(body, /MARK_SHA256\s*=\s*['"]/, 'no constant in the repo');
});
