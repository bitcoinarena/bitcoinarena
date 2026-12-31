// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6017: a new player's browser read the whole header chain (1,094,640 bytes an answer) 27 times in one paid run. The page ships the chain
// up to a deep height as one file named by its hash; a client that holds no chain takes it as the base and asks the seats only past it. The file
// is a base and no authority: missing, changed, or left behind by the chain, the seats are read whole, and two of them still decide the tip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';

import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { chainAnchorsFor } from '../src/directory.js';
import { CHAIN_BASES } from '../src/chain-base-compiled.js';
import * as H from '../src/headers.js';
import { BOOTSTRAP_HINTS } from '../src/bootstrap-hints-compiled.js';

const KEY = 'net-shipped-6017';
function run(n, { previous = new Uint8Array(32), seed = 1 } = {}) {
  const out = []; let prev = previous;
  for (let i = 0; i < n; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 0xff)], { previous: prev }); out.push(header); prev = blockHashOf(header); }
  return out;
}
const hashes = (hs) => hs.map((h) => toHex(blockHashOf(h)));
// the seats are asked under names the page knows, two of them its built-in ones, as on the login page and the lobby (kanban #7064)
async function seat(chain, i) {
  const tag = i < 2 ? BOOTSTRAP_HINTS[i].endpoint : `https://seat-${i}.example`;
  const body = Buffer.concat(chain.map((h) => Buffer.from(h))), seen = { bytes: 0, asks: [] };
  const s = createServer((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    const part = from === null ? body : body.subarray(Math.min(body.length, Number(from) * HEADER_BYTES));
    seen.asks.push(from); seen.bytes += part.length;
    res.writeHead(200, from === null ? {} : { 'x-arena-headers-from': from }); res.end(part);
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { get: H.httpProvider(`http://127.0.0.1:${s.address().port}/headers`, { tag }), seen, close: () => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); } };
}
/** One page load with nothing kept: `chains` the seats' own, `file` what is served for the shipped file, `pinned` the chain the page's code names; without it the pins are the compiled ones. */
async function load(chains, { pinned, file, anchor, reads = 1, key = KEY, timeoutMs = 2000 } = {}) {
  assert.equal(typeof H.setChainBases, 'function', 'headers.js ships no chain: every fresh read is a whole one');
  H.forgetAgreedChains(); H.setChainStore(null);
  const bytes = pinned && H.packChain(pinned), asked = [];
  H.setChainBases(pinned ? { [KEY]: { sha256: toHex(sha256(bytes)), headers: pinned.length } } : null, async (url, init) => {
    asked.push(String(url)); if (init.signal.aborted) throw new Error('aborted');
    return file === undefined ? new Response(bytes) : file();
  });
  const seats = await Promise.all(chains.map(seat));
  H.setKnownSources(seats.map((s) => s.get.tag));
  try {
    let got;
    for (let i = 0; i < reads; i++) got = await H.agreedChain(seats.map((s) => s.get), { anchor, keep: key, timeoutMs });
    return { got, asked, asks: seats.map((s) => s.seen.asks), bytes: seats.reduce((n, s) => n + s.seen.bytes, 0) };
  } finally { await Promise.all(seats.map((s) => s.close())); H.setChainBases(null); H.forgetAgreedChains(); }
}
const chain = run(200), anchor = blockHashOf(chain[0]);
const four = (c) => [c, c, c, c];
const wholes = (r) => r.asks.flat().filter((x) => x === null).length;

test('#6017 the file\'s form: a header without its previous hash comes back byte for byte', () => {
  const p = H.packChain(chain);
  assert.equal(p.length, 32 + 200 * 48);
  assert.deepEqual(H.unpackChain(p).map((h) => Buffer.from(h).toString('hex')), chain.map((h) => Buffer.from(h).toString('hex')));
});

