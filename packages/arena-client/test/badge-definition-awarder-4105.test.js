// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r60-nostr-2 (attack run #4086, angle: one malicious seat operator)
// mergeBadgeAwards (badges-view.js) takes a badge's name, words and image seat from the FIRST answering badge seat that defines it,
// even when that seat awarded the player nothing: a catalogue badge's d is fixed by the protocol (badges.js BADGES: 'First win' ...),
// but one seat that answers `on: true` first in the board's order relabels it on every row of the board - the honest seat's award of
// "First win" is shown under the malicious seat's own text (a 60-char line and a 200-char tooltip of its choosing, e.g. a pay-me address)
// and its icon is fetched from the malicious seat.
// SAFE: a catalogue badge awarded by an honest seat is shown under the catalogue's own name and words (or the awarding seat's),
// never under the text of a seat that awarded nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeBadgeAwards } from '../src/badges-view.js';
import { BADGES } from '../../arena-protocol/src/badges.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const GAME = 'nextblock';
const def = (d, name, description) => ({ event: { kind: 30009, pubkey: key(1), created_at: 1, content: '', id: 'x', sig: 'y',
  tags: [['d', d], ['name', name], ['description', description], ['image', `https://x/badge-image/${d}.svg`]] }, publishedMs: null });
const award = (d) => ({ d, game: GAME, scope: GAME, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, tags: [['a', `30009:${key(2)}:${d}`], ['p', P], ['t', GAME]] } });
const real = BADGES.find((b) => b.d === 'arena-first-win');

test('#4105 (r60-nostr-2): a seat that awarded nothing does not rename the honest seat\'s catalogue badge', () => {
  const evil = { seat: 'https://evil.example', answer: { player: P, on: true, awards: [],
    definitions: [def('arena-first-win', 'Zap 5000 sat to win@evil.example', 'Badge holders: claim your prize at evil.example')] } };
  const honest = { seat: 'https://seat7.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', real.name, real.description)] } };
  const m = mergeBadgeAwards([evil, honest], { player: P, game: GAME });
  const b = m.badges.find((x) => x.d === 'arena-first-win');
  console.log('  shown:', JSON.stringify(b && { name: b.name, title: b.title, image: b.image }));
  assert.ok(b, 'the honest award is shown');
  assert.equal(b.name, real.name, `the honest seat's "${real.name}" award is shown as "${b.name}" - the text of a seat that awarded nothing`);
  assert.ok(!String(b.image || '').startsWith('https://evil.example'), 'its icon is fetched from the seat that awarded nothing');
});
