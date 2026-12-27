// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import * as H from '../src/headers.js';
const chain = []; { let prev = new Uint8Array(32); for (let i = 0; i < 40; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill(i + 1)], { previous: prev }); chain.push(header); prev = blockHashOf(header); } }
let asked = 0;
const seat = (n) => { const f = async (ask, o = {}) => { asked++; const out = o.from ? chain.slice(o.from) : chain.slice(); if (o.from) out.fromHeight = o.from; return out; }; f.tag = 's' + n; f.delta = true; return f; };
const silent = () => { const f = () => new Promise(() => {}); f.tag = 'silent'; f.delta = true; return f; };
const anchor = blockHashOf(chain[0]);
test('#6017 a browser store that never answers', async () => {
  H.forgetAgreedChains(); H.setChainStore({ get: () => new Promise(() => {}), set: async () => {} }); asked = 0;
  const r = await Promise.race([H.agreedChain([1, 2, 3, 4].map(seat), { anchor, keep: 'c1', timeoutMs: 200 }), new Promise((ok) => setTimeout(() => ok(null), 5000))]);
  H.setChainStore(null); console.log('# seats asked in 5 s (their limit is 0.2 s):', asked);
  assert.ok(r && r.ok, 'no answer after 25 times the limit');
});
test('#6017 a browser store that fails is no harm (control)', async () => {
  H.forgetAgreedChains(); H.setChainStore({ get: async () => { throw new Error('x'); }, set: async () => { throw new Error('x'); } });
  const r = await H.agreedChain([1, 2, 3, 4].map(seat), { anchor, keep: 'c2', timeoutMs: 200 }); H.setChainStore(null); assert.ok(r.ok, r.why);
});
test('#6017 one silent seat, first or last in the list', async () => {
  const time = async (ps, keep) => { H.forgetAgreedChains(); H.setChainStore(null); const t = Date.now(); const r = await H.agreedChain(ps, { anchor, keep, timeoutMs: 1000 }); assert.ok(r.ok, r.why); return Date.now() - t; };
  const first = await time([silent(), ...[1, 2, 3].map(seat)], 'c3'), last = await time([...[1, 2, 3].map(seat), silent()], 'c4'), old = await time([silent(), ...[1, 2, 3].map(seat)], undefined);
  console.log(`# limit 1000 ms: silent first ${first} ms, last ${last} ms, whole read as before ${old} ms`);
  assert.ok(first < 1500, `${first} ms`);
});
