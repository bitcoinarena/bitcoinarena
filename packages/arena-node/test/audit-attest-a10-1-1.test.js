// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT 2026-12-04 (attack audit, module attest, round 1, finding 1): GAP IN THE #1375 FIX - A FINISHED PROTOCOL-5 ROUND IS SIGNED AFRESH.
// #1375: a seat signs ONE RoundResult per protocol-5 round - the first is kept in price_signed (slot 'result5') before it is signed and is the
// answer from then on, so late readings can never make it sign a second result (two threshold-signed results of one round void or split a
// market on that game). But PriceFeed.tidy() (kanban #742 / #1181) lets go of a round past its objection window and DROPS its price_signed
// rows - 'result5' with them - while GET /round-result still answers (and signs) for the round from price_ends. POST /price-reading takes a
// committee key's second reading of an end at any time. So ONE committee seat (role b) waits for the window to pass, posts a second, other
// close reading to the honest seats (its key then counts for neither), and any GET /round-result makes each honest seat sign a NEW result
// over the six readings left - another close, another result id. Six honest signatures: a second threshold RoundResult of the round.
// SAFE: once a seat signed a round's result it never signs another one for that round - after the window and a tidy too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { priceReadingId, sampleTick } from '../../arena-protocol/src/price-sample.js';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;
const OPEN = 0, CLOSED = 1;

test('audit attest a10-1-1: a finished protocol-5 round is never signed a second, different RoundResult (gap in #1375)', async () => {
  let t = 0; let p = 0;
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  const A = { bytes, contract, rid, rh: toHex(rid), state: OPEN, closed_ms: null };
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    let got;
    if (q) got = seats[i].list(q[1], 0, q[2].split(',').map(Number));
    else got = seats[i].reading(JSON.parse(o.body));   // POST /price-reading
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, headers: { get: () => null }, json: async () => got,
      body: null, text: async () => JSON.stringify(got) };
  };
  keys.forEach((k, i) => {
    const round = { identity: k, get pubkey() { return k.pubkey; }, db: new DatabaseSync(':memory:'),
      get: (id) => (toHex(id) === A.rh ? { contract: A.bytes, state: A.state, closed_ms: A.closed_ms } : null),
      openRounds: () => (A.state === OPEN ? [{ roundId: A.rid, contract: A.bytes }] : []) };
    // the seats read slightly different prices (as real seats do): seat i reads p + i dollars
    seats.push(new PriceFeed(round, { priceRound: () => true, readPrice: async () => p + i * 100, now: () => t, fetcher, log: () => {},
      peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  // the round plays: the 64 moments before its start, then its start, a sample and its close - every seat reads and beats
  const kClose = closeSampleK(Number(contract.blockTicks));
  const setPrice = (at, cents) => { t = at; p = cents; };
  for (let j = 64; j >= 1; j--) { setPrice(START - j * 5000 + 300, 8297000); for (const s of seats) await s.read(); }
  for (const [k, price] of [[0, 8297000], [3, 8299000], [kClose, 8296000]]) {
    setPrice(START + (k - 1) * 5000 + 300, price);
    for (const s of seats) await s.read();
    for (const s of seats) await s.beat();
  }
  const endMs = START + Number(msForTicks(BigInt(contract.blockTicks)).ms);
  t = endMs + 1000;
  // THE ONE RESULT: every seat signs it at the end (the market on this round's game reads it)
  const first = [];
  for (const s of seats) { const got = await s.result(A.rh); assert.equal(got.ok, true, got.why); first.push(got); }
  const X = first[0].resultId;
  for (const got of first) assert.equal(got.resultId, X, 'the honest seats signed one result at the end');

  // the round closes; its objection window passes and the seats' tidy lets go of it (kanban #742)
  A.state = CLOSED; A.closed_ms = endMs + 2000;
  t = Math.max(endMs + 2000, Number(roundEndMs(contract))) + Number(contract.objectionWindowMs) + 1;
  for (const s of seats) s.tidy();

  // THE ATTACK: committee seat 6 (role b) signs a second, other reading of the close and posts it to every other seat (POST /price-reading)
  const M = keys[6];
  const priceCents = 8296000 + 600 + 12345;
  const signature = toHex(schnorr.sign(priceReadingId({ roundId: rid, tick: sampleTick(kClose), priceCents }), M.secret));
  const taken = [];
  for (let i = 0; i < 6; i++) taken.push(seats[i].reading({ round: A.rh, kind: 'sample', k: kClose, priceCents, key: toHex(M.pubkey), signature }));
  assert.ok(taken.every((x) => x.ok), `the second reading was not taken: ${JSON.stringify(taken[0])}`);

  // anyone asks GET /round-result again
  t += 1000;
  const again = [];
  for (let i = 0; i < 6; i++) { const got = await seats[i].result(A.rh); again.push(got); }
  const resigned = again.filter((g) => g.ok && g.resultId !== X);
  console.log('  a10-1-1:', JSON.stringify({ first: { result: X.slice(0, 16), close: first[0].closeCents },
    after: again.map((g) => (g.ok ? { result: g.resultId.slice(0, 16), close: g.closeCents } : { why: g.why })) }));
  // SAFE: no honest seat signs a second, different result of the round - so no second threshold RoundResult can form
  assert.equal(resigned.length, 0, `${resigned.length} of 6 honest seats signed a SECOND RoundResult of one finished round (close ${resigned[0] && resigned[0].closeCents} instead of ${first[0].closeCents}): a second threshold-signed result`);
});
