// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHO SITS, AND WHERE THAT ANSWER CAME FROM.
//
// `POST /round` assigns a round from the chain census (letter 26) using the
// committee seed (letter 27), and the seed is a block hash published after
// committee_time (5A.5). Until this slice the 2-of-2 path assigned NOBODY:
// `server.js` assigns only when it has a chain view, and the tool gave none, so
// the beacon was read and never asked who sits. Measured before the fix -
// "node A assigns NOBODY, node B assigns NOBODY" with the beacon held at block 26.
//
// No bitcoind here: the chain is mined in-process and served over the three
// RPC calls the reader makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { standUpRound } from '../tools/round-2of2.mjs';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { hash256, blockHashOf } from '../../arena-protocol/src/chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';

const b32 = (n) => new Uint8Array(32).fill(n);

/**
 * A CHAIN THAT CANNOT BE READ. The only header source these tests still hand
 * in: with no bitcoind the tool builds ONE chain that carries the bonds and
 * names the beacon, so a separate header source is the two-chain fault this
 * letter closed - a census on one chain and a seed on another. What is worth
 *测 measuring is what happens when the source is broken.
 */
const brokenNode = () => async () => { throw new Error('connect ECONNREFUSED'); };
// TWO FREE PORTS (kanban #3919): the fixed 18120-18127 met a fedimintd listening on 18120 on the test machine (EADDRINUSE); both are held open
// until both are known, so they differ
const freePorts = async () => {
  const { createServer } = await import('node:net');
  const open = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => ok(s)); });
  const held = [await open(), await open()];
  const ports = held.map((s) => s.address().port);
  await Promise.all(held.map((s) => new Promise((ok) => s.close(ok))));
  return { portA: ports[0], portB: ports[1] };
};

const signerNodesOf = (node, id) =>
  node.round.signerNodes(Buffer.from(id, 'hex')).map(toHex).sort();

test('a round posted through the 2-of-2 path assigns the committee its chain names', async () => {
  const round = await standUpRound({ host: '127.0.0.1', ...(await freePorts()) });
  try {
    assert.equal(round.beacon.ok, true, round.beacon.why);
    assert.ok(round.beacon.height > 0, 'the beacon has no height');
    assert.ok(round.beacon.depth >= 1);

    const named = round.contract.nodes.map(toHex).sort();
    for (const [which, node] of [['A', round.a], ['B', round.b]]) {
      const joined = signerNodesOf(node, round.id);
      assert.equal(joined.length, 2, `node ${which} joined ${joined.length}, not two`);
      assert.deepEqual(joined, named,
        `node ${which} joined somebody the contract does not name`);
    }

    // BOTH DAEMONS AGREE, which is the whole property: one chain, one census,
    // one beacon, one committee.
    assert.deepEqual(signerNodesOf(round.a, round.id), signerNodesOf(round.b, round.id));

    // and the seed those signer nodes were drawn with is the block's, not a constant
    const seeded = round.a.roster
      ? round.a.roster.seedFor(Buffer.from(round.id, 'hex'), round.contract)
      : null;
    if (seeded) assert.equal(seeded.ok, true, seeded.why);
  } finally { await round.close(); }
});

test('asked twice, one round names one block and one seed', async () => {
  // WHAT THIS USED TO COMPARE NO LONGER EXISTS. It stood the tool up twice and
  // asserted both runs named one block - true while a caller handed in the
  // header chain, and meaningless now that each run builds its own chain
  // carrying its own bonds. Two chains name two blocks, correctly.
  //
  // What is worth measuring is the property the letter is about: one chain,
  // asked twice, gives one answer - and both daemons of that round agree.
  const round = await standUpRound({ host: '127.0.0.1', ...(await freePorts()) });
  try {
    const id = Buffer.from(round.id, 'hex');
    const contract = decodeRoundContract(new Uint8Array(round.a.round.get(id).contract));

    const one = round.a.roster.seedFor(id, contract);
    const two = round.a.roster.seedFor(id, contract);
    assert.equal(one.ok, true, one.why);
    assert.equal(toHex(one.seed), toHex(two.seed), 'one chain gave two seeds');
    assert.equal(one.checkedAgainstChain, true);

    const alsoB = round.b.roster.seedFor(id, contract);
    assert.equal(toHex(alsoB.seed), toHex(one.seed),
      'the two daemons of one round seeded from different blocks');
    assert.deepEqual(signerNodesOf(round.a, round.id), signerNodesOf(round.b, round.id));
  } finally { await round.close(); }
});

test('a header source that is not the chain the bonds are on is refused', async () => {
  // TWO CHAINS, WHICH IS THE FAULT THIS LETTER CLOSED. The bonds are on the
  // tool's own chain; this hands the beacon reader a DIFFERENT one. The block
  // it names is not a block the census chain has, so joining refuses rather
  // than seeding a committee from a chain nobody's census came off.
  const other = [];
  let previous = new Uint8Array(32);
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 40; i++) {
    const { header } = blockOf(hash256, [b32(i + 1)], { previous, time: now + (i - 20) * 600 });
    other.push(header); previous = blockHashOf(header);
  }
  const foreign = async (method, params = []) => {
    if (method === 'getblockcount') return other.length - 1;
    if (method === 'getblockhash') return toHex(blockHashOf(other[params[0]]));
    if (method === 'getblockheader')
      return toHex(other[other.findIndex((h) => toHex(blockHashOf(h)) === params[0])]);
    throw new Error('asked ' + method);
  };
  await assert.rejects(
    standUpRound({ host: '127.0.0.1', ...(await freePorts()), rpc: foreign }),
    /refused the round/,
    'a beacon from another chain assigned a committee');
});

test('a chain that cannot be read is not a beacon either', async () => {
  await assert.rejects(
    standUpRound({ host: '127.0.0.1', ...(await freePorts()), rpc: brokenNode() }),
    /has no beacon for that round/);
});
