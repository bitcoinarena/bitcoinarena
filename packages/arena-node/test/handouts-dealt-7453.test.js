// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7453: whose lock it is at POST /refused-lock is said by the player's own handout of an open round, however many a stranger dealt under his key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, OPEN, CLOSED } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';

const id = (n) => sha256(new TextEncoder().encode(`round ${n}`)), KEY = sha256(Uint8Array.of(1)), OTHER = sha256(Uint8Array.of(2));
const point = (n) => Uint8Array.from([2, ...sha256(Uint8Array.of(3, n & 255, n >> 8))]);

function store() {
  const db = openStore(':memory:'), round = new Round(db);
  db.exec('DROP TRIGGER IF EXISTS round_census_insert');   // these rounds carry no contract to read
  const open = (rid, state = OPEN) => db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, 0)').run(Buffer.from(rid), Buffer.alloc(1), state);
  const deal = (rid, a0, atMs, playerPubkey = KEY) => {
    const h = { roundId: rid, playerPubkey, ephemeralPubkey: OTHER, needed: 2, commitments: [a0, point(9999)], shares: [] };
    db.prepare('INSERT INTO handouts (handout_id, round_id, bytes, accepted_ms) VALUES (?, ?, ?, ?)').run(Buffer.from(handoutId(h)), Buffer.from(rid), encodeHandout(h), atMs);
  };
  return { db, round, open, deal };
}

test('200 handouts a stranger dealt under the player\'s key in open rounds do not hide the player\'s own', () => {
  const { round, open, deal } = store(), mine = point(5000), old = id('old'), own = id('own');
  open(old, CLOSED); deal(old, mine, 500);
  for (let i = 0; i < 200; i++) { open(id(i)); deal(id(i), point(i), 10); }
  open(own); deal(own, mine, 100);
  open(id('late')); deal(id('late'), mine, 501);
  open(id('closed'), CLOSED); deal(id('closed'), mine, 100);
  const got = (o) => round.openRoundsDealtTo(KEY, { notRound: old, byMs: 500, ...o }).map(toHex);
  assert.deepEqual(got({ a0Hex: toHex(mine) }), [toHex(own)], 'the round of his own handout, taken in time, open');
  assert.equal(got({}).length, 201, 'a fee lock names no stake point: every open round of the key');
  assert.ok(got({}).includes(toHex(own)));
  assert.deepEqual(round.openRoundsDealtTo(KEY, { notRound: own, byMs: 500, a0Hex: toHex(mine) }), [], 'never the round asked about');
});

test('200 copies of the player\'s own handout in one round name that round once, and his own beside it', () => {
  const { round, open, deal } = store(), mine = point(5000), own = id('own');
  open(id(1)); for (let i = 0; i < 200; i++) { const h = { roundId: id(1), playerPubkey: KEY, ephemeralPubkey: sha256(Uint8Array.of(8, i)), needed: 2, commitments: [mine, point(i)], shares: [] };
    round.db.prepare('INSERT INTO handouts (handout_id, round_id, bytes, accepted_ms) VALUES (?, ?, ?, 10)').run(Buffer.from(handoutId(h)), Buffer.from(id(1)), encodeHandout(h)); }
  open(own); deal(own, mine, 100);
  assert.deepEqual(round.openRoundsDealtTo(KEY, { notRound: id('old'), byMs: 500, a0Hex: toHex(mine) }).map(toHex).sort(), [toHex(id(1)), toHex(own)].sort());
});

test('it is read by indexes, no table is scanned', () => {
  const { db, round, open, deal } = store();
  open(id(1)); deal(id(1), point(1), 1);
  let sql = null, args = null;
  const prepare = db.prepare.bind(db);
  round.db = new Proxy(db, { get: (t, k) => (k === 'prepare' ? (s) => { const st = prepare(s); return { all: (...a) => { sql = s; args = a; return st.all(...a); } }; } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  for (const a0Hex of [null, toHex(point(1))]) {
    round.openRoundsDealtTo(KEY, { notRound: id(2), byMs: 5, a0Hex });
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail);
    console.log('  PLAN', JSON.stringify(plan));
    assert.ok(plan.some((p) => /^SEARCH h USING .*INDEX/.test(p)) && plan.some((p) => /^SEARCH r USING .*INDEX/.test(p)), plan.join('; '));
    assert.ok(!plan.some((p) => /^SCAN/.test(p)), plan.join('; '));
  }
});
