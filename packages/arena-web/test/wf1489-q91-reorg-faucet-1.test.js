// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91-reorg-faucet-1: the site Worker's chain read (src/website/chain-scan.js) keeps a transaction's bytes, merkle proof, block header and
// HEIGHT from the first run that read it and never asks again ("a transaction already read keeps its bytes and proof"). After a testnet4 reorg
// takes the block back and the same transaction is mined again in another block at another height, mempool.space lists it with the new
// block_hash, yet every later read serves the orphaned block's header, height and position - forever. The page proves the tx into that stale
// header (it has no way to see the header is off the best chain), shows the node's old bond/advert height, and orders advert updates
// (newest first by height, pos) by heights the chain no longer has.
// Safe: once the listing names another block for a kept transaction, its proof, header and height are read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanChain, MARKER_SCRIPTHASHES, SOURCE } from '../../../src/website/chain-scan.js';

const TX = 'ab'.repeat(32), OLD_BLOCK = 'cd'.repeat(32), NEW_BLOCK = 'ef'.repeat(32);
const NEW_HEADER = '11'.repeat(80), OLD_HEADER = '00'.repeat(80);

test('a kept transaction re-mined in another block after a reorg is served with its new block, not the orphaned one', async (t) => {
  const fetch = async (url) => {
    const u = String(url).slice(SOURCE.length);
    const ok = (b) => new Response(typeof b === 'string' ? b : JSON.stringify(b));
    if (u === '/blocks/tip/height') return ok('157003');
    const m = /^\/scripthash\/([0-9a-f]{64})\/txs$/.exec(u);
    // after the reorg: the same tx, confirmed in the NEW block at height 157002
    if (m) return ok(m[1] === MARKER_SCRIPTHASHES.arena ? [{ txid: TX, status: { confirmed: true, block_hash: NEW_BLOCK, block_height: 157002 } }] : []);
    if (u === `/tx/${TX}/hex`) return ok('00');
    if (u === `/tx/${TX}/merkle-proof`) return ok({ block_height: 157002, pos: 3, merkle: [] });
    if (u === `/block/${NEW_BLOCK}/header`) return ok(NEW_HEADER);
    if (/\/outspend\//.test(u)) return ok({ spent: false });
    return new Response('nope', { status: 404 });
  };
  // the previous read (before the reorg): the tx proved into the OLD block at height 157000
  const previous = { txs: [{ txid: TX, marker: 'arena', hex: '00', height: 157000, pos: 1, merkle: [], header: OLD_HEADER, bondVout: 0, outspends: [false] }] };
  t.mock.method(globalThis, 'fetch', fetch);
  const read = await scanChain(previous);
  const x = read.txs.find((y) => y.txid === TX);
  console.error(`  MEASURED: listing says block ${NEW_BLOCK.slice(0, 8)} height 157002; served height ${x && x.height}, pos ${x && x.pos}, header ${x && x.header.slice(0, 8)}... (orphaned ${OLD_HEADER.slice(0, 8)}...)`);
  assert.ok(x, 'the tx is in the read');
  assert.equal(x.header, NEW_HEADER, 'the read serves the orphaned block header after the reorg');
  assert.equal(x.height, 157002, 'the read serves the orphaned block height after the reorg');
});
