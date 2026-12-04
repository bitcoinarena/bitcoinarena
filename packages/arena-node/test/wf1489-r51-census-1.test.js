// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r51 census-1: a keyed junk vote costs one signature check PER CENSUS ENTRY under its 3-byte key prefix, not one per vote.
// #2671 ("ONE LOOKUP, NOT THE CENSUS: junk under a proposal's prefix costs one check at most") looks the vote's bond up by its 3-byte key
// prefix (censusByKeyPrefix) and verifies the signature against EVERY entry listed there. The ballot census (main.js censusAt, protocol 1,
// no bond sums) lists one entry per bond OUTPUT, so a node with N bonds under one key is N entries with the same pubkey - and the same
// (signature, message, key) is verified N times for every junk output, nothing remembered for junk. A 3-byte prefix is also cheap to grind
// (2^24 keys), so N bonds under N keys sharing a prefix do the same. A stranger then fills min-difficulty testnet4 blocks of a voting phase
// with 80-byte "ARNK" outputs naming the proposal's id prefix and that key prefix: every counting seat runs N checks per output.
// SAFE: a junk keyed vote costs at most one check per distinct bond key it can name (the same key is never verified twice for one vote).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createBallotTally } from '../src/ballot-tally.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, encodeVote, CLASS, CHOICE } from '../../arena-protocol/src/ballot.js';
import { BALLOT_GENESIS } from '../../arena-protocol/src/ballot-chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const H = (b) => new Uint8Array(32).fill(b);
const key = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const A = key(0x31), W = key(0x41);

test('wf1489 r51 census-1: one keyed junk vote is not verified once per bond output of the key it names', async () => {
  const OUTPUTS = 40, JUNK = 500;
  // the ballot census: honest A, and W - one node key with OUTPUTS bond outputs, each its own entry (protocol 1 census, no sums)
  const census = [{ pubkey: A.pubkey, outpoint: 'aa:0', bondSats: 1000000n },
    ...Array.from({ length: OUTPUTS }, (_, i) => ({ pubkey: W.pubkey, outpoint: `${'w'.repeat(2)}${i}:0`, bondSats: 50000n }))];
  const publishedAt = 100;
  const p = { networkId: H(0x4e), parent: BALLOT_GENESIS.configHash, configHash: H(0x22), config: Uint8Array.of(2), class: CLASS.DESIGN,
    activationHeight: publishedAt + 3000, proposer: A.pubkey, depositTxid: H(0x77) };
  const signature = schnorr.sign(proposalBodyId(p), A.secret);
  const idBytes = proposalId({ ...p, signature });
  const record = { id: toHex(idBytes), proposal: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...signature])), networkId: toHex(H(0x4e)),
    parent: toHex(p.parent), configHash: toHex(p.configHash), class: 'DESIGN', proposer: toHex(A.pubkey), publishedAt, depositSats: '1000',
    votingFrom: publishedAt + 1, votingUntil: publishedAt + 1441, activationHeight: p.activationHeight, repeal: false };
  // a stranger's junk: keyed votes under the proposal's id prefix naming W's key prefix, 64 junk signature bytes
  const junk = (h) => Array.from({ length: JUNK }, (_, i) => {
    const sig = new Uint8Array(64); for (let j = 0; j < 64; j++) sig[j] = (i * 13 + j * 7 + h) & 0xff;
    return { payload: encodeVote({ proposalId: idBytes, choice: CHOICE.YES, signature: sig, seq: i, bondKey: W.pubkey }), height: h, txid: `${h}-${i}` };
  });
  const held = new Map([[record.id, record]]);
  const proposals = { list: () => [...held.values()], decide: () => true, bound: () => true, keyed: () => true };
  let checks = 0;
  const verify = (s, m, k) => { checks++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const t = createBallotTally({ proposals, tipHeight: async () => 101, censusAt: async () => census, votesAt: async (h) => junk(h),
    verify, decideDepthFor: () => 6, minDecideDepthFor: () => 1, genesisFor: () => BALLOT_GENESIS });
  const t0 = Date.now();
  await t.pass();
  const ms = Date.now() - t0;
  console.log(`  one block of ${JUNK} junk keyed votes naming a key with ${OUTPUTS} bond outputs: ${checks} signature checks, ${ms} ms on the tally's pass`);
  assert.ok(checks <= JUNK, `${checks} signature checks for ${JUNK} junk votes: each one is verified once per census entry of the key it names `
    + `(${OUTPUTS} outputs of one key) - a stranger's junk costs every counting seat ${OUTPUTS}x the one check #2671 promised`);
});
