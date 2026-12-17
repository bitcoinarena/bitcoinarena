// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5215: main.js kept one chain view per round's committee time and never let one go; the seats' heaps filled in hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keptViews, VIEWS_KEPT_MAX, VIEW_IDLE_MS } from '../src/views-kept.js';

test('a view not asked for in idleMs is let go at the sweep; one asked for stays', () => {
  let t = 0;
  const v = keptViews({ max: 100, idleMs: 1000, now: () => t });
  v.set('a', { n: 1 }); v.set('b', { n: 2 });
  t = 900; assert.deepEqual(v.get('a'), { n: 1 });   // asked: its clock starts again
  t = 1500;
  assert.equal(v.sweep(), 1);
  assert.equal(v.has('b'), false);
  assert.equal(v.has('a'), true);
  t = 2000; assert.equal(v.sweep(), 1); assert.equal(v.size, 0);
});

test('past max the least recently asked view goes first', () => {
  let t = 0;
  const v = keptViews({ max: 3, idleMs: 1e9, now: () => ++t });
  v.set('a', 1); v.set('b', 2); v.set('c', 3);
  v.get('a');
  v.set('d', 4);
  assert.deepEqual([...v.keys()], ['c', 'a', 'd']);
  assert.equal(v.has('b'), false);
  assert.equal(v.size, 3);
});

test('one view per round of a day grid stays bounded (the leak: 10,000 rounds, 10,000 views kept)', () => {
  let t = 0;
  const v = keptViews({ now: () => t });
  for (let i = 0; i < 10_000; i++) { t += 1000; v.set(`157000:${1_800_000_000_000 + i * 60_000}:6`, { blocks: [] }); }
  assert.ok(v.size <= VIEWS_KEPT_MAX, `${v.size} views kept`);
  t += VIEW_IDLE_MS + 1;
  v.sweep();
  assert.equal(v.size, 0);
});

test('has() does not count as an ask; set() of a key held replaces its view', () => {
  let t = 0;
  const v = keptViews({ max: 10, idleMs: 100, now: () => t });
  v.set('k', 'old'); t = 50; v.set('k', 'new');
  t = 120; assert.equal(v.has('k'), true); assert.equal(v.sweep(), 0);
  t = 151; assert.equal(v.sweep(), 1);
});

test('main.js keeps its chain views and round keys in keptViews and sweeps them', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(src, /const views = keptViews\(\)/);
  assert.match(src, /const keyOfRound = keptViews\(/);
  assert.match(src, /views\.sweep\(\); keyOfRound\.sweep\(\)/);
  assert.doesNotMatch(src, /const views = new Map\(\)/);
});
