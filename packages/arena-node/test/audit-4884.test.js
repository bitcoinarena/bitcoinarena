// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4884 (audit wf20 e0-longrun-faucet-1, gap in #4163): the NODE faucet's book.paid (POST /faucet, faucetDecide) was never folded. #4163
// folded only book.players; every node-faucet row of every past day stayed in `paid`, which every POST /faucet reads whole and faucetDecide scans
// twice. A stranger with IPv6 /64s asked dust-sized amounts (330 sat) and the faucet booked each: ~45,000 rows a day per /48 at its half share.
// SAFE: a dust ask is paid FAUCET_MIN_SATS (the day cap books at most 3,000 rows), and the hourly fold takes past days' settled node-faucet rows
// out of book.paid as it does the players' rows, keeping a paid-address set for pay-once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faucetDecide, foldPlayerBook, DAY_MS, FAUCET_DAY_CAP_SATS, FAUCET_NET48_SHARE, FAUCET_MIN_SATS } from '../src/faucet.js';

const NOW = Date.UTC(2026, 11, 12, 12);
const addr = (n) => `tb1q${n.toString(16).replace(/1/g, 'l').replace(/b/g, 'g').padStart(38, 'q')}`;
const v6 = (net, n) => `2001:db8:${net.toString(16)}:${n.toString(16)}::1`;

test('SAFE: a dust-sized node-faucet ask is paid the least row worth booking: one /48 books at most a few thousand rows a day', () => {
  const book = { paid: [] };
  let rows = 0;
  for (let i = 0; i < 2000; i++) {
    const ip = v6(1, Math.floor(i / 30));
    const d = faucetDecide({ address: addr(i), sats: 330, ip }, book, { nowMs: NOW });
    if (!d.ok) break;
    assert.ok(d.sats >= FAUCET_MIN_SATS, `a 330-sat ask is booked as ${d.sats} sat`);
    book.paid.push({ address: addr(i), ip, sats: d.sats, atMs: NOW, txid: 'x' });
    rows++;
  }
  assert.ok(rows <= Math.floor(FAUCET_DAY_CAP_SATS / FAUCET_NET48_SHARE / FAUCET_MIN_SATS), `one /48 booked ${rows} rows in a day`);
  assert.ok(rows > 0);
});

test('SAFE: the hourly fold takes past days\' node-faucet rows out of book.paid (pay-once still holds)', () => {
  const paid = [];
  for (let day = 2; day < 32; day++) for (let i = 0; i < 1000; i++) {
    const n = day * 1000 + i;
    paid.push({ address: addr(n), ip: v6(day, Math.floor(i / 30)), sats: 330, atMs: NOW - day * DAY_MS, txid: n.toString(16).padStart(64, '0') });
  }
  // today's, yesterday's and a pending row of long ago stay
  paid.push({ address: addr(1), ip: v6(99, 1), sats: 20000, atMs: NOW, txid: 'a'.repeat(64) });
  paid.push({ address: addr(2), ip: v6(99, 2), sats: 20000, atMs: NOW - DAY_MS, txid: 'b'.repeat(64) });
  paid.push({ address: addr(3), ip: v6(99, 3), sats: 20000, atMs: NOW - 5 * DAY_MS, txid: null, pending: true });
  const { book, archive } = foldPlayerBook({ players: [], paid, unsure: [] }, NOW);
  const left = (book.paid || []).filter((p) => !p.pending && Math.floor(p.atMs / DAY_MS) <= Math.floor(NOW / DAY_MS) - 2).length;
  assert.equal(left, 0, `${left} past-day node-faucet rows stay in book.paid after the fold`);
  assert.deepEqual(book.paid.map((p) => p.address), [addr(1), addr(2), addr(3)]);
  const again = faucetDecide({ address: addr(5000), sats: 20000, ip: '203.0.113.9' }, book, { nowMs: NOW });
  assert.equal(again.ok, false, 'a folded address is still refused');
  assert.match(again.why, /already/);
  assert.equal(book.paidDays.reduce((n, d) => n + d.rows, 0), 30000);
  assert.equal(book.paidDays.reduce((n, d) => n + d.sats, 0), 30000 * 330);
  let archived = 0; for (const [, rows] of archive) archived += rows.filter((r) => r.list === 'paid').length;
  assert.equal(archived, 30000, 'every folded row is archived');
  assert.equal((book.playerDays || []).length, 0, 'node-faucet rows are not counted as players\' grants');
  // a second fold changes nothing and keeps the set
  const second = foldPlayerBook(book, NOW);
  assert.equal(second.archive.size, 0);
  assert.equal(faucetDecide({ address: addr(31999), sats: 20000, ip: '203.0.113.9' }, second.book, { nowMs: NOW }).ok, false);
});
