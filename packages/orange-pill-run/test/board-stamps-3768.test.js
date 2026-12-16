// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Kanban #3768 (follow-up of #3737): the kept public answers (GET /board, /round, /rounds and the kept board of the unsigned GET /replay/<id>) are
// stamped with the store's change count minus the bookkeeping writes (#3737). Every other write a stranger can make for free still moved it, so a
// stranger who sends one such write from a fresh key before each unsigned public read rebuilt the whole board (every scored run parsed) every time:
//   POST /name from a key with no scored run (its name is on no board), POST /attempt (a free round's run, or a paid round's run whose entry is not
//   paid), POST /submit refused (junk, too fast, ...), sent after the deadline, or sent while the entry is unpaid ('awaiting'), and
//   POST /attempt/check of an entry that was never paid ('unpaid').
// The safe behaviour: only writes that change what the kept answers show (scored runs, the names and attempt counts of board rows, paid entries
// in a pot, round states) drop them - each of those still shows at once, in the same second.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48, logOf, keypair, signIn, world, openRound } from './server-helpers.mjs';

/** Count the board builds: runsOf's read of every scored run of a round (as audit-opr-a8-1-2 does). */
function countBuilds(opr) {
  const c = { n: 0 };
  const prep = opr.db.prepare.bind(opr.db);
  opr.db.prepare = (sql) => { if (sql.startsWith("SELECT * FROM attempts WHERE round = ? AND state = 'scored'")) c.n++; return prep(sql); };
  return c;
}
async function serve(opr) {
  const srv = createServer((q, s) => opr.handle(q, s));
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}
function client(base, clock) {
  const get = async (p) => { const x = await fetch(base + p); const j = await x.json(); assert.equal(x.status, 200, `${p}: ${JSON.stringify(j)}`); return j; };
  const post = async (kp, p, b) => {
    const body = JSON.stringify(b);
    const x = await fetch(base + p, { method: 'POST', body, headers: { 'content-type': 'application/json', authorization: signIn(kp, { path: p, method: 'POST', body, createdAt: Math.floor(clock() / 1000) }) } });
    return { status: x.status, ...(await x.json()) };
  };
  return { get, post };
}

test('#3768: free writes from fresh keys (a name, a free run, a refused or late submit) between unsigned public reads rebuild no board', async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0, ipAttemptsShare: 1e9 } });
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  // a board of 30 players, 2 scored runs each
  const players = [];
  for (let i = 0; i < 30; i++) {
    const kp = keypair(); players.push(kp);
    for (let k = 0; k < 2; k++) {
      const s = await opr.startAttempt(kp.pk, { round: r.id, ip: `10.0.${i}.${k}` }); assert.ok(s.ok, s.why);
      t += 70000; assert.ok(opr.submit(kp.pk, { attempt: s.attempt, token: s.token, log: logOf(12 + i + k) }, {}).ok); t -= 70000;
    }
  }
  t += 70000;
  // fresh keys' runs opened now, sent later (refused, or after their deadline)
  const open = [];
  for (let i = 0; i < 40; i++) { const kp = keypair(); const s = await opr.startAttempt(kp.pk, { round: r.id, ip: `10.1.${i}.1` }); assert.ok(s.ok, s.why); open.push([kp, s]); }
  const builds = countBuilds(opr);
  const { srv, base } = await serve(opr);
  const { get, post } = client(base, () => t);
  try {
    const b0 = await get('/board');
    assert.equal(b0.board.length, 30);
    const best = b0.board[0].replay;
    await get('/rounds'); await get(best);
    builds.n = 0;
    const reads = async () => { await get('/board'); await get('/rounds'); await get(best); };
    const seen = {};
    const run = async (what, write) => {
      const n0 = builds.n;
      for (let i = 0; i < 10; i++) { await write(i); await reads(); }
      seen[what] = builds.n - n0;
    };
    // a fresh key's name: on no board
    await run('POST /name (fresh key)', async (i) => { const x = await post(keypair(), '/name', { name: `Fresh ${i}` }); assert.equal(x.status, 200, x.why); });
    // a fresh key's free run (not on the board until it is scored)
    await run('POST /attempt (fresh key, free round)', async () => { const x = await post(keypair(), '/attempt', { round: r.id }); assert.equal(x.status, 200, x.why); });
    // a fresh key's junk submit: refused, not on the board
    await run('POST /submit refused (malformed)', async (i) => { const [kp, s] = open[i]; const x = await post(kp, '/submit', { attempt: s.attempt, token: s.token, log: { v: 'x' } }); assert.equal(x.status, 409); assert.match(x.why, /malformed/); });
    await run('POST /submit refused (wrong version, log kept)', async (i) => { const [kp, s] = open[10 + i]; const x = await post(kp, '/submit', { attempt: s.attempt, token: s.token, log: logOf(12, 'opr-old') }); assert.equal(x.status, 409); assert.match(x.why, /wrong game version/); });
    // runs sent after their 10 minutes (timeout)
    t += 11 * 60000;
    await run('POST /submit after the deadline', async (i) => { const [kp, s] = open[20 + i]; const x = await post(kp, '/submit', { attempt: s.attempt, token: s.token, log: logOf(12) }); assert.equal(x.status, 409); assert.match(x.why, /over/); });
    console.log('board builds per 10 write+read triples:', JSON.stringify(seen));
    for (const [what, n] of Object.entries(seen)) {
      assert.equal(n, 0, `${what} before each unsigned GET /board, /rounds, /replay/<id> rebuilt the board ${n} times in 10`);
    }
  } finally { srv.close(); }
});

