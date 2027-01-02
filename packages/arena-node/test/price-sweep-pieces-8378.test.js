// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #8378: the hourly sweep of old price ends (kanban #4290 / #4816 / #4833) goes through the price tables in small pieces - one
// tidy() looks at no more than 2,048 rounds, so the node does not stand still while it sweeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { PriceFeed } from '../src/price-feed.js';
import { Round } from '../src/round.js';

const CONTRACT = fromHex(readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1]);
const PIECE = 2048, HOUR = 3600000, MINUTE = 60000, N = 10000;
const CLOSED = 1;   // any state but open: Round.get answers the row only when its contract parses
const TABLES = ['price_ends', 'price_signed', 'price_cert_ends'];
const hex = (i) => i.toString(16).padStart(8, '0') + 'c'.repeat(56);

/** A feed over a real `rounds` table read by the real Round.get; every tenth of the `n` rounds is gone from it, `broken` has a contract that does not parse. */
function setup(n, { broken = -1 } = {}) {
  const secret = new Uint8Array(32).fill(7);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, state INTEGER NOT NULL, contract BLOB NOT NULL, closed_ms INTEGER)');
  // every look-up of a round by its id is counted, whoever makes it (Round.get or the sweep's own statement)
  const looks = { n: 0 };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM rounds WHERE round_id = \?/.test(sql)) return st;
    return { get: (...a) => { looks.n++; return st.get(...a); } };
  };
  const round = { identity: { secret, pubkey: schnorr.getPublicKey(secret) }, get pubkey() { return this.identity.pubkey; }, db,
    get: Round.prototype.get, contractOf: Round.prototype.contractOf, openRounds: () => [] };
  const clock = { t: 1791700000000 };
  const feed = new PriceFeed(round, { now: () => clock.t, log: () => {} });
  const row = prepare('INSERT INTO rounds (round_id, state, contract, closed_ms) VALUES (?, ?, ?, NULL)');
  const put = [
    prepare('INSERT INTO price_ends (round, k, tick, cents, sigs) VALUES (?, 0, 0, 8297000, \'[]\')'),
    prepare('INSERT INTO price_signed (round, slot, value) VALUES (?, \'result5\', \'{}\')'),
    prepare('INSERT INTO price_cert_ends (round, k, tick, cents, id, readings, sigs) VALUES (?, 0, 0, 8297000, \'x\', \'[]\', \'[]\')'),
  ];
  const gone = [], held = [];
  db.exec('BEGIN');
  for (let i = 0; i < n; i++) {
    const rh = hex(i);
    if (i % 10 === 0) gone.push(rh);
    else { held.push(rh); row.run(fromHex(rh), CLOSED, i === broken ? new Uint8Array(3) : CONTRACT); }
    for (const p of put) p.run(rh);
  }
  db.exec('COMMIT');
  const rowsOf = (table) => new Set(prepare(`SELECT DISTINCT round FROM ${table}`).all().map((r) => r.round));
  /** One minute on, one tidy; answers the look-ups it made. */
  const minute = () => { clock.t += MINUTE; looks.n = 0; feed.tidy(); return looks.n; };
  return { feed, clock, minute, rowsOf, gone, held };
}

test('one tidy looks at no more than 2,048 rounds, and a pass reaches every round', () => {
  const { clock, minute, rowsOf, gone, held } = setup(N);
  const perTidy = [];
  const begun = clock.t + MINUTE;   // the first tidy begins the pass
  for (let calls = 0; calls < 20; calls++) { const n = minute(); if (!n) break; perTidy.push(n); }
  assert.ok(Math.max(...perTidy) <= PIECE, `one tidy looked at ${Math.max(...perTidy)} rounds (per tidy: ${perTidy.join(', ')})`);
  assert.equal(perTidy.reduce((a, b) => a + b, 0), N, 'every round looked at once in the pass');
  assert.equal(perTidy.length, Math.ceil(N / PIECE), 'a pass under way goes on with every tidy');
  for (const table of TABLES) {
    const left = rowsOf(table);
    assert.equal(gone.filter((rh) => left.has(rh)).length, 0, `${table} keeps rows of rounds no longer held`);
    assert.equal(held.filter((rh) => !left.has(rh)).length, 0, `${table} lost rows of held rounds`);
  }
  // the next pass begins an hour after the BEGIN of this one, not before
  while (clock.t + MINUTE < begun + HOUR) assert.equal(minute(), 0, `a pass began ${clock.t - begun} ms after the last one began`);
  assert.equal(clock.t + MINUTE, begun + HOUR);
  assert.equal(minute(), PIECE, 'the next pass begins after the hour, from the first round');
});

test('a round whose row is there but whose contract does not parse keeps its ends', () => {
  const { minute, rowsOf } = setup(100, { broken: 5 });
  minute();
  for (const table of TABLES) assert.equal(rowsOf(table).has(hex(5)), true, `${table} dropped the rows of a round that still has its row`);
});

test('a failure in the middle of a piece ends the pass; the next one begins after the hour', () => {
  const { feed, clock, minute, rowsOf, gone } = setup(N);
  const drop = feed.ends.drop;
  feed.ends.drop = { run: () => { throw new Error('disk'); } };
  const begun = clock.t + MINUTE;
  assert.ok(minute() > 0, 'the pass began');
  feed.ends.drop = drop;
  while (clock.t + MINUTE < begun + HOUR) assert.equal(minute(), 0, 'the failed pass went on');
  assert.equal(rowsOf('price_ends').has(gone[0]), true);
  assert.ok(minute() > 0, 'the next pass begins after the hour');
  assert.equal(rowsOf('price_ends').has(gone[0]), false, 'the next pass begins at the first round again');
});
