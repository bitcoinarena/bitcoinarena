// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104 (measured on live seats 2026-12-23): GET /dashboard.json built its figures in one piece, through every round with entries, and held the loop for seconds.
// Now in slices, one build for every asker, the last finished answer served meanwhile; on a store that stands still the same bytes as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { serve } from '../src/server.js';
import * as D from '../src/dashboard.js';
import { heldRecently } from '../src/slow.js';
import { dashboardData as before } from './dashboard-before-6104.mjs';
import { HOSTED } from './plugins/hosted.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';

const NOW = Date.UTC(2026, 11, 23, 12);
const ROUNDS = 600;   // more than two pages of ids
// this seat, whichever place its key has: a contract sorts its nodes, and the key is new in every run
const poolsFor = (rid, c) => { const me = c.nodes.filter((k) => !k.every((x) => x === 0x44)); return { gameVerify: me, settlement: me, guardian: [] }; };

/** A round with `entries` entries, each with this seat's result when `judged`; the joins fall on few milliseconds, so many rounds tie. */
function addRound(round, i, { entries = 1 + (i % 3), judged = i % 7 !== 0, stake = i % 11 === 0 ? 0n : 100000n, state = i % 4 === 0 ? null : i % 4 === 1 ? 'REFUSED' : 'ACCEPTED' } = {}) {
  const me = round.pubkey, db = round.db;
  const contract = { ...contractFor([me, b32(0x44)], 3000n, ['wss://r.example']), stakeMsat: stake, censusHeight: 900000 + (i % 3), startTimeMs: BigInt(NOW - 86400000 + i) };
  const rid = roundId(contract);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(contract), NOW - 3600000 - i);
  for (let k = 0; k < entries; k++) addEntry(round, rid, contract, i, k, judged);
  if (state) round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: b32(1), signature: new Uint8Array(64), state, why: state === 'ACCEPTED' ? '' : 'not taken' });
  return { rid, contract };
}
function addEntry(round, rid, contract, i, k, judged) {
  const player = b32(0x51 + k);
  const e = { roundId: rid, playerPubkey: player, sessionPubkey: b32(0x60 + k), stakeCommitment: b32(0x70), stakeMsat: contract.stakeMsat,
    feeMsat: contract.stakeMsat ? 2000n : 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0x80), stakePoint: Uint8Array.from([2, ...b32(0x90 + k)]),
    feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0xa0), outIdx: BigInt(i * 4 + k) }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0) };
  const eid = entryId(e);
  round.db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(e), NOW - 3000000 + (i % 5));
  if (!judged) return;
  const bytes = joinSignedResult(encodePlayerResult({ roundId: rid, playerPubkey: player, outcome: k ? 'FAILED' : 'DELIVERED', score: 100 + k,
    transcriptHash: b32(0xb0), simCoreHash: contract.simCoreHash, nodePubkey: round.pubkey }), new Uint8Array(64));
  round.db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)').run(rid, eid, round.pubkey, b32(0xc0), bytes, NOW - 2000000);
}
function filled() {
  const round = new Round(openStore(), () => NOW, { plugins: HOSTED });
  const made = [];
  for (let i = 0; i < ROUNDS; i++) made.push(addRound(round, i));
  addRound(round, ROUNDS, { entries: 0, state: null });   // a round nobody joined is none of the figures
  return { round, made };
}
const opts = () => ({ nowMs: NOW, poolsFor, roundsShown: 10000, marketRows: [{ game: 'cd'.repeat(32), msat: 5000n, madeMs: NOW - 1000 }] });

test('#6104 old against new: the figures read in slices are the old ones, byte for byte, on a filled store', async () => {
  const { round } = filled();
  const want = JSON.stringify(before(round, opts()));
  assert.ok(JSON.parse(want).rounds.length > 500 && JSON.parse(want).totals.total.gameVerifyMsat !== '0', 'the store is filled: hundreds of rounds, money earned');
  assert.equal(JSON.stringify(D.dashboardData(round, opts())), want, 'read through');
  assert.equal(JSON.stringify(await D.dashboardDataSliced(round, opts(), { sliceMs: 0 })), want, 'a turn of the loop at every step');
  assert.equal(JSON.stringify(await D.dashboardDataSliced(round, opts())), want);
});

