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
  assert.equal(walked, 40);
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
