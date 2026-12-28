// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5985: a header this client walked is not walked again, for the next seat's answer or the next read, as long as all of its
// 80 bytes are the same. COUNTED, NOT TIMED: chain.js looks a header object up by its bytes (an 80-code String.fromCharCode) the
// first time it hashes or checks it, so that call counts the headers walked.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { blockHashOf, chainWork, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { agreedChain, forgetAgreedChains } from '../src/headers.js';

const fromCharCode = String.fromCharCode;
let walked = 0;
String.fromCharCode = (...codes) => { if (codes.length === HEADER_BYTES) walked++; return fromCharCode(...codes); };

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
const CHAIN = run(52), ANCHOR = blockHashOf(CHAIN[0]);
const hex = (headers) => headers.map((h) => Buffer.from(h).toString('hex'));

/** four seats holding `chain`; every answer is new bytes, as off the wire */
const seats = (...chains) => [0, 1, 2, 3].map((i) => {
  const chain = chains[i] || chains[0];
  const p = async (ask, { from } = {}) => {
    const out = chain.slice(from || 0).map((h) => h.slice());
    if (from) out.fromHeight = from;
    return out;
  };
  p.tag = `seat-${i}`;
  p.delta = true;
  return p;
});
async function read(providers) {
  walked = 0;
  const got = await agreedChain(providers, { anchor: ANCHOR, keep: 'net' });
  assert.equal(got.ok, true, got.why);
  return got;
}
beforeEach(() => forgetAgreedChains());

test('four equal answers walk each header once, and the same chain read again walks none', async () => {
  const chain = CHAIN.slice(0, 40);
  const first = await read(seats(chain));
  assert.equal(walked, 40);   // one seat read whole; the last 12 the other three hand are the same bytes, so the kept walk stands for them (kanban #6017, #7643)
  const again = await read(seats(chain));
  assert.equal(walked, 0);
  assert.equal(again.deltaReads, 4);
  assert.deepEqual(hex(again.headers), hex(chain));
  assert.equal(again.work, first.work);
});

test('a delta read of 12 new headers walks those 12, and so does nothing that walks the answer after it', async () => {
  await read(seats(CHAIN.slice(0, 40)));
  const got = await read(seats(CHAIN));
  assert.equal(walked, 12);
  assert.equal(got.deltaReads, 4);
  assert.deepEqual(hex(got.headers), hex(CHAIN));
  walked = 0;
  assert.equal(chainWork(got.headers).work, got.work);
  assert.equal(walked, 0, 'the answer holds header objects nobody walked');
});

test('a tab that reads on for many blocks holds one chain, not the answer each new block came in', async () => {
  // every seat answers whole, its headers views of one body, as httpProvider hands them
  const views = (chain) => seats(chain).map((_, i) => {
    const p = async () => {
      const body = new Uint8Array(chain.length * HEADER_BYTES);
      chain.forEach((h, at) => body.set(h, at * HEADER_BYTES));
      return chain.map((_h, at) => body.subarray(at * HEADER_BYTES, (at + 1) * HEADER_BYTES));
    };
    p.tag = `seat-${i}`;
    return p;
  });
  let got;
  for (let n = 40; n <= CHAIN.length; n++) got = await read(views(CHAIN.slice(0, n)));
  assert.deepEqual(hex(got.headers), hex(CHAIN));
  const held = [...new Set(got.headers.map((h) => h.buffer))].reduce((sum, b) => sum + b.byteLength, 0);
  assert.equal(held, CHAIN.length * HEADER_BYTES);
});

test('a byte changed below the walked part is walked and refused in chainWork\'s words', async () => {
  const chain = CHAIN.slice(0, 40);
  await read(seats(chain));
  // every part of a header: version, the link, merkle root, time, bits, nonce
  for (const at of [0, 4, 36, 68, 72, 79]) {
    const changed = chain.map((h) => h.slice());
    changed[3][at] ^= 1;
    const plain = seats(chain, chain, chain, changed);
    for (const p of plain) p.delta = false;
    const got = await read(plain);
    const whole = chainWork(changed);
    const said = whole.ok
      ? 'provider 3: providers 0 and 3 do not agree on the chain'
      : `provider 3: ${whole.why}`;
    assert.equal(got.refused.length, 1, `byte ${at}: the changed header was taken as the walked one`);
    assert.ok(got.refused[0].startsWith(said), `byte ${at}: ${got.refused[0]}`);
    assert.deepEqual(hex(got.headers), hex(chain));
  }
});

