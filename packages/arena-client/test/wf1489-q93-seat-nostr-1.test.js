// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack audit q93 (seat-nostr-1): ONE badge seat's GET /badges answer whose `player` (or an award's `d`) is a JSON object
// {"toString":1,"valueOf":1} makes mergeBadgeAwards throw (String() of it is a TypeError), so the badge book's run() rejects, the
// rejection is swallowed (pump's .catch), and onBadges is never called: every honest badge seat's awards for that player - for every
// player on the board - are never shown. One of k badge seats blocks all (P4).
// SAFE: a malformed answer from one seat costs that seat's answer only; the honest seats' awards are still merged and shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeBadgeAwards, badgeBook } from '../src/badges-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const GAME = 'nextblock';
const award = (d, scope = GAME, player = P, issuer = key(9)) => ({ d, game: GAME, scope, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, pubkey: issuer, id: '00'.repeat(32), sig: '00'.repeat(64), tags: [['a', `30009:${issuer}:${d}`], ['p', player], ['t', GAME]] } });
const honest = { player: P, on: true, definitions: [], awards: [award('arena-first-win')] };
const poison = { player: { toString: 1, valueOf: 1 }, on: true, definitions: [], awards: [] };
const poisonD = { player: P, on: true, definitions: [], awards: [{ ...award('arena-first-win'), d: { toString: 1, valueOf: 1 } }] };

test('q93-seat-nostr-1: one seat\'s object player does not hide the honest seats\' badges (mergeBadgeAwards)', () => {
  for (const bad of [poison, poisonD]) {
    const answers = [{ seat: 'https://seat-1.example', answer: honest }, { seat: 'https://evil.example', answer: JSON.parse(JSON.stringify(bad)) },
      { seat: 'https://seat-2.example', answer: honest }];
    let m;
    assert.doesNotThrow(() => { m = mergeBadgeAwards(answers, { player: P, game: GAME }); }, 'one seat\'s malformed answer threw the whole merge');
    assert.equal(m.count, 1);
  }
});

test('q93-seat-nostr-1: the board\'s badge book still shows the honest first-win when one badge seat answers an object player', async () => {
  const seats = ['https://seat-1.example', 'https://evil.example', 'https://seat-2.example'];
  const body = (url) => {
    if (url.endsWith('/badge-definitions')) return { on: true, definitions: [] };
    if (url.startsWith('https://evil.example')) return JSON.parse(JSON.stringify(poison));
    return honest;
  };
  const fetch = async (url) => ({ ok: true, status: 200, json: async () => body(url) });
  const shown = [];
  const book = badgeBook({ nodes: seats, game: GAME, fetch, onBadges: (player, merged) => shown.push({ player, merged }) });
  book.want(P);
  for (let i = 0; i < 50 && !shown.length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(shown.length, 1, 'onBadges was never called: the honest seats\' badges for this player are never drawn');
  assert.equal(shown[0].merged.count, 1);
});
