// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-game-play-1 (malicious game author, bypass of kanban #3316): the #3316 fix promises that "a float typed array's memory
// is never seen by any other view" - a Float*Array is never made on a buffer, its `buffer` getter is refused, DataView writes the
// canonical NaN. But %TypedArray%.prototype.subarray builds its result through the species path (TypedArraySpeciesCreate with
// [buffer, byteOffset, length]) and subarray is not wrapped: a core that sets the float array's own `constructor` to an object whose
// @@species is the (wrapped, allowed) Uint8Array gets a Uint8Array VIEW over the Float64Array's own bytes. It then reads the NaN bit
// pattern the CPU made for 0/0 (x64 0xfff8.., arm64 0x7ff8..) - and a decide adapter or a tick core can answer by architecture again.
// SAFE: no non-float view of a float typed array's memory can be made in the core's realm (refused, or a copy by value).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, SINGLE_ENTRY } from '../src/core-sandbox.js';
import { scanSource } from '../src/plugin-check.js';

const PROBE = `export const DECIDE = { name: 'probe', decide(moves) {
  const z = moves.length - moves.length;
  const f = new Float64Array(8);
  Object.defineProperty(f, 'constructor', { value: { [Symbol.species]: Uint8Array } });
  let u;
  try { u = f.subarray(0); } catch (e) { return { refused: e.name }; }
  const kind = Object.prototype.toString.call(u);
  f[0] = z / z;            // runtime NaN: the CPU's default NaN
  const runtime = u[7];
  f[0] = 1.5;
  const after = u[7];      // the view follows the float array's memory: it is no copy
  return { kind, length: u.length, runtime, after }; } };
`;
const files = (src) => ({ files: new Map([[SINGLE_ENTRY, src]]), entry: SINGLE_ENTRY });

test('no Uint8Array view over a Float64Array\'s memory through subarray\'s species path (bypass of #3316)', () => {
  assert.deepEqual(scanSource(PROBE), [], 'the probe passes the package scan');
  const box = loadCore(files(PROBE), { name: 'probe' });
  let got;
  try { got = box.call('decide', { moves: [{ key: 'aa'.repeat(32), move: 0 }], config: {} }); } finally { box.end(); }
  if (got && got.refused) return;   // refused on every seat alike: safe
  assert.ok(!(got.kind === '[object Uint8Array]' && got.after === 0x3f),
    `the core holds a ${got.kind} view of ${got.length} bytes over the float array's own memory: it reads the CPU's NaN sign byte 0x${Number(got.runtime).toString(16)} for 0/0 (0xff on x64, 0x7f on arm64) and 0x${Number(got.after).toString(16)} after writing 1.5 - ${JSON.stringify(got)}`);
});
