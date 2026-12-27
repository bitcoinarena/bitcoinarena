// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6928 (measured 2026-12-23 on the live seats): one seat that did not answer GET /headers held a draw for 10.0 s. Once more than half of the sources asked hold one
// chain in common the rest get a grace and count as silent, which is what they were after the whole wait. Without that majority every source is waited for, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { agreedChain } from '../src/headers.js';

const more = (n, previous, seed) => { const out = []; let prev = previous; for (let i = 0; i < n; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 0xff)], { previous: prev }); out.push(header); prev = blockHashOf(header); } return out; };
const chain = more(60, new Uint8Array(32), 1), anchor = blockHashOf(chain[0]), hex = (h) => Buffer.from(blockHashOf(h)).toString('hex');
const TIMEOUT = 3000;
const seat = (headers, ms) => () => (ms === null ? new Promise(() => {}) : new Promise((ok) => setTimeout(() => ok(headers), ms)));
const run = async (seats) => { const t0 = Date.now(), keep = setTimeout(() => {}, 20000), got = await agreedChain(seats, { anchor, timeoutMs: TIMEOUT }); clearTimeout(keep); return { got, ms: Date.now() - t0, tip: got.ok ? hex(got.headers[got.headers.length - 1]) : null }; };
const TIP = hex(chain[59]);

test('one of four is dead: the three that agree are the chain, after the grace', async () => {
  const r = await run([seat(chain, 20), seat(chain, 20), seat(chain, null), seat(chain, 20)]);
  assert.equal(r.got.ok, true, r.got.why); assert.equal(r.tip, TIP); assert.ok(r.ms < 1500, `${r.ms} ms`);
});
test('a source inside the grace still counts', async () => {
  const r = await run([seat(chain, 20), seat(chain, 20), seat(chain, 200), seat(chain, 20)]); assert.equal(r.got.agreed, 4);
});
test('two of four are no majority of those asked: the others are waited for', async () => {
  const r = await run([seat(chain, 20), seat(chain, 20), seat(chain, null), seat(chain, null)]);
  assert.ok(r.ms >= TIMEOUT - 50, `${r.ms} ms`); assert.equal(r.got.ok, true, r.got.why); assert.equal(r.tip, TIP);
});
test('two quick liars with free headers on top: the honest late ones are heard, and the lie is not the chain', async () => {
  const lie = [...chain, ...more(6, blockHashOf(chain[59]), 90)];
  const r = await run([seat(lie, 10), seat(lie, 10), seat(chain, 1200), seat(chain, 1400)]);
  assert.equal(r.got.ok, true, r.got.why); assert.ok(r.got.headers.length <= 61, `${r.got.headers.length} headers`);
});
test('one of three is some blocks behind: the slow fourth is waited for, the chain is not cut at the short one\'s tip (critic of #6928)', async () => {
  for (const have of [57, 40, 5]) { const r = await run([seat(chain, 20), seat(chain.slice(0, have), 20), seat(chain, 20), seat(chain, 1200)]); assert.equal(r.got.ok, true, r.got.why); assert.equal(r.tip, TIP, `${have} blocks held by the short one`); }
  const dead = await run([seat(chain, 20), seat(chain.slice(0, 57), 20), seat(chain, 20), seat(chain, null)]); assert.ok(dead.ms >= TIMEOUT - 50, `${dead.ms} ms`);
});
test('one block behind is every day: it makes no wait and no shorter chain', async () => {
  const r = await run([seat(chain, 20), seat(chain.slice(0, 59), 20), seat(chain, 20), seat(chain, null)]); assert.equal(r.tip, TIP); assert.ok(r.ms < 1500, `${r.ms} ms`);
});
test('the same answer as after the whole wait, whichever source is the dead one', async () => {
  for (let dead = 0; dead < 4; dead++) { const r = await run([0, 1, 2, 3].map((i) => (i === dead ? seat(chain, null) : seat(i === (dead + 1) % 4 ? [...chain.slice(0, 58), ...more(2, blockHashOf(chain[57]), 70)] : chain, 20))));
    assert.equal(r.got.ok, true, r.got.why); assert.equal(hex(r.got.headers[57]), hex(chain[57])); }
});
test('a slow seat that is one block ahead: the chain the majority holds, as when that seat is silent', async () => {
  const ahead = [...chain, ...more(1, blockHashOf(chain[59]), 33)];
  const r = await run([seat(chain, 20), seat(chain, 20), seat(chain, 20), seat(ahead, 1500)]), silent = await run([seat(chain, 20), seat(chain, 20), seat(chain, 20), seat(chain, null)]);
  assert.equal(r.got.ok, true, r.got.why); assert.equal(r.tip, TIP); assert.equal(silent.tip, TIP);
});
