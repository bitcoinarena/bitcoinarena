// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4761 (wf20 d2-page-settle-1, kanban #4761): ONE SEAT'S PADDED GET /reserves ANSWER IS READ WHOLE BY THE PAGE.
// The page asks every seat of a round for GET /reserves when it warms a paid round (index.html prefetchOrderReads ->
// fetchReserveKey) and every minute for the keyless-federation line (fetchKeylessFederations). Every other seat read on
// the money path is bounded (readJsonUpTo, kanban #2365/#3834/#3835/#4125; fetchFees beside it in the same prefetch is
// bounded by FEES_ANSWER_BYTES_MAX). Safe behaviour: one seat's /reserves answer is dropped once it passes a bound
// (1 MiB, as SEAT_ANSWER_BYTES_MAX), not pulled to its end and parsed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchReserveKey, fetchKeylessFederations } from '../src/reserves-page.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const FED = new Uint8Array(32).fill(0x33);
const RK = toHex(pointKey(0x02, 0xc3));
const BOUND = 1024 * 1024;
const PAD = 24 * 1024 * 1024;   // 24 MiB of whitespace before a valid answer (a gzip body of ~25 KB inflates to this in the browser)

// a streamed body: PAD bytes of spaces, then the JSON; counts what the page pulled
function padded(json, counter) {
  const tail = new TextEncoder().encode(json);
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  let sent = 0, done = false;
  const body = new ReadableStream({
    pull(c) {
      if (sent < PAD) { sent += chunk.length; counter.n += chunk.length; c.enqueue(chunk); return; }
      if (!done) { done = true; counter.n += tail.length; c.enqueue(tail); return; }
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

test('fetchReserveKey: one seat\'s padded /reserves answer is not read past the bound', async () => {
  const pulled = { n: 0 };
  const nodes = [1, 2, 3, 4, 5, 6, 7].map((p) => `http://seat${p}.test`);
  const good = JSON.stringify({ federations: [{ federationId: toHex(FED), key: RK }] });
  const fetcher = async (url) => {
    const host = new URL(url).hostname;
    if (host === 'seat7.test') return padded(good, pulled);   // the one hostile seat
    return new Response(good, { status: 200 });
  };
  const got = await fetchReserveKey({ federationId: FED, nodes, fetcher, needed: 7 });
  assert.ok(pulled.n <= 2 * BOUND, `the page pulled ${pulled.n} bytes of one seat's /reserves answer (bound ${BOUND}); answer ok=${got.ok}`);
});

test('fetchKeylessFederations: one seat\'s padded /reserves answer is not read past the bound', async () => {
  const pulled = { n: 0 };
  const nodes = [1, 2, 3].map((p) => `http://seat${p}.test`);
  const good = JSON.stringify({ federations: [{ federationId: toHex(FED), key: RK }] });
  const fetcher = async (url) => (new URL(url).hostname === 'seat3.test' ? padded(good, pulled) : new Response(good, { status: 200 }));
  await fetchKeylessFederations({ nodes, fetcher });
  assert.ok(pulled.n <= 2 * BOUND, `the page pulled ${pulled.n} bytes of one seat's /reserves answer (bound ${BOUND})`);
});
