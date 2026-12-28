// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6017: a client that holds no chain reads ONE seat's chain whole and asks the other seats only for the headers past it.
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

const never = () => { const f = () => new Promise(() => {}); f.tag = 'never.example'; f.delta = true; return f; };

test('#6017 a fresh read: one seat answers the whole chain, the other three only the headers past it, and they agree', async () => {
  forgetAgreedChains();
  const chain = run(300);
  const wire = link(4000000);
  const total = { bytes: 0, whole: 0 };
  const seats = await Promise.all(Array.from({ length: 4 }, () => seat(chain, wire, total)));
  try {
    const r = await agreedChain(seats.map((s) => s.get), { anchor: blockHashOf(chain[0]), keep: 'net-6017a' });
    assert.equal(r.ok, true, r.why + ' ' + (r.refused || ''));
    assert.equal(r.headers.length, 300);
    assert.equal(total.whole, 1, `${total.whole} whole answers for one fresh read of four seats`);
    assert.equal(r.deltaReads, 0);   // counts answers on a chain held before this read (kanban #7601)
    assert.ok(total.bytes <= 300 * HEADER_BYTES + 3 * (H.DELTA_BACK_BLOCKS + 1) * HEADER_BYTES, `${total.bytes} bytes`);
  } finally { await Promise.all(seats.map((s) => s.close())); forgetAgreedChains(); }
});

test('#6017 the first seat never answers: the next is read whole, the others past it (kanban #7601)', async () => {
  forgetAgreedChains();
  const chain = run(40);
  const wire = link(4000000);
  const total = { bytes: 0, whole: 0 };
  const seats = await Promise.all(Array.from({ length: 3 }, () => seat(chain, wire, total)));
  try {
    const r = await agreedChain([never(), ...seats.map((s) => s.get)], { anchor: blockHashOf(chain[0]), keep: 'net-6017b', timeoutMs: 150 });
    assert.equal(r.ok, true, r.why + ' ' + (r.refused || ''));
    assert.equal(r.headers.length, 40);
    assert.equal(total.whole, 1);
  } finally { await Promise.all(seats.map((s) => s.close())); forgetAgreedChains(); }
});

test('#6017 the first seat serves another chain: the others do not link onto it, and one of them is read whole (kanban #7601)', async () => {
  forgetAgreedChains();
  const chain = run(40);
  const other = run(41).slice(1);   // another chain that never holds the client's anchor
  const wire = link(4000000);
  const total = { bytes: 0, whole: 0 }, spare = { bytes: 0, whole: 0 };
  const odd = await seat(other, wire, spare);
  const seats = await Promise.all(Array.from({ length: 3 }, () => seat(chain, wire, total)));
  try {
    const r = await agreedChain([odd.get, ...seats.map((s) => s.get)], { anchor: blockHashOf(chain[0]), keep: 'net-6017c' });
    assert.equal(r.ok, true, r.why + ' ' + (r.refused || ''));
    assert.equal(toHexs(r.headers.at(-1)), toHexs(chain.at(-1)));
    assert.equal(total.whole, 1);
  } finally { await Promise.all([odd, ...seats].map((s) => s.close())); forgetAgreedChains(); }
});
const toHexs = (h) => Buffer.from(blockHashOf(h)).toString('hex');
