// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5530: every round names its own committee time, so a seat keeps up to 512 chain views of the same ~11,000 blocks. Each walked all of
// them and had two lists of its own. Views of the same blocks now hold the same two lists - and each is the view blocksOver reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { blocksOver, sharedBlocksOver, blocksReadOn, viewWithFreshHashes, viewLinks, blockCache, CHAINS_KEPT, CUTS_REMEMBERED } from '../src/chain-rpc.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';

const TX = [1, 0, 0, 0, 1, ...new Array(36).fill(0), 1, 0, 255, 255, 255, 255, 1, ...new Array(8).fill(0), 0, 0, 0, 0, 0];
const nameOf = (header) => Buffer.from(blockHashOf(header)).reverse().toString('hex');
/** `n` linked headers, the first `fork` of them `below`'s; `mark` makes the others another branch. */
function branch(n, mark, below = [], fork = 0) {
  const out = below.slice(0, fork);
  while (out.length < n) {
    const h = new Uint8Array(80);
    if (out.length) h.set(blockHashOf(out[out.length - 1]), 4);
    h[0] = mark; h[36] = out.length & 255; h[37] = out.length >> 8;
    out.push(h);
  }
  return out;
}
/** A bitcoind on `headers`; `follow()` moves it to another chain, `before(method, params)` runs ahead of each answer and may throw. */
function bitcoind(headers) {
  const known = new Map();
  const node = { asked: [], before: null, follow: (chain) => { node.headers = chain; for (const h of chain) known.set(nameOf(h), h); } };
  node.follow(headers);
  const answer = (method, params) => {
    node.asked.push([method, params[0]]);
    if (node.before) node.before(method, params);
    if (method === 'getbestblockhash') return nameOf(node.headers[node.headers.length - 1]);
    if (method === 'getblockhash') { if (!node.headers[params[0]]) throw new Error('bitcoind refused getblockhash: Block height out of range'); return nameOf(node.headers[params[0]]); }
    if (method === 'getblockstats') return { total_size: 81 + TX.length };
    if (method === 'getblock') return Buffer.from([...known.get(params[0]), 1, ...TX]).toString('hex');
    throw new Error(`not served: ${method}`);
  };
  node.call = async (method, params = []) => answer(method, params);
  node.call.batch = async (requests) => requests.map(([method, params = []]) => answer(method, params));
  return node;
}
const digest = (view) => {
  const h = createHash('sha256').update(JSON.stringify([view.firstHeight, view.topHash, view.hashes, Object.keys(view), Object.getOwnPropertyNames(view)]));
  for (const b of view.blocks) { h.update(b.header); for (const t of b.transactions) h.update(t); }
  return `${view.blocks.length}:${h.digest('hex')}`;
};
/** What a seat that has read nothing before reads of the same chain. */
const readAlone = async (headers, from, to) => digest(await blocksOver(bitcoind(headers).call, from, to, { cache: blockCache() }));

const A = branch(90, 1);

test('a view cut from the kept chain, or read on from it, is the view read alone', async () => {
  const node = bitcoind(A), cache = blockCache();
  for (const to of [60, 60, 59, 36, 0, 61, 89, 40, 89]) {
    const view = await sharedBlocksOver(node.call, 0, to, { cache });
    assert.equal(digest(view), await readAlone(A, 0, to), `the view up to ${to}`);
    assert.ok(Object.isFrozen(view.blocks) && Object.isFrozen(view.hashes), 'a list other views hold cannot be changed');
  }
  const [x, y] = [await sharedBlocksOver(node.call, 0, 50, { cache }), await sharedBlocksOver(node.call, 0, 50, { cache })];
  assert.ok(x !== y && x.blocks === y.blocks && x.hashes === y.hashes, 'two views of the same blocks are two views on the same lists');
  assert.deepEqual((await sharedBlocksOver(node.call, 5, 4, { cache })).blocks, [], 'a tip below the first block is a view of no blocks, as before');
});

