// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4784 (measured 2026-12-14 on seat 1 (the seat host)'s restart): every start walked every closed round of the store (~900,000 on a testnet4
// seat) for runs short of final - each round's signer row read and its runs' finality checked signature by signature - 6+ minutes of the
// seat's thread while its peers queued 512 connections deep and /identity timed out. The walk keeps how far it got (start_marks), and the
// next start reads only the rounds it picked again and the rounds closed since.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, CLOSED } from '../src/store.js';
import { Round } from '../src/round.js';
import { serve } from '../src/server.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const id = (n) => { const b = new Uint8Array(32); b[0] = 0x47; b[30] = (n >>> 8) & 255; b[31] = n & 255; return b; };
const DAY = 86400000;
const contract = encodeRoundContract(contractFor([b32(0x11), b32(0x33)], 3000n, ['wss://r.example']));
const putClosed = (db, n, closedMs) => db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)')
  .run(id(n), contract, CLOSED, closedMs - 1000, closedMs);
// every row a read of closed rounds handed back
const counting = (db) => {
  const seen = { rows: 0 };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM rounds WHERE state = \?/.test(sql)) return st;
    return new Proxy(st, { get: (t, k) => (k === 'all' ? (...a) => { const r = t.all(...a); seen.rows += r.length; return r; } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  };
  return seen;
};
const markOf = async (b) => { for (const stop = Date.now() + 10000; Date.now() < stop; await new Promise((r) => setTimeout(r, 50))) { const m = b.round.startMark('close-resume'); if (m) return m; } return null; };

test('#4784 the rounds a start walks again: those it picked, then those closed since, none closed before', () => {
  const db = openStore(':memory:');
  const now = Date.now();
  for (let n = 0; n < 40; n++) putClosed(db, n, now - 10 * DAY + n);          // long closed
  for (let n = 40; n < 50; n++) putClosed(db, n, now - 1000 + n);             // closed since the mark
  const r = new Round(db);
  const got = [...r.closedToResume({ closedBefore: now - DAY, picked: [toHex(id(3)), toHex(id(7)), 'nonsense', toHex(id(999))] })].map(toHex);
  assert.deepEqual(got, [id(3), id(7), ...Array.from({ length: 10 }, (_, k) => id(40 + k))].map(toHex));
  db.close();
});

test('#4784 a start keeps its walk\'s mark; the next start reads only the rounds closed since', async () => {
  const db = openStore(':memory:');
  const now = Date.now();
  for (let n = 0; n < 600; n++) putClosed(db, n, now - 30 * DAY + n * 1000);   // a store's history, none of it this node's
  for (let n = 600; n < 605; n++) putClosed(db, n, now - 60000 + n);           // closed in the last minute
  const a = await serve(db, { plugins: [], port: 0 });
  let mark;
  try {
    mark = await markOf(a);
    assert.ok(mark, 'the first start kept no mark of its walk');
    assert.deepEqual(mark.picked, []);
    assert.ok(mark.closedBefore <= now - DAY + 5000 && mark.closedBefore >= now - DAY - 60000, `closedBefore ${mark.closedBefore} is not a day before the walk`);
  } finally { await a.close(); }
  const seen = counting(db);
  const b = await serve(db, { plugins: [], port: 0 });
  try {
    for (const stop = Date.now() + 10000; Date.now() < stop && seen.rows < 5; await new Promise((r) => setTimeout(r, 50))) { /* the walk runs */ }
    await new Promise((r) => setTimeout(r, 300));
    // the five rounds of the last minute, not the 600 before the mark
    assert.ok(seen.rows >= 5 && seen.rows < 100, `the second start read ${seen.rows} closed rounds`);
  } finally { await b.close(); db.close(); }
});
