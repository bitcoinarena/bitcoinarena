// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3953: the live fan-out looks only at the filters that name one of the event's values (liveIndex). Who gets an event must not
// change: for random filters, subscriptions, removals and events, the index answers exactly the subscriptions the old full scan
// (some filter of the subscription matchesCompiled) answered, each once - and both agree with NIP-01's plain matches().
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileFilter, eventTagSets, matchesCompiled, matches, liveIndex } from '../src/nostr-relay.js';

let seed = 3953;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const some = (a, most) => { const n = Math.floor(rnd() * (most + 1)); return Array.from({ length: n }, () => pick(a)); };
const HEX = ['aa', 'bb', 'cc', 'dd'], KINDS = [1, 2, 3], VALS = ['v1', 'v2', 'v3', 'v4', 'v5'], LETTERS = ['p', 'e', 'd', 'P'];

const randomFilter = () => {
  const f = {};
  if (rnd() < 0.2) f.ids = some(HEX, 2);
  if (rnd() < 0.3) f.authors = some(HEX, 2);
  if (rnd() < 0.5) f.kinds = some(KINDS, 2);
  if (rnd() < 0.2) f.since = Math.floor(rnd() * 10);
  if (rnd() < 0.2) f.until = Math.floor(rnd() * 10);
  for (const l of LETTERS) if (rnd() < 0.3) f[`#${l}`] = some(VALS, 3);
  return f;
};
const randomEvent = () => ({
  id: pick(HEX), pubkey: pick(HEX), kind: pick(KINDS), created_at: Math.floor(rnd() * 10), content: '',
  tags: Array.from({ length: Math.floor(rnd() * 6) }, () => (rnd() < 0.1 ? [pick(LETTERS)] : [pick([...LETTERS, 'pp', 'x']), pick(VALS), 'extra'])),
});

test('the live index answers exactly the subscriptions a full scan of every kept filter answers', () => {
  const idx = liveIndex();
  const kept = new Set();
  let checked = 0, matched = 0;
  for (let round = 0; round < 3000; round++) {
    if (rnd() < 0.4 || !kept.size) {
      const raw = Array.from({ length: 1 + Math.floor(rnd() * 3) }, randomFilter);
      const sub = raw.map(compileFilter); sub.raw = raw; sub.sid = `s${round}`;
      idx.add(sub); kept.add(sub);
    } else if (rnd() < 0.3) {
      const sub = pick([...kept]); idx.remove(sub); kept.delete(sub);
    }
    const e = randomEvent(), tagSets = eventTagSets(e);
    const want = [...kept].filter((s) => s.some((c) => matchesCompiled(c, e, tagSets)));
    for (const s of kept) assert.equal(s.some((c) => matchesCompiled(c, e, tagSets)), s.raw.some((f) => matches(f, e)), 'compiled and plain NIP-01 matching agree');
    const got = idx.matching(e, tagSets);
    assert.equal(new Set(got).size, got.length, 'a subscription is answered once');
    assert.deepEqual(new Set(got), new Set(want), `event ${JSON.stringify(e)}`);
    checked++; matched += want.length;
  }
  assert.ok(checked === 3000 && matched > 500, `enough matches were compared (${matched})`);
});

test('a removed subscription is no longer answered; the others still are', () => {
  const idx = liveIndex();
  const a = [compileFilter({ kinds: [1], '#p': ['x', 'y'] }), compileFilter({ authors: ['aa'] })];
  const b = [compileFilter({ '#p': ['y'] })];
  const c = [compileFilter({})];
  idx.add(a); idx.add(b); idx.add(c);
  const e = { id: 'ff', pubkey: 'aa', kind: 1, created_at: 1, tags: [['p', 'y']], content: '' };
  assert.deepEqual(new Set(idx.matching(e, eventTagSets(e))), new Set([a, b, c]));
  idx.remove(a); idx.remove(c);
  assert.deepEqual(idx.matching(e, eventTagSets(e)), [b]);
  idx.remove(b);
  assert.deepEqual(idx.matching(e, eventTagSets(e)), []);
});
