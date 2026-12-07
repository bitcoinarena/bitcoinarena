// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4061 (ruling 13778, (a)): on 2.0 the Orange Pill Run is free only. An entry fee is refused everywhere a round is made (OPR_ENTRY_SATS > 0:
// the service does not start, by name; POST /admin/test-round with a fee: 400, by name); a round naming a fee is not served and no invoice is ever
// made for an entry; no answer and no page names a pot, a prize or an entry fee - the board is rank and score.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { world, openRound, keypair, logOf, at } from './server-helpers.mjs';
import { createOpr } from '../server/opr-service.mjs';
import { introModel } from '../client/src/screens.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ADMIN = 'letmein';
const POT_WORDS = /potSats|entrySats|"split"|\bpot\b|prize|entry fee/i;

async function serve(w) {
  const srv = createServer((q, s) => w.opr.handle(q, s));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body, admin = false) => {
    const headers = { 'content-type': 'application/json' };
    if (admin) headers['x-arena-admin'] = ADMIN;
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  return { srv, call };
}

test('#4061 the 2.0 service with OPR_ENTRY_SATS=1000 refuses to start, by name', () => {
  const r = spawnSync(process.execPath, [here('../server/opr-server.mjs')], { env: { ...process.env, OPR_ENTRY_SATS: '1000', OPR_DB: ':memory:', OPR_PORT: '0' }, encoding: 'utf8', timeout: 30000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /OPR_ENTRY_SATS/);
  assert.match(r.stderr, /free/);
  assert.throws(() => createOpr({ cfg: { entrySats: 1000 } }), /OPR_ENTRY_SATS.*free/);
});

test('#4061 POST /admin/test-round with a fee answers 400 by name; without one the round is made free', async () => {
  const w = world({ start: '2026-11-22T10:00:00Z' });
  const { srv, call } = await serve(w);
  try {
    for (const fee of [{ entrySats: 1000 }, { entry_sats: 1 }, { fee: 100 }]) {
      const r = await call('POST', '/admin/test-round', { startMs: at('2026-11-22T10:00:00Z'), minutes: 60, chartDay: '2026-11-21', ...fee }, true);
      assert.equal(r.status, 400, r.text);
      assert.match(JSON.parse(r.text).why, /free.*kanban #4061/);
    }
    assert.equal(w.opr.db.prepare('SELECT COUNT(*) AS n FROM rounds').get().n, 0);
    const ok = await call('POST', '/admin/test-round', { startMs: at('2026-11-22T10:00:00Z'), minutes: 60, chartDay: '2026-11-21' }, true);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(w.opr.db.prepare('SELECT entry_sats FROM rounds').get().entry_sats, 0);
  } finally { srv.close(); }
});

test('#4061 a free round runs; /round, /rounds, /board and /admin/rounds carry no pot, prize or fee; no invoice is made', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z' });
  const r = await openRound(w);
  const p = keypair();
  const s = await w.opr.startAttempt(p.pk, { round: r.id });
  assert.equal(s.ok, true, s.why); assert.equal(s.free, true); assert.equal(s.invoice, undefined);
  w.clock.add(60000);
  const out = await w.opr.submitChecked(p.pk, { attempt: s.attempt, token: s.token, log: logOf(20) });
  assert.equal(out.ok, true, out.why);
  assert.equal(w.lnd.inv.size, 0);
  const { srv, call } = await serve(w);
  try {
    for (const path of ['/round', '/rounds', `/board?round=${r.id}`]) {
      const a = await call('GET', path); assert.equal(a.status, 200, a.text);
      assert.doesNotMatch(a.text, POT_WORDS, path);
    }
    const b = JSON.parse((await call('GET', `/board?round=${r.id}`)).text).board;
    assert.equal(b.length, 1); assert.equal(b[0].rank, 1); assert.ok(Number.isFinite(b[0].score));
    const adm = await call('GET', '/admin/rounds', undefined, true); assert.equal(adm.status, 200, adm.text);
    assert.doesNotMatch(adm.text, POT_WORDS);
  } finally { srv.close(); }
});

test('#4061 a round stored with a fee is not served, and its entry makes no invoice', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z' });
  const r = await openRound(w);
  w.opr.db.prepare('UPDATE rounds SET entry_sats = 100 WHERE id = ?').run(r.id);
  const s = await w.opr.startAttempt(keypair().pk, { round: r.id });
  assert.equal(s.ok, false); assert.match(s.why, /free.*kanban #4061/);
  assert.equal(w.lnd.inv.size, 0);
  assert.equal(w.opr.currentRound(), null);
  const { srv, call } = await serve(w);
  try {
    assert.equal((await call('GET', `/round?id=${r.id}`)).status, 404);
    assert.equal((await call('GET', `/board?round=${r.id}`)).status, 404);
    assert.deepEqual(JSON.parse((await call('GET', '/rounds')).text).rounds, []);
  } finally { srv.close(); }
});

test('#4061 the page names no pot, prize or entry fee', () => {
  const round = { id: 'x', number: 1, phase: 'open', startMs: 0, endMs: 3600000, maxAttempts: 5, entrySats: 100, potSats: 1200, split: [50, 30, 20] };
  const m = introModel({ round, me: { used: 0, attempts: [] }, board: [], wallet: { pubkey: 'ab'.repeat(32), balance: { sats: 1000 } }, nowMs: 1000 });
  assert.doesNotMatch(JSON.stringify(m), /pot|testnet sats|split|entry/i);
  assert.equal(m.button.disabled, true);
  for (const f of ['../client/src/screens.js', '../client/src/main.js', '../client/admin.html', '../client/dist/index.html', '../client/dist/admin.html'])
    assert.doesNotMatch(readFileSync(here(f), 'utf8'), /potSats|"pot "|Pot" : "Bounty"|entry " \+ r\.entrySats/, f);
});
