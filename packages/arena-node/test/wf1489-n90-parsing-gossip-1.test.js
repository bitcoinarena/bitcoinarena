// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-parsing-gossip-1: one peer's GET /series answer with a null row ({"series":[null]}) must cost only that peer's answer -
// the series the honest peers asked in the same pass list are still pulled and taken (P4: one of k peers must not block the pass).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeriesPull } from '../src/series-pull.js';

const B = 'b'.repeat(64), C = 'c'.repeat(64);
const parse = (line) => { if (!/^[0-9a-f]{64}$/.test(line)) throw new Error('not a line'); return { id: line }; };
const idOf = (t) => t.id;

test('a peer listing a null series row does not stop the pass for the honest peers', async () => {
  const lists = { 'https://liar': [null], 'https://s1': [{ series: B, ahead: 10 }], 'https://s2': [{ series: C, ahead: 10 }] };
  const fetchFn = async (u) => {
    const m = /^(https?:\/\/[^/]+)(\/.*)$/.exec(u); const root = m[1], path = m[2];
    if (path === '/series') return { ok: true, json: async () => ({ series: lists[root] }) };
    const id = /id=([0-9a-f]{64})/.exec(path)[1];
    return { ok: true, text: async () => `${id}\n` };
  };
  const taken = [];
  const p = createSeriesPull({ peers: () => ['https://liar', 'https://s1', 'https://s2'], held: () => [], parse, idOf, fetchFn,
    take: async (t) => { taken.push(t.id); return { ok: true }; } });
  const r = await p.pass();
  assert.equal(r.error, undefined, `the pass must not fail as a whole: ${r.error}`);
  assert.deepEqual(taken.sort(), [B, C], 'the honest peers\' series are taken in the same pass');
});