test('a header its holder wrote into after the read is not taken for the walked one', async () => {
  const chain = CHAIN.slice(0, 40);
  const first = await read(seats(chain));
  first.headers[3][0] ^= 1;
  const plain = seats(chain);
  for (const p of plain) p.delta = false;
  const got = await read(plain);
  assert.deepEqual(hex(got.headers), hex(chain));
});

test('the work of a part taken from a walk is the work of those headers', async () => {
  const work = (n) => chainWork(CHAIN.slice(0, n).map((h) => h.slice())).work;
  const plain = (...chains) => { const all = seats(...chains); for (const p of all) p.delta = false; return all; };
  await read(plain(CHAIN.slice(0, 40)));
  // shorter than the walk: near its end, and near its start
  for (const n of [39, 3]) {
    await read(plain(CHAIN.slice(0, 40)));
    assert.equal((await read(plain(CHAIN.slice(0, n)))).work, work(n), `${n} headers`);
  }
  // longer than the walk
  await read(plain(CHAIN.slice(0, 40)));
  assert.equal((await read(plain(CHAIN))).work, work(52));
});

test('headers one seat alone puts above the agreed chain are not kept: the next read walks them again', async () => {
  const chain = CHAIN.slice(0, 40), plain = () => { const all = seats(chain, chain, chain, CHAIN.slice(0, 45)); for (const p of all) p.delta = false; return all; };
  const agreed = (await read(plain())).headers.length;
  assert.equal(walked, 45);
  assert.ok(agreed < 45, 'every header of the one seat is agreed: this case proves nothing');
  await read(plain());
  assert.equal(walked, 45 - agreed);
});

test('two reads that overlap, on two branches, are each right on their own', async () => {
  const branch = CHAIN.slice(0, 36).concat(run(10, { previous: blockHashOf(CHAIN[35]), seed: 100 }));
  await read(seats(CHAIN.slice(0, 40)));
  const chains = [CHAIN, branch];
  const got = await Promise.all(chains.map((c) => agreedChain(seats(c), { anchor: ANCHOR, keep: 'net' })));
  for (const [i, c] of chains.entries()) {
    assert.equal(got[i].ok, true, got[i].why);
    assert.deepEqual(hex(got[i].headers), hex(c));
    assert.equal(got[i].work, chainWork(c.map((h) => h.slice())).work);
  }
});

test('through growth, reorganisations, seats behind, changed bytes and delta reads, a client that kept its walk answers what a new one answers', async () => {
  let a = 5985; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n) => Math.floor(rnd() * n);
  const said = async (chains, delta, keep) => {
    const all = seats(...chains); for (const p of all) p.delta = delta;
    const got = await agreedChain(all, { anchor: ANCHOR, keep });
    return got.ok ? { headers: hex(got.headers), work: got.work, agreed: got.agreed, refused: got.refused, split: got.split, from: got.from } : { why: got.why };
  };
  let chain = CHAIN.slice(0, 30), refused = 0, whole = 0;
  for (let step = 0; step < 150; step++) {
    if (chain.length > 60) chain = chain.slice(0, 30);
    if (rnd() < 0.3 && chain.length > 25) chain = chain.slice(0, chain.length - 1 - int(20));                         // a reorganisation, shallow or deep
    chain = chain.concat(run(1 + int(4), { previous: blockHashOf(chain.at(-1)), seed: int(256) }));
    const chains = [0, 1, 2, 3].map(() => {
      const dice = rnd();
      if (dice < 0.6) return chain;
      if (dice < 0.8) return chain.slice(0, chain.length - 1 - int(5));                          // a seat behind
      const other = chain.map((h) => h.slice());
      if (dice < 0.9) other[int(other.length)][int(HEADER_BYTES)] ^= 1 << int(8);               // one bit changed
      else other.splice(other.length - 3, 3, ...run(3, { previous: blockHashOf(other.at(-4)), seed: int(256) }));   // another branch
      return other;
    });
    const kept = await said(chains, false, 'net');
    assert.deepEqual(kept, await said(chains, false, `new ${step}`), `step ${step}`);
    if (kept.why || kept.refused.length) refused++; else whole++;
    if (rnd() < 0.5 && !kept.why) {                                                              // read on from the kept chain
      const on = [chain, chain, chain, chain], got = await said(on, true, 'net');
      assert.deepEqual([got.headers, got.work], [hex(chain), chainWork(chain).work], `step ${step}: read on`);
    }
  }
  assert.ok(refused > 20 && whole > 20, `${refused} with a refusal, ${whole} without`);
});
