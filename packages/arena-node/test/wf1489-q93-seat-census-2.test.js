// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 seat-census-2 (angle: one malicious seat operator, bonded). #2670 moved the proposer's signature and bond check before
// confirmedTx (getblockheader + getrawtransaction(txid, false, blockHash): bitcoind loads and parses the WHOLE named block), and #3676
// gave a bonded proposer a budget of new (network, height) CENSUS keys. Nothing bounds the block reads themselves: the seat operator's
// own key is bonded and signs, so each POST /proposal naming one large real block and a deposit_txid that is not in it costs a whole-block
// read and is refused 422 - nothing is kept, so the same bytes cost it again on the next post. Through the peer pull the honest seats do it
// to themselves: the operator lists 256 such records at its GET /proposals and every seat that pulls it (every 10 min) reads the block 256
// times. #4217 is the unbonded stranger while the census is unreadable; this is the bonded seat with the census readable.
// SAFE: one proposer cannot make a seat read more than a bounded number of whole blocks a minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals } from '../src/proposals.js';
import { encodeConfigProposalBody, configHashOf, proposalBodyId, CLASS } from '../../arena-protocol/src/ballot.js';
import { BALLOT_GENESIS } from '../../arena-protocol/src/ballot-chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const NET = new Uint8Array(32).fill(0x4e);
const sec = new Uint8Array(32).fill(0x61);
const pk = schnorr.getPublicKey(sec);
const config = Uint8Array.of(4, 1);
const proposalHex = (i) => {
  const body = { networkId: NET, parent: BALLOT_GENESIS.configHash, configHash: configHashOf(config), config, class: CLASS.DESIGN,
    activationHeight: 9000, proposer: pk, depositTxid: Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? i & 0xff : j === 1 ? (i >> 8) & 0xff : 7)) };
  return toHex(Uint8Array.from([...encodeConfigProposalBody(body), ...schnorr.sign(proposalBodyId(body), sec)]));
};
const BIG_BLOCK = 'ab'.repeat(32);   // one real, large block of the seat's chain

test('wf1489 q93 seat-census-2: one bonded seat operator cannot make a seat read a whole block per posted or listed proposal', async () => {
  let blockReads = 0;
  const proposals = createProposals({
    confirmedTx: async () => { blockReads++; return null; },            // the deposit_txid is not in that block: bitcoind read it whole to say so
    blockHeightOf: async () => 4000,
    censusAt: async () => [{ pubkey: pk, bondSats: 100000000n }],       // the operator's node is bonded at that height
    recipientsFor: (net) => (net === toHex(NET) ? [] : null),
    lowestBondMinSatsFor: () => 50000n,
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } },
    store: { read: () => [], write: () => {} },
    censusNow: () => [{ pubkey: pk, bondSats: 100000000n }],
  });
  // POST /proposal: the same signed bytes, again and again - refused each time, so never "kept already"
  const one = proposalHex(1);
  let refused = 0;
  for (let i = 0; i < 64; i++) { const r = await proposals.add({ proposal: one, blockHash: BIG_BLOCK }); if (r.status === 422) refused++; }
  const byDoor = blockReads;
  // GET /proposals of the operator's seat, pulled by the honest seat: 256 distinct records naming the same block
  await proposals.pull(Array.from({ length: 256 }, (_, i) => ({ proposal: proposalHex(1000 + i), blockHash: BIG_BLOCK, publishedAt: 4000 })));
  const byPull = blockReads - byDoor;
  console.log(`  whole-block reads in one minute by one bonded proposer: door ${byDoor} (${refused} refused 422), one pull ${byPull}`);
  assert.ok(blockReads <= 8, `one bonded proposer made the seat read a whole block ${blockReads} times (door ${byDoor}, one pull ${byPull})`);
});
