// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /rounds' LISTING MARK WITHOUT COUNTING THE STORE (kanban #5244).
//
// A kept listing is built again once its mark moves. The mark counted the closed rounds and the seating certificates on every read
// (SELECT COUNT(*) ... closed_ms IS NOT NULL): 80-90 ms a read over ~0.9 M rounds on a live seat, 3 % of its busy main thread (#5233
// profile). listing-mark.js reads the same events from the close counter (Round#closeSeq), the unused-round prune's tally and the
// seating certificates' newest rowid.
//
// PARITY: over a random run of the writes a seat makes (rounds opened, closed, seating certificates written and written twice, entries,
// signer nodes, unused rounds pruned), the new mark moves at every write where the counted mark moved - a kept listing is never answered
// past a change the old mark saw. It may move where the old did not (a prune pass that deleted only open rounds): one extra build.
// BENCH: both marks read over 900,000 closed rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore, OPEN, CLOSED } from '../src/store.js';
import { Round } from '../src/round.js';
import { listingMarkOf } from '../src/listing-mark.js';
import { pruneUnusedRounds } from '../src/transcript-prune.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { contractFor, b32 } from './window-fixture.js';

// THE MARK AS IT WAS (server.js before #5244), read without its one-second keep
const OLD_SQL = `SELECT (SELECT MAX(rowid) FROM rounds) AS r, (SELECT MAX(rowid) FROM entries) AS e,
  (SELECT COUNT(*) FROM rounds WHERE closed_ms IS NOT NULL) AS c, (SELECT COUNT(*) FROM seat_certs) AS s,
  (SELECT MAX(rowid) FROM signer_nodes) AS n`;
const oldMarkOf = (db) => { const q = db.prepare(OLD_SQL); return () => { const m = q.get(); return `${m.r}:${m.e}:${m.c}:${m.s}:${m.n}`; }; };
// the seating agent's table (seating-agent.js), made when it starts
const seatCerts = (db) => {
  db.exec('CREATE TABLE IF NOT EXISTS seat_certs (round_id BLOB NOT NULL, role TEXT NOT NULL, cert BLOB NOT NULL, PRIMARY KEY (round_id, role))');
  try { db.exec('ALTER TABLE seat_certs ADD COLUMN confirmed INTEGER'); } catch { /* there already */ }
};
const ridOf = (i) => { const r = new Uint8Array(32); r[0] = 0x5c; new DataView(r.buffer).setUint32(1, i); return r; };
// a seeded random: the same run every time
const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32; };

