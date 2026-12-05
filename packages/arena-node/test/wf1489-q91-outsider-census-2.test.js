// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91 outsider-census-2 (gap in #2670 / #2792): POST /proposal checks an unbonded proposer against the census at the named
// block's height BEFORE the block is read - but only when that census answers. While censusAt answers null (main.js: chainCensusKept
// refuses every census read for 60 s after any failed block read, a reorg during the read, a census not derivable yet) the pre-check
// is skipped and the stranger's proposal goes on to confirmedTx (getblockheader + getrawtransaction(txid, false, blockHash): bitcoind
// loads the whole block). The door budget does not help: one (network, height) key passes it on every repeat.
// SAFE: a proposal whose proposer's bond cannot be checked is answered 503 before any block is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProposals } from '../src/proposals.js';
import { encodeConfigProposalBody, configHashOf, proposalBodyId, CLASS } from '../../arena-protocol/src/ballot.js';
import { BALLOT_GENESIS } from '../../arena-protocol/src/ballot-chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('a census that cannot be read lets every unbonded stranger proposal reach the whole-block read', async () => {
  const secret = new Uint8Array(32).fill(0x61);
  const stranger = schnorr.getPublicKey(secret);
  let chainReads = 0;
  const proposals = createProposals({
    confirmedTx: async () => { chainReads++; return null; },
    blockHeightOf: async () => 4000,
    censusAt: async () => null,                    // main.js: no census read for a minute after a failed block read
    recipientsFor: () => [], lowestBondMinSatsFor: () => 50000n,
    verify: (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } },
    store: { read: () => [], write: () => {} },
  });
  const N = 50;
  for (let i = 0; i < N; i++) {
    const config = Uint8Array.of(4, i);
    const p = { networkId: new Uint8Array(32).fill(0x4e), parent: BALLOT_GENESIS.configHash, configHash: configHashOf(config), config, class: CLASS.DESIGN,
      activationHeight: 7000 + i, proposer: stranger, depositTxid: new Uint8Array(32).fill(i + 1) };
    const sig = schnorr.sign(proposalBodyId(p), secret);
    const got = await proposals.add({ proposal: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...sig])), blockHash: 'cd'.repeat(32) });
    assert.equal(got.ok, false);
  }
  console.log(`  ${N} signed proposals from a fresh key while the census is unreadable: ${chainReads} whole-block reads`);
  assert.equal(chainReads, 0, `${chainReads} whole-block reads for ${N} proposals from a key whose bond could not be checked`);
});
