// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4762 (wf20 c1-reorg-custody-1): THE LATE CENSUS (kanban #1334) THAT VOIDS A VOTE IS READ AT THE SEAT'S TIP, WITH NO BLOCK HASH, AND THE
// OUTCOME DECIDED FROM IT STANDS. funding-book voteRound reads lateCensusAt(min(tip, last + lockAfterVote)) - at decidableAt that is the
// tip itself, 0 confirmations - keeps it in memory under its height only, and writes the vote outcome (INSERT OR IGNORE) anchored to the
// hash of block `last` alone. A tip block that showed a YES voter's bond spent and is then taken back leaves this seat's outcome FAILED
// for good, while the chain (and every seat deciding on it) says PASSED.
// SAFE BEHAVIOUR: a vote outcome follows the chain - once the block that voided a vote is reorged away, the seat's outcome is the
// chain's (the same as a seat that decides on the new chain).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createFundingBook } from '../src/funding-book.js';
import { encodeFundingProposal, fundingProposalId, encodeFundingSignal, fundingSignalId, FUNDING_SCHEDULES } from '../../arena-protocol/src/funding.js';
import { encodeVote, voteMessage, CHOICE } from '../../arena-protocol/src/ballot.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const sk = (n) => { const b = new Uint8Array(32); b[0] = 3; b[31] = n; return b; };
const pk = (n) => schnorr.getPublicKey(sk(n));
const hexOf = (bytes, id, n) => toHex(Uint8Array.from([...bytes, ...schnorr.sign(id, sk(n))]));
const P1 = { networkId: new Uint8Array(32).fill(7), author: pk(1), publishedHeight: 100, amountSats: 1000n, lnurl: 'dev@bitcoin-arena.io', purpose: 'passes its signal' };
const ID1 = fundingProposalId(P1);
const bond = (n, sats) => ({ pubkey: pk(n), outpoint: `${n.toString(16).padStart(2, '0').repeat(32)}:0`, bondSats: BigInt(sats), height: 50, maturity: 100000 });
const vote = (n, choice) => ({ payload: encodeVote({ proposalId: ID1, choice, signature: schnorr.sign(voteMessage(ID1, choice), sk(n)) }), txid: 'aa'.repeat(32) });

// one shared chain; two seats read it
const chain = { tip: 100, blocks: new Map(), bonds: [bond(10, 3000), bond(11, 7000)], spentAt: new Map() };
const at = (h) => chain.blocks.get(h) || (chain.blocks.set(h, { hash: `${h}`.padStart(64, '0'), votes: [] }), chain.blocks.get(h));
const voteChain = {
  tipHeight: async () => chain.tip,
  blockHashAt: async (h) => (h <= chain.tip ? at(h).hash : null),
  votesAt: async (h) => at(h).votes.map((v) => ({ ...v, height: h })),
  censusAt: async () => chain.bonds.map((b) => ({ ...b })),
  // the census at h: the bonds not spent at or below h (on the chain as it is now)
  lateCensusAt: async (net, h) => chain.bonds.filter((b) => !(chain.spentAt.has(b.outpoint) && chain.spentAt.get(b.outpoint) <= h)).map((b) => ({ ...b })),
};
const seat = (db = openStore(':memory:')) => createFundingBook({ db, verify, schedule: FUNDING_SCHEDULES.short, tip: async () => chain.tip,
  isBonded: () => true, activeAt: async (end) => ({ ok: true, nodes: [toHex(pk(2))], fromHeight: end - 432 }), voteChain });
async function signalled(b) {
  await b.add('proposal', hexOf(encodeFundingProposal(P1), ID1, 1));
  const s = { proposalId: ID1, node: pk(2), atHeight: 100 };
  await b.add('signal', hexOf(encodeFundingSignal(s), fundingSignalId(s), 2));
  const t = chain.tip;
  chain.tip = 101; await b.decide();
  chain.tip = 101 + FUNDING_SCHEDULES.short.decideDepth - 1; await b.decide();
  chain.tip = Math.max(t, chain.tip);
}
const stateOf = (b) => b.list(chain.tip).find((x) => x.id === toHex(ID1)).vote.state;