test('#6017 a fresh client with the shipped chain reads no seat whole: only the headers past it, from all four', async () => {
  const r = await load(four(chain), { pinned: chain.slice(0, 150), anchor });
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(hashes(r.got.headers), hashes(chain));
  assert.equal(r.got.shippedBase, true); assert.equal(r.got.agreed, 4);
  assert.deepEqual(r.asks, four([String(150 - H.DELTA_BACK_BLOCKS)]));
  assert.equal(r.bytes, 4 * (50 + H.DELTA_BACK_BLOCKS) * HEADER_BYTES);
});

test('#6017 the file is asked for once a page load, by its hash', async () => {
  const r = await load(four(chain), { pinned: chain.slice(0, 150), anchor, reads: 3 });
  assert.equal(r.asked.length, 1); assert.match(r.asked[0], /chain-[0-9a-f]{64}\.bin$/); assert.equal(wholes(r), 0);
});

test('#6017 no usable file - missing, one wrong byte, cut short, no answer, no anchor in it: one seat read whole, as without one', async () => {
  const pinned = chain.slice(0, 150), good = H.packChain(pinned);
  const flipped = good.slice(); flipped[5000] ^= 1;
  const cases = {
    missing: { file: () => new Response('not here', { status: 404 }) },
    'one wrong byte': { file: () => new Response(flipped) },
    'cut short': { file: () => new Response(good.slice(0, good.length - 48)) },
    'no answer': { file: () => { throw new TypeError('Failed to fetch'); } },
    'no anchor': { pinned: run(150, { seed: 77 }) },
  };
  for (const [what, c] of Object.entries(cases)) {
    const r = await load(four(chain), { pinned, anchor, ...c });
    assert.equal(r.got.ok, true, `${what}: ${r.got.why}`);
    assert.deepEqual(hashes(r.got.headers), hashes(chain), what);
    assert.equal(r.got.shippedBase, undefined, what); assert.equal(wholes(r), 1, `${what}: ${JSON.stringify(r.asks)}`);
  }
});

test('#6017 a file that never answers is given up after the read\'s own wait', async () => {
  const r = await load(four(chain), { pinned: chain.slice(0, 150), anchor, file: () => new Promise(() => {}) });
  assert.equal(r.got.ok, true, r.got.why); assert.equal(wholes(r), 1);
});

test('#6017 the chain left the shipped one below its end: their chain is read whole from one seat and taken when all four stand on it (kanban #7601)', async () => {
  const now = chain.slice(0, 100).concat(run(120, { previous: blockHashOf(chain[99]), seed: 180 }));
  const r = await load(four(now), { pinned: chain.slice(0, 150), anchor });
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(hashes(r.got.headers), hashes(now)); assert.equal(r.got.deltaReads, 0); assert.equal(wholes(r), 1); assert.equal(r.got.agreed, 4);
});

test('#7601 one seat that lies alone is never believed, with the shipped chain and without it', async () => {
  const lie = chain.slice(0, 100).concat(run(130, { previous: blockHashOf(chain[99]), seed: 77 }));   // more work than the honest one, and it leaves the shipped one
  for (const file of [undefined, () => new Response('no', { status: 404 })]) for (const place of [0, 1, 2, 3]) {
    const chains = four(chain); chains[place] = lie; const r = await load(chains, { pinned: chain.slice(0, 150), anchor, file }), name = `${file ? 'no file' : 'the file'}, the liar at ${place}`;
    assert.equal(r.got.ok, true, `${name}: ${r.got.why}`); assert.deepEqual(hashes(r.got.headers), hashes(chain), name); assert.equal(r.got.agreed, 3, name);
  }
});

test('#6017 the shipped chain is newer than a seat\'s tip: that seat counts for what it holds, the others carry the tip', async () => {
  const r = await load([chain.slice(0, 120), chain, chain, chain], { pinned: chain.slice(0, 150), anchor });
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(hashes(r.got.headers), hashes(chain));
  assert.deepEqual(r.asks[0], [String(150 - H.DELTA_BACK_BLOCKS), null], 'the seat behind is read whole'); assert.equal(wholes(r), 1);
});
test('#6017 the shipped chain is newer than every seat\'s tip: the seats\' chain is the answer, not the file\'s end', async () => {
  const r = await load(four(chain.slice(0, 120)), { pinned: chain.slice(0, 150), anchor });
  assert.equal(r.got.ok, true, r.got.why); assert.equal(r.got.headers.length, 120);
});

