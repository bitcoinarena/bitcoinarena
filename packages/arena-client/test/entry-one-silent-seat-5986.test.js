// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5986, live 2026-12-22 13:24Z: an Orange Pill Run start waited 15 s for one silent seat; six of the seven held the entry after 0.3 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinsOf } from '../src/client.js';

const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms)), P = ['b', 'c', 'd', 'e', 'f', 'g'];
const run = async (after, o = {}) => { const t = Date.now(); let kept = null; const out = await joinsOf({ peers: P, graceMs: 100, joinOn: (base) => later(after[base].ms, { base, ok: after[base].ok !== false }), keep: (x) => { kept = x; }, ...o }); return { out, kept, ms: Date.now() - t }; };
const all = (ms, more = {}) => ({ ...Object.fromEntries(P.map((b) => [b, { ms }])), ...more });

test('one silent seat holds a free entry no longer than the grace, and is still asked', async () => {
  const r = await run(all(5, { g: { ms: 700 } })); assert.ok(r.ms >= 95 && r.ms < 400, `${r.ms} ms`); assert.equal(r.out[5].pending, true); await later(750); assert.equal(r.kept[5].ok, true);
});
test('a seat that answers within the grace is counted, and nothing is waited for when all answered', async () => {
  const a = await run(all(5, { g: { ms: 60 } })); assert.ok(a.out.every((x) => x.ok)); assert.ok(a.ms < 95, `${a.ms} ms`); const b = await run(all(5)); assert.ok(b.ms < 60, `${b.ms} ms`);
});
test('too few seats hold it: every answer is waited for', async () => {
  const r = await run(all(5, { d: { ms: 5, ok: false }, e: { ms: 5, ok: false }, f: { ms: 5, ok: false }, g: { ms: 400 } })); assert.ok(r.ms >= 395, `${r.ms} ms`); assert.equal(r.out.filter((x) => x.ok).length, 3);
});
test('a paid entry keeps its own number', async () => { const r = await run(all(5, { f: { ms: 500 }, g: { ms: 500 } }), { needed: 5 }); assert.ok(r.ms < 95, `${r.ms} ms`); });
