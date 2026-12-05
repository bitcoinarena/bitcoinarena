// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack audit q93 (collusion, nostr): the #3849 agreement rule of the season board's badges counts ADDRESSES, not seats.
// mergeBadgeAwards keeps a non-round award (the weekly "Season top 3") when BADGES_AGREE (3) of the answering badge seats name it, and a
// "badge seat" is each distinct URL of the board's node list (badgeBook dedupes by the URL string only). game.nodes keeps EVERY address
// a seat was reached at (kanban #3253: a seat's Funnel name and its named tunnel, or a link's paths), and no signature or issuer of the
// award event is checked. So two colluding seats - one of them listed at two addresses (two paths of one host) - are three badge seats:
// they put 40 invented "Season top 3" awards on their own player's row and "Your badges: 40" next to the two honest badge seats,
// which award nothing. One box under three paths does the same alone. Other client doors count one host (or one proven census key)
// once (kanban #3588 for /gateway-seats, #3574 for /lock-settlement); this one does not.
// SAFE: answers from two paths of one host count as one badge seat, so two colluding hosts (below BADGES_AGREE) cannot carry an award.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeBook, yourBadgesLine } from '../src/badges-view.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const award = (d, game, scope, player = P, issuer = key(9)) => ({ d, game, scope, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, pubkey: issuer, id: '00'.repeat(32), sig: '00'.repeat(64), tags: [['a', `30009:${issuer}:${d}`], ['p', player], ['t', game]] } });
const forged = { player: P, on: true, definitions: [],
  awards: Array.from({ length: 40 }, (_, i) => award('arena-season-top-3', 'nextblock', `nextblock@2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + i).padStart(2, '0')}`)) };
const honest = { player: P, on: true, definitions: [], awards: [] };

const run = (nodes, liarHosts) => new Promise((resolve) => {
  const fetch = async (url) => {
    const u = new URL(url);
    const liar = liarHosts.includes(u.host);
    const body = u.pathname.endsWith('/badge-definitions') ? { on: true, definitions: [] } : (liar ? forged : honest);
    return { ok: true, status: 200, json: async () => body };
  };
  const book = badgeBook({ nodes, game: 'nextblock', fetch, onBadges: (player, merged) => { book.close(); resolve(merged); } });
  book.want(P);
});

test('q93-collusion-nostr-1: two colluding seats, one listed at two addresses, cannot carry 40 "Season top 3" badges past the #3849 agreement', async () => {
  // control: the two colluding seats at one address each stay below BADGES_AGREE - nothing shown
  const control = await run(['https://seat-1.example', 'https://seat-7.example', 'https://evil-a.example', 'https://evil-b.example'], ['evil-a.example', 'evil-b.example']);
  assert.equal(control.count, 0, 'control: two colluding seats at one address each are outvoted');
  // the same two seats, evil-a reached at two addresses (two paths of its one host, as game.nodes keeps them, kanban #3253)
  const m = await run(['https://seat-1.example', 'https://seat-7.example', 'https://evil-a.example/a', 'https://evil-a.example/b', 'https://evil-b.example'],
    ['evil-a.example', 'evil-b.example']);
  assert.equal(m.count, 0, `two colluding hosts (one under two paths) set the player's badges: count ${m.count}, shown ${JSON.stringify(m.badges.map((b) => [b.d, b.count]))}, line "${yourBadgesLine(m)}"`);
});

test('q93-collusion-nostr-1b: one box under three paths is one badge seat, not three', async () => {
  const m = await run(['https://seat-1.example', 'https://seat-7.example', 'https://evil.example/a', 'https://evil.example/b', 'https://evil.example/c'], ['evil.example']);
  assert.equal(m.count, 0, `one host under three paths set the player's badges: count ${m.count}, line "${yourBadgesLine(m)}"`);
});