test('#6017 the file never counts as a source: one seat past it is refused, and one seat\'s own blocks never become the tip', async () => {
  const lone = await load([chain], { pinned: chain.slice(0, 150), anchor });
  assert.equal(lone.got.ok, false); assert.match(lone.got.why, /fewer than the 2/);
  const liar = chain.concat(run(20, { previous: blockHashOf(chain[199]), seed: 90 }));
  const r = await load([liar, chain, chain, chain], { pinned: chain.slice(0, 150), anchor });
  assert.equal(r.got.ok, true, r.got.why);
  assert.ok(r.got.headers.length <= 200 + H.TIP_LAG_BLOCKS, `${r.got.headers.length} headers: one seat alone carried the tip`);
});

test('#6017 a chain this browser stored comes before the shipped one and before a whole read, with four seats too', async () => {
  const m = new Map(), store = { get: async (k) => m.get(k) || null, set: async (k, v) => { m.set(k, v); } };
  H.forgetAgreedChains(); H.setChainStore(store);
  const seats = await Promise.all(four(chain).map(seat));
  H.setKnownSources(seats.map((s) => s.get.tag));
  try {
    m.set(`arena.agreed-chain.2.${KEY}`, { at: Date.now(), bytes: new Uint8Array(Buffer.concat(chain.slice(0, 190).map((h) => Buffer.from(h)))) });
    const got = await H.agreedChain(seats.map((s) => s.get), { anchor, keep: KEY });
    assert.equal(got.ok, true, got.why); assert.equal(got.storedBase, true);
    assert.deepEqual(seats.map((s) => s.seen.asks), four([String(190 - H.DELTA_BACK_BLOCKS)]), 'a seat was read whole although the chain was stored');
  } finally { await Promise.all(seats.map((s) => s.close())); H.setChainStore(null); H.forgetAgreedChains(); }
});

test('#6017 where the file is: beside the script, beside the document of a page that carries the library inline, the hosted client\'s own asset', () => {
  const s = 'ab'.repeat(32), a = 'cd'.repeat(32);
  assert.equal(H.chainBaseUrl(s, 'https://n.example/site/arena-client.js', 'https://n.example/site/guardians/'), `https://n.example/site/chain-${s}.bin`);
  assert.equal(H.chainBaseUrl(s, '', 'https://login.example/verify.html#x'), `https://login.example/chain-${s}.bin`);
  assert.equal(H.chainBaseUrl(s, `https://n.example/asset/${a}`, 'https://n.example/play/1'), `https://n.example/asset/${s}`);
  assert.equal(H.chainBaseUrl(s, '', ''), null);
});

test('#7690 the file whose first byte comes with its last, as the guard hands it on: used after more than a third of the wait, no seat read whole', async () => {
  // the guard checks the whole file before the page gets a byte of it: 3.4 s at 500 KB/s against a third of 10 s
  const r = await load([chain, chain, chain, chain], { pinned: chain.slice(0, 180), anchor, file: async () => { await new Promise((ok) => setTimeout(ok, 1000)); return new Response(H.packChain(chain.slice(0, 180))); } });
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(r.asks.flat().filter((x) => x === null), [], 'no seat gave its whole chain');
});

