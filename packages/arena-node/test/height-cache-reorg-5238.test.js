// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5238: THE BLOCK-BY-HEIGHT CACHE OF GET /pending AND POST /expected AFTER A REORGANISATION. Both keep a block's transaction ids
// (and median time) by height once read. Kept by height alone, a same-height reorg (A mined at h, then B at h on the new tip) left A
// in the cache: POST /expected still saw the publication A held and refused the one B holds, and GET /pending, which drops only the
// 13 blocks below a new tip, named a publication as mined at a height a deeper reorg had replaced.
// Invariant: every reader answers from the blocks on this node's active chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { createHeightCache } from '../src/height-cache.js';
import { HOSTED } from './plugins/hosted.js';
import { parseSeriesLine, seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { seriesCreatorMessage } from '../../arena-protocol/src/creator.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';

// the grid of expected-announce.test.js: Up/Down grid 8f8cb429's line, a day past now, signed by a test creator, of a hosted game
const LIVE = '0100031060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15fa9a348f9ac4441a05e8ee134d4f3615c758e907626539ef453107e306aaef7200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001a15a416e80000001a15a416e8000000000000927c001337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e0000020f0000001400a5dc55c1ffef31fae9b7450fb687334675089bb33aea54c667e233c9b3c23779000265c100000006a12c0737cfc2bceb017bd214211880bc3c952e5604cc9753ccd82f9a66985c5f000001a15a0db25c0012626974636f696e2d626c6f636b2d6861736800070016687474703a2f2f3132372e302e302e313a33313232310016687474703a2f2f3132372e302e302e313a33313233310016687474703a2f2f3132372e302e302e313a33313234310016687474703a2f2f3132372e302e302e313a33313235310016687474703a2f2f3132372e302e302e313a33313236310016687474703a2f2f3132372e302e302e313a33313237310016687474703a2f2f3132372e302e302e313a3331323831070700000000000186a0000000000000c3501338000003e800000028000000140000001e000000960000000003040000c2583bce50d8c799bb9cb271ebc27e1224b5e1a579a2a138136b9faff7651ba87855492db3b8219967393eb93547d8a79a0deb2938f18059d7915231c146f758ab01debbf0fd2b0dea38523c3158251779b6bd8de0395f2e380cd2f03f8042cd7d53fc29005a2ff8fa0281a276f2604e6f086e80038c31936e693f891d6e21a45b010001000000000000c350000000000000c350c14326d2016d234f867dc5ddd7e52012c20978467b2b9a378b04df660899c22e89 grid period=900000 count=29 creator=575418c15f250d023ec459309e45f054d15996c478300d80001ca868b6ab5765894a4069a15432524e85ac944fbaed1c58dc9d8b0c9bb5e89512f6c171e50376';
function aGrid(secret) {
  const t = parseSeriesLine(LIVE);
  const shift = BigInt(Date.now() + 86400000) - t.startTimeMs;
  const u = { ...t, gameId: [...HOSTED.values()][0].gameId, startTimeMs: t.startTimeMs + shift, entryCloseMs: t.entryCloseMs + shift, committeeTimeMs: t.committeeTimeMs + shift, creatorPubkey: schnorr.getPublicKey(secret) };
  delete u.creatorSignature;
  const sid = seriesId(u);
  u.creatorSignature = schnorr.sign(seriesCreatorMessage(sid), secret);
  return { line: seriesLineOf(u, encodeRoundContract), sid };
}
// a one-input transaction spending coin `coin` (one byte) whose outputs are `scripts`
function txWith(coin, scripts) {
  const le = (n, k) => { const b = Buffer.alloc(k); b.writeUIntLE(n, 0, k); return b; };
  const outs = scripts.map((s) => Buffer.concat([Buffer.alloc(8), Buffer.from([s.length]), Buffer.from(s)]));
  return Buffer.concat([le(2, 4), Buffer.from([1]), Buffer.alloc(32, coin), le(0, 4), Buffer.from([0]), Buffer.from([0xff, 0xff, 0xff, 0xff]),
    Buffer.from([outs.length]), ...outs, le(0, 4)]).toString('hex');
}
const txidOf = (hex) => Buffer.from(parseTransaction(Buffer.from(hex, 'hex')).txid).reverse().toString('hex');

// A NODE'S CHAIN WITH REORGANISATIONS: server.js reads chainTip, chainTips, ballot.blockHashAt, chainBlockTxids, blockTimeAt, chainInMempool
function fakeChain(base = 120000) {
  let n = 0;
  const blocks = [];   // active branch above base: { hash, txids }
  const mempool = new Set();
  const hashFor = (tag) => createHash('sha256').update(`${tag}:${++n}`).digest('hex');
  const tip = () => base + blocks.length;
  const at = (h) => (h > base && h <= tip() ? blocks[h - base - 1] : h <= base && h > 0 ? { hash: createHash('sha256').update(`below:${h}`).digest('hex'), txids: [] } : null);
  for (let i = 0; i < 3; i++) blocks.push({ hash: hashFor('a'), txids: [] });
  return {
    tip,
    mine(txids = []) { for (const t of txids) mempool.delete(t); blocks.push({ hash: hashFor('b'), txids }); return tip(); },
    // the top `depth` blocks replaced by as many (+ `longer`) others holding `txids` in the first; the old ones' transactions back to the mempool
    reorg(depth, txids = [], longer = 0) {
      const gone = blocks.splice(blocks.length - depth, depth);
      for (const b of gone) for (const t of b.txids) mempool.add(t);
      for (let i = 0; i < depth + longer; i++) blocks.push({ hash: hashFor('r'), txids: i === 0 ? txids : [] });
      for (const t of txids) mempool.delete(t);
      return gone;
    },
    drop(txid) { mempool.delete(txid); },
    opts: {
      chain: 'bitcoin-regtest',
      chainTip: async () => tip(),
      chainTips: async () => ({ hash: at(tip()).hash, height: tip(), rivals: [] }),
      chainBlockTxids: async (h) => { const b = at(h); if (!b) throw new Error(`no block at ${h}`); return [...b.txids]; },
      blockTimeAt: async (h) => (at(h) ? 1700000000000 + h * 600000 : null),
      chainInMempool: async (txid) => mempool.has(txid),
      ballot: { blockHashAt: async (h) => (at(h) ? at(h).hash : null) },
    },
  };
}

const seatOn = (c) => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...c.opts });

