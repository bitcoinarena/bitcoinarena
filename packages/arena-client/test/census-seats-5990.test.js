// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, #6017: THE CENSUS IS ASKED OF TWO SEATS, NOT OF EVERY ONE (1.1-1.6 MB each, two used). More only on silence or a failure;
// still two distinct providers. A lying seat and the copy kept between visits are in arena-node's audit-4642.test.js, with a whole draw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/committee.js';
const { evidenceFor } = C, CENSUS_HEDGE_MS = C.CENSUS_HEDGE_MS || 800;

const nodes = [1, 2, 3, 4, 5, 6].map((i) => `https://s${i}.example`);
const entries = [{ txid: 'aa'.repeat(32), vout: 0 }];
const answer = () => new Response(JSON.stringify({ entries }), { status: 200 });
const silent = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('broken off'))));
let n = 0;
const root = () => ({ censusRoot: new Uint8Array(32).fill(++n) });
// `how[i]`: what seat i+1 does; every other one answers at once
function seats(how = {}) {
  const asked = [], stopped = [];
  const fetcher = async (url, { signal } = {}) => {
    const i = nodes.findIndex((s) => url.startsWith(s)); asked.push(i + 1);
    signal.addEventListener('abort', () => stopped.push(i + 1));
    return how[i + 1] ? how[i + 1](signal) : answer();
  };
  return { asked, stopped, fetcher };
}
const read = (s, extra = {}) => evidenceFor('ab'.repeat(32), root(), nodes, { fetcher: s.fetcher, random: () => 0.999999, ...extra });

test('a browser store that never answers holds nothing', async () => {
  (await import('../src/headers.js')).setChainStore({ get: () => new Promise(() => {}), set: async () => {} });
  const s = seats(); const e = await Promise.race([read(s), new Promise((ok) => setTimeout(() => ok(null), 5000))]);
  (await import('../src/headers.js')).setChainStore(null);
  assert.ok(e && e.ok, 'the seats are asked'); assert.deepEqual(s.asked, [1, 2]);
});

test('two seats answer: two are asked, no third', async () => {
  const s = seats(); const e = await read(s);
  assert.equal(e.ok, true); assert.deepEqual(s.asked, [1, 2]); assert.deepEqual(e.fromNodes, [nodes[0], nodes[1]]);
});

test('a dead first seat costs about a second: the next is asked beside it, and the dead one is broken off', async () => {
  const s = seats({ 1: silent }); const t0 = Date.now(); const e = await read(s); const ms = Date.now() - t0;
  assert.equal(e.ok, true); assert.deepEqual(s.asked, [1, 2, 3]);
  assert.ok(ms >= CENSUS_HEDGE_MS - 50 && ms < 1300, `${ms} ms`);
  assert.ok(s.stopped.includes(1), 'nobody needs its answer any more');
});

test('a seat that refuses is replaced at once', async () => {
  const s = seats({ 1: () => new Response('no', { status: 500 }), 2: () => { throw new Error('refused'); } }); const t0 = Date.now(); const e = await read(s);
  assert.equal(e.ok, true); assert.deepEqual(s.asked, [1, 2, 3, 4]); assert.ok(Date.now() - t0 < 300);
});

test('a seat whose list is still coming is not asked a second time over', async () => {
  const slow = () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ entries }));
    let at = 0;
    return new Response(new ReadableStream({ async pull(c) {
      await new Promise((r) => setTimeout(r, CENSUS_HEDGE_MS / 2));
      if (at >= bytes.length) return c.close();
      c.enqueue(bytes.slice(at, at + Math.ceil(bytes.length / 4))); at += Math.ceil(bytes.length / 4);
    } }), { status: 200 });
  };
  const s = seats({ 1: slow, 2: slow }); const t0 = Date.now(); const e = await read(s);
  assert.equal(e.ok, true); assert.deepEqual(s.asked, [1, 2]); assert.ok(Date.now() - t0 > CENSUS_HEDGE_MS, 'it took longer than the silence allowed');
});

test('one seat alone is still for looking only', async () => {
  const gone = () => { throw new Error('gone'); };
  const s = seats({ 2: gone, 3: gone, 4: gone, 5: gone, 6: gone }); const e = await read(s);
  assert.equal(e.ok, false); assert.equal(e.lookOnly, true); assert.equal(s.asked.length, 6);
});

test('a list that stands from the read before is not asked for again', async () => {
  const s = seats(); const e = await read(s, { skip: new Set([nodes[0]]), have: [{ from: nodes[1], entries, tooOld: [] }] });
  assert.equal(e.ok, true); assert.deepEqual(s.asked, [3]); assert.deepEqual(e.fromNodes, [nodes[1], nodes[2]]);
});
