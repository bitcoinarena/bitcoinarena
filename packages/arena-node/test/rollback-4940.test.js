// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROLLBACK THAT THROWS DOES NOT HIDE THE ERROR THAT CAUSED IT (kanban #4940): when SQLite has already rolled the transaction back (here
// a trigger's RAISE(ROLLBACK)), a bare ROLLBACK throws "cannot rollback - no transaction is active" and the caller saw that instead of
// the real cause. The real cause is the error thrown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { createFundingBook } from '../src/funding-book.js';
import { encodeFundingProposal, fundingProposalId, encodeFundingSignal, fundingSignalId, FUNDING_SCHEDULES } from '../../arena-protocol/src/funding.js';
import { encodeVote, voteMessage, CHOICE } from '../../arena-protocol/src/ballot.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const rolledBackBy = (db, table, op = 'INSERT') => db.exec(`CREATE TRIGGER rb_${table} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ROLLBACK, 'the real cause'); END`);

test('#4940 relaySlashPut: the real cause is thrown, not the failed ROLLBACK', () => {
  const r = new Round(openStore(':memory:'), () => 1_790_000_000_000, { plugins: HOSTED });
  rolledBackBy(r.db, 'relayed');
  assert.throws(() => r.relaySlashPut(b32(1), b32(2), Uint8Array.from([7])), /the real cause/);
  assert.equal(r.relaySlashOf(b32(1)), null);
});

test('#4940 relaySlashReplace: the real cause is thrown, not the failed ROLLBACK', () => {
  const r = new Round(openStore(':memory:'), () => 1_790_000_000_000, { plugins: HOSTED });
  assert.equal(r.relaySlashPut(b32(1), b32(2), Uint8Array.from([7])), 'kept');
  rolledBackBy(r.db, 'relayed');
  assert.throws(() => r.relaySlashReplace(b32(1), b32(2), b32(3), Uint8Array.from([8])), /the real cause/);
  assert.deepEqual(r.relaySlashOf(b32(1)), b32(2), 'the slot still names the first proof');
});

// THE FUNDING BOOK'S REORG STEP (funding-book.js dropVoteFrom): the fixture of funding-vote-book.test.js, cut to a decided vote and a reorg
const verify = (s, m, k) => schnorr.verify(s, m, k);
const sk = (n) => { const b = new Uint8Array(32); b[0] = 3; b[31] = n; return b; };
const pk = (n) => schnorr.getPublicKey(sk(n));
const hexOf = (bytes, id, n) => toHex(Uint8Array.from([...bytes, ...schnorr.sign(id, sk(n))]));
const P1 = { networkId: new Uint8Array(32).fill(7), author: pk(1), publishedHeight: 100, amountSats: 1000n, lnurl: 'dev@bitcoin-arena.io', purpose: 'passes its signal' };
const ID1 = fundingProposalId(P1);
const bond = (n, sats) => ({ pubkey: pk(n), outpoint: `${n.toString(16).padStart(2, '0').repeat(32)}:0`, bondSats: BigInt(sats), height: 50, maturity: 100000 });
const vote = (n, choice) => ({ payload: encodeVote({ proposalId: ID1, choice, signature: schnorr.sign(voteMessage(ID1, choice), sk(n)) }), txid: 'aa'.repeat(32) });

async function decidedBook() {
  const db = openStore(':memory:');
  const chain = { tip: 100, blocks: new Map(), bonds: [bond(10, 3000), bond(11, 7000)] };
  const at = (h) => chain.blocks.get(h) || (chain.blocks.set(h, { hash: `${h}`.padStart(64, '0'), votes: [] }), chain.blocks.get(h));
  const voteChain = { tipHeight: async () => chain.tip, blockHashAt: async (h) => (h <= chain.tip ? at(h).hash : null),
    votesAt: async (h) => at(h).votes.map((v) => ({ ...v, height: h })), censusAt: async () => chain.bonds.map((b) => ({ ...b })) };
  const open = () => createFundingBook({ db, verify, schedule: FUNDING_SCHEDULES.short, tip: async () => chain.tip, isBonded: () => true,
    activeAt: async (end) => ({ ok: true, nodes: [toHex(pk(2))], fromHeight: end - 432 }), voteChain });
  const b = open();
  await b.add('proposal', hexOf(encodeFundingProposal(P1), ID1, 1));
  const s = { proposalId: ID1, node: pk(2), atHeight: 100 };
  await b.add('signal', hexOf(encodeFundingSignal(s), fundingSignalId(s), 2));
  chain.tip = 101; await b.decide();
  chain.tip = 101 + FUNDING_SCHEDULES.short.decideDepth - 1; await b.decide();
  at(101).votes.push(vote(10, CHOICE.YES)); at(106).votes.push(vote(11, CHOICE.YES));
  chain.tip = 111;
  for (let i = 0; i < 4; i++) await b.voteRound();
  assert.ok(db.prepare('SELECT 1 FROM funding_vote_outcomes WHERE proposal = ?').get(toHex(ID1)), 'the vote is decided');
  return { db, chain, b, open };
}

test('#4940 funding book: the census step (its block reorged) whose delete SQLite rolled back throws the real cause', async () => {
  const { db, chain, b } = await decidedBook();
  rolledBackBy(db, 'funding_vote_census', 'DELETE');
  chain.blocks.set(101, { hash: 'ee'.repeat(32), votes: [] });
  await assert.rejects(b.voteRound(), /the real cause/);
});

test('#4940 funding book: the walk-back step after a restart (dropVoteFrom) whose delete SQLite rolled back throws the real cause', async () => {
  const { db, chain, open } = await decidedBook();
  rolledBackBy(db, 'funding_vote_blocks', 'DELETE');
  chain.blocks.set(103, { hash: 'dd'.repeat(32), votes: [] });
  await assert.rejects(open().voteRound(), /the real cause/);
});
