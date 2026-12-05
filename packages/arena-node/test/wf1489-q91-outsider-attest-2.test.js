// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 outsider-attest 2: GET /round-result (public, no bond, not in the door cache) on a protocol-5 price round makes the seat
// redo BIP-340 work on EVERY call, though nothing changed since the last one: before it signed (one committee seat down, so the
// seat waits 2 x ASK_ENDS_EVERY_MS for the last readings and answers 503) each call re-verifies every end reading it holds
// (roundResultFromReadings) and every peer result with its counted readings (#peerResult); once it signed, each call makes a
// fresh schnorr.sign of the kept result id (#result5's kept path). A stranger who only knows a round id repeats the GET and holds
// the seat's one thread with crypto - every market on a game and every page asks this door of the source round.
// SAFE: a repeat GET /round-result with nothing new held costs no signature check and no new signature (the work is kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { decodeRoundContract, encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { PriceFeed, closeSampleK } from '../src/price-feed.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];
const b32 = (n) => new Uint8Array(32).fill(n);
const START = 1791700000000;

function network({ readings, now, dbs, down }) {
  const keys = [1, 2, 3, 4, 5, 6, 7].map((n) => { const secret = b32(n + 40); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const base = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = encodeRoundContract({ ...base, protocolVersion: 5, nodes: keys.map((k) => k.pubkey), startTimeMs: BigInt(START) });
  const contract = decodeRoundContract(bytes);
  const rid = roundIdOf(contract);
  const seats = [];
  const fetcher = async (url, o) => {
    const i = Number(/^seat(\d)\//.exec(url)[1]);
    if (down.has(i)) throw new Error('connection refused');
    const q = /^seat\d\/price-samples\?round=([0-9a-f]{64})&ks=([0-9,]+)$/.exec(url);
    const got = q ? seats[i].list(q[1], 0, q[2].split(',').map(Number)) : seats[i].reading(JSON.parse(o.body));
    return { ok: got.ok !== false, status: got.ok === false ? got.status : 200, json: async () => got };
  };
  keys.forEach((k, i) => {
    seats.push(new PriceFeed({ identity: k, get pubkey() { return k.pubkey; }, get: (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null),
      openRounds: () => [{ roundId: rid, contract: bytes }], db: dbs[i] },
    { priceRound: () => true, readPrice: async () => readings[i](), now, fetcher, peersFor: () => keys.map((_, j) => `seat${j}`).filter((u) => u !== `seat${i}`) }));
  });
  return { seats, rid, rh: toHex(rid), keys, contract };
}

// the cost of one BIP-340 verify and one sign on this machine, to read a call's time in signature checks
function cryptoUnit(keys) {
  const msg = b32(7), sig = schnorr.sign(msg, keys[0].secret);
  let t0 = performance.now(); for (let i = 0; i < 40; i++) schnorr.verify(sig, msg, keys[0].pubkey); const v = (performance.now() - t0) / 40;
  t0 = performance.now(); for (let i = 0; i < 40; i++) schnorr.sign(msg, keys[0].secret); const s = (performance.now() - t0) / 40;
  return { v, s };
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

test('wf1489-q91-outsider-attest-2: a stranger repeating GET /round-result does not make the seat redo signature work each time', async () => {
  let t; let base;
  const dbs = [0, 1, 2, 3, 4, 5, 6].map(() => new DatabaseSync(':memory:'));
  // committee seat 6 is down for the round (a common case: a restart, a host off)
  const down = new Set();
  const net = network({ readings: [0, 1, 2, 3, 4, 5, 6].map((i) => () => base + i * 10), now: () => t, dbs, down });
  const kClose = closeSampleK(Number(net.contract.blockTicks));
  for (const [k, p] of [[0, 8297000], [kClose, 8296000]]) { t = START + (k - 1) * 5000 + 300; base = p; for (const s of net.seats.slice(0, 6)) await s.beat(); }
  down.add(6);
  const seat = net.seats[0];
  const end = START + Number(msForTicks(BigInt(net.contract.blockTicks)).ms);
  t = end + 1000;
  const first = await seat.result(net.rh);   // the seat's own exchange with the committee
  const unit = cryptoUnit(net.keys);
  // A: before it signs - the same second, nothing new held: the stranger's repeat GETs
  const before = [];
  let last = null;
  for (let i = 0; i < 25; i++) { const t0 = performance.now(); last = await seat.result(net.rh); before.push(performance.now() - t0); }
  // B: once it signed (after the wait) - every later GET answers the kept result
  t = end + 70000;
  const signed = await seat.result(net.rh);
  const after = [];
  for (let i = 0; i < 25; i++) { const t0 = performance.now(); await seat.result(net.rh); after.push(performance.now() - t0); }
  const mB = median(before), mA = median(after);
  console.log(`  FACTS: one verify ${unit.v.toFixed(2)} ms, one sign ${unit.s.toFixed(2)} ms; first ask: ${first.ok ? 'ok' : `${first.status} ${String(first.why).slice(0, 80)}`}; `
    + `repeat GET before it signed: ${last.ok ? 'ok' : last.status} median ${mB.toFixed(2)} ms (~${(mB / unit.v).toFixed(1)} verifies); `
    + `signed=${signed.ok}; repeat GET after: median ${mA.toFixed(2)} ms (~${(mA / unit.s).toFixed(1)} signs)`);
  assert.equal(signed.ok, true, signed.why);
  assert.ok(mB < unit.v, `each repeat GET /round-result before the seat signed cost ${mB.toFixed(2)} ms, ~${(mB / unit.v).toFixed(1)} BIP-340 verifies, with nothing new held`);
  assert.ok(mA < unit.s / 2, `each repeat GET /round-result after the seat signed cost ${mA.toFixed(2)} ms, ~${(mA / unit.s).toFixed(1)} fresh BIP-340 signatures of the same kept result`);
});
