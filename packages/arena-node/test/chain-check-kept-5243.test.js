// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CHAIN CHECK OF A ROUND IS KEPT FOR AS MANY ROUNDS AS THE SEAT ASKS ABOUT, AND HELD TO THE VIEW'S TIP (kanban #5243).
//
// Roster#seedFor checks a round's beacon against the seat's chain view (beaconFromChain: every header of the view hashed and its
// proof of work read, 200-300 ms on a testnet4 view of ~10,700 headers). A passing answer is kept per round in `seeds`; a failing
// one (a round listed ahead of its beacon: "no block in this view is after this round's committee time") only in `chainChecks`,
// which held 64 answers in insertion order. A seat lists hundreds of such rounds, each under its own key (its own committee time),
// so every listing pass pushed every answer out before it was asked again: a CPU profile of a live seat (#5233) showed the same
// round checked up to 22 times, 5 % of the busy main thread.
//
// And the key named the view by its start and length only: a chain that reorganised to another branch of the same length kept
// the old branch's answer.
//
// Now the answer is kept for as many rounds as the store holds open (as the per-round answers are), the least recently asked
// goes first, and an answer is used only for the view tip it was computed on - another tip at the same extent computes again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { Roster } from '../src/roster.js';
import { contractFor, b32 } from './window-fixture.js';

const FIRST_TIME = 1788700000;            // chainview.js: the first block's time, one block every 600 s
const LENGTH = 2000;                      // a view long enough that the check costs what it costs
// every block opens with a coinbase-shaped transaction; its script carries the height and the branch, so another branch is other headers
const coinbase = (h, branch) => serializeSpend({ inputs: [{ txid: new Uint8Array(32), vout: 0xffffffff, sequence: 0xffffffff, script: Uint8Array.from([3, h & 0xff, (h >> 8) & 0xff, branch]) }],
  outputs: [{ value: 5000000000n, script: Uint8Array.from([0x51]) }], witnesses: [[new Uint8Array(32)]] });
const build = (length, { branch = 0, from = Infinity, timeOf } = {}) =>
  chainOf(Array.from({ length }, (_, h) => ({ transactions: [coinbase(h, h >= from ? branch : 0)] })), 0, timeOf ? { timeOf } : {});

// a round listed ahead of its beacon: its committee time is after every block of the view
const keys = [schnorr.getPublicKey(b32(0x41)), schnorr.getPublicKey(b32(0x42))];
const aheadOf = (view, i) => {
  const last = FIRST_TIME + (view.blocks.length - 1) * 600;
  return { ...contractFor(keys, 3000n, ['wss://r.example']), stakeMsat: 0n, censusHeight: 10, censusConfirmations: 1,
    censusRoot: b32(2), committeeTimeMs: BigInt(last + 3600 + i) * 1000n };
};
const beaconAfter = (contract) => ({ hash: b32(0x9b), height: 999999, timeMs: contract.committeeTimeMs + 1000n });
const ridOf = (i) => { const r = new Uint8Array(32); r[0] = 0x52; r[1] = i & 0xff; r[2] = (i >> 8) & 0xff; return r; };

function rosterOver(viewOf, contracts) {
  const round = { contractOf: () => null, get: () => null, openCount: 0, db: null };
  const roster = new Roster(round, {
    chainFor: ({ roundIdBytes } = {}) => viewOf(roundIdBytes),
    randomnessFor: ({ roundIdBytes }) => beaconAfter(contracts.get(Buffer.from(roundIdBytes).toString('hex'))),
  });
  return roster;
}
const strip = (a) => JSON.parse(JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)));