test('5244: the mark moves at every write where the counted mark moved (random run of a seat\'s writes)', () => {
  const db = openStore();
  seatCerts(db);
  let clock = 1_800_000_000_000;
  const round = new Round(db, () => clock, { plugins: [] });
  const bytes = encodeRoundContract(contractFor([schnorr.getPublicKey(b32(0x41)), schnorr.getPublicKey(b32(0x42))], 3000n, ['wss://r.example']));
  const tally = { deleted: 0 };
  const fresh = listingMarkOf({ db, closes: () => round.closeSeq, pruned: () => tally.deleted, keepMs: 0, now: () => clock });
  const old = oldMarkOf(db);
  const ins = db.prepare('INSERT OR IGNORE INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)');
  const cert = db.prepare('INSERT OR IGNORE INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 0)');
  const confirm = db.prepare('UPDATE seat_certs SET confirmed = 1 WHERE round_id = ? AND role = ?');
  const signer = db.prepare('INSERT OR IGNORE INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  const open = [], all = [];
  let next = 0;
  const openOne = () => { const rid = ridOf(next++); ins.run(rid, bytes, OPEN, clock); open.push(rid); all.push(rid); };
  for (let i = 0; i < 40; i++) openOne();
  const r = rng(5244);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const kinds = {
    open: () => openOne(),
    reopenSame: () => { if (all.length) ins.run(pick(all), bytes, OPEN, clock); },          // INSERT OR IGNORE of a held round: nothing written
    close: () => { if (!open.length) return; const i = Math.floor(r() * open.length); const rid = open.splice(i, 1)[0]; assert.equal(round.close(rid), true); },
    closeAgain: () => { const closed = all.filter((x) => !open.includes(x)); if (closed.length) assert.equal(round.close(pick(closed)), false); },
    cert: () => { if (all.length) cert.run(pick(all), pick(['game', 'settlement']), b32(7)); },
    confirm: () => { if (all.length) confirm.run(pick(all), 'game'); },
    signer: () => { if (all.length) signer.run(pick(all), b32(Math.floor(r() * 256))); },
    // the unused-round prune as server.js runs it: its tally moves by the rounds it deleted
    prune: () => {
      const cut = all.length ? all[Math.floor(r() * all.length)] : null;
      const goes = new Set(all.filter(() => r() < 0.15).map((x) => Buffer.from(x).toString('hex')));
      if (cut === null) return;
      const got = pruneUnusedRounds({ db, nowMs: clock, goesAt: (row) => (goes.has(Buffer.from(row.round_id).toString('hex')) ? 0 : Infinity),
        onDeleted: (rid) => { const h = Buffer.from(rid).toString('hex'); round.forget(new Uint8Array(rid));
          for (const a of [open, all]) { const i = a.findIndex((x) => Buffer.from(x).toString('hex') === h); if (i >= 0) a.splice(i, 1); } } });
      tally.deleted += got.deleted;
    },
  };
  const weights = [['open', 3], ['reopenSame', 1], ['close', 4], ['closeAgain', 1], ['cert', 3], ['confirm', 1], ['signer', 1], ['prune', 1]];
  const total = weights.reduce((n, [, w]) => n + w, 0);
  let prevOld = old(), prevNew = fresh();
  const moved = { both: 0, newOnly: 0, neither: 0 };
  const extraBy = {};
  for (let step = 0; step < 1500; step++) {
    let x = r() * total, kind = weights[0][0];
    for (const [k, w] of weights) { if (x < w) { kind = k; break; } x -= w; }
    clock += 1000;
    kinds[kind]();
    const o = old(), n = fresh();
    const oldMoved = o !== prevOld, newMoved = n !== prevNew;
    assert.ok(!oldMoved || newMoved, `step ${step} (${kind}): the counted mark moved (${prevOld} -> ${o}) and the new one did not (${n})`);
    if (oldMoved) moved.both++; else if (newMoved) { moved.newOnly++; extraBy[kind] = (extraBy[kind] || 0) + 1; } else moved.neither++;
    prevOld = o; prevNew = n;
  }
  console.log(`  PARITY: 1500 writes - both marks moved ${moved.both}, only the new ${moved.newOnly} (${JSON.stringify(extraBy)}), neither ${moved.neither}; ${round.closeSeq} closes, ${tally.deleted} pruned`);
  for (const k of Object.keys(extraBy)) assert.equal(k, 'prune', `the new mark moved alone on a ${k}`);
  assert.ok(moved.both > 500 && tally.deleted > 0 && round.closeSeq > 100, 'the run exercised closes, certificates and prunes');
});

test('5244: the mark kept a second, as before; the re-signed rows counted at once', () => {
  const db = openStore();
  seatCerts(db);
  let clock = 1000, resigned = 0, closes = 0;
  const mark = listingMarkOf({ db, closes: () => closes, resigned: () => resigned, now: () => clock });
  const a = mark();
  closes++;
  assert.equal(mark(), a, 'within a second the read is answered again');
  resigned++;
  assert.notEqual(mark(), a, 'a re-signed row moves the mark at once');
  clock += 1000;
  assert.notEqual(mark().split(':').slice(0, -1).join(':'), a.split(':').slice(0, -1).join(':'), 'a second on, the close is read');
  // a store without the seating agent's table answers the time, as before (asked again a second later)
  const bare = openStore();
  const m2 = listingMarkOf({ db: bare, now: () => 77 });
  assert.equal(m2(), '77:0');
});

test('5244: BENCH - the mark read over 900,000 closed rounds', () => {
  const db = openStore();
  seatCerts(db);
  const ROWS = 900_000;
  const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)');
  const cert = db.prepare('INSERT INTO seat_certs (round_id, role, cert, confirmed) VALUES (?, ?, ?, 1)');
  const blob = new Uint8Array(1);
  db.exec('BEGIN');
  for (let i = 0; i < ROWS; i++) {
    const rid = ridOf(i);
    ins.run(rid, blob, i < ROWS - 2000 ? CLOSED : OPEN, i, i < ROWS - 2000 ? i + 1 : null);
    if (i % 8 === 0) cert.run(rid, 'game', blob);
  }
  db.exec('COMMIT');
  const old = oldMarkOf(db);
  const fresh = listingMarkOf({ db, closes: () => ROWS - 2000, keepMs: 0 });
  const time = (fn, n) => { fn(); const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) fn(); return Number(process.hrtime.bigint() - t) / 1e6 / n; };
  const msOld = time(old, 10), msNew = time(fresh, 200);
  console.log(`  BENCH: ${ROWS} rounds (${ROWS - 2000} closed), ${ROWS / 8} seating certificates: counted mark ${msOld.toFixed(2)} ms a read, new ${msNew.toFixed(4)} ms (${(msOld / msNew).toFixed(0)}x)`);
  assert.ok(msNew * 20 < msOld, `the new mark (${msNew} ms) is not far below the counted one (${msOld} ms)`);
});