test('300 views at 20 heights of a kept chain look no block up again, and ask bitcoind one hash a view', async () => {
  const node = bitcoind(A), cache = blockCache();
  await sharedBlocksOver(node.call, 0, 89, { cache });
  let looked = 0;
  const get = cache.get;
  cache.get = (hash) => { looked++; return get(hash); };
  node.asked.length = 0;
  const kept = [];
  for (let i = 0; i < 300; i++) kept.push(await sharedBlocksOver(node.call, 0, 89 - (i % 20), { cache }));
  assert.equal(looked, 0, 'blocks looked up again for views of a chain already kept');
  assert.equal(node.asked.length, 300);
  assert.equal(new Set(kept.map((v) => v.blocks)).size, 20, 'one list a height');
  // and a chain that grows a block at a time: the new blocks, not the whole view
  const rising = bitcoind(A), fresh = blockCache();
  await sharedBlocksOver(rising.call, 0, 69, { cache: fresh });
  const had = fresh.get;
  looked = 0;
  fresh.get = (hash) => { looked++; return had(hash); };
  for (let to = 70; to < 90; to++) await sharedBlocksOver(rising.call, 0, to, { cache: fresh });
  assert.ok(looked <= 20 * 3, `${looked} blocks looked up for 20 new ones`);
});

test('a reorganisation above, at and below the view\'s top gives the chain\'s own view', async () => {
  for (const [fork, says] of [[56, 'above'], [50, 'at'], [40, 'below'], [10, 'deep below']]) {
    const node = bitcoind(A), cache = blockCache();
    await sharedBlocksOver(node.call, 0, 89, { cache });
    const old = await sharedBlocksOver(node.call, 0, 50, { cache });
    const was = digest(old);
    const B = branch(95, 2, A, fork);
    node.follow(B);
    const read = () => sharedBlocksOver(node.call, 0, 50, { cache });
    assert.equal(digest(await viewWithFreshHashes({ read, cache })), await readAlone(B, 0, 50), `a fork ${says} the top`);
    assert.equal(digest(await viewWithFreshHashes({ read: () => sharedBlocksOver(node.call, 0, 94, { cache }), cache })), await readAlone(B, 0, 94), `read on after a fork ${says} the top`);
    assert.equal(digest(old), was, 'the view held before is untouched');
    node.follow(A);
    assert.equal(digest(await viewWithFreshHashes({ read, cache })), was, 'and back again');
  }
});

test('a reorganisation in the middle of a read: no list of two branches is kept, whichever read ends last', async () => {
  const B = branch(95, 2, A, 60);
  for (let at = 1; at <= 40; at++) {
    const node = bitcoind(A), cache = blockCache();
    let n = 0;
    node.before = () => { if (++n === at) node.follow(B); };
    const views = await Promise.all([70, 80, 89].map((to) => sharedBlocksOver(node.call, 0, to, { cache }).catch(() => null)));
    node.before = null; node.follow(B);
    for (const list of cache.chains.values()) assert.ok(viewLinks({ blocks: [...list] }), `kept after a switch at call ${at}: not one chain`);
    for (const v of views) if (v && Object.isFrozen(v.blocks)) assert.ok(viewLinks({ blocks: [...v.blocks] }), `shared after a switch at call ${at}: not one chain`);
    for (const to of [70, 89, 94]) {
      const read = () => sharedBlocksOver(node.call, 0, to, { cache });
      assert.equal(digest(await viewWithFreshHashes({ read, cache })), await readAlone(B, 0, to), `switch at call ${at}, then up to ${to}`);
    }
  }
});

test('a kept hash of a branch the chain left is never kept in a list, and is dropped by viewWithFreshHashes', async () => {
  const B = branch(90, 2, A, 20);
  const node = bitcoind(A), cache = blockCache();
  node.follow(B);
  for (let h = 20; h < 40; h++) cache.putHash(h, nameOf(A[h]));
  let reads = 0;
  const read = () => { reads++; return sharedBlocksOver(node.call, 0, 89, { cache }); };
  const broken = await read();
  assert.equal(viewLinks(broken), false, 'the stale hashes gave a view that does not link');
  assert.equal(cache.chains.size, 0, 'and it was kept');
  assert.equal(digest(await viewWithFreshHashes({ read, cache })), await readAlone(B, 0, 89));
  assert.equal(reads, 3, 'one read, then the broken one and its repair');
});