test('#5238 POST /expected after a same-height reorg: the publication the new block at h holds replaces the one only the old block held', { timeout: 60000 }, async () => {
  const c = fakeChain();
  const d = await seatOn(c);
  try {
    const base = `http://127.0.0.1:${d.port}`;
    const post = async (body) => { const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()]; };
    const { line, sid } = aGrid(new Uint8Array(32).fill(9));
    const pubOut = seriesPublicationOutput(sid).script;
    // K announced and mined in A at h; GET /pending reads A
    const K = txWith(1, [pubOut, Uint8Array.from([0x51])]);
    const [s1, b1] = await post({ line, tx: K });
    assert.equal(s1, 200, JSON.stringify(b1));
    const h = c.mine([txidOf(K)]);
    const p1 = await (await fetch(base + '/pending')).json();
    assert.equal(p1.ok, true, JSON.stringify(p1));
    // THE SAME-HEIGHT REORG: B at h holds X (another publication of the grid, from other coins); K is gone (conflicted, not in the mempool)
    const X = txWith(2, [pubOut]);
    c.reorg(1, [txidOf(X)]);
    c.drop(txidOf(K));
    assert.equal(c.tip(), h, 'same height');
    // X is on this node's chain and K is not: X is better evidence and replaces K
    const [s2, b2] = await post({ line, tx: X });
    assert.equal(s2, 200, `X mined at ${h} on the active chain was refused: ${JSON.stringify(b2)}`);
    const ex = (await (await fetch(base + '/expected')).json()).expected;
    assert.equal(ex[0].publication.txid, txidOf(X));
  } finally { await d.close(); }
});

test('#5238 GET /pending after a reorg deeper than 13 blocks: a publication the old branch held is not named as mined', { timeout: 60000 }, async () => {
  const c = fakeChain();
  const d = await seatOn(c);
  try {
    const base = `http://127.0.0.1:${d.port}`;
    const { line, sid } = aGrid(new Uint8Array(32).fill(9));
    const K = txWith(1, [seriesPublicationOutput(sid).script]);
    const r = await fetch(base + '/expected', { method: 'POST', body: JSON.stringify({ line, tx: K }) });
    assert.equal(r.status, 200);
    const h = c.mine([txidOf(K)]);
    for (let i = 0; i < 15; i++) c.mine();
    // GET /pending answers a new tip's first ask from its last reading and reads behind it (kept-read.js): ask until it reads this tip
    const grid = async () => {
      for (let i = 0; i < 50; i++) { const p = await (await fetch(base + '/pending')).json(); if (p.ok && p.tip === c.tip()) return p.grids[0]; await new Promise((ok) => setTimeout(ok, 100)); }
      throw new Error('GET /pending never read the tip');
    };
    const g1 = await grid();
    assert.equal(g1.publication.height, h, 'mined at h on the first branch');
    // 16 blocks replaced from h up by a branch one block longer: K back in the mempool
    c.reorg(16, [], 1);
    const g2 = await grid();
    assert.deepEqual([g2.publication.height, g2.publication.inMempool, g2.stage], [null, true, 'publication unconfirmed'],
      `after the reorg K is only in the mempool, the seat says ${JSON.stringify(g2.publication)}`);
  } finally { await d.close(); }
});

test('#5238 the height cache: an entry is held to its block; a reorg drops it, the blocks below stay; a block changing mid-read is not kept', async () => {
  let chain = { 10: 'a10', 11: 'a11', 12: 'a12' };
  let reads = 0;
  const c = createHeightCache({ hashAt: async (h) => chain[h] || null });
  const read = async (h) => { reads++; return `ids of ${chain[h]}`; };
  await c.sync(12);
  for (const h of [10, 11, 12]) assert.equal(await c.get('ids', h, read), `ids of a${h}`);
  assert.equal(reads, 3);
  await c.sync(12);
  assert.equal(await c.get('ids', 12, read), 'ids of a12');
  assert.equal(reads, 3, 'kept while the tip is the same');
  chain = { 10: 'a10', 11: 'b11', 12: 'b12' };
  await c.sync(12);
  assert.equal(await c.get('ids', 12, read), 'ids of b12');
  assert.equal(await c.get('ids', 11, read), 'ids of b11');
  assert.equal(await c.get('ids', 10, read), 'ids of a10');
  assert.equal(reads, 5, 'the common ancestor kept');
  // a reorg while a block is read: not kept
  let flip = true;
  const c2 = createHeightCache({ hashAt: async () => (flip ? 'x' : 'y') });
  await c2.get('ids', 5, async () => { flip = false; return 'old'; });
  assert.equal(c2.size(), 0);
});