test('a vote voided by a tip block that is reorged away: the seat\'s outcome follows the chain', async () => {
  const A = seat(); await signalled(A);
  at(101).votes.push(vote(11, CHOICE.YES));          // the 7000-sat bond votes YES; the 3000-sat bond does not vote
  // block 110 (the tip when the seat first reads the late census) shows bond 11 spent
  chain.tip = 110; chain.spentAt.set(bond(11, 7000).outpoint, 110); await A.voteRound();
  chain.tip = 111;
  let d = null; for (let i = 0; i < 3 && !d; i++) [d] = await A.voteRound();
  assert.ok(d, 'precondition: decided at decidableAt (before kanban #4762 FAILED, from the late census read at the 0-conf tip)');
  // blocks 110 and 111 are taken back; the replacing chain has the bond unspent
  chain.blocks.set(110, { hash: 'ee'.repeat(32), votes: [] }); chain.blocks.set(111, { hash: 'ef'.repeat(32), votes: [] }); chain.spentAt.delete(bond(11, 7000).outpoint);
  chain.tip = 113;
  for (let i = 0; i < 3; i++) await A.voteRound();
  // a seat that decides on this chain now
  const B = seat(); await signalled(B); chain.tip = 113;
  for (let i = 0; i < 4; i++) await B.voteRound();
  assert.equal(stateOf(B), 'passed', 'on the chain as it is, the vote passed');
  assert.equal(stateOf(A), stateOf(B), 'seat A keeps the outcome a reorged-away tip block decided: two seats, two outcomes, for good');
});

// THE SAME HOLE ON THE MONEY SIDE: rule 5's re-count before a tranche reads the same late census, and a cancel stands for good unless the
// DUE block moves (kanban #2536) - a seat restarted (the late census is in memory only) reads it again at its tip, 0 confirmations; a tip
// block that shows the YES voter's bond spent and is then taken back cancels this seat's tranche for good, while a seat that did not
// restart pays it.
test('a tranche cancelled on a late census read at a 0-conf tip block that is reorged away: the cancel follows the chain', async () => {
  chain.tip = 100; chain.blocks.clear(); chain.spentAt.clear();
  const dbA = openStore(':memory:');
  let A = seat(dbA); const B = seat();
  await signalled(A); await signalled(B);
  at(101).votes.push(vote(11, CHOICE.YES)); at(102).votes.push(vote(10, CHOICE.NO));   // YES 7000, NO 3000: passes
  chain.tip = 110; await A.voteRound(); await B.voteRound();
  chain.tip = 111;
  let da = null, db = null; for (let i = 0; i < 3 && !(da && db); i++) { da = da || (await A.voteRound())[0]; db = db || (await B.voteRound())[0]; }
  assert.equal(da.passed && db.passed, true, 'precondition: both seats decided PASSED');
  // seat A restarts; its first pass reads the late census at its tip 117, a block that shows bond 11 spent
  for (let h = 112; h <= 117; h++) { chain.tip = h; await B.voteRound(); }
  A = seat(dbA);
  chain.spentAt.set(bond(11, 7000).outpoint, 117);
  for (let i = 0; i < 3; i++) await A.voteRound();
  const before = A.payments({ tip: 117 });
  // block 117 is taken back: the bond is unspent on the chain
  chain.blocks.set(117, { hash: 'ee'.repeat(32), votes: [] }); chain.spentAt.delete(bond(11, 7000).outpoint);
  chain.tip = 118;
  for (let i = 0; i < 3; i++) { await A.voteRound(); await B.voteRound(); }
  const payA = A.payments({ tip: 118 }), payB = B.payments({ tip: 118 });
  assert.ok(payB.length >= 1, 'on the chain as it is, the first tranche is payable');
  assert.deepEqual(payA.map((x) => x.id), payB.map((x) => x.id), `seat A's tranche stays cancelled (it listed ${before.length} at 117): two seats, two payouts, for good`);
});