test('heights near the top known from a branch the chain left are not read on to a list of that branch', async () => {
  const node = bitcoind(A), cache = blockCache();
  const had = await sharedBlocksOver(node.call, 0, 60, { cache });
  const B = branch(90, 2, A, 40);
  node.follow(B);
  const stale = () => { cache.topBest = nameOf(B[89]); for (let h = 61; h <= 70; h++) cache.topHashes.set(h, nameOf(A[h])); };
  stale();
  assert.equal(await blocksReadOn(node.call, had, 70, { cache }), null);
  stale();
  const read = () => sharedBlocksOver(node.call, 0, 70, { cache });
  assert.equal(digest(await viewWithFreshHashes({ read, cache })), await readAlone(B, 0, 70));
});

test('a kept hash of the left branch between a kept list and the top: the blocks read on are not one chain, and none of them is kept', async () => {
  const node = bitcoind(A), cache = blockCache();
  const had = await sharedBlocksOver(node.call, 0, 30, { cache });
  const B = branch(90, 2, A, 31);
  node.follow(B);
  cache.putHash(35, nameOf(A[35]));
  assert.equal(await blocksReadOn(node.call, had, 89, { cache }), null);
  const read = () => sharedBlocksOver(node.call, 0, 89, { cache });
  await read();
  for (const list of cache.chains.values()) assert.ok(viewLinks({ blocks: [...list] }), 'a list of two branches is kept');
  assert.equal(digest(await viewWithFreshHashes({ read, cache })), await readAlone(B, 0, 89));
});

test('a read that fails, at the start or halfway, keeps nothing; the next one is whole', async () => {
  for (const failing of ['getblockhash', 'getbestblockhash', 'getblock']) for (const after of [0, 1, 30]) {
    const node = bitcoind(A), cache = blockCache();
    let n = 0;
    node.before = (method) => { if (method === failing && n++ >= after) throw new Error('the fake fails'); };
    const got = await sharedBlocksOver(node.call, 0, 80, { cache }).catch((e) => e);
    if (got instanceof Error) assert.deepEqual([cache.chains.size, cache.cuts.size], [0, 0], `${failing} failing after ${after}`);
    node.before = null;
    assert.equal(digest(await sharedBlocksOver(node.call, 0, 80, { cache })), await readAlone(A, 0, 80), `${failing} failed after ${after}, then healed`);
    // and a read on that fails leaves the kept chain as it was
    node.before = (method) => { if (method === 'getblock') throw new Error('the fake fails'); };
    await assert.rejects(sharedBlocksOver(node.call, 0, 89, { cache }), /the fake fails/);
    assert.equal(digest(await sharedBlocksOver(node.call, 0, 80, { cache })), await readAlone(A, 0, 80));
  }
});

test('a bitcoind behind the kept chain refuses the height, as before; blocks gone from the cache are still the view\'s', async () => {
  const node = bitcoind(A), cache = blockCache({ max: 10 });
  await sharedBlocksOver(node.call, 0, 89, { cache });
  assert.equal(cache.get(nameOf(A[0])), undefined, 'the first blocks are out of the cache');
  node.follow(A.slice(0, 60));
  await assert.rejects(sharedBlocksOver(node.call, 0, 70, { cache }), /Block height out of range/);
  node.asked.length = 0;
  assert.equal(digest(await sharedBlocksOver(node.call, 0, 59, { cache })), await readAlone(A, 0, 59));
  assert.deepEqual(node.asked, [['getblockhash', 59]]);
});

