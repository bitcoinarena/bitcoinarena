// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4833: regression test (adapted from audit wf20 e0-longrun-attest-1)
// wf20 e0-longrun-attest 1: price_signed 'result5' rows (one per price round whose RoundResult this seat signed) are never deleted.
// kanban #4363 kept slot 'result5' out of tidy()'s drop so a finished round never signs a second result - but no path deletes it once the
// round itself is gone from the store (transcript-prune dropped the unused round; #4290 dropped its price_ends). Any stranger's GET
// /round-result of each finished price round writes one row (with the counted readings, JSON) that stays for the seat's whole life.
// Safe behaviour: once the store no longer holds the round, its kept result goes with it (as #4290 does for price_ends).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';
import { usedMarkerTables } from '../src/transcript-prune.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const OPEN = 0;

test('price_signed result5 rows of a round no longer held are never deleted (unbounded per-uptime growth)', async () => {
  let t = 0, p = 0;
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const N = 6;   // six unused grid rounds of nextblock, nobody enters any
  const rounds = Array.from({ length: N }, (_, i) => {
    const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START), censusHeight: base.censusHeight + i });
    const rid = roundIdOf(decodeRoundContract(bytes));
    return { bytes, rid, rh: toHex(rid), state: OPEN, closed_ms: null, gone: false };
  });
  const byHex = new Map(rounds.map((r) => [r.rh, r]));
  const dbs = keys.map(() => new DatabaseSync(':memory:'));
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    const got = q ? seats[i].list(q[1], 0, q[2].split(',').map(Number)) : seats[i].reading(JSON.parse(o.body));
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  keys.forEach((k, i) => {
    const round = { identity: k, get pubkey() { return k.pubkey; }, db: dbs[i],
      get: (id) => { const r = byHex.get(toHex(id)); return r && !r.gone ? { contract: r.bytes, state: r.state, closed_ms: r.closed_ms } : null; },
      openRounds: () => rounds.filter((r) => r.state === OPEN && !r.gone).map((r) => ({ roundId: r.rid, contract: r.bytes })) };
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => p, now: () => t, fetcher, log: () => {},
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  const c = decodeRoundContract(rounds[0].bytes);
  const kClose = closeSampleK(Number(c.blockTicks));
  for (let j = 64; j >= 1; j--) { t = START - j * 5000 + 300; p = 8297000; for (const s of seats) await s.read(); }
  for (const [k, cents] of [[0, 8297000], [kClose, 8296000]]) {
    t = START + (k - 1) * 5000 + 300; p = cents;
    for (const s of seats) await s.read();
    for (const s of seats) await s.beat();
  }
  const db = dbs[0];
  const rowsOf = () => Number(db.prepare('SELECT COUNT(*) AS n FROM price_ends').get().n);
  assert.equal(rowsOf(), 2 * N, 'every unused round wrote both ends');
  // price_ends does not mark a round used: the unused-round prune is free to drop the rounds themselves
  assert.equal(usedMarkerTables(db).includes('price_ends'), false);

  // after the rounds' end, a stranger asks GET /round-result of each: the seat signs and keeps its one result (slot 'result5')
  const endMs0 = START + Number(msForTicks(BigInt(c.blockTicks)).ms);
  t = endMs0 + 120000;
  for (const r of rounds) { const got = await seats[0].result(r.rh); assert.equal(got.ok, true, `result of ${r.rh.slice(0, 8)}: ${got.why}`); }
  const signedRows = () => Number(db.prepare("SELECT COUNT(*) AS n FROM price_signed WHERE slot = 'result5'").get().n);
  assert.equal(signedRows(), N, 'one kept result per round');
  // days later: transcript-prune dropped the unused rounds (the store answers nothing for them), the minute tidy runs
  const endMs = START + Number(msForTicks(BigInt(c.blockTicks)).ms);
  t = endMs + 3 * 86400000;
  for (const r of rounds) r.gone = true;
  const let_go = seats[0].tidy();
  // a pass of the hourly sweep goes through the table in pieces, one a tidy (kanban #8378)
  for (let calls = 1; seats[0].endsSweeping && calls < 10; calls++) seats[0].tidy();
  assert.equal(seats[0].endsSweeping, false, 'the pass is over');
  assert.equal(let_go.length, N, 'tidy saw every round as finished (none held)');
  for (const r of rounds) assert.equal((await seats[0].result(r.rh)).ok, false, 'no read of a pruned round is answered');
  // SAFE: the ends of rounds the seat no longer holds are gone too
  assert.equal(signedRows(), 0, `price_signed still holds ${signedRows()} result5 rows for ${N} rounds the seat no longer holds - one row per price round forever`);
  assert.equal(rowsOf(), 0, `price_ends still holds ${rowsOf()} rows (${N} rounds) the seat no longer holds - one pair per price round forever`);
});
