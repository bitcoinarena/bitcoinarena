// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S SIGNED INPUTS READ FALLS BACK WHEN A SEAT CANNOT TAKE THE HEADER (kanban #4093). Live 2026-12-04 19:23Z: the page bundle that signs
// its transcript reads (x-arena-inputs-read) went live before the seats; their CORS answer does not allow that header, the browser refused
// every signed read before sending it (a TypeError, like a network loss), and the paid canary's round timed out. A seat that answers - with
// any status - is taken at its word; only a read that never reaches the seat is asked again, unsigned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../src/client.js';

const rid = new Uint8Array(32).fill(1), eid = new Uint8Array(32).fill(2);

function withFetch(fake, fn) {
  const was = globalThis.fetch; globalThis.fetch = fake;
  return fn().finally(() => { globalThis.fetch = was; });
}

test('a signed read the browser refuses (an older seat\'s CORS) is asked again unsigned; a seat\'s own refusal is not', async () => {
  const c = new Client({ base: 'http://seat', core: {}, sign: async () => new Uint8Array(64), verify: () => true });
  c.inputsReadInit = async () => ({ headers: { 'x-arena-inputs-read': 'aa:1:bb' } });
  const asked = [];
  await withFetch(async (url, o = {}) => {
    const signed = !!(o.headers && o.headers['x-arena-inputs-read']);
    asked.push(signed);
    if (signed) throw new TypeError('Failed to fetch');           // what a browser says when the preflight does not allow the header
    return new Response('ok', { status: 200 });
  }, async () => {
    const r = await c.readInputs('http://seat/transcript?x', rid, eid);
    assert.equal(r.status, 200);
  });
  assert.equal(asked[0], true); assert.equal(asked[asked.length - 1], false, 'asked again without the header');
  const asked2 = [];
  await withFetch(async (url, o = {}) => { asked2.push(!!(o.headers && o.headers['x-arena-inputs-read'])); return new Response('no', { status: 403 }); }, async () => {
    const r = await c.readInputs('http://seat/transcript?x', rid, eid);
    assert.equal(r.status, 403, 'a seat that answered is taken at its word');
  });
  assert.deepEqual(asked2, [true]);
});