test('#6104 the loop is given back while the figures are read, and a round that changes meanwhile is of one moment in its row', async () => {
  const { round, made } = filled();
  const owed = made.filter((_, i) => i % 4 === 1 && i % 7 !== 0 && i % 11 !== 0);   // REFUSED, judged, paid
  let turns = 0, running = true, changed = 0;
  const turn = () => {
    if (!running) return;
    turns += 1;
    if (turns === 5) {   // while the slices run: settlements turn ACCEPTED, a round gets another entry, a round appears
      for (const { rid } of owed.slice(0, 20)) round.putLockSettlement({ roundId: rid, txid: 'cd'.repeat(32), message: b32(1), signature: new Uint8Array(64), state: 'ACCEPTED', why: '' });
      addEntry(round, made[1].rid, made[1].contract, 1, 2, true);
      addRound(round, ROUNDS + 1);
      changed = turns;
    }
    setImmediate(turn);
  };
  setImmediate(turn);
  let got;
  try { got = await D.dashboardDataSliced(round, opts(), { sliceMs: 0 }); } finally { running = false; }   // a counter left turning would keep the file alive
  assert.ok(changed && turns > ROUNDS / 2, `the loop had ${turns} turns while ${ROUNDS} rounds were read`);
  assert.equal(new Set(got.rounds.map((r) => r.id)).size, got.rounds.length, 'no round twice');
  for (const r of got.rounds) assert.equal(!!r.earned, !!r.settlement && r.settlement.state === 'ACCEPTED', 'a row says one state of its settlement');
  const sum = (list, k) => String(list.reduce((t, r) => t + BigInt(r[k]), 0n));
  assert.equal(got.totals.total.gameVerifyMsat, sum(got.rounds.filter((r) => r.earned), 'gameVerifyMsat'), 'the totals are the rows\'');
  assert.equal(got.totals.owed.gameVerifyMsat, sum(got.rounds.filter((r) => !r.earned), 'gameVerifyMsat'));
});

test('#6104 every slice of a build is written down under its name, not the first alone', async () => {
  const { round } = filled();
  const slow = (rid, c) => { const t = performance.now(); while (performance.now() - t < 2) { /* a committee read */ } return poolsFor(rid, c); };
  const named = () => heldRecently().filter((r) => r.label === 'dashboard built: figures').length;
  const before = named();
  await D.dashboardDataSliced(round, { ...opts(), poolsFor: slow }, { sliceMs: 10 });
  assert.ok(named() - before >= 20, `${named() - before} slices written down`);
});

test('#6104 an answer older than two minutes is not served: its asker waits for the new one', async () => {
  let builds = 0;
  const hosts = { snapshot: () => { builds += 1; return { lnd: null, gateway: null }; } };
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true, hosts });
  const real = Date.now;
  try {
    const get = async () => (await fetch(`http://127.0.0.1:${node.port}/dashboard.json`)).text();
    const a = await get();
    Date.now = () => real() + 121000;
    assert.notEqual(await get(), a, 'two minutes old: not served');
    assert.equal(builds, 2);
  } finally { Date.now = real; await node.close(); }
});

test('#6104 two askers at once share one build, and the last finished answer is served while the next one is built', async () => {
  let builds = 0;
  const hosts = { snapshot: () => { builds += 1; return { lnd: null, gateway: null }; } };   // read once a build
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true, hosts });
  const real = Date.now;
  try {
    const get = async () => (await fetch(`http://127.0.0.1:${node.port}/dashboard.json`)).text();
    const [a, b] = await Promise.all([get(), get()]);
    assert.equal(a, b); assert.equal(builds, 1, 'one build for both');
    Date.now = () => real() + 31000;   // the answer is past its 30 s
    assert.equal(await get(), a, 'the last finished answer is served while the new one is built');
    let next = a;
    for (let i = 0; i < 100 && next === a; i++) { await new Promise((ok) => setTimeout(ok, 50)); next = await get(); }
    assert.notEqual(next, a, 'and then the new one'); assert.equal(builds, 2, 'one more build, for all of them');
  } finally { Date.now = real; await node.close(); }
});