test('two first heights and two networks share no list; the lists kept are bounded', async () => {
  const node = bitcoind(A), other = bitcoind(branch(90, 7)), cache = blockCache(), otherCache = blockCache();
  for (const [from, to] of [[0, 80], [3, 80], [0, 70], [3, 89], [3, 70]]) {
    assert.equal(digest(await sharedBlocksOver(node.call, from, to, { cache })), await readAlone(A, from, to));
    assert.equal(digest(await sharedBlocksOver(other.call, from, to, { cache: otherCache })), await readAlone(other.headers, from, to));
  }
  for (let from = 0; from < 20; from++) await sharedBlocksOver(node.call, from, 80, { cache });
  assert.equal(cache.chains.size, CHAINS_KEPT);
  const long = branch(CUTS_REMEMBERED + 100, 3), many = blockCache(), longNode = bitcoind(long);
  for (let to = long.length - 1; to >= 0; to--) await sharedBlocksOver(longNode.call, 0, to, { cache: many });
  assert.equal(many.cuts.size, CUTS_REMEMBERED);
});

test('a held view read on is the held blocks and the new ones; a chain that left its last block is null', async () => {
  const node = bitcoind(A), cache = blockCache();
  const had = await sharedBlocksOver(node.call, 0, 60, { cache });
  assert.equal(await blocksReadOn(node.call, had, 60, { cache }), had.blocks, 'nothing to read on');
  const asBefore = async (view, to) => [...view.blocks, ...(await blocksOver(node.call, view.firstHeight + view.blocks.length, to, { cache })).blocks];
  const grown = await blocksReadOn(node.call, had, 75, { cache });
  assert.deepEqual(grown, await asBefore(had, 75));
  assert.equal(await blocksReadOn(node.call, had, 75, { cache }), grown, 'two views read on to one height hold one list');
  assert.deepEqual(await blocksReadOn(node.call, had, 70, { cache }), await asBefore(had, 70));
  // the index's partial view holds blocks of its own: read on with whole blocks, never exchanged for the whole ones below
  const partial = { firstHeight: 0, blocks: had.blocks.map((b) => ({ ...b })) };
  const partialOn = await blocksReadOn(node.call, partial, 75, { cache });
  assert.ok(partialOn.length === 76 && partial.blocks.every((b, i) => partialOn[i] === b), 'the partial view keeps its blocks');
  for (const fork of [61, 60, 40]) {
    const B = branch(95, 2, A, fork);
    node.follow(B);
    // once with nothing kept of the new branch, once with its chain kept
    for (const kept of [blockCache(), blockCache()]) {
      const on = await blocksReadOn(node.call, had, 80, { cache: kept });
      if (fork > 60) assert.equal(digest({ firstHeight: 0, blocks: on }), digest({ firstHeight: 0, blocks: (await blocksOver(node.call, 0, 80, { cache: blockCache() })).blocks }));
      else assert.equal(on, null, `a fork at ${fork}`);
      assert.equal(await blocksReadOn(node.call, partial, 80, { cache: kept }).then((b) => b && b.length), fork > 60 ? 81 : null);
    }
    const kept = blockCache();
    await sharedBlocksOver(node.call, 0, 90, { cache: kept });
    assert.equal(await blocksReadOn(node.call, had, 80, { cache: kept }).then((b) => b && b.length), fork > 60 ? 81 : null, `a fork at ${fork}, the new chain kept`);
  }
});

test('a list no view holds any more is let go', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc');
  const node = bitcoind(A), cache = blockCache();
  await sharedBlocksOver(node.call, 0, 89, { cache });
  let held = [];
  for (let to = 40; to < 60; to++) held.push(await sharedBlocksOver(node.call, 0, to, { cache }));
  const alive = () => [...cache.cuts.values()].filter((ref) => ref.deref()).length;
  await new Promise((r) => setImmediate(r)); gc();
  assert.equal(alive(), held.length + 1, 'twenty held and the longest');
  held = null;
  for (let i = 0; i < 20 && alive() > 1; i++) { await new Promise((r) => setImmediate(r)); gc(); }
  assert.equal(alive(), 1, 'the longest alone');
});
