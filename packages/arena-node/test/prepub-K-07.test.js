// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4864 (prepub K-07): A MARKET'S CODE MUST NOT ALLOCATE OUTSIDE ITS HEAP LIMIT. The sandbox's 128 MB heap limit does not bound ArrayBuffer
// or typed array memory, so a decide() that filled a few typed arrays held the host at 1.5 GB resident. Now the context has none of them, and on
// Linux the seat also ends a child past its resident bound.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'acorn';
import { checkMarketCode } from '../../arena-protocol/src/market-check.js';
import { runMarketCode } from '../src/market-sandbox.js';

const MB = 1024 * 1024;
// 300 MB off the heap: more than twice the sandbox's heap limit
const CODE = `function decide(reads, market) { const a = new Uint8Array(${300 * MB}); a.fill(1); return { outcome: market.outcomes[0], n: a.length }; }`;
const NAMES = ['ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
  'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Atomics', 'WebAssembly'];

test('#4864: the attack code passes the node\'s own check', () => {
  const c = checkMarketCode(CODE, parse);
  assert.equal(c.ok, true, JSON.stringify(c.problems));
});

test('#4864: a market code cannot allocate typed-array memory beyond the heap limit', async () => {
  const r = await runMarketCode({ code: CODE, reads: {}, market: { outcomes: ['YES', 'NO'] } }, { limitMs: 20000 });
  assert.equal(r.ok, false, `the code held ${300} MB off the heap: ${JSON.stringify(r)}`);
});

test('#4864: no off-heap allocator is reachable in the context; plain code still runs', async () => {
  const direct = `function decide() { const seen = []; ${NAMES.map((k) => `if (typeof ${k} !== 'undefined') seen.push(${JSON.stringify(k)});`).join(' ')} return seen; }`;
  const r = await runMarketCode({ code: direct, reads: {}, market: null }, { limitMs: 20000 });
  assert.deepEqual(r, { ok: true, out: [] });
  const ok = await runMarketCode({ code: 'function decide(reads, market) { return { outcome: market.outcomes[1], n: [1, 2, 3].map((x) => x * reads.a) }; }', reads: { a: 2 }, market: { outcomes: ['Yes', 'No'] } }, { limitMs: 20000 });
  assert.deepEqual(ok, { ok: true, out: { outcome: 'No', n: [2, 4, 6] } });
});
