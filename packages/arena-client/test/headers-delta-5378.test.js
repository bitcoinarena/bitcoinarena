// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5378: a client that holds a proven chain asks each seat only for the headers from DELTA_BACK_BLOCKS below its tip on
// (GET /headers?from=<height>), takes an answer only when it links onto the proven chain, and reads the whole chain when a seat
// refuses the parameter (400), ignores it (an older seat: whole chain), or answers headers that do not link (a deeper reorganisation).
// The agreement rule is the same: the spliced chain is weighed like a whole read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import * as H from '../src/headers.js';

const { agreedChain, headersOverHttp, httpProvider } = H;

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

/** a seat: 'new' knows ?from=, 'old' ignores it, 'refuse' answers 400 to it. Counts the bytes and the asks. */
async function seat(chain, mode = 'new') {
  const body = Buffer.concat(chain.map((h) => Buffer.from(h)));
  const seen = { bytes: 0, asks: [] };
  const s = createServer((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    seen.asks.push(from);
    if (from !== null && mode === 'refuse') { res.writeHead(400); return res.end('unknown parameter'); }
    if (from !== null && mode === 'new') {
      const part = body.subarray(Math.min(body.length, Number(from) * HEADER_BYTES));
      seen.bytes += part.length;
      res.writeHead(200, { 'x-arena-headers-from': from });
      return res.end(part);
    }
    seen.bytes += body.length;
    res.end(body);
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${s.address().port}/headers`;
  return { get: httpProvider(url), seen, close: () => new Promise((ok) => s.close(ok)) };
}

const hashes = (hs) => hs.map((h) => Buffer.from(blockHashOf(h)).toString('hex'));

test('kanban #5378: with a proven chain each seat sends only the new headers, and the chain is the same as a whole read', async () => {
  assert.equal(typeof H.DELTA_BACK_BLOCKS, 'number', 'no delta read in headers.js');
  const chain = run(40);
  const proven = chain.slice(0, 30);
  const seats = await Promise.all([seat(chain), seat(chain), seat(chain)]);
  try {
    const got = await agreedChain(seats.map((s) => s.get), { anchor: blockHashOf(chain[0]), proven });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual(hashes(got.headers), hashes(chain));
    assert.equal(got.deltaReads, 3);
    const from = 30 - H.DELTA_BACK_BLOCKS;
    for (const s of seats) {
      assert.deepEqual(s.seen.asks, [String(from)]);
      assert.equal(s.seen.bytes, (40 - from) * HEADER_BYTES, 'a seat sent more than the new headers');
    }
  } finally { await Promise.all(seats.map((s) => s.close())); }
});

test('kanban #5378: a seat that refuses the parameter (400) or ignores it (older seat) is read whole, and the chain still agrees', async () => {
  const chain = run(40);
  const proven = chain.slice(0, 30);
  const seats = await Promise.all([seat(chain, 'refuse'), seat(chain, 'old'), seat(chain, 'new')]);
  try {
    const got = await agreedChain(seats.map((s) => s.get), { anchor: blockHashOf(chain[0]), proven });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual(hashes(got.headers), hashes(chain));
    assert.equal(got.deltaReads, 1);
    assert.equal(seats[0].seen.asks.length, 2, 'the refusing seat was not asked again for the whole chain');
    assert.equal(seats[0].seen.asks[1], null);
    assert.equal(seats[0].seen.bytes, 40 * HEADER_BYTES);
    assert.equal(seats[1].seen.asks.length, 1, 'an older seat answers whole at once; no second ask');
    assert.equal(seats[1].seen.bytes, 40 * HEADER_BYTES);
  } finally { await Promise.all(seats.map((s) => s.close())); }
});

test('kanban #5378: new headers that do not link onto the proven chain (a deeper reorganisation) are read whole', async () => {
  const shared = run(10);
  const oldBranch = shared.concat(run(25, { previous: blockHashOf(shared[9]), seed: 100 }));   // what the client proved
  const now = shared.concat(run(30, { previous: blockHashOf(shared[9]), seed: 200 }));        // the seats' chain now
  const seats = await Promise.all([seat(now), seat(now)]);
  try {
    const got = await agreedChain(seats.map((s) => s.get), { anchor: blockHashOf(shared[0]), proven: oldBranch });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual(hashes(got.headers), hashes(now), 'the client kept its old branch');
    assert.equal(got.deltaReads, 0);
    // the first is read whole, the second by its newest headers on top of that one (kanban #7601)
    assert.deepEqual(seats.map((s) => s.seen.asks), [[String(35 - H.DELTA_BACK_BLOCKS), null], [String(35 - H.DELTA_BACK_BLOCKS), String(40 - H.DELTA_BACK_BLOCKS)]]);
  } finally { await Promise.all(seats.map((s) => s.close())); }
});

test('kanban #5378: a kept chain (keep key) makes the next read a delta; a delta answer still needs the others to agree', async () => {
  H.forgetAgreedChains();
  const chain = run(40);
  const seats = await Promise.all([seat(chain.slice(0, 30)), seat(chain.slice(0, 30))]);
  try {
    const first = await agreedChain(seats.map((s) => s.get), { anchor: blockHashOf(chain[0]), keep: 'net-a' });
    assert.equal(first.ok, true, first.why);
    assert.equal(first.deltaReads, 0);
    assert.equal(H.keptAgreedChain('net-a').chain.headers.length, 30);
  } finally { await Promise.all(seats.map((s) => s.close())); }
  // the seats moved on 10 blocks; one seat also answers 10 free blocks of its own past the honest tip - it is the only one holding them
  const own = chain.concat(run(10, { previous: blockHashOf(chain[39]), seed: 77 }));
  const next = await Promise.all([seat(chain), seat(chain), seat(own)]);
  try {
    const got = await agreedChain(next.map((s) => s.get), { anchor: blockHashOf(chain[0]), keep: 'net-a' });
    assert.equal(got.ok, true, got.why);
    assert.equal(got.deltaReads, 3);
    // TIP_LAG_BLOCKS lets one block past the agreed tip through (kanban #1908), as for a whole read; never the ten only one seat holds
    assert.deepEqual(hashes(got.headers.slice(0, 40)), hashes(chain));
    assert.ok(got.headers.length <= 40 + H.TIP_LAG_BLOCKS, `blocks only one seat holds were agreed: ${got.headers.length}`);
    assert.equal(H.keptAgreedChain('net-a').chain.headers.length, got.headers.length);
    // another network's key holds nothing: a whole read
    assert.equal(H.keptAgreedChain('net-b'), null);
  } finally { await Promise.all(next.map((s) => s.close())); H.forgetAgreedChains(); }
});

test('kanban #5378: headersOverHttp takes an empty delta, refuses a height other than the one asked, and says the height', async () => {
  const mk = (said, body) => async () => new Response(body, { status: 200, headers: said === null ? {} : { 'x-arena-headers-from': said } });
  const empty = await headersOverHttp('http://seat/headers', { fetcher: mk('7', new Uint8Array(0)), from: 7 });
  assert.equal(empty.length, 0);
  assert.equal(empty.fromHeight, 7);
  await assert.rejects(headersOverHttp('http://seat/headers', { fetcher: mk('3', new Uint8Array(80)), from: 7 }), /from height 3, not the 7 asked/);
  const whole = await headersOverHttp('http://seat/headers', { fetcher: mk(null, new Uint8Array(160)), from: 7 });
  assert.equal(whole.length, 2);
  assert.equal(whole.fromHeight, undefined);
  let asked = null;
  await headersOverHttp('http://seat/headers', { fetcher: async (u) => { asked = u; return new Response(new Uint8Array(80)); } });
  assert.equal(asked, 'http://seat/headers', 'a read without `from` changed its URL');
  await assert.rejects(headersOverHttp('http://seat/headers', { fetcher: async () => new Response('no', { status: 400 }), from: 7 }),
    (e) => e.status === 400);
});

// THE BASE IS CHECKED ONCE FOR ALL SEATS (kanban #6993): what the four answers share is linked, held to its work and named once; nothing passes that did not pass before
const answering = (headers) => Object.assign(async (ask, { from }) => { const out = headers.slice(from || 0); out.fromHeight = from; return out; }, { delta: true });
test('#6993 four delta answers on one base: the same chain and the same work as four whole reads', async () => {
  const chain = run(60), proven = chain.slice(0, 40), anchor = blockHashOf(chain[0]), whole = await agreedChain([1, 2, 3, 4].map(() => async () => chain.slice()), { anchor }), delta = await agreedChain([1, 2, 3, 4].map(() => answering(chain)), { anchor, proven });
  assert.equal(delta.ok, true, delta.why); assert.equal(delta.deltaReads, 4); assert.deepEqual(hashes(delta.headers), hashes(whole.headers)); assert.equal(delta.work, whole.work); assert.equal(delta.agreed, whole.agreed);
});
test('#6993 a base that is no chain is refused by the same words as before, for every answer built on it', async () => {
  const chain = run(60), broken = chain.slice(0, 40); [broken[10], broken[11]] = [broken[11], broken[10]];
  const got = await agreedChain([1, 2, 3].map(() => answering(chain)), { anchor: blockHashOf(chain[0]), proven: broken }); assert.equal(got.ok, false); assert.equal((got.refused.match(/this header does not follow the one before it/g) || []).length, 3, got.refused);
});
test('#6993 the new headers are held to every check of a whole read: a gap, a header nobody mined, and an anchor the base does not hold', async () => {
  const chain = run(60), proven = chain.slice(0, 40), anchor = blockHashOf(chain[0]), gap = chain.filter((_, i) => i !== 50), good = answering(chain);
  const poor = chain.slice(), last = poor[59].slice(); last.set([1, 0, 0, 3], 72); poor[59] = last;   // a target of 1: no hash is under it
  const a = await agreedChain([good, good, answering(gap)], { anchor, proven }); assert.equal(a.ok, true, a.why); assert.match(a.refused.join(), /provider 2: this header does not follow the one before it/);
  const b = await agreedChain([good, good, answering(poor)], { anchor, proven }); assert.equal(b.ok, true, b.why); assert.match(b.refused.join(), /provider 2: this header was not mined/);
  const c = await agreedChain([good, good], { anchor: new Uint8Array(32).fill(7), proven }); assert.equal(c.ok, false); assert.match(c.refused, /this chain does not contain 0707/);
});