test('#3768: a board player sending its own name again rebuilds no board', async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }), log: () => {}, cfg: { entrySats: 0 } });
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound(), kp = keypair();
  const s = await opr.startAttempt(kp.pk, { round: r.id, ip: '192.0.2.9' }); assert.ok(s.ok, s.why);
  t += 70000; assert.ok(opr.submit(kp.pk, { attempt: s.attempt, token: s.token, log: logOf(20) }, {}).ok);
  const { srv, base } = await serve(opr);
  const { get, post } = client(base, () => t);
  const builds = countBuilds(opr);
  try {
    assert.equal((await post(kp, '/name', { name: 'Kept Name' })).status, 200);
    assert.equal((await get('/board')).board[0].name, 'Kept Name');
    builds.n = 0;
    for (let i = 0; i < 10; i++) { assert.equal((await post(kp, '/name', { name: `Kept${' '.repeat(2 + i)}Name` })).status, 200); await get('/board'); }   // a new sign-in each: the runs of spaces read as one name (#3375)
    assert.equal(builds.n, 0, `the same name sent again 10 times rebuilt the board ${builds.n} times`);
  } finally { srv.close(); }
});

// 2.0 (kanban #4061): an entry fee is refused, no paid round is served - the paid-round cases are kept for the reference only
test.skip('#3768: in a paid round, a fresh key\'s unpaid run (opened, sent while unpaid, never paid) rebuilds no board', async () => {
  const w = world({ start: '2026-11-23T00:00:00Z' });
  const r = await openRound(w);
  w.clock.set(r.start_ms + 60000);
  // a board: one paid, scored run
  const kp0 = keypair();
  const s0 = await w.opr.startAttempt(kp0.pk, { round: r.id }); assert.ok(s0.ok, s0.why);
  w.lnd.pay(s0.invoice); assert.equal((await w.opr.checkAttempt(kp0.pk, s0.attempt)).state, 'started');
  w.clock.add(70000);
  assert.equal((await w.opr.submitChecked(kp0.pk, { attempt: s0.attempt, token: s0.token, log: logOf(20) })).state, 'scored');
  const { srv, base } = await serve(w.opr);
  const { get, post } = client(base, w.clock.now);
  const builds = countBuilds(w.opr);
  try {
    const pot0 = (await get('/round')).round.potSats;
    assert.equal((await get('/board')).board.length, 1);
    builds.n = 0;
    const late = [];
    for (let i = 0; i < 5; i++) {
      const kp = keypair();
      const a = await post(kp, '/attempt', { round: r.id }); assert.equal(a.status, 200, a.why); assert.equal(a.state, 'pending-entry');
      await get('/board'); await get('/round');
      w.clock.add(3000);   // sent at once, the entry not paid: kept waiting ('awaiting'), not on the board
      const x = await post(kp, '/submit', { attempt: a.attempt, token: a.token, log: logOf(1) }); assert.equal(x.status, 200, x.why); assert.equal(x.state, 'pending-entry');
      await get('/board'); await get('/round');
      late.push([kp, a]);
    }
    w.clock.add(60000);   // the entries' 30 s are over: never paid
    for (const [kp, a] of late) {
      const c = await post(kp, '/attempt/check', { attempt: a.attempt }); assert.equal(c.state, 'entry-not-paid');
      await get('/board'); await get('/round');
    }
    assert.equal((await get('/round')).round.potSats, pot0);
    assert.equal(builds.n, 0, `unpaid runs of fresh keys rebuilt the board ${builds.n} times`);
  } finally { srv.close(); }
});

