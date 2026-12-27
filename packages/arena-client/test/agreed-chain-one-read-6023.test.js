// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6023: two reads of one chain that start together (the round's committee and the door's proof) are one whole read, not two.
//
// Daily play test 2026-12-20 21:45Z and 22:35Z, a fresh player held to 300 KB/s: eight GET /headers of 1,075,280 bytes started within a
// second, four for each read. Measured in one capped Chrome: eight at once took 27.5-28.8 s, four at once 14.0-14.4 s, one 3.7 s; the
// response headers came in 0.1-1.0 s each time, so the time is the bytes. The seats here share one slow link the same way: every byte of
// every answer goes through it, split evenly between the answers under way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import * as H from '../src/headers.js';

const { agreedChain, httpProvider, forgetAgreedChains } = H;

function run(n) {
  const out = [];
  let prev = new Uint8Array(32);
  for (let i = 0; i < n; i++) {
    const { header } = blockOf(hash256, [new Uint8Array(32).fill((i + 1) & 0xff)], { previous: prev });
    out.push(header);
    prev = blockHashOf(header);
  }
  return out;
}

/** One link of `rate` bytes/s shared by every answer under way, sent in parts of `part` bytes. */
function link(rate, part = 800) {
  let active = 0;
  return {
    async send(res, body) {
      active++;
      try {
        for (let at = 0; at < body.length; at += part) {
          const piece = body.subarray(at, at + part);
          if (!res.write(Buffer.from(piece))) await new Promise((ok) => res.once('drain', ok));
          await new Promise((ok) => setTimeout(ok, (piece.length * active * 1000) / rate));
        }
      } finally { active--; }
      res.end();
    },
  };
}

/** a seat behind the shared link that knows ?from= (kanban #5378); counts the bytes it sent */
async function seat(chain, wire, total) {
  const body = Buffer.concat(chain.map((h) => Buffer.from(h)));
  const s = createServer((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    const part = from === null ? body : body.subarray(Math.min(body.length, Number(from) * HEADER_BYTES));
    total.bytes += part.length;
    total.whole += from === null ? 1 : 0;
    res.writeHead(200, from === null ? {} : { 'x-arena-headers-from': from });
    wire.send(res, part).catch(() => {});
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return { get: httpProvider(`http://127.0.0.1:${s.address().port}/headers`), close: () => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); } };
}

test('#6023 the committee\'s read and the door\'s read of one chain, started together, read the whole chain once', async () => {
  forgetAgreedChains();
  const chain = run(200);
  const wire = link(400000);
  const total = { bytes: 0, whole: 0 };
  const seats = await Promise.all(Array.from({ length: 8 }, () => seat(chain, wire, total)));
  try {
    const keep = 'net-6023';
    const anchor = blockHashOf(chain[0]);
    const [a, b] = await Promise.all([
      agreedChain(seats.slice(0, 4).map((s) => s.get), { anchor, keep }),
      agreedChain(seats.slice(4).map((s) => s.get), { anchor, keep }),
    ]);
    assert.equal(a.ok, true, a.why + ' ' + (a.refused || ''));
    assert.equal(b.ok, true, b.why + ' ' + (b.refused || ''));
    assert.equal(a.headers.length, 200);
    assert.equal(b.headers.length, 200);
    // kanban #6017: one whole answer for the first read (its other three seats asked only past it), and the second asks each of its own
    // four seats only for the headers past the agreed chain
    assert.equal(total.whole, 1, `${total.whole} whole answers of the chain were sent, for two reads started together`);
    assert.equal(b.deltaReads, 4);
    const wholeBytes = chain.length * HEADER_BYTES;
    assert.ok(total.bytes <= wholeBytes + 7 * (H.DELTA_BACK_BLOCKS + 1) * HEADER_BYTES, `${total.bytes} bytes over the link`);
  } finally { await Promise.all(seats.map((s) => s.close())); forgetAgreedChains(); }
});

test('#6023 when the read under way does not agree, the read that waited for it is a whole read of its own, as before', async () => {
  forgetAgreedChains();
  const chain = run(60);
  const wire = link(4000000);
  const total = { bytes: 0, whole: 0 };
  const seats = await Promise.all(Array.from({ length: 4 }, () => seat(chain, wire, total)));
  try {
    const keep = 'net-6023b';
    const anchor = blockHashOf(chain[0]);
    const never = () => new Promise(() => {}); never.tag = 'never.example';
    const never2 = () => new Promise(() => {}); never2.tag = 'never2.example';
    const [a, b] = await Promise.all([
      agreedChain([never, never2], { anchor, keep, timeoutMs: 80 }),
      agreedChain(seats.map((s) => s.get), { anchor, keep }),
    ]);
    assert.equal(a.ok, false);
    assert.match(a.why, /only 0 of 2/);
    assert.equal(b.ok, true, b.why);
    assert.equal(b.headers.length, 60);
    assert.equal(b.deltaReads, 3);   // kanban #6017: a whole read of its own - one seat whole, the other three past it
    assert.equal(total.whole, 1);
  } finally { await Promise.all(seats.map((s) => s.close())); forgetAgreedChains(); }
});

test('#6023 reads under different keys (networks) do not wait for each other', async () => {
  forgetAgreedChains();
  const chain = run(30);
  const wire = link(4000000);
  const total = { bytes: 0, whole: 0 };
  const seats = await Promise.all(Array.from({ length: 4 }, () => seat(chain, wire, total)));
  try {
    const anchor = blockHashOf(chain[0]);
    const never = () => new Promise(() => {}); never.tag = 'never.example';
    const never2 = () => new Promise(() => {}); never2.tag = 'never2.example';
    const t0 = Date.now();
    const slow = agreedChain([never, never2], { anchor, keep: 'one', timeoutMs: 1500 });
    const b = await agreedChain(seats.slice(0, 2).map((s) => s.get), { anchor, keep: 'two' });
    assert.equal(b.ok, true, b.why);
    assert.ok(Date.now() - t0 < 1400, 'a read of another network waited for this one');
    await slow;
  } finally { await Promise.all(seats.map((s) => s.close())); forgetAgreedChains(); }
});
