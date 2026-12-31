// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5985 (the owner 2026-12-20: opening a game takes forever): every page load read the whole chain again - 1.03 MB of /headers per
// seat, on the login page and again on the node's /site/. The chain this client agreed is now kept in the origin's storage, and the next
// page load asks the seats only for what is new. A stored chain is never trusted more than a fresh read: one that does not stand on its
// own (tampered, too old) is not used, and one that does not link onto the seats' new headers (another chain, a deeper reorganisation)
// leaves them read whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import * as H from '../src/headers.js';

const { agreedChain, httpProvider, forgetAgreedChains } = H;

function run(n, { previous = new Uint8Array(32), seed = 1 } = {}) {
  const out = [];
  let prev = previous;
  for (let i = 0; i < n; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 0xff)], { previous: prev });
    out.push(header);
    prev = blockHashOf(header);
  }
  return out;
}
async function seat(chain) {
  const body = Buffer.concat(chain.map((h) => Buffer.from(h)));
  const seen = { bytes: 0, asks: [] };
  const s = createServer((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    seen.asks.push(from);
    if (from !== null) {
      const part = body.subarray(Math.min(body.length, Number(from) * HEADER_BYTES));
      seen.bytes += part.length;
      res.writeHead(200, { 'x-arena-headers-from': from });
      return res.end(part);
    }
    seen.bytes += body.length;
    res.end(body);
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { get: httpProvider(`http://127.0.0.1:${s.address().port}/headers`), seen, close: () => new Promise((ok) => s.close(ok)) };
}
const hashes = (hs) => hs.map((h) => Buffer.from(blockHashOf(h)).toString('hex'));
const KEY = 'testnet4-5985';
// the origin's storage, as a page sees it: a map anyone of the origin may write
const memoryStore = () => { const m = new Map(); return { m, get: async (k) => m.get(k) || null, set: async (k, v) => { m.set(k, v); } }; };
const tick = () => new Promise((r) => setTimeout(r, 10));
// one page load: nothing in memory, the seats' counters fresh
async function load(chain, anchor, n = 2, chains = Array.from({ length: n }, () => chain)) {
  forgetAgreedChains();
  const seats = await Promise.all(chains.map(seat));
  try { const got = await agreedChain(seats.map((s) => s.get), { anchor, keep: KEY }); await tick(); return { got, seats: seats.map((s) => s.seen) }; }
  finally { await Promise.all(seats.map((s) => s.close())); }
}

// kanban #7601: one seat is read whole, the others by their newest headers; what counts is how many of them stand on the chain that is taken
const wholes = (seats) => seats.flatMap((s) => s.asks).filter((a) => a === null).length;

test('#5985 a second page load asks the seats only for the new headers: no whole /headers read', async () => {
  assert.equal(typeof H.setChainStore, 'function', 'headers.js keeps no chain between page loads');
  const st = memoryStore(); H.setChainStore(st);
  try {
    const chain = run(40), anchor = blockHashOf(chain[0]);
    const first = await load(chain.slice(0, 30), anchor);
    assert.equal(first.got.ok, true, first.got.why);
    assert.equal(wholes(first.seats), 1, 'the first load reads one seat whole'); assert.equal(first.got.agreed, 2);
    const second = await load(chain, anchor);
    assert.equal(second.got.ok, true, second.got.why);
    assert.deepEqual(hashes(second.got.headers), hashes(chain), 'the chain is the same as a whole read');
    assert.equal(second.got.storedBase, true);
    for (const s of second.seats) {
      assert.deepEqual(s.asks, [String(30 - H.DELTA_BACK_BLOCKS)], `a seat was asked ${JSON.stringify(s.asks)}: a whole read on the second load`);
      assert.equal(s.bytes, (40 - 30 + H.DELTA_BACK_BLOCKS) * HEADER_BYTES);
    }
  } finally { H.setChainStore(null); forgetAgreedChains(); }
});

test('#5985 a tampered stored chain is refused: a changed byte, a foreign fork, a chain without the anchor, one too old - the chain is read whole from a seat, and both seats stand on it', async () => {
  const chain = run(40), anchor = blockHashOf(chain[0]);
  const bytesOf = (hs) => { const b = new Uint8Array(hs.length * HEADER_BYTES); hs.forEach((h, i) => b.set(h, i * HEADER_BYTES)); return b; };
  const fork = chain.slice(0, 5).concat(run(30, { previous: blockHashOf(chain[4]), seed: 150 }));   // mined, holds the anchor, not the seats' chain
  const flipped = bytesOf(chain.slice(0, 30)); flipped[15 * HEADER_BYTES + 40] ^= 1;                // breaks the link and the work
  const cases = [
    ['a changed byte', { at: Date.now(), bytes: flipped }],
    ['a foreign fork', { at: Date.now(), bytes: bytesOf(fork) }],
    ['no anchor', { at: Date.now(), bytes: bytesOf(run(30, { seed: 90 })) }],
    ['too old', { at: Date.now() - H.STORED_KEPT_MS - 1000, bytes: bytesOf(chain.slice(0, 30)) }],
    ['not whole headers', { at: Date.now(), bytes: bytesOf(chain.slice(0, 30)).slice(1) }],
  ];
  for (const [what, rec] of cases) {
    const st = memoryStore(); st.m.set(`arena.agreed-chain.2.${KEY}`, rec); H.setChainStore(st);
    try {
      const got = await load(chain, anchor);
      assert.equal(got.got.ok, true, `${what}: ${got.got.why}`);
      assert.deepEqual(hashes(got.got.headers), hashes(chain), `${what}: the agreed chain is not the seats' chain`);
      assert.equal(wholes(got.seats), 1, `${what}: no seat was read whole (${JSON.stringify(got.seats.map((s) => s.asks))})`); assert.equal(got.got.agreed, 2, what);
      assert.ok(!got.got.deltaReads, `${what}: a delta onto the stored chain was counted`);
    } finally { H.setChainStore(null); forgetAgreedChains(); }
  }
});

test('#5985 a reorganisation below the stored tip, deeper than DELTA_BACK_BLOCKS: their chain is read whole from one seat and taken when both stand on it', async () => {
  const st = memoryStore(); H.setChainStore(st);
  try {
    const shared = run(10), anchor = blockHashOf(shared[0]);
    const before = shared.concat(run(25, { previous: blockHashOf(shared[9]), seed: 100 }));
    const now = shared.concat(run(30, { previous: blockHashOf(shared[9]), seed: 200 }));
    assert.equal((await load(before, anchor)).got.ok, true);
    const after = await load(now, anchor);
    assert.equal(after.got.ok, true, after.got.why);
    assert.deepEqual(hashes(after.got.headers), hashes(now));
    assert.equal(wholes(after.seats), 1, 'no seat was read whole after the reorganisation'); assert.equal(after.got.agreed, 2);
    assert.equal(after.got.deltaReads, 0);
  } finally { H.setChainStore(null); forgetAgreedChains(); }
});

test('#7601 one seat that lies alone is never believed: not as the seat read whole, not onto a stored chain, not when the others are silent', async () => {
  const chain = run(60), anchor = blockHashOf(chain[0]), lie = chain.slice(0, 20).concat(run(70, { previous: blockHashOf(chain[19]), seed: 150 }));   // more work than the honest one
  for (const stored of [false, true]) for (const place of [0, 1, 2, 3]) {
    H.setChainStore(memoryStore());
    try {
      if (stored) assert.equal((await load(chain.slice(0, 50), anchor)).got.ok, true);
      const chains = [chain, chain, chain, chain]; chains[place] = lie;
      const { got } = await load(null, anchor, 4, chains), name = `stored ${stored}, the liar at ${place}`;
      assert.equal(got.ok, true, `${name}: ${got.why}`); assert.deepEqual(hashes(got.headers), hashes(chain), name); assert.equal(got.agreed, 3, name);
    } finally { H.setChainStore(null); forgetAgreedChains(); }
  }
  const one = await load(null, anchor, 2, [lie, chain]); assert.equal(one.got.ok, false, 'one against one: neither');
  const s = await seat(lie), dead = (i) => httpProvider(`https://dead${i}.example/headers`, { fetcher: async () => { throw new Error('refused'); } });
  try { const alone = await agreedChain([s.get, dead(1), dead(2), dead(3)], { anchor, timeoutMs: 500 }); assert.equal(alone.ok, false, 'one seat alone is no chain'); } finally { await s.close(); }
});
