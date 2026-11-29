// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A REGTEST ROUND'S CHAIN MAY START AT REGTEST'S GENESIS (kanban #3980): a browser - the login page or a hosted client - plays a round of a
// developer's own regtest devnet, whose chain holds no block a client can know but regtest's first one. Mainnet and testnet4 rounds keep their
// one anchor: a chain off regtest's genesis is refused for them by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf, REGTEST_GENESIS, BITCOIN_MAINNET_GENESIS, TESTNET4_ANCHOR } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
const NETWORK_ID_MAINNET = new Uint8Array(32);   // any id that is neither: mainnet's anchor
import { agreedChain } from '../src/headers.js';
import { chainAnchorFor, chainAnchorsFor } from '../src/directory.js';

// regtest's first block as every bitcoind has it (getblockhash 0 = 0f9188f1...466e2206)
const GENESIS = fromHex('0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000');
const chainOff = (first, n) => { const out = [first]; for (let i = 0; i < n; i++) out.push(blockOf(hash256, [new Uint8Array(32).fill(i + 1)], { previous: blockHashOf(out[out.length - 1]) }).header); return out; };

test('#3980 regtest\'s genesis is the block bitcoind names', () => {
  assert.equal(toHex(blockHashOf(GENESIS)), toHex(REGTEST_GENESIS));
  assert.equal(toHex(Uint8Array.from(REGTEST_GENESIS).reverse()), '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206');
});

test('#3980 a regtest round: anchored at mainnet\'s genesis or regtest\'s; mainnet and testnet4 rounds: their one anchor', async () => {
  assert.deepEqual(chainAnchorsFor(NETWORK_ID_REGTEST).map(toHex), [toHex(BITCOIN_MAINNET_GENESIS), toHex(REGTEST_GENESIS)]);
  assert.deepEqual(chainAnchorsFor(NETWORK_ID_TESTNET4).map(toHex), [toHex(TESTNET4_ANCHOR)]);
  assert.deepEqual(chainAnchorsFor(NETWORK_ID_MAINNET).map(toHex), [toHex(BITCOIN_MAINNET_GENESIS)]);
  assert.equal(toHex(chainAnchorFor(NETWORK_ID_REGTEST)), toHex(BITCOIN_MAINNET_GENESIS), 'the one anchor is unchanged');
  const chain = chainOff(GENESIS, 3);
  const p = () => async () => chain;
  const tagged = (t) => Object.assign(p(), { tag: t });
  const on = await agreedChain([tagged('a'), tagged('b')], { anchor: chainAnchorsFor(NETWORK_ID_REGTEST) });
  assert.equal(on.ok, true, on.why);
  assert.equal(on.headers.length, 4);
  assert.equal(toHex(on.anchor), toHex(REGTEST_GENESIS), 'the anchor the chain holds is said');
  for (const id of [NETWORK_ID_MAINNET, NETWORK_ID_TESTNET4]) {
    const off = await agreedChain([tagged('a'), tagged('b')], { anchor: chainAnchorsFor(id) });
    assert.equal(off.ok, false);
    assert.match(off.refused, /does not contain .* the block this client is anchored to/);
  }
  // a single anchor, as every other caller passes it, reads as before
  const one = await agreedChain([tagged('a'), tagged('b')], { anchor: REGTEST_GENESIS });
  assert.equal(one.ok, true, one.why);
  assert.equal((await agreedChain([tagged('a'), tagged('b')], { anchor: [] })).ok, false, 'no anchor is no chain');
});
