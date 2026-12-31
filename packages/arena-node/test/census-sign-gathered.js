// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GATHERS THE CALLERS START (kanban #6184): imported before a caller is (the caller by `await import`, after this); each gather is kept and then run as it is.
import assert from 'node:assert/strict';
import { mock } from 'node:test';

const real = await import('../src/census-sign.js');
const gathered = [];
mock.module('../src/census-sign.js', { namedExports: { ...real, gatherCensusSignature: (args) => { gathered.push(args); return real.gatherCensusSignature(args); } } });

/** Every gather started so far whose request is of `kind` (a slash start's has none). */
export const gathersOf = (kind) => gathered.filter((g) => g.request.kind === kind);

/**
 * A caller that gives no total of its own handed over the generation of `epoch`: the key's shares in all, and every holder of `layout`
 * ([[key hex, share numbers]]) but the filer, each with its numbers and where `urlOf` asks it.
 */
export function handedOver(got, { epoch, layout, urlOf }) {
  assert.ok(got.generation, 'a generation is handed over');
  assert.equal(got.total, undefined, 'no total of the caller\'s own');
  assert.equal(got.generation.epoch, epoch);
  assert.equal(got.generation.total, layout.reduce((n, [, ids]) => n + ids.length, 0));
  const asked = new Set(got.generation.holders.map((h) => h.key)), rest = layout.filter(([key]) => asked.has(key));
  assert.equal(rest.length, layout.length - 1, 'every holder but the filer');
  assert.deepEqual(got.generation.holders.map((h) => [h.key, h.ids, h.url]), rest.map(([key, ids]) => [key, ids, urlOf(key)]));
}
