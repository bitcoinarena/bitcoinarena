// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// kanban #5527: a view whose tip block was replaced (a testnet4 min-difficulty block often is) read the whole census window into a second
// kept chain-facts index - heap snapshots of an isolated seat copy showed two of 162.5 MB that differed only in their last block. The kept
// index is now rolled back to the last block both views hold and extended, and answers as a fresh read of the new blocks would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../src/hash.js';
import { parseTransaction } from '../src/tx.js';
import { chainFactsAt, chainFactsLineages } from '../src/census.js';

const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
const u64 = (n) => [...u32(n), 0, 0, 0, 0];
// a legacy transaction spending `prev` (txid bytes, vout) with two outputs of value `value` and value + 1
function rawTx(prev, value) {
  const script = [0x51];
  return new Uint8Array([...u32(2), 1, ...prev.txid, ...u32(prev.vout), 0, ...u32(0xffffffff),
    2, ...u64(value), script.length, ...script, ...u64(value + 1), script.length, ...script, ...u32(0)]);
}
const coin = (seed) => ({ txid: Array.from({ length: 32 }, (_, i) => (seed * 7 + i) & 255), vout: 0 });
const txidOf = (raw) => toHex(parseTransaction(raw).txid);
const FIRST = 1000;
const blockAt = (h, raws) => ({ height: FIRST + h, transactions: raws });

test('a replaced tip block rolls the kept index back instead of reading the window into a second one (kanban #5527)', () => {
  const base = [];
  for (let h = 0; h < 6; h++) base.push(blockAt(h, [rawTx(coin(h + 1), 1000 + h)]));
  const spendsBase = parseTransaction(base[2].transactions[0]);            // block 2's tx: its outputs are spent at the tips below
  const prevOf = (vout) => ({ txid: Array.from(spendsBase.txid), vout });
  const tipA = blockAt(6, [rawTx(prevOf(0), 5000)]);
  const tipB = blockAt(6, [rawTx(prevOf(1), 6000)]);
  const chainA = [...base, tipA];
  const chainB = [...base, tipB];
  const top = FIRST + 6;
  const k0 = `${txidOf(base[2].transactions[0])}:0`, k1 = `${txidOf(base[2].transactions[0])}:1`;

  const a = chainFactsAt(chainA, top);
  assert.equal(chainFactsLineages(), 1);
  assert.equal(a.spentAt.get(k0), top);
  assert.equal(a.spentAt.has(k1), false);
  assert.equal(a.createdAt.get(`${txidOf(tipA.transactions[0])}:0`), top);

  const b = chainFactsAt(chainB, top);
  assert.equal(chainFactsLineages(), 1, 'the same chain with another tip is the same index, not a second one');
  assert.equal(b.spentAt.has(k0), false, 'the spend in the replaced tip is gone');
  assert.equal(b.spentAt.get(k1), top);
  assert.equal(b.createdAt.has(`${txidOf(tipA.transactions[0])}:0`), false, 'a txid only the replaced tip held is gone');
  assert.equal(b.createdAt.get(`${txidOf(tipB.transactions[0])}:1`), top);
  assert.equal(b.outputAt.get(`${txidOf(tipB.transactions[0])}:1`).value, 6001n);
  assert.equal(b.spentIn.get(k1) && toHex(b.spentIn.get(k1).txid), txidOf(tipB.transactions[0]));
  assert.equal(b.createdAt.get(`${txidOf(base[0].transactions[0])}:0`), FIRST, 'the blocks both views hold still answer');

  // and back: the first view asked again answers as before
  const again = chainFactsAt(chainA, top);
  assert.equal(chainFactsLineages(), 1);
  assert.equal(again.spentAt.get(k0), top);
  assert.equal(again.spentAt.has(k1), false);
  assert.equal(again.outputAt.get(`${txidOf(tipA.transactions[0])}:0`).value, 5000n);

  // a view of another first block is still its own index
  chainFactsAt(base.slice(1), top - 1);
  assert.equal(chainFactsLineages(), 2);
});

test('an outpoint spent at several heights keeps its earlier spends when the tip is rolled back (kanban #5527)', () => {
  // the same outpoint named by two blocks' transactions (the index keeps every spend in height order; a census reads the last at or below its height)
  const shared = coin(99);
  const blocks = [blockAt(0, [rawTx(coin(50), 1)]), blockAt(1, [rawTx(shared, 2)]), blockAt(2, [rawTx(shared, 3)])];
  const key = `${toHex(new Uint8Array(shared.txid))}:0`;
  const one = chainFactsAt(blocks, FIRST + 2);
  assert.equal(one.spentAt.get(key), FIRST + 2);
  const other = [...blocks.slice(0, 2), blockAt(2, [rawTx(coin(51), 4)])];
  const two = chainFactsAt(other, FIRST + 2);
  assert.equal(two.spentAt.get(key), FIRST + 1, 'the spend below the fork stays');
  assert.equal(toHex(two.spentIn.get(key).txid), txidOf(blocks[1].transactions[0]));
});
