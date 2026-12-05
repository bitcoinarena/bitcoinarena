// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q93 (reorg angle): a held beacon whose block is replaced by a reorg that leaves the tip at the SAME height
// (testnet4: a heavier branch of equal length - 20-minute min-difficulty blocks make this ordinary) must be dropped, as #727
// drops one replaced by a longer branch. extend() returns the held window whenever getblockcount answers the held tip height,
// so the recheck never sees the new blocks and the seat keeps drawing committees on a block its peers' chain left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainBeacon } from '../src/beacon-source.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { hash256, blockHashOf } from '../../arena-protocol/src/chain.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = Math.floor(Date.now() / 1000);

function chainNode(blocks = 40) {
  const headers = [];
  let previous = new Uint8Array(32);
  for (let i = 0; i < blocks; i++) {
    const { header } = blockOf(hash256, [b32(i + 1)], { previous, time: NOW + (i - 20) * 600 });
    headers.push(header);
    previous = blockHashOf(header);
  }
  const call = async (method, params = []) => {
    if (method === 'getblockcount') return headers.length - 1;
    if (method === 'getblockhash') return toHex(blockHashOf(headers[params[0]]));
    if (method === 'getblockheader') return toHex(headers[headers.findIndex((h) => toHex(blockHashOf(h)) === params[0])]);
    throw new Error('asked ' + method);
  };
  return { headers, call };
}

const contract = () => ({ networkId: NETWORK_ID_REGTEST, committeeTimeMs: BigInt(NOW) * 1000n, censusConfirmations: 1,
  censusRoot: b32(2), randomnessRule: 'bitcoin-block-hash' });

test('a held beacon replaced by an equal-height reorg is dropped (not kept until the next block)', async () => {
  const node = chainNode(40);
  const beacon = chainBeacon({ call: node.call, recheckMs: 0 });
  const c = contract();
  const first = await beacon.refresh(c);
  assert.equal(first.ok, true, first.why);
  const held = beacon.for({ contract: c });
  // the chain reorganises from two blocks below the beacon to the SAME tip height (40 blocks, tip 39)
  const tipBefore = node.headers.length - 1;
  const from = first.height - 2;
  let previous = blockHashOf(node.headers[from - 1]);
  node.headers.length = from;
  for (let i = from; i <= tipBefore; i++) {
    const { header } = blockOf(hash256, [b32(200 + i)], { previous, time: NOW + (i - 20) * 600 });
    node.headers.push(header);
    previous = blockHashOf(header);
  }
  assert.equal(node.headers.length - 1, tipBefore);
  const chainBlock = toHex(blockHashOf(node.headers[first.height]));
  assert.notEqual(chainBlock, toHex(held.hash));
  // as #727's test: ask, let the recheck run, ask again - several rounds of it
  let now;
  for (let k = 0; k < 5; k++) {
    await new Promise((r) => setTimeout(r, 10));
    now = beacon.for({ contract: c });
    await new Promise((r) => setTimeout(r, 30));
  }
  now = beacon.for({ contract: c });
  console.log('  FACTS:', JSON.stringify({ beaconHeight: first.height, tip: tipBefore, held: toHex(held.hash).slice(0, 16),
    chainNow: chainBlock.slice(0, 16), answered: now ? toHex(now.hash).slice(0, 16) : null }));
  assert.ok(!now || toHex(now.hash) === chainBlock,
    `the seat still answers the beacon ${toHex(held.hash).slice(0, 16)} the chain left at height ${first.height} (chain now has ${chainBlock.slice(0, 16)})`);
});