test('#7690 the file is asked for with the page: once, used by the first read, and not at all where a young chain is stored', async () => {
  assert.equal(typeof H.chainFileAhead, 'function');
  const pin = { sha256: 'ab'.repeat(32), headers: 1 }; let asks = 0; const fetcher = async () => { asks++; return { ok: false }; };
  H.setChainStore({ get: async () => null, set: async () => {} }); H.setChainBases({ [KEY]: pin }, fetcher);
  assert.equal(await H.chainFileAhead(), true); assert.equal(await H.chainFileAhead(), false); assert.equal(asks, 1);
  H.setChainStore({ get: async () => ({ at: Date.now(), bytes: new Uint8Array(80) }), set: async () => {} }); H.setChainBases({ [KEY]: pin }, fetcher);
  assert.equal(await H.chainFileAhead(), false, 'a young chain is stored'); assert.equal(asks, 1);
  H.setChainStore({ get: async () => null, set: async () => {} }); H.setChainBases({ [KEY]: pin, other: pin }, fetcher);
  assert.equal(await H.chainFileAhead(), false, 'two networks: it cannot tell which'); assert.equal(asks, 1);
  H.setChainStore(null); H.setChainBases(null);
});

// THE FILE THIS TREE SHIPS, not a stand-in: testnet4's pin and chain-<sha256>.bin as committed (tools/chain-base.mjs), against seats that hold exactly that chain
const REAL_KEY = H.agreedChainKey(NETWORK_ID_TESTNET4), PIN = CHAIN_BASES[REAL_KEY];
const fileAt = PIN && new URL(`../../../src/arena-ui/chain-${PIN.sha256}.bin`, import.meta.url);
const file = fileAt && existsSync(fileAt) ? new Uint8Array(readFileSync(fileAt)) : null;
const real = file ? H.unpackChain(file) : [];
const fresh = (c, { seats = 4, served = file } = {}) => load(Array(seats).fill(c), { key: REAL_KEY, anchor: chainAnchorsFor(NETWORK_ID_TESTNET4), file: () => new Response(served), timeoutMs: 20000 });
const tipOf = (hs) => toHex(blockHashOf(hs[hs.length - 1]));

test('testnet4\'s chain is shipped: the pin, and the file it names, holding the anchor', () => {
  assert.ok(PIN, 'no chain is pinned for testnet4: every new browser reads it whole from the seats');
  assert.ok(file, 'the pinned file is in src/arena-ui');
  assert.equal(real.length, PIN.headers); assert.equal(file.length, 32 + PIN.headers * 48);
});

test('a new browser reads no seat whole: the file, and from each seat only what lies past it - on the login page\'s two seats and the lobby\'s four', async () => {
  for (const seats of [2, 4]) {
    const r = await fresh(real, { seats });
    assert.equal(r.got.ok, true, r.got.why); assert.equal(r.got.shippedBase, true); assert.equal(tipOf(r.got.headers), tipOf(real));
    assert.equal(wholes(r), 0, `${seats} seats`); assert.equal(r.bytes, seats * H.DELTA_BACK_BLOCKS * HEADER_BYTES);
    assert.match(r.asked[0], new RegExp(`chain-${PIN && PIN.sha256}\\.bin$`));
  }
});

test('the shipped file damaged by one byte, cut short, or the file of another chain under its name: no base, the seats are read as without it', async () => {
  const flipped = file && file.slice(); if (flipped) flipped[file.length >> 1] ^= 1;
  for (const [what, served] of [['one wrong byte', flipped], ['cut short', file && file.slice(0, file.length - 48)], ['another chain', H.packChain(run(200, { seed: 7 }))]]) {
    const r = await fresh(real, { served });
    assert.equal(r.got.ok, true, `${what}: ${r.got.why}`); assert.equal(r.got.shippedBase, undefined, what);
    assert.equal(tipOf(r.got.headers), tipOf(real), what); assert.equal(wholes(r), 1, what);
  }
});

test('a reorganisation below the shipped file\'s end: the seats\' own chain is taken, at the price of reading it whole from one seat (kanban #7601)', async () => {
  const now = real.slice(0, real.length - 40).concat(run(60, { previous: blockHashOf(real[real.length - 41]), seed: 7 }));
  const r = await fresh(now);
  assert.equal(r.got.ok, true, r.got.why); assert.equal(tipOf(r.got.headers), tipOf(now), 'the file does not decide the tip');
  assert.equal(r.got.headers.length, now.length); assert.equal(r.got.deltaReads, 0); assert.equal(wholes(r), 1); assert.equal(r.got.agreed, 4);
});
