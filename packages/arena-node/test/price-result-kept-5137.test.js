// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT SIGNS NO RESULT IT COULD NOT KEEP (kanban #5137): the round's one result was signed also when the store refused its row. After a restart, with
// one more reading in, the same seat signed another result of the same round. A store refuses when its level cannot be read or another connection writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const START = 1791700000000, STEP = 5000, LATE_WAIT = 600000;

/** Each way the store refuses one write: called with seat 0's store and its path, answers what ends it. */
const REFUSED = {
  'its level cannot be read': (db) => {
    let on = true;
    db.setAuthorizer((action, name, value) => (on && action === constants.SQLITE_PRAGMA && name === 'synchronous' && value == null ? constants.SQLITE_IGNORE : constants.SQLITE_OK));
    return () => { on = false; };
  },
  'another connection writes': (db, path) => {
    const other = new DatabaseSync(path);
    other.exec('BEGIN IMMEDIATE');
    return () => { other.exec('COMMIT'); other.close(); };
  },
};

for (const [name, refuseWrites] of Object.entries(REFUSED)) {
  test(`#5137 a result whose row the store refuses (${name}) is not signed, and the round keeps one result over a restart`, async (ctx) => {
    let t = 0, p = 0, lastSeatDown = true;
    const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = new Uint8Array(32).fill(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
    const bytes = encodeRoundContract({ ...decodeRoundContract(fromHex(CONTRACT_HEX)), protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
    const c = decodeRoundContract(bytes), rid = roundIdOf(c), rh = toHex(rid), kClose = closeSampleK(Number(c.blockTicks));
    const dir = mkdtempSync(join(tmpdir(), 'result-kept-5137-')), path = join(dir, 'seat0.db');
    ctx.after(() => rmSync(dir, { recursive: true, force: true }));
    const dbs = keys.map((_, i) => { const db = new DatabaseSync(i ? ':memory:' : path); db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL'); return db; });
    const seats = [];
    const fetcher = async (url, o) => {
      const i = Number(/^seat(\d)\//.exec(url)[1]);
      if (lastSeatDown && i === 6) throw new Error('down');
      const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
      const got = q ? seats[i].list(q[1], 0, q[2].split(',').map(Number)) : seats[i].reading(JSON.parse(o.body));
      return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
    };
    const seatOf = (i) => new PriceFeed({ identity: keys[i], pubkey: keys[i].pubkey, db: dbs[i], get: (id) => (toHex(id) === rh ? { contract: bytes, state: 0, closed_ms: null } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }] },
    { priceRound: () => true, readPrice: async () => p, now: () => t, fetcher, log: () => {}, peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) });
    keys.forEach((_, i) => seats.push(seatOf(i)));
    const atSample = (k) => START + (k - 1) * STEP + 300;
    for (let j = 64; j >= 1; j--) { t = atSample(1 - j); p = 8297000; for (const s of seats) await s.read(); }
    for (const [k, cents] of [[0, 8297000], [kClose, 8296000]]) {
      t = atSample(k);
      for (const [i, s] of seats.entries()) { p = cents + (k ? i * 100 : 0); await s.read(); }
      for (const s of seats.slice(0, 6)) await s.beat();
    }
    t = START + Number(msForTicks(BigInt(c.blockTicks)).ms) + 120000;
    await seats[0].result(rh);
    t += LATE_WAIT;

    const again = refuseWrites(dbs[0], path);
    const refused = await seats[0].result(rh);
    again();
    assert.equal(refused.ok, false, 'signed a result it did not keep');
    assert.equal(refused.signature, undefined);
    assert.equal(refused.status, 503);
    assert.match(refused.why, /could not keep/);

    const signed = await seats[0].result(rh);
    assert.equal(signed.ok, true, signed.why);
    lastSeatDown = false;
    const end = t;
    for (const [k, cents] of [[0, 8297000], [kClose, 8295500]]) { t = atSample(k); p = cents; await seats[6].read(); await seats[6].beat(); }
    t = end;
    seats[0] = seatOf(0);
    const later = await seats[0].result(rh);
    assert.equal(later.ok, true, later.why);
    assert.equal(later.resultId, signed.resultId, 'the round has two results by one seat');
  });
}
