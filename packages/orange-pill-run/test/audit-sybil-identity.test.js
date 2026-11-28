// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT (find-only, lens: Sybil and identity) - failing tests for the Orange Pill Run round service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world, openRound, keypair, signIn, logOf, proveX, MIN } from './server-helpers.mjs';
import { DEFAULTS } from '../server/opr-service.mjs';

const freeWorld = (o = {}) => world({ start: '2026-11-23T01:00:00Z', ...o, cfg: { entrySats: DEFAULTS.entrySats, ...(o.cfg || {}) } });
// a human-like log: n presses, uneven gaps and holds (a seeded stream, so the run is the same each time)
let seedX = 12345; const rnd = () => { seedX = (seedX * 1103515245 + 12345) % 2147483648; return seedX / 2147483648; };
const humanLog = (n) => { let d = 30; const presses = []; for (let i = 0; i < n; i++) { d += 20 + Math.floor(rnd() * 50); const h = 3 + Math.floor(rnd() * 12); presses.push([d, d + h]); d += h; } return { v: 'opr-test-1', presses }; };
const play = async (w, kp, r, n, ip = null, human = false) => {
  const s = await w.opr.startAttempt(kp.pk, { round: r.id, ip });
  assert.equal(s.ok, true, s.why);
  w.clock.add(60000);
  const out = await w.opr.submitChecked(kp.pk, { attempt: s.attempt, token: s.token, log: human ? humanLog(n) : logOf(n) }, { ip });
  assert.equal(out.ok, true, out.why);
  return out;
};
const bountyWinner = (w, r) => { const l = w.opr.listsOf(r.id).find((x) => x.kind === 'bounty'); return l && l.rows[0] ? l.rows[0].player : null; };

test('AUDIT names: a player may take another player\'s exact name, or another key\'s default "player <8 hex>" name; the page marks rows as "me" by name', async () => {
  const w = freeWorld(); const r = await openRound(w);
  const victim = keypair(), copy = keypair();
  const srv = createServer((q, s) => w.opr.handle(q, s)); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = srv.address().port;
  const post = async (kp, path, b) => { const body = JSON.stringify(b);
    const res = await fetch(`http://127.0.0.1:${port}/api/opr${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json', authorization: signIn(kp, { path, method: 'POST', body, createdAt: Math.floor(w.clock.now() / 1000) }) } });
    return res.json(); };
  try {
    const took = await post(copy, '/name', { name: `player ${victim.pk.slice(0, 8)}` });   // #3280: the default form is kept for players without a name
    assert.equal(took.ok, false, 'a key took another key\'s default name');
    await play(w, victim, r, 20); await play(w, copy, r, 20);
    const names = w.opr.publicBoard(r.id).map((b) => b.name);
    assert.equal(new Set(names).size, names.length, `two board rows show the same name: ${names.join(' | ')}`);
  } finally { srv.close(); }
});
