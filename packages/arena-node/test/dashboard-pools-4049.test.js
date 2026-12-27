// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4049 (measured 2026-11-30 on seat 7): GET /dashboard.json held the loop 7-18 s on every call - every read asked the census
// committees of every paying round this seat signed in (a census derivation each, past the roster's bounded caches). The drawn pools are
// kept per round, the ones not kept yet are asked in slices off the loop, and the answer is the same bytes as asking every pool every time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { dashboardData, keptPools, warmPools } from '../src/dashboard.js';
import { HOSTED } from './plugins/hosted.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';

const NOW = Date.UTC(2026, 10, 30, 12);
const ROUNDS = 30;
const POOL_MS = 40;   // one census derivation, at the low end of what seat 7 measured per round

function seat() {
  const round = new Round(openStore(), () => NOW, { plugins: HOSTED });
  const me = round.pubkey; const db = round.db;
  for (let i = 0; i < ROUNDS; i++) {
    const contract = { ...contractFor([me, b32(0x44)], 3000n, ['wss://r.example']), stakeMsat: 100000n, censusHeight: 900000 + (i % 3), startTimeMs: BigInt(NOW - 86400000 + i) };
    const rid = roundId(contract);
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), NOW - 3600000);
    const player = b32(0x51);
    const e = { roundId: rid, playerPubkey: player, sessionPubkey: b32(0x60), stakeCommitment: b32(0x70), stakeMsat: 100000n,
      feeMsat: 2000n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80), stakePoint: Uint8Array.from([2, ...b32(0x90)]),
      feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
    const eid = entryId(e);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), NOW - 3000000 + i);
    const bytes = joinSignedResult(encodePlayerResult({ roundId: rid, playerPubkey: player, outcome: 'DELIVERED', score: 100,
      transcriptHash: b32(0xb0), simCoreHash: contract.simCoreHash, nodePubkey: me }), new Uint8Array(64));
    db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, eid, me, b32(0xc0), bytes, NOW - 2000000);
    if (i % 2) round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b32(1), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
  }
  return round;
}
const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms) { /* a census derivation */ } };
// the committees: only this seat (so it earns both pools); the guardian pool: read again on every ask, and it changes between reads
let guardians = [];
const poolsOf = (calls) => (rid, contract) => { calls.n++; busy(POOL_MS);
  return { final: calls.final !== false, pools: { gameVerify: [contract.nodes[0]], settlement: [contract.nodes[0]], guardian: [...guardians] } }; };
const fresh = (rid, contract, got) => ({ ...got.pools, guardian: [...guardians] });

test('dashboard.json: the drawn pools are kept, asked off the loop in slices, and the answer is the same bytes (kanban #4049)', async () => {
  const round = seat();
  const plain = { n: 0 };
  const every = (rid, c) => poolsOf(plain)(rid, c).pools;
  // BEFORE: every read asks every pool on the loop - ROUNDS x POOL_MS in one hold
  let t = performance.now();
  const want = JSON.stringify(dashboardData(round, { nowMs: NOW, poolsFor: every }));
  const before = performance.now() - t;
  assert.equal(plain.n, ROUNDS);
  assert.ok(before >= ROUNDS * POOL_MS, `the old read held the loop ${before.toFixed(0)} ms`);
  assert.equal(JSON.parse(want).rounds.length, ROUNDS);

  // AFTER: the warm-up yields between slices - one pool is longer than a slice, so the loop turns after each
  const calls = { n: 0 };
  let inTurn = 0, most = 0, warming = true;
  const turn = () => { inTurn = 0; if (warming) setImmediate(turn); };
  setImmediate(turn);
  const one = poolsOf(calls);
  const kept = keptPools((rid, contract) => { most = Math.max(most, ++inTurn); return one(rid, contract); }, { fresh });
  const asked = await warmPools(round, kept, { sliceMs: 25 });
  warming = false;
  const got = JSON.stringify(dashboardData(round, { nowMs: NOW, poolsFor: kept }));
  assert.equal(asked, ROUNDS, 'every paying round with this seat\'s results is asked once');
  assert.equal(kept.size(), ROUNDS);
  assert.equal(most, 1, `the warm-up asked ${most} pools without giving the loop back`);
  assert.equal(got, want, 'the same answer bytes');
  assert.equal(calls.n, ROUNDS, 'no pool asked twice');

  // THE NEXT READ: nothing asked again; the guardian pool is read again (it changes when a draining predecessor's record closes)
  guardians = [round.pubkey];
  const wantG = JSON.stringify(dashboardData(round, { nowMs: NOW, poolsFor: every }));
  assert.equal(await warmPools(round, kept), 0);
  const gotG = JSON.stringify(dashboardData(round, { nowMs: NOW, poolsFor: kept }));
  assert.equal(gotG, wantG, 'the guardian pool as it is now, not as it was kept');
  assert.notEqual(gotG, want, 'and it did change the answer');
  assert.equal(calls.n, ROUNDS);
  guardians = [];
});

