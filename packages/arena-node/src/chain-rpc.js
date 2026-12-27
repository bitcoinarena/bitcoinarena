// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE A NODE'S OWN CHAIN VIEW COMES FROM: its bitcoind, over RPC.
//
// The committee seed is a Bitcoin block hash published after `committee_time`
// (5A.5, spec v4.6.2: the first block whose median-time-past is after it).
// `beaconFromChain` already says WHICH block that is, given headers. Until
// something reads a real chain, that rule is a function of headers somebody
// handed in - and "somebody handed in" is exactly the party the rule exists to
// keep away from the seed.
//
// THIS FILE DECIDES NOTHING. It fetches 80-byte headers and hands them to the
// rule. There is no second chooser here: no tip preference, no "close enough"
// window, no fallback to a cached answer. If bitcoind cannot be reached, this
// throws and the caller has no beacon - which is the honest state, and which
// 27 already turns into a refusal rather than an invented world.
//
// COOKIE AUTH, because that is what a local bitcoind writes and what a node
// operator does not have to configure. The cookie is read on every call rather
// than cached: bitcoind rewrites it on restart, and a client holding the old
// one would report "unauthorised" for a node that is perfectly healthy.
import { readFileSync } from 'node:fs';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { HEADER_BYTES, blockHashOf, follows } from '../../arena-protocol/src/chain.js';
import { splitBlock } from '../../arena-protocol/src/block.js';
import { timed } from './slow.js';

/** The most headers one call will ask for. A view is a window, not the chain. */
export const MAX_HEADERS = 2016;

/**
 * THE CHAIN IS A LIST (kanban #3971, #3924 step 6, spec §25A.1 (3), §25A.6): `bitcoind_url` may name several sources, comma-separated -
 * the operator's own Bitcoin Core first (always a valid source), then e.g. a chain bridge (arena-installer chain-bridge.js, which answers
 * the same RPC from Electrum and Esplora and checks every byte against the headers). `bitcoind_cookie` names one cookie per source in the
 * same order, or one for all. Answers [{ url, cookiePath }].
 */
export function chainSources(url, cookiePath) {
  const urls = String(url || '').split(',').map((x) => x.trim()).filter(Boolean);
  const cookies = String(cookiePath || '').split(',').map((x) => x.trim()).filter(Boolean);
  return urls.map((u, i) => ({ url: u, cookiePath: cookies[i] ?? cookies[cookies.length - 1] ?? '' }));
}
/** A source that failed is passed over for this long; the first source (the operator's own Core) is asked first again after it. */
export const SOURCE_BENCH_MS = 30_000;
// bitcoind's "still starting" (RPC_IN_WARMUP): an answer of a source that cannot answer yet, not of the chain
const RPC_IN_WARMUP = -28;
// an error that is the source's (it did not answer, refused this node, is still starting), so a list asks the next source
const sourceFault = (e) => Object.assign(e, { sourceFault: true });
const CONNECT_LATE = new Set(['EARENA_CONNECT_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT']);