test('#3768 keeps #3354: every write the kept answers show is shown at once, in the same second', async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0, ipAttemptsShare: 1e9 } });
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound(), kp = keypair();
  const s = await opr.startAttempt(kp.pk, { round: r.id, ip: '192.0.2.9' }); assert.ok(s.ok, s.why);
  const fresh = keypair();
  const sf = await opr.startAttempt(fresh.pk, { round: r.id, ip: '192.0.2.10' }); assert.ok(sf.ok, sf.why);
  t += 70000;
  assert.ok(opr.submit(kp.pk, { attempt: s.attempt, token: s.token, log: logOf(20) }, {}).ok);
  const { srv, base } = await serve(opr);
  const { get, post } = client(base, () => t);
  try {
    let b = await get('/board'); await get('/rounds');
    assert.equal(b.board.length, 1); assert.equal(b.board[0].attempts, 1);
    // a board player's new name: on /board and as the round's best on /rounds and /round
    assert.equal((await post(kp, '/name', { name: 'Board Name' })).status, 200);
    assert.equal((await get('/board')).board[0].name, 'Board Name');
    assert.equal((await get('/rounds')).rounds.find((x) => x.id === r.id).best.name, 'Board Name');
    assert.equal((await get('/round')).round.best.name, 'Board Name');
    // a board player's new run in a free round: its row's attempt count
    const a2 = await post(kp, '/attempt', { round: r.id }); assert.equal(a2.status, 200, a2.why);
    assert.equal((await get('/board')).board[0].attempts, 2, 'a board player\'s new run is counted on its row at once');
    // a fresh key's scored run: a new row, its replay public at once
    const f = await post(fresh, '/submit', { attempt: sf.attempt, token: sf.token, log: logOf(30) }); assert.equal(f.status, 200, f.why);
    b = await get('/board');
    assert.equal(b.board.length, 2);
    assert.equal((await get('/round')).round.players, 2);
    const top = b.board.find((x) => x.score === 300); assert.ok(top, 'the new run is on the board');
    await get(top.replay);
    // that player's name, set now: shown at once (its run is on the board)
    assert.equal((await post(fresh, '/name', { name: 'New Leader' })).status, 200);
    assert.equal((await get('/board')).board[0].name, 'New Leader');
  } finally { srv.close(); }
});

// 2.0 (kanban #4061): no paid entry, no pot
test.skip('#3768 keeps #3354: a paid entry raises the pot at once', async () => {
  const w = world({ start: '2026-11-23T00:00:00Z' });
  const r = await openRound(w);
  w.clock.set(r.start_ms + 60000);
  const { srv, base } = await serve(w.opr);
  const { get, post } = client(base, w.clock.now);
  try {
    const pot0 = (await get('/round')).round.potSats;
    const kp = keypair();
    const a = await post(kp, '/attempt', { round: r.id }); assert.equal(a.status, 200, a.why);
    assert.equal((await get('/round')).round.potSats, pot0, 'an unpaid entry is not in the pot');
    w.lnd.pay(a.invoice);
    const c = await post(kp, '/attempt/check', { attempt: a.attempt }); assert.equal(c.state, 'started');
    assert.equal((await get('/round')).round.potSats, pot0 + r.entry_sats, 'the paid entry is in the pot at once');
  } finally { srv.close(); }
});
