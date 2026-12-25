// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE TXID BUFFER PER BLOCK (kanban #3238): whereInView answers over a synthetic chain what the index of one 32-byte buffer per txid answered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { whereInView } from '../src/roster.js';
import { splitBlock } from '../../arena-protocol/src/block.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const FIXTURE = splitBlock(fromHex(readFileSync(new URL('../../arena-protocol/test/fixtures/regtest-block.hex', import.meta.url), 'utf8').trim())).transactions;

// a legacy payment, 1 input and 1 output, its txid set by `seed`
function legacyTx(seed) {
  const raw = new Uint8Array(4 + 1 + 36 + 1 + 4 + 1 + 8 + 1 + 4);
  const v = new DataView(raw.buffer);
  v.setUint32(0, 2, true); raw[4] = 1; v.setUint32(5, seed, true); v.setUint32(9, seed * 2654435761 >>> 0, true);
  raw[41] = 0; v.setUint32(42, 0xffffffff, true); raw[46] = 1; v.setUint32(47, 1000 + seed, true); raw[55] = 0;
  return raw;
}

// the index as roster.js built it before #3238: one parsed txid buffer per transaction, the newest block first
function perTxidIndex(view) {
  const where = new Map();
  for (const block of view.blocks) {
    let txids;
    try { txids = block.transactions.map((raw) => parseTransaction(raw).txid); } catch { continue; }
    txids.forEach((t, position) => where.set(toHex(t), { block, txids, position }));
  }
  return where;
}

test('#3238 whereInView over a synthetic chain answers the block, position, txids and branches of the per-txid index', () => {
  let seed = 1;
  const blocks = [];
  for (let b = 0; b < 40; b++) {
    const txs = Array.from({ length: 1 + ((b * 7) % 23) }, () => legacyTx(seed++));
    if (b % 9 === 0) txs.push(...FIXTURE);                         // segwit ones, and the same txids again in later blocks
    if (b === 17) txs.push(new Uint8Array(12));                     // a block with a transaction that does not parse has no index
    blocks.push({ transactions: txs });
  }
  const view = { blocks, firstHeight: 500 };
  const old = perTxidIndex(view);
  const asked = [...old.keys(), toHex(parseTransaction(blocks[17].transactions[0]).txid), 'ab'.repeat(32)];
  for (const hex of asked) {
    const got = whereInView(view, hex), was = old.get(hex);
    if (!was) { assert.equal(got, undefined, hex); continue; }
    assert.equal(got.block, was.block, hex);
    assert.equal(got.position, was.position, hex);
    assert.deepEqual(got.txids.map(toHex), was.txids.map(toHex), hex);
    assert.ok(got.txids.every((t) => t instanceof Uint8Array && t.length === 32));
    assert.deepEqual(merkleBranchOf(got.txids, got.position).map(toHex), merkleBranchOf(was.txids, was.position).map(toHex), hex);
  }
  // asked again, and asked of another view that holds the same block: the same answer, from the block's one txid list
  const hex = toHex(parseTransaction(blocks[3].transactions[0]).txid);
  assert.equal(whereInView(view, hex).txids, whereInView({ blocks: [blocks[3]] }, hex).txids);
});
