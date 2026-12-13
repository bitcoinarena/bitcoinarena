// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4636 (audit wf20 c0-reorg-custody 1): gap in #1750 for the on-chain fee signal (#1283). funding-book chainSignal stores a fee_chain_blocks row with a
// NULL hash when blockHashAt did not answer (main.js blockHashAt reads an RPC error as null) and the reorg walk skips rows without a hash
// (`if (h && b.hash && h !== b.hash)`). So a signal read off a block that a reorg later takes back is counted for good.
// SAFE BEHAVIOUR: a block whose hash was not read is not held (or is re-read), so after the reorg the signal from the abandoned block counts
// for nothing and the proposal fails, as on every seat that read the new chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createFundingBook } from '../src/funding-book.js';
import { FUNDING_SCHEDULES } from '../../arena-protocol/src/funding.js';
import { encodeFeeProposal, feeProposalId } from '../../arena-protocol/src/fee-proposal.js';
import { encodeFeeSignal, feeSignalMessage } from '../../arena-protocol/src/fee-signal-chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const sk = (n) => { const b = new Uint8Array(32); b[0] = 6; b[31] = n; return b; };
const pk = (n) => schnorr.getPublicKey(sk(n));
const hexOf = (bytes, id, n) => toHex(Uint8Array.from([...bytes, ...schnorr.sign(id, sk(n))]));
const S = FUNDING_SCHEDULES.short;
const FP = { networkId: new Uint8Array(32).fill(7), author: pk(1), publishedHeight: 100, activationHeight: 140, changes: [{ fee: 'roundNodeBps', value: 350 }], purpose: 'chain signal' };
const ID = feeProposalId(FP);
const bond = (n) => ({ pubkey: pk(n), outpoint: `${n.toString(16).padStart(2, '0').repeat(32)}:0`, bondSats: 1000n, height: 50 });
const signal = (n) => ({ kind: 'signal', payload: encodeFeeSignal({ proposalId: ID, signature: schnorr.sign(feeSignalMessage(ID), sk(n)) }), txid: 'bb'.repeat(32) });

test('wf20-c0-1: a fee signal read while getblockhash failed, from a block a reorg took back, must not pass the fee proposal', async () => {
  const chain = { tip: 100, blocks: new Map(), bonds: [bond(10), bond(11), bond(12), bond(13)], hashFails: new Set() };
  const at = (h) => chain.blocks.get(h) || (chain.blocks.set(h, { hash: `${h}`.padStart(64, '0'), fee: [] }), chain.blocks.get(h));
  // blockHashAt as main.js: null above the tip AND on an RPC error (a busy work queue, a timeout)
  const voteChain = { tipHeight: async () => chain.tip,
    blockHashAt: async (h) => (chain.hashFails.has(h) ? null : h <= chain.tip ? at(h).hash : null), votesAt: async () => [],
    feeItemsAt: async (h) => at(h).fee.map((x) => ({ ...x, height: h })), censusAt: async () => chain.bonds.map((b) => ({ ...b })) };
  const b = createFundingBook({ db: openStore(':memory:'), verify, schedule: S, tip: async () => chain.tip, isBonded: () => true,
    activeAt: async (end) => ({ ok: true, nodes: [toHex(pk(2))], fromHeight: end - 432 }), voteChain, devKeysOf: async () => [], feeChainFrom: () => 0 });
  assert.equal((await b.add('fee', hexOf(encodeFeeProposal(FP), ID, 1))).ok, true);
  // block 100 (the period's only block) carries one bond's signal (25 % of the census: passes); its getblockhash fails this one pass
  at(100).fee.push(signal(10));
  chain.tip = 101; chain.hashFails.add(100);
  const early = await b.decide();
  chain.hashFails.delete(100);
  // a reorg replaces block 100 with one that carries no signal; the new chain grows to decide depth
  at(100).hash = 'ff'.repeat(32); at(100).fee = [];
  chain.tip = 100 + Math.max(3, S.decideDepth) - 1;
  const [out] = await b.decide();
  const facts = { early: early.length, decided: out ? [out.state, out.supporters, out.lastHash] : null };
  console.log('  MEASURED wf20-c0-1:', JSON.stringify(facts));
  assert.equal(facts.early, 0);
  assert.deepEqual(facts.decided && facts.decided.slice(0, 2), ['failed', 0], 'the abandoned block\'s signal still counts: this seat passes a fee set the chain did not');
});
