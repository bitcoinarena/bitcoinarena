// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4551 regression (from the a20 audit test wf20-d0-reorg-client-1).
// wf20 d0-reorg-client 1: ONE SEAT'S HEAVIER TIP SPLIT CUTS THE CHAIN THREE HONEST SEATS AGREE ON (gap in #1713/#1777/#2042).
// headers.js promises "one splitting source among three that agree on the whole chain cuts nothing" - and that holds while the
// splitting source is LIGHTER than the honest chain (#1713's refute test). When the one seat re-mines the honest tip (a reorg of
// the last k blocks, k <= TIP_SPLIT_BLOCKS) with slightly MORE work - on testnet4 the honest tip is often a run of minimum-difficulty
// blocks, so a few min-difficulty headers outweigh it - its answer is the most-work chain, weigh() treats every honest answer as a
// tip split of IT, and the agreed chain stops at the fork point: the k honest blocks every honest seat holds are dropped. #2042's
// "try the next heaviest" loop never runs, because weigh(liar) succeeds. Safe: the three honest seats' whole chain stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { agreedChain, TIP_SPLIT_BLOCKS } from '../src/headers.js';

function run(n, { previous = new Uint8Array(32), seed = 1 } = {}) {
  const out = []; let prev = previous;
  for (let i = 0; i < n; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 0xff)], { previous: prev });
    out.push(header); prev = blockHashOf(header);
  }
  return out;
}
const provider = (headers, tag) => { const p = async () => headers; p.tag = tag; return p; };

test('one seat re-mining the last honest blocks with a little more work does not cut the chain three honest seats agree on', async () => {
  const honest = run(40, { seed: 1 });
  const k = 10;   // honest blocks the liar replaces (a tip reorg, within TIP_SPLIT_BLOCKS)
  // k + 1 headers of its own on top of block 29: one block's work more than the honest chain
  const liar = [...honest.slice(0, 40 - k), ...run(k + 1, { previous: blockHashOf(honest[39 - k]), seed: 150 })];
  assert.ok(liar.length - (40 - k) <= TIP_SPLIT_BLOCKS);
  const anchor = blockHashOf(honest[0]);
  const seen = await agreedChain([provider(honest, 'a'), provider(liar, 'evil'), provider(honest, 'b'), provider(honest, 'c')], { least: 2, anchor });
  assert.equal(seen.ok, true, seen.why);
  assert.equal(seen.headers.length, 40, `one seat cut the agreed chain to ${seen.headers.length} of the 40 headers three honest seats hold`);
});