export function bitcoindRpc({ url, cookiePath, fetcher = fetch, readCookie, now = Date.now } = {}) {
  if (!url) throw new Error('a bitcoind rpc needs a url');
  const sources = chainSources(url, cookiePath);
  if (sources.length > 1) return chainList(sources, { fetcher, readCookie, now });
  // THE REFUSALS SAY WHAT HAPPENED, and this is why they are wrapped. Measured
  // against a real daemon: stopping bitcoind makes it delete its cookie, so an
  // unwrapped read failed with `ENOENT: no such file or directory` and a path -
  // true, useless, and indistinguishable from a typo in a config. A node with
  // no chain must say it has no chain.
  const cookie = readCookie || (() => {
    try { return readFileSync(cookiePath, 'utf8').trim(); }
    catch (e) {
      throw new Error(`no bitcoind cookie at ${cookiePath}: there is nothing to read a `
        + `chain from, and a beacon is not invented when one is missing (${e.code || e.message})`);
    }
  });

  // THE COOKIE KEPT, AND READ AGAIN WHEN BITCOIND REFUSES IT (measured on seat 3's start 2026-10-18: reading
  // the file on every call was 2.7 % of the main thread's first minute). bitcoind writes a new cookie at its restart, so a 401 -
  // or no cookie kept yet - reads the file again and asks once more; a cookie that is gone is said as before.
  let kept = null;
  const post = async (payload, what) => {
    const ask = async () => {
      if (kept === null) kept = cookie();
      const send = () => fetcher(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(kept).toString('base64')}` },
        body: JSON.stringify(payload),
      });
      try {
        try { return await send(); }
        catch (e) {
          // kanban #7586: a connect that ran out of time sent nothing - one more before it rests the source and every block reader
          if (!CONNECT_LATE.has(e.cause?.code)) throw e;
          console.warn(`[chain] bitcoind at ${url}: no connection in time for ${what}, trying once more`);
          return await send();
        }
      } catch (e) {
        throw sourceFault(new Error(`bitcoind at ${url} did not answer ${what}: ${e.message}`));
      }
    };
    let r;
    try { r = await ask(); if (r.status === 401) { kept = null; r = await ask(); } }
    catch (e) { throw e.sourceFault ? e : sourceFault(e); }   // a cookie that is gone is this source's fault too (kanban #3971)
    const text = await r.text();
    if (!r.ok) {
      // bitcoind answers a refused call with 500 and the refusal as JSON: that is the chain's answer, not the source's fault (kanban #3971) -
      // unless it is still warming up
      let j = null; try { j = JSON.parse(text); } catch { j = null; }
      const chains = j && j.error && typeof j.error === 'object' && j.error.code !== RPC_IN_WARMUP && r.status < 502;
      const e = new Error(`bitcoind answered ${r.status}: ${text.slice(0, 200)}`);
      throw chains ? e : sourceFault(e);
    }
    try { return JSON.parse(text); }
    catch { throw sourceFault(new Error(`bitcoind answered something that is not json: ${text.slice(0, 200)}`)); }
  };
  // `label` names the reader in the request's id (kanban #3541: a test's bitcoind tells the departure scan's reads from the chain view's);
  // bitcoind echoes the id and reads nothing else of it
  const call = async function call(method, params = [], { label = 'arena' } = {}) {
    const body = await post({ jsonrpc: '1.0', id: label, method, params }, method);
    if (body.error) { const e = new Error(`bitcoind refused ${method}: ${body.error.message || body.error}`); throw body.error.code === RPC_IN_WARMUP ? sourceFault(e) : e; }
    return body.result;
  };
  // MANY CALLS IN ONE REQUEST (kanban #1968, measured 2026-11-12 on the testnet4 seats: a restarted seat named no committee for
  // 30-45 min. Its views of 105 view keys - census windows from 153,616 to the tip, ~7,100 blocks - and their beacons' header reads were
  // ~35,500 calls, each its own HTTP request through the seat's two bitcoind lanes (ARENA_FETCH_MAX_PER_ORIGIN=2), and on a busy seat a
  // request held its lane ~100 ms: ~20 calls a second, while bitcoind itself sat idle - 0.09 commands active on average). JSON-RPC's
  // batch: `requests` [[method, params], ...] in one request, the results in the same order; any refused call refuses the whole batch,
  // as the first refused call of a walk did.
  call.batch = async (requests) => {
    if (!requests.length) return [];
    const what = `${requests.length} calls (${requests[0][0]}...)`;
    const body = await post(requests.map(([method, params = []], id) => ({ jsonrpc: '1.0', id, method, params })), what);
    if (!Array.isArray(body)) throw new Error(`bitcoind answered ${what} with no batch: ${JSON.stringify(body).slice(0, 200)}`);
    const out = new Array(requests.length);
    const seen = new Set();
    for (const one of body) {
      const i = one && Number.isInteger(one.id) ? one.id : -1;
      if (i < 0 || i >= requests.length) throw new Error(`bitcoind answered a batch with an id it was not asked: ${JSON.stringify(one && one.id)}`);
      if (one.error) { const e = new Error(`bitcoind refused ${requests[i][0]}: ${one.error.message || one.error}`); throw one.error.code === RPC_IN_WARMUP ? sourceFault(e) : e; }
      out[i] = one.result; seen.add(i);
    }
    if (seen.size !== requests.length) throw new Error(`bitcoind answered ${seen.size} of the ${requests.length} calls of a batch`);
    return out;
  };
  return call;
}

// THE SOURCES IN ORDER, FALLING THROUGH (kanban #3971): each call goes to the first source not passed over; one that does not answer, answers
// 5xx / 401 / 403 or is still warming up is passed over for SOURCE_BENCH_MS and the call goes to the next one. An answer of the chain (a
// refused method, a block not found) is the chain's and is not asked again elsewhere. With every source down the last refusal is thrown.
function chainList(sources, { fetcher, readCookie, now }) {
  const one = sources.map((s) => ({ ...s, call: bitcoindRpc({ url: s.url, cookiePath: s.cookiePath, fetcher, readCookie }), benchedUntil: 0 }));
  const run = async (fn) => {
    const t = now();
    const order = [...one.filter((s) => s.benchedUntil <= t), ...one.filter((s) => s.benchedUntil > t)];
    let last = null;
    for (const s of order) {
      try { return await fn(s.call); } catch (e) {
        if (!(e && e.sourceFault)) throw e;
        s.benchedUntil = now() + SOURCE_BENCH_MS; last = e;
      }
    }
    throw new Error(`no chain source answered (${one.length}: ${one.map((s) => s.url).join(', ')}): ${last && last.message}`);
  };
  const call = (method, params = [], opts = {}) => run((c) => c(method, params, opts));
  call.batch = (requests) => run((c) => c.batch(requests));
  call.sources = one.map((s) => s.url);
  return call;
}

/**
 * BLOCKS `from`..`to` AS THE CENSUS READS THEM: header plus transactions.
 *
 * The same shape `regtest-bond.mjs` hands a tool, asked of a node over RPC, so
 * a daemon started with nothing but the chain can derive a round's census -
 * and read each signer node's address out of the advertisement in its bond - the way
 * a first assignment does. The census checks the header links and merkle roots
 * itself; this only divides the bytes.
 */
// A HEIGHT'S HASH IS ASKED ONLY NEAR THE TOP OF A VIEW (measured on seat 3's start 2026-10-18: every census view
// asked bitcoind for all ~2,016 of its heights again, cached blocks or not - the chain RPC was 9 % of the main thread's first
// minute). Below DEEP_BLOCKS under the view's top the hash read once is kept (cache.hashAt); a reorganisation that deep is not
// followed by a kept hash - and the census checks the header links of every view itself, so a stale one is refused, not believed.
export const DEEP_BLOCKS = 24;
// AND THE TOP OF A VIEW IS KEPT WHILE THE CHAIN IS THE SAME CHAIN (kanban #587, measured 2026-10-23 on seat 7 three minutes after a
// restart: 931 getblockhash a second - the top 24 heights of every view asked again, views built for thousands of rounds - a third of
// the seat's start-up CPU and a core of bitcoind's): while bitcoind's best block hash is the one they were read under, every height's
// hash is unchanged, so they are kept under it and dropped when it moves. Each view asks the best hash once, at its start - views
// asking at the same moment share the one ask - so a view is exactly as current as its own per-height reads were; no answer is
// kept by time (a census is stored for days under its block hash, and must never be one of a branch the chain has left).
function bestOf(call, cache) {
  if (!cache.bestInFlight) {
    cache.bestInFlight = Promise.resolve(call('getbestblockhash', [])).finally(() => { cache.bestInFlight = null; });
  }
  return cache.bestInFlight;
}

// THE DEEP PART OF A VIEW, READ IN BATCHES BEFORE IT IS WALKED (kanban #1968): its heights' hashes HASH_BATCH to a request, then the
// blocks the cache does not hold, BLOCK_BATCH to a request (fewer once the blocks run large: about BLOCK_BATCH_BYTES of hex a request).
// A chunk of HASH_BATCH heights at a time, and a chunk another view is already reading is waited for, not asked again - views read at
// once walk the window together, one batch out at a time, as they shared one call per height before. The walk below then finds every
// deep height and block kept and asks bitcoind only for the top DEEP_BLOCKS heights, as before; the blocks and hashes are the same ones.
export const HASH_BATCH = 500;
export const BLOCK_BATCH = 32;
export const BLOCK_BATCH_BYTES = 16 * 1024 * 1024;
// HOW MANY BLOCKS GO IN ONE REQUEST IS SET BY THE SIZES OF THE BLOCKS IN IT, READ FIRST (kanban #2441, #2492, #1489 a44 refute of
// #1968 after #2217). #2217 learned a count from the largest block of the last answer: a run of tiny blocks - which anyone who mines
// testnet4 at minimum difficulty can put in front of large ones - taught it 32, and the next request was 32 large blocks in one answer
// (64 MB of hex at 1 MB blocks, ~256 MB at 4 MB). Now each part's blocks are sized before they are asked: one getblockstats
// [hash, ['total_size']] batch for the blocks a chunk wants (a few dozen bytes an answer; bitcoind reads its own disk, nothing crosses a
// lane), and they are packed in order up to BLOCK_BATCH_BYTES of hex, at most BLOCK_BATCH blocks, never fewer than one. A block whose
// size bitcoind did not say counts as the largest a block can be (MAX_BLOCK_BYTES raw: two to a request).
// AND A REQUEST THAT FAILED IS NEVER ASKED AGAIN AT ITS SIZE (kanban #2492): a getblock batch that is refused or times out (the 30 s
// fetch timeout counts the queue behind the other lane) halves cache.blockBatchPer, the most blocks one request may hold, before the
// error goes up - so every retry asks at most half of what failed, down to one block a request (the walk before #1968). The halved
// count holds for BLOCK_BATCH_HOLD_MS (cache.blockBatchHeldUntil): doubling it again on the next answer would ask the size that just
// failed (a 30 s timeout every other request); after that, each answer read whole raises it again, at most twofold.
export const BLOCK_BATCH_HOLD_MS = 10 * 60 * 1000;
export const MAX_BLOCK_BYTES = 4_000_000;
/** Pack `hashes` (in order) into requests: each one's hex at most BLOCK_BATCH_BYTES, at most `per` blocks, never empty. */
export function packBlockBatches(hashes, sizeOf, per = BLOCK_BATCH) {
  const most = Math.max(1, Math.min(BLOCK_BATCH, Number.isInteger(per) ? per : BLOCK_BATCH));
  const parts = [];
  let part = [], bytes = 0;
  for (const x of hashes) {
    const s = sizeOf(x);
    const hex = 2 * (Number.isSafeInteger(s) && s > 0 && s <= MAX_BLOCK_BYTES ? s : MAX_BLOCK_BYTES);
    if (part.length && (part.length >= most || bytes + hex > BLOCK_BATCH_BYTES)) { parts.push(part); part = []; bytes = 0; }
    part.push(x); bytes += hex;
  }
  if (part.length) parts.push(part);
  return parts;
}
// the raw sizes of `hashes` as bitcoind says them; a bitcoind that does not answer getblockstats leaves them unknown (the largest)
async function blockSizes(call, hashes) {
  const sizes = new Map();
  if (!hashes.length) return sizes;
  try {
    const r = await call.batch(hashes.map((x) => ['getblockstats', [x, ['total_size']]]));
    hashes.forEach((x, i) => { const s = r[i] && r[i].total_size; if (Number.isSafeInteger(s) && s > 0) sizes.set(x, s); });
  } catch { /* unknown: each counts as MAX_BLOCK_BYTES */ }
  return sizes;
}
async function readDeepInBatches(call, from, to, cache) {
  const deepTo = to - DEEP_BLOCKS;
  const perNow = () => (Number.isInteger(cache.blockBatchPer) && cache.blockBatchPer >= 1 ? Math.min(BLOCK_BATCH, cache.blockBatchPer) : BLOCK_BATCH);
  for (let lo = from; lo <= deepTo; lo += HASH_BATCH) {
    const hi = Math.min(deepTo, lo + HASH_BATCH - 1);
    const need = [], waits = [];
    for (let h = lo; h <= hi; h++) {
      if (cache.hashes.get(h) !== undefined) continue;
      const fly = cache.hashInFlight.get(`d${h}`);
      if (fly) waits.push(fly); else need.push(h);
    }
    if (need.length) {
      const ask = Promise.resolve(call.batch(need.map((h) => ['getblockhash', [h]])));
      need.forEach((h, i) => {
        const p = ask.then((r) => { cache.putHash(h, r[i]); return r[i]; });
        cache.hashInFlight.set(`d${h}`, p);
        p.then(() => cache.hashInFlight.delete(`d${h}`), () => cache.hashInFlight.delete(`d${h}`));
        waits.push(p);
      });
    }
    await Promise.all(waits);
    const want = [], held = [];
    for (let h = lo; h <= hi; h++) {
      const hash = cache.hashes.get(h);
      if (hash === undefined || cache.get(hash)) continue;
      const fly = cache.inFlight.get(hash);
      if (fly) held.push(fly); else if (!want.includes(hash)) want.push(hash);
    }
    const sizes = await blockSizes(call, want);
    for (let i = 0; i < want.length;) {
      // another view may have taken some of these meanwhile: those are waited for, not read again
      const left = [];
      for (; i < want.length; i++) {
        const x = want[i];
        if (cache.get(x)) continue;
        const fly = cache.inFlight.get(x);
        if (fly) held.push(fly); else left.push(x);
        if (left.length >= BLOCK_BATCH) { i++; break; }
      }
      if (!left.length) continue;
      const per = perNow();
      const part = packBlockBatches(left, (x) => sizes.get(x), per)[0];
      // the blocks of `left` not in this part are looked at again for the next request
      i = want.indexOf(part[part.length - 1]) + 1;
      const ask = Promise.resolve(call.batch(part.map((x) => ['getblock', [x, 0]])));
      const each = part.map((x, k) => {
        const p = ask.then((r) => {
          const block = timed('chain block read', () => splitBlock(fromHex(r[k])), { over: 20 });
          cache.put(x, block);
          return block;
        });
        cache.inFlight.set(x, p);
        p.then(() => cache.inFlight.delete(x), () => cache.inFlight.delete(x));
        return p;
      });
      try {
        await ask;
      } catch (e) {
        // the next request - this view's retry or any other view's - holds at most half of the one that failed
        cache.blockBatchPer = Math.max(1, Math.min(perNow(), Math.floor(part.length / 2)));
        cache.blockBatchHeldUntil = Date.now() + BLOCK_BATCH_HOLD_MS;
        throw e;
      }
      await Promise.all(each);
      if (!(cache.blockBatchHeldUntil > Date.now())) cache.blockBatchPer = Math.min(BLOCK_BATCH, perNow() * 2);
    }
    await Promise.all(held);
  }
}

export async function blocksOver(call, from, to, { cache = null } = {}) {
  const blocks = [];
  // THE HASH EACH BLOCK WAS READ UNDER, height by height (kanban #2191, #1841): a caller that keys what it derives by a block's hash
  // checks the view's own block at that height came under that hash - not whether its cache happens to hold that block
  const hashes = [];
  let best = null;
  if (cache && cache.hashes && cache.hashInFlight && cache.inFlight && call && typeof call.batch === 'function') await readDeepInBatches(call, from, to, cache);
  for (let h = from; h <= to; h++) {
    const deep = cache && cache.hashes && h <= to - DEEP_BLOCKS;
    let top = !deep && cache && cache.topHashes;
    let hash = deep ? cache.hashes.get(h) : undefined;
    // a bitcoind that does not answer the best hash: this view asks its top heights as before
    if (top && best === null) { try { best = await bestOf(call, cache); } catch { best = false; } }
    if (best === false) top = false;
    if (top) {
      if (cache.topBest !== best) { cache.topHashes.clear(); cache.topBest = best; }
      hash = cache.topHashes.get(h);
    }
    if (hash === undefined) {
      // ONE ASK OF A HEIGHT IN FLIGHT, HOWEVER MANY VIEWS WALK IT AT ONCE (kanban #587, measured 2026-10-23 on seats 1, 5 and 7 after
      // a restart: 700-1,300 getblockhash a second for ~5 min, ~550 heights each asked ~119 times in 8 s - a starting seat reads
      // hundreds of views together, each walked the same heights, and each missed the empty cache on its own). As for blocks
      // (inFlight below): the second asker waits for the first. A height near a view's top is shared under the best hash it was
      // read for, so it stays exactly as current as its own ask.
      const fly = cache && cache.hashInFlight && (deep || top) ? (deep ? `d${h}` : `t${best}:${h}`) : null;
      let ask = fly ? cache.hashInFlight.get(fly) : undefined;
      if (!ask) {
        ask = Promise.resolve(call('getblockhash', [h]));
        if (fly) { cache.hashInFlight.set(fly, ask); ask.then(() => cache.hashInFlight.delete(fly), () => cache.hashInFlight.delete(fly)); }
      }
      hash = await ask;
      if (deep) cache.putHash(h, hash);
      else if (top && cache.topBest === best) cache.topHashes.set(h, hash);
    }
    hashes.push(String(hash));
    const had = cache ? cache.get(hash) : undefined;
    if (had) { blocks.push(had); continue; }
    // THE BLOCK, TURNED FROM HEX INTO BYTES, IS THIS THREAD'S WORK (2026-09-18 02:40: name the leftover). The
    // read itself waits on bitcoind; what runs here is the answer's continuation - a megabyte of hex parsed and split -
    // and it lands on the thread that draws the other players' trucks.
    // ONE READ OF A BLOCK IN FLIGHT, HOWEVER MANY VIEWS ASK FOR IT AT ONCE (2026-10-15: "Do everything you can to
    // lower the load"; measured on a testnet4 seat's heap: 96,494 parsed blocks, 1,004,407 transactions, 940 MB, for views
    // that span about 2,600 distinct blocks). The 8 s grids make a view per round, and their views are read together: every
    // one of them missed the cache for the same block while the first read was still out, parsed its own copy and kept it -
    // tens of copies of each block. A read in flight is now shared: the second asker waits for the first and holds its object.
    const read = () => call('getblock', [hash, 0]).then((answer) => {
      const block = timed('chain block read', () => splitBlock(fromHex(answer)), { over: 20 });
      if (cache) cache.put(hash, block);
      return block;
    });
    let block;
    if (cache && cache.inFlight) {
      let p = cache.inFlight.get(hash);
      if (!p) { p = read(); cache.inFlight.set(hash, p); p.then(() => cache.inFlight.delete(hash), () => cache.inFlight.delete(hash)); }
      block = await p;
    } else block = await read();
    blocks.push(block);
  }
  const view = { blocks, firstHeight: from };
  Object.defineProperty(view, 'hashes', { value: hashes, enumerable: false });
  return view;
}

/** The most chains, one per first height, whose longest list a block cache keeps, and the most shorter lists it remembers (sharedBlocksOver). */
export const CHAINS_KEPT = 4;
export const CUTS_REMEMBERED = 1024;
// a frozen list of blocks checked to be one chain -> the hash of each: what lets two views hold the same list
const HASHES_OF_CHAIN = new WeakMap();
const CHECKED_AT_ONCE = 1000;
const hashNameOf = (block) => Buffer.from(blockHashOf(block.header)).reverse().toString('hex');

/** Is every block the one its hash names, on the block before it? Only such a list is shared. Checked in parts, the loop given back between them. */
async function oneChain(blocks, hashes) {
  for (let i = 0; i < blocks.length; i++) {
    if (i % CHECKED_AT_ONCE === 0) await new Promise((r) => setImmediate(r));
    if (hashNameOf(blocks[i]) !== hashes[i] || (i > 0 && !follows(blocks[i - 1].header, blocks[i].header))) return false;
  }
  return true;
}
const firstOf = (list, n) => [...list].slice(0, n);   // a frozen list's own slice is ~20 times slower than a plain one's
function shareChain(cache, from, blocks, hashes) {
  HASHES_OF_CHAIN.set(Object.freeze(blocks), Object.freeze(hashes));
  const key = `${from}:${hashes[hashes.length - 1]}`;
  cache.cuts.delete(key);
  cache.cuts.set(key, new WeakRef(blocks));
  if (cache.cuts.size > CUTS_REMEMBERED) cache.cuts.delete(cache.cuts.keys().next().value);
  return blocks;
}
// the shared list from `from` that ends at the block named `top` at height `to`: one a view still holds, or cut from the longest
function sharedChainTo(cache, from, to, top) {
  const n = to - from + 1;
  const cut = cache.cuts.get(`${from}:${top}`)?.deref();
  if (cut && cut.length === n) return cut;
  const longest = cache.chains.get(from);
  const hashes = longest && HASHES_OF_CHAIN.get(longest);
  return hashes && hashes[n - 1] === top ? shareChain(cache, from, firstOf(longest, n), firstOf(hashes, n)) : null;
}
// keeps a chain just read as the longest from its first height; another view may have kept the same one while this was read
function keepChain(cache, from, blocks, hashes) {
  const held = sharedChainTo(cache, from, from + blocks.length - 1, hashes[hashes.length - 1]);
  if (held) return held;
  const chain = shareChain(cache, from, blocks.slice(), hashes.slice());
  cache.chains.delete(from);
  cache.chains.set(from, chain);
  if (cache.chains.size > CHAINS_KEPT) cache.chains.delete(cache.chains.keys().next().value);
  return chain;
}
// a shared list read on up to the block named `top` at `to`, or null when the blocks after it are not on it. `top` is compared, not only the
// links: blocksOver may know the heights near a top from before a reorganisation, and those link to a list of that same branch
async function readChainOn(call, chain, from, to, top, cache) {
  const more = await blocksOver(call, from + chain.length, to, { cache });
  if (more.hashes[more.hashes.length - 1] !== top || !(await oneChain(more.blocks, more.hashes)) || !follows(chain[chain.length - 1].header, more.blocks[0].header)) return null;
  return keepChain(cache, from, [...chain, ...more.blocks], [...HASHES_OF_CHAIN.get(chain), ...more.hashes]);
}

/**
 * THE VIEW blocksOver READS, ITS LISTS SHARED WITH EVERY OTHER VIEW OF THE SAME BLOCKS (kanban #5530): each round names its own committee
 * time, so a seat keeps up to 512 views (views-kept.js) of the same ~11,000 blocks, and each had two lists of its own. A block's hash fixes
 * every block below it: bitcoind is asked for the hash at `to`, and where a kept chain has that block there, the view is that chain up to it.
 * Otherwise the blocks are read, and kept only when they are one chain. Nothing waits between a look at the kept chains and the use of it
 * (the check does, on lists no other view has yet), and a kept chain is right in itself, whichever read finished last.
 */
export async function sharedBlocksOver(call, from, to, { cache }) {
  if (to < from) return blocksOver(call, from, to, { cache });
  const top = String(await call('getblockhash', [to]));
  let blocks = sharedChainTo(cache, from, to, top);
  const longest = cache.chains.get(from);
  if (!blocks && longest && longest.length <= to - from) blocks = await readChainOn(call, longest, from, to, top, cache);
  if (!blocks) {
    const read = await blocksOver(call, from, to, { cache });
    if (!(await oneChain(read.blocks, read.hashes))) return read;
    blocks = keepChain(cache, from, read.blocks, read.hashes);
  }
  const view = { blocks, firstHeight: from };
  Object.defineProperty(view, 'hashes', { value: HASHES_OF_CHAIN.get(blocks), enumerable: false });
  return view;
}

/** The blocks of a held view read on up to `to`, shared as above; null when the chain has left the view's last block. */
export async function blocksReadOn(call, view, to, { cache }) {
  const { blocks, firstHeight } = view;
  const next = firstHeight + blocks.length;
  if (to < next) return blocks;
  const hashes = HASHES_OF_CHAIN.get(blocks);
  if (hashes) {
    const top = String(await call('getblockhash', [to]));
    const held = sharedChainTo(cache, firstHeight, to, top);
    if (held) return HASHES_OF_CHAIN.get(held)[blocks.length - 1] === hashes[blocks.length - 1] ? held : null;
    return readChainOn(call, blocks, firstHeight, to, top, cache);
  }
  // the index's partial view (arena-index.js), or one that is not one chain: its own list, as it was read
  const more = await blocksOver(call, next, to, { cache });
  return follows(blocks[blocks.length - 1].header, more.blocks[0].header) ? [...blocks, ...more.blocks] : null;
}

/**
 * ONE BLOCK BY ITS HASH, THROUGH THE SAME CACHE AND THE SAME READ IN FLIGHT AS blocksOver (kanban #925 part 2): a reader that walks the
 * chain by hash - the census-key scan (census-key-chain.js) - takes the views' copy of a block, and a block it reads first is the views'
 * copy after it. Before this it read every block again from bitcoind beside the views' reads (main-process.test.js (a), (c), (d)).
 */
export async function blockOfHash(call, hash, { cache = null } = {}) {
  const had = cache ? cache.get(hash) : undefined;
  if (had) return had;
  const read = () => call('getblock', [hash, 0]).then((answer) => {
    const block = timed('chain block read', () => splitBlock(fromHex(answer)), { over: 20 });
    if (cache) cache.put(hash, block);
    return block;
  });
  if (!cache || !cache.inFlight) return read();
  let p = cache.inFlight.get(hash);
  if (!p) { p = read(); cache.inFlight.set(hash, p); p.then(() => cache.inFlight.delete(hash), () => cache.inFlight.delete(hash)); }
  return p;
}

/** A split block's bytes as bitcoind serves them: the header, the transaction count, the transactions back to back. */
export function blockBytesOf(block) {
  const n = block.transactions.length;
  const count = n < 0xfd ? [n] : n <= 0xffff ? [0xfd, n & 255, n >> 8] : [0xfe, n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  const size = 80 + count.length + block.transactions.reduce((t, x) => t + x.length, 0);
  const out = new Uint8Array(size);
  out.set(block.header, 0); out.set(count, 80);
  let at = 80 + count.length;
  for (const t of block.transactions) { out.set(t, at); at += t.length; }
  return out;
}

/**
 * ONE COPY OF A BLOCK, HOWEVER MANY VIEWS HOLD IT (2026-10-02: "Continue with 1" - the free pair's two nodes held
 * 3.8 GB each). Every free round names its own committee_time, so every round got its own ~2,000-block view, read from
 * bitcoind and kept: 2,511 rounds, 2,511 view keys over 19 census heights - the same blocks, parsed again, once per round,
 * and never let go. Keyed by the block's hash, so a reorganised chain is new blocks, never a stale answer; the oldest
 * kept are dropped past `max`. A view still holds the blocks it read - this only stops two views holding two copies.
 */
export function blockCache({ max = 50000 } = {}) {
  const kept = new Map();
  const hashes = new Map();                  // height -> hash, for heights deep under the views that read them (blocksOver)
  return {
    inFlight: new Map(),                     // block hash -> the read of it still out (blocksOver)
    get: (hash) => kept.get(hash),
    put: (hash, block) => {
      kept.set(hash, block);
      if (kept.size > max) kept.delete(kept.keys().next().value);
    },
    hashes,
    chains: new Map(),                       // first height -> the longest list of blocks read from it (sharedBlocksOver)
    cuts: new Map(),                         // `<first height>:<top hash>` -> a WeakRef of the list views share (sharedBlocksOver)
    topHashes: new Map(),                    // height -> hash near the views' tops, valid while topBest is bitcoind's best (blocksOver)
    topBest: null, bestInFlight: null,
    hashInFlight: new Map(),                 // `d<height>` / `t<best>:<height>` -> the getblockhash still out (blocksOver)
    blockBatchPer: BLOCK_BATCH,              // the most blocks one getblock request may hold, halved by a request that failed (kanban #2492)
    blockBatchHeldUntil: 0,                  // until then it is not raised again (kanban #2492)
    putHash: (height, hash) => {
      hashes.set(height, hash);
      if (hashes.size > max) hashes.delete(hashes.keys().next().value);
    },
    get size() { return kept.size; },
  };
}

/**
 * `count` headers ending at the tip, in height order, as Bitcoin's own bytes.
 *
 * The window is the caller's and the answer is the chain's: this reads the
 * height once and then walks it, so a chain that grows during the read cannot
 * hand back a list with a hole in it - the heights are consecutive by
 * construction and `chainWork` checks they link.
 */
/**
 * HEADERS FORWARD FROM A HEIGHT: `count` headers from `from`, or up to the tip if that is nearer. The
 * beacon of a round whose committee_time lies further back than a tip window reaches is read from the round's own
 * census height on, which comes before it (§5A.5: census cut = start - 36 h, committee_time = start - 24 h).
 */
export async function headersFrom(call, { from, count } = {}) {
  if (!Number.isInteger(from) || from < 0) return Promise.reject(new Error('a header range starts at a height'));
  if (!Number.isInteger(count) || count < 1) return Promise.reject(new Error('a header range is at least one block'));
  if (count > MAX_HEADERS)
    return Promise.reject(new Error(`a range of ${count} is more than the ${MAX_HEADERS} this asks for at once`));
  const tip = Number(await call('getblockcount'));
  if (!Number.isInteger(tip) || tip < 0) throw new Error('bitcoind gave no block count');
  if (from > tip) throw new Error(`a range from ${from} starts past the tip ${tip}`);
  const to = Math.min(tip, from + count - 1);
  return { headers: await headersOver(call, from, to), firstHeight: from, tipHeight: to };
}

// THE HEADERS OF HEIGHTS from..to: height by height, or HASH_BATCH heights to a request where the call batches (kanban #1968: a beacon
// behind the tip window read its 2,016 headers as 4,032 calls, once per committee_time - 59 % of a restarted seat's calls)
async function headersOver(call, from, to) {
  const headers = [];
  const take = (h, hex) => {
    const bytes = fromHex(hex);
    if (bytes.length !== HEADER_BYTES) throw new Error(`block ${h} came back as ${bytes.length} bytes, not a header`);
    headers.push(bytes);
  };
  if (call && typeof call.batch === 'function') {
    for (let lo = from; lo <= to; lo += HASH_BATCH) {
      const hi = Math.min(to, lo + HASH_BATCH - 1);
      const heights = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
      const hashes = await call.batch(heights.map((h) => ['getblockhash', [h]]));
      const hexes = await call.batch(hashes.map((x) => ['getblockheader', [x, false]]));
      heights.forEach((h, i) => take(h, hexes[i]));
    }
    return headers;
  }
  for (let h = from; h <= to; h++) take(h, await call('getblockheader', [await call('getblockhash', [h]), false]));
  return headers;
}

export async function headersToTip(call, { count } = {}) {
  if (!Number.isInteger(count) || count < 1)
    return Promise.reject(new Error('a header window is at least one block'));
  if (count > MAX_HEADERS)
    return Promise.reject(new Error(`a window of ${count} is more than the ${MAX_HEADERS} this asks for at once`));

  const tip = Number(await call('getblockcount'));
  if (!Number.isInteger(tip) || tip < 0) throw new Error('bitcoind gave no block count');
  const firstHeight = Math.max(0, tip - count + 1);
  return { headers: await headersOver(call, firstHeight, tip), firstHeight, tipHeight: tip };
}

/**
 * A CENSUS FROM A VIEW, READ ONCE MORE WITH FRESH HASHES WHEN IT IS NOT A CHAIN (kanban #495, measured 2026-10-21 on the three installer
 * nodes: every founding census since 157,115 failed "that is not a chain: this header does not follow the one before it" - blocksOver keeps
 * a height's hash once it is DEEP_BLOCKS under a read's top, and one kept while the node followed another branch was never read again).
 * `read()` the view (blocksOver with `cache`), `derive(view)` the census of it. Answers the census; on "not a chain" the cache's kept
 * hashes are dropped and the view is read and derived once more.
 */
export async function censusWithFreshHashes({ read, derive, cache }) {
  let census = derive(await read());
  if (!census.ok && /not a chain/.test(String(census.why)) && cache && cache.hashes && cache.hashes.size) {
    cache.hashes.clear(); if (cache.topHashes) cache.topHashes.clear();
    census = derive(await read());
  }
  return census;
}


/** Does every block of a view (blocksOver's answer) name the block before it? The link check alone - no work, no merkle roots. */
export function viewLinks(view) {
  const blocks = (view && view.blocks) || [];
  if (HASHES_OF_CHAIN.has(blocks)) return true;   // checked when it was first shared, and frozen since
  // kanban #5527: compared in place (chain.js follows), no hash copy or subarray per block per read
  for (let i = 1; i < blocks.length; i++) if (!follows(blocks[i - 1].header, blocks[i].header)) return false;
  return true;
}

/**
 * A ROUND'S VIEW, READ ONCE MORE WITH FRESH HASHES WHEN IT DOES NOT LINK (kanban #576, measured 2026-10-21 ~22:00Z on node-15: its
 * rounds' views all failed "that is not a chain: this header does not follow the one before it" - a height's hash kept while the node
 * followed another branch, as censusWithFreshHashes found for the founding census - so no round was ever assigned, and the series
 * writer asked again on every turn of the loop: 100 % of a core, its loop held ~155 ms thousands of times). The views of rounds were
 * read without that repair. `read()` the view (blocksOver with `cache`); a view that does not link drops the cache's kept hashes and
 * is read once more.
 */
export async function viewWithFreshHashes({ read, cache }) {
  let view = await read();
  if (cache && cache.hashes && cache.hashes.size && !viewLinks(view)) {
    cache.hashes.clear(); if (cache.topHashes) cache.topHashes.clear();
    view = await read();
  }
  return view;
}