test('5243: a listing of 200 rounds ahead of their beacon checks each once, with the answers an empty cache gives', () => {
  const view = build(LENGTH);
  const ROUNDS = 200, PASSES = 5;
  const contracts = new Map();
  const rids = Array.from({ length: ROUNDS }, (_, i) => { const rid = ridOf(i); contracts.set(Buffer.from(rid).toString('hex'), aheadOf(view, i)); return rid; });
  const kept = rosterOver(() => view, contracts);

  // PARITY: every answer the keeping roster gives is the one a roster with nothing kept gives
  const fresh = rids.map((rid) => strip(rosterOver(() => view, contracts).seedFor(rid, contracts.get(Buffer.from(rid).toString('hex')))));
  assert.match(fresh[0].why, /no block in this view is after this round's committee time/);
  const t0 = process.hrtime.bigint();
  for (let p = 0; p < PASSES; p++) {
    for (const [i, rid] of rids.entries()) {
      const got = strip(kept.seedFor(rid, contracts.get(Buffer.from(rid).toString('hex'))));
      assert.deepEqual(got, fresh[i], `pass ${p}, round ${i}: the kept answer differs from a fresh one`);
    }
  }
  const msPerAsk = Number(process.hrtime.bigint() - t0) / 1e6 / (ROUNDS * PASSES);
  // one check per round: the first pass computes, every later pass is answered from what was kept
  const t1 = process.hrtime.bigint();
  for (const rid of rids) kept.seedFor(rid, contracts.get(Buffer.from(rid).toString('hex')));
  const msLaterPass = Number(process.hrtime.bigint() - t1) / 1e6;
  const t2 = process.hrtime.bigint();
  for (const rid of rids.slice(0, 20)) rosterOver(() => view, contracts).seedFor(rid, contracts.get(Buffer.from(rid).toString('hex')));
  const msCheck = Number(process.hrtime.bigint() - t2) / 1e6 / 20;
  console.log(`  BENCH: ${LENGTH}-header view, ${ROUNDS} rounds x ${PASSES} passes: one check ${msCheck.toFixed(2)} ms, mean ask ${msPerAsk.toFixed(3)} ms, a later pass of ${ROUNDS} ${msLaterPass.toFixed(2)} ms`);
  assert.equal(kept.chainChecks.size, ROUNDS, 'one kept answer per round');
  assert.ok(msLaterPass < msCheck * ROUNDS / 10,
    `a later pass over ${ROUNDS} rounds took ${msLaterPass.toFixed(1)} ms against ${msCheck.toFixed(2)} ms a check: the answers were computed again`);
});

test('5243: another branch of the same length is checked again, never answered from the branch the chain left', () => {
  // branch A: the last block is before the round's committee time -> no beacon in the view.
  // branch B (same length, from height LENGTH-12 on, its blocks later): the last block's median time is after it -> the check passes.
  const a = build(LENGTH);
  const lastA = FIRST_TIME + (LENGTH - 1) * 600;
  const b = build(LENGTH, { branch: 1, from: LENGTH - 12, timeOf: (h) => FIRST_TIME + h * 600 + (h >= LENGTH - 12 ? 86400 : 0) });
  assert.notEqual(Buffer.from(blockHashOf(a.blocks[LENGTH - 1].header)).toString('hex'), Buffer.from(blockHashOf(b.blocks[LENGTH - 1].header)).toString('hex'));
  const rid = ridOf(7);
  const contract = { ...aheadOf(a, 0), committeeTimeMs: BigInt(lastA + 3600) * 1000n };
  const contracts = new Map([[Buffer.from(rid).toString('hex'), contract]]);
  let view = a;
  const roster = rosterOver(() => view, contracts);
  const onA = roster.seedFor(rid, contract);
  assert.equal(onA.ok, false);
  assert.match(onA.why, /no block in this view is after/);
  view = b;                                 // the reorg: same start, same length, another tip
  const onB = roster.seedFor(rid, contract);
  const freshB = rosterOver(() => b, contracts).seedFor(rid, contract);
  assert.deepEqual(strip(onB), strip(freshB), 'after the reorg the answer is the new branch\'s, as a seat started after it gives');
  assert.notEqual(onB.why, onA.why, 'the old branch\'s answer was kept for the new branch');
  // and the old branch's entry is not kept beside the new one
  assert.equal(roster.chainChecks.size, 1);
});
