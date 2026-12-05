// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-seat-nostr-2: ONE SEAT THAT AWARDS NOTHING HIDES EVERY HONEST WEEKLY BADGE (P4, a gap in #3849). mergeBadgeAwards shows a
// non-round award (the weekly "Season top 3") only when min(BADGES_AGREE, answered) badge seats name it - `answered` being every seat that
// says `on: true` for this player. Today two seats award badges (1 and 7) and both hand in the honest week's award: shown. One more
// seat - a bonded seat running modified code - answers GET /badge-definitions and GET /badges with `on: true` and no awards at all: it
// adds nothing, yet `answered` becomes 3, the need becomes 3, and the award the two real badge seats agree on is gone from the row.
// Safe: a seat that names no award cannot take away an award the real badge seats agree on (silence is not a vote against).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeBadgeAwards } from '../src/badges-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const award = (d, game, scope, player = P) => ({ d, game, scope, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, tags: [['a', `30009:${key(1)}:${d}`], ['p', player], ['t', game]] } });
const week = award('arena-season-top-3', 'nextblock', 'nextblock@2026-11-23');

test('an on:true seat that awards nothing does not hide the weekly badge two real badge seats agree on', () => {
  const honest = [
    { seat: 'https://seat1.example', answer: { player: P, on: true, awards: [week], definitions: [] } },
    { seat: 'https://seat7.example', answer: { player: P, on: true, awards: [week], definitions: [] } },
  ];
  const before = mergeBadgeAwards(honest, { player: P, game: 'nextblock' });
  assert.equal(before.count, 1, 'the two badge seats alone show the week');
  const withBad = [...honest, { seat: 'https://seat4.example', answer: { player: P, on: true, awards: [], definitions: [] } }];
  const after = mergeBadgeAwards(withBad, { player: P, game: 'nextblock' });
  console.log(`  FACTS: two badge seats -> ${before.count} award(s); plus one empty on:true seat -> ${after.count} award(s)`);
  assert.equal(after.count, 1, `one seat answering on:true with no awards hid the weekly badge two badge seats agree on (${after.count} shown)`);
});
