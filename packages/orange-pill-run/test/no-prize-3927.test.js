// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3927 (owner 2026-11-28: "Keine Bounties und Tagespreise mehr"): the Orange Pill Run pays nothing any more. A round that ends is listed
// with its board and no payout list; nothing is approved, rejected, claimed or payable; no Lightning address or X handle is taken; the public
// round, board and /me name no prize. A list stored before stays readable (GET /admin/lists) and unpaid.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world, openRound, keypair, signIn, logOf, MIN } from './server-helpers.mjs';
import { DEFAULTS } from '../server/opr-service.mjs';

const ADMIN = 'letmein';
async function serve(w) {
  const srv = createServer((q, s) => w.opr.handle(q, s));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (kp, method, path, body) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (kp === 'admin') headers['x-arena-admin'] = ADMIN;
    else if (kp) headers.authorization = signIn(kp, { path, method, body: raw, createdAt: Math.floor(w.clock.now() / 1000) });
    const r = await fetch(base + path, { method, headers, body: method === 'POST' ? raw : undefined });
    return { status: r.status, json: await r.json() };
  };
  return { srv, call };
}

test('#3927 a free round ends with its board and no payout list; nothing is payable, approved or claimed', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z', cfg: { entrySats: DEFAULTS.entrySats } });
  const r = await openRound(w);
  const a = keypair(), b = keypair();
  for (const [kp, n] of [[a, 20], [b, 30]]) {
    const s = await w.opr.startAttempt(kp.pk, { round: r.id }); assert.equal(s.ok, true, s.why); w.clock.add(60000);
    const out = await w.opr.submitChecked(kp.pk, { attempt: s.attempt, token: s.token, log: logOf(n) });
    assert.equal(out.ok, true, out.why);
  }
  w.clock.set(r.end_ms); await w.opr.tick(); w.clock.add(61 * MIN); await w.opr.tick();
  assert.equal(w.opr.roundRow(r.id).state, 'listed');
  assert.deepEqual(w.opr.listsOf(r.id), []);
  assert.equal(w.opr.db.prepare('SELECT COUNT(*) AS n FROM payout_lists').get().n, 0);
  assert.deepEqual(w.opr.payable(), []);
  for (const x of [w.opr.decideList({ round: r.id, kind: 'bounty', action: 'approve', by: 'owner' }), w.opr.rejectRow({ round: r.id, kind: 'bounty', player: b.pk, by: 'owner' }),
    w.opr.claimBounty(b.pk, { round: r.id }), await w.opr.saveLnAddress(b.pk, 'bob@walletofsatoshi.com'), await w.opr.saveX(b.pk, 'bob')]) {
    assert.equal(x.ok, false); assert.equal(x.code, 410); assert.match(x.why, /no prize/);
  }
  assert.deepEqual(w.opr.publicBoard(r.id).map((x) => [x.player, x.score]), [[b.pk, 300], [a.pk, 200]]);
  assert.equal(w.alerts.some((x) => /payout|bounty/i.test(x)), false, w.alerts.join('\n'));
});

test('#3927 a list stored before stays readable and unpaid: never rewritten, never payable, not approvable', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z', cfg: { entrySats: DEFAULTS.entrySats } });
  const r = await openRound(w);
  w.clock.set(r.end_ms); await w.opr.tick(); w.clock.add(61 * MIN); await w.opr.tick();
  const rows = JSON.stringify([{ place: 1, player: 'ab'.repeat(32), sats: 2500, lnAddress: 'x@walletofsatoshi.com' }]);
  w.opr.db.prepare("INSERT INTO payout_lists (round, kind, rows, sats, carry_sats, state, made_ms) VALUES (?, 'bounty', ?, 2500, 0, 'waiting', ?)").run(r.id, rows, w.clock.now());
  w.opr.db.prepare("INSERT INTO payout_lists (round, kind, rows, sats, carry_sats, state, made_ms) VALUES ('2026-11-01', 'bounty', ?, 2500, 0, 'approved', ?)").run(rows, w.clock.now());
  w.clock.add(10 * MIN); await w.opr.tick();
  const l = w.opr.listsOf(r.id);
  assert.equal(l.length, 1); assert.equal(l[0].state, 'waiting'); assert.equal(l[0].sats, 2500);
  assert.equal(w.opr.decideList({ round: r.id, kind: 'bounty', action: 'approve', by: 'owner', version: l[0].version }).code, 410);
  assert.equal(w.opr.listsOf(r.id)[0].state, 'waiting');
  assert.deepEqual(w.opr.payable(), []);   // an approved list of before is not handed to a payer either
});

test('#3927 over HTTP: the public round, board and /me name no prize; the prize doors answer 410; the admin reads lists, cannot decide them', async () => {
  const w = world({ start: '2026-11-23T01:00:00Z', cfg: { entrySats: DEFAULTS.entrySats } });
  await openRound(w);
  const { srv, call } = await serve(w);
  const kp = keypair();
  try {
    const round = (await call(null, 'GET', '/round')).json.round;
    for (const k of ['bountySats', 'promo']) assert.equal(k in round, false, k);
    const s = await call(kp, 'POST', '/attempt', {}); assert.equal(s.status, 200, JSON.stringify(s.json));
    w.clock.add(60000);
    assert.equal((await call(kp, 'POST', '/submit', { attempt: s.json.attempt, token: s.json.token, log: logOf(20) })).status, 200);
    const board = (await call(null, 'GET', '/board')).json.board;
    assert.equal(board.length, 1); assert.equal('placed' in board[0], false);
    const me = (await call(kp, 'GET', '/me')).json;
    assert.equal(me.ok, true);
    for (const k of ['lnAddress', 'x', 'placed', 'placedWhy']) assert.equal(k in me, false, k);
    for (const [path, body] of [['/lnaddress', { address: 'a@walletofsatoshi.com' }], ['/x', { x: 'alice' }], ['/claim', { round: round.id }]]) {
      const r = await call(kp, 'POST', path, body); assert.equal(r.status, 410, path); assert.match(r.json.why, /no prize/);
    }
    for (const path of ['/admin/list', '/admin/row']) assert.equal((await call('admin', 'POST', path, { round: round.id, kind: 'bounty', action: 'approve' })).status, 410, path);
    const lists = await call('admin', 'GET', `/admin/lists?round=${round.id}`);
    assert.equal(lists.status, 200); assert.deepEqual(lists.json.lists, []);
    assert.deepEqual((await call('admin', 'GET', '/admin/payable')).json.lists, []);
  } finally { srv.close(); }
});