test('a pool that is not drawn yet (no chain view, no beacon) is never kept: asked again on the next read, as before (kanban #4049)', async () => {
  const round = seat();
  const calls = { n: 0, final: false };
  const kept = keptPools(poolsOf(calls), { fresh });
  await warmPools(round, kept);
  assert.equal(kept.size(), 0);
  dashboardData(round, { nowMs: NOW, poolsFor: kept });
  assert.equal(calls.n, 2 * ROUNDS, 'asked by the warm-up and again by the read');
  calls.final = true;
  await warmPools(round, kept);
  assert.equal(kept.size(), ROUNDS, 'kept once drawn');
});

test('what each round paid the reserves is read once, not walked per round: same figures (kanban #4049)', () => {
  const round = new Round(openStore(), () => NOW, { plugins: HOSTED });
  const db = round.db; const me = round.pubkey;
  const RES = 'ab'.repeat(32); const OTHER = 'cd'.repeat(32);
  const N = 400;
  const ids = [];
  const addRound = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  const addEntry = db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)');
  const addResult = db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)');
  const addOut = db.prepare(`INSERT INTO donation_outputs (outpoint, entry_id, round_id, federation_id, recipient_pk, amount_msat, contract_id, verified_ms)
    VALUES (?, ?, ?, ?, ?, ?, 'c', ?)`);
  db.exec('BEGIN');
  for (let i = 0; i < N; i++) {
    const contract = { ...contractFor([me, b32(0x44)], 3000n, ['wss://r.example']), stakeMsat: 0n, startTimeMs: BigInt(NOW - 86400000 + i) };
    const rid = roundId(contract); ids.push(rid);
    addRound.run(rid, encodeRoundContract(contract), NOW - 3600000);
    const e = { roundId: rid, playerPubkey: b32(0x51), sessionPubkey: b32(0x60), stakeCommitment: b32(0x70), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
      worldSecret: b32(0), vssSharesRef: b32(0x80), stakePoint: Uint8Array.from([2, ...b32(0x90)]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: 0n },
      feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
    addEntry.run(entryId(e), rid, encodeEntryContract(e), NOW - 3000000 + i);
    addResult.run(rid, entryId(e), me, b32(0xc0), Buffer.from('a row this seat signed'), NOW - 2000000);
  }
  for (let j = 0; j < 30000; j++) {
    const rid = ids[(j * 7) % (N - 10)];   // the last 10 rounds paid nothing
    addOut.run(`o${j}`, b32(1), rid, b32(2), j % 6 ? RES : OTHER, String(1000 + j), NOW - j);
  }
  db.exec('COMMIT');
  let reads = 0;
  const prepare = db.prepare;
  db.prepare = (sql) => {
    const st = prepare.call(db, sql);
    if (!/\bdonation_outputs\b/.test(sql)) return st;
    return { all: (...a) => { reads++; return st.all(...a); }, get: (...a) => { reads++; return st.get(...a); }, iterate: (...a) => { reads++; return st.iterate(...a); } };
  };
  const d = dashboardData(round, { nowMs: NOW, reserveKeys: [RES], roundsShown: N });
  db.prepare = prepare;
  // the figures as the per-round read gave them
  const per = db.prepare('SELECT amount_msat FROM donation_outputs WHERE round_id = ? AND recipient_pk = ?');
  assert.equal(d.rounds.length, N);
  let paid = 0;
  for (const rid of ids) {
    const want = String(per.all(rid, RES).reduce((x, y) => x + BigInt(y.amount_msat), 0n));
    const r = d.rounds.find((x) => x.id === Buffer.from(rid).toString('hex'));
    assert.equal(r.reservesMsat, want);
    if (want !== '0') paid++;
  }
  assert.ok(paid > N / 2, `${paid} rounds paid the reserve key`);
  for (const rid of ids.slice(N - 10)) assert.equal(d.rounds.find((x) => x.id === Buffer.from(rid).toString('hex')).reservesMsat, '0', 'a round that paid nothing says 0');
  assert.equal(dashboardData(round, { nowMs: NOW, roundsShown: N }).rounds[0].reservesMsat, null, 'no reserve key: null, as before');
  assert.equal(reads, 1, `the reserves' rows were asked for ${reads} times in one read`);
});
