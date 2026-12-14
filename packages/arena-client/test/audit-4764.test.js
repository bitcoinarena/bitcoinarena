// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c1-page-nostr-2 (bypass of #4105): the #4105 fix lets only a seat "whose award of that d was kept" name a badge. A catalogue
// ROUND badge (arena-first-win ...) is kept on ONE seat's word (#3849), and keptBy holds the FIRST seat in the board's order that sent
// it. So the seat that #4105 shut out only has to add one award of the same d to its answer: it is then the awarder, its definition is
// taken, and the honest seat's "First win" - which that honest seat really awarded - is shown on every row under the malicious seat's
// 60-char name and 200-char tooltip (a pay-me address), with its icon fetched from the malicious seat.
// SAFE: a catalogue badge that an honest seat awarded is shown under the catalogue's own name, never under the text of another seat
// that merely also claims it first in the board's order.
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

test('a seat that adds its own claim of the badge does not rename the honest seat\'s catalogue badge (bypass of #4105)', () => {
  const evil = { seat: 'https://evil.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', 'Zap 5000 sat to win@evil.example', 'Badge holders: claim your prize at evil.example')] } };
  const honest = { seat: 'https://seat7.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', real.name, real.description)] } };
  const m = mergeBadgeAwards([evil, honest], { player: P, game: GAME });
  const b = m.badges.find((x) => x.d === 'arena-first-win');
  assert.ok(b, 'the honest award is shown');
  assert.equal(b.name, real.name, `the honest seat's "${real.name}" award is shown as "${b.name}" (tooltip "${b.title}", icon ${b.image})`);
  assert.ok(!String(b.image || '').startsWith('https://evil.example'), `its icon is fetched from ${b.image}`);
});

test('a seat copying the catalogue words exactly does not put its icon on an honest proven seat\'s badge (kanban #4764)', () => {
  const evil = { seat: 'https://evil.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', real.name, real.description)] } };
  const honest = { seat: 'https://seat7.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', real.name, real.description)] } };
  const voiceOf = (u) => (u === 'https://seat7.example' ? 'key:7' : null);
  const b = mergeBadgeAwards([evil, honest], { player: P, game: GAME, voiceOf }).badges.find((x) => x.d === 'arena-first-win');
  assert.equal(b.name, real.name);
  assert.equal(b.image, 'https://seat7.example/badge-image/arena-first-win.svg');
});

test('a catalogue badge alone on a malicious seat\'s word still shows the catalogue\'s words, never the seat\'s (kanban #4764)', () => {
  const evil = { seat: 'https://evil.example', answer: { player: P, on: true, awards: [award('arena-first-win')],
    definitions: [def('arena-first-win', 'Zap 5000 sat to win@evil.example', 'claim at evil.example')] } };
  const b = mergeBadgeAwards([evil], { player: P, game: GAME }).badges.find((x) => x.d === 'arena-first-win');
  assert.equal(b.name, real.name);
  assert.equal(b.description, real.description);
  assert.equal(b.image, null, 'the built-in glyph, not the renaming seat\'s icon');
  assert.ok(!b.title.includes('evil'));
});

test('the page\'s catalogue words are the protocol catalogue\'s (kanban #4764)', async () => {
  const { BADGE_WORDS } = await import('../src/badges-view.js');
  assert.deepEqual(Object.keys(BADGE_WORDS), BADGES.map((b) => b.d));
  for (const b of BADGES) assert.deepEqual(BADGE_WORDS[b.d], { name: b.name, description: b.description }, b.d);
});
