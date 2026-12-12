// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708, the owner on his phone 2026-12-12 ~18:20 local (arena-verify.github.io, seat 2): (1) "Signing in..." and then nothing for a
// while - every step is shown, an error is a red card, a sign-in that does not finish says so; (2) every game card said "Not pinned by this
// page" before the census was read; (3) the balance stayed "Loading …" - the games screen gave up "no committee in 20 s" on the one paid
// round it read (measured on seat 2's /site/), so no federation record and no wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SIGNIN_LIMIT_MS } from '../src/verify-page.js';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const VH = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const GAMES = readFileSync(new URL('../src/games.js', import.meta.url), 'utf8');

test('#4708 sign-in: steps shown, a time limit, errors as a red card; account creation errors red too', () => {
  assert.equal(SIGNIN_LIMIT_MS, 120000);
  const si = VP.slice(VP.indexOf("$('signin').onclick"), VP.indexOf("$('create').onclick"));
  assert.match(si, /const st = stepsList\(\);/);
  assert.match(si, /st\.step\('finding the sync servers of this account'\)/);
  assert.match(si, /onStep: \(x\) => st\.step\(x\)/);
  assert.match(si, /Promise\.race\(\[work, late\]\)/);
  assert.match(si, /catch \(e\) \{ const m = String\(\(e && e\.message\) \|\| e\); st\.fail\(m\); stateBad\(m\); \}/);
  const cr = VP.slice(VP.indexOf("$('create').onclick"), VP.indexOf('const showWords'));
  assert.match(cr, /catch \(e\) \{ stateBad\(String\(e\.message \|\| e\)\); \}/);
  assert.match(VP, /const stateBad = \(t\) => \{ say\('signin-state', t\); \$\('signin-state'\)\.className = 'errcard'; \};/);
  assert.match(VH, /#signin-state\.errcard\{color:var\(--bad\);border:2px solid var\(--bad\)/);
});

test('#4708 lobby: no "Not pinned" before the census is read; the chosen game is the fetched one', () => {
  assert.match(GAMES, /\.\.\.\(listing\.noCensus \? \{ noCensus: true \} : \{\}\)/);
  const at = INDEX.indexOf('const shownTiles = ');
  assert.ok(at > 0);
  const shownOf = new Function('tiles', INDEX.slice(at, INDEX.indexOf('\n', at)) + ' return shownTiles;');
  const tiles = [{ id: 'a', known: false, listing: { noCensus: true } }, { id: 'b', known: false, listing: {} }, { id: 'c', known: true, listing: {} }];
  assert.deepEqual(shownOf(tiles).map((t) => t.known), [null, false, true]);
  assert.equal(tiles[0].known, false, 'the fetched game keeps its own known');
  assert.match(INDEX, /onChoose: \(g\) => chosen\(tiles\.find\(\(t\) => t\.id === \(g && g\.id\)\) \|\| g\)/);
});

test('#4708 balance: the games screen waits 60 s for the committee that names the wallet\'s federation', () => {
  assert.match(INDEX, /const GAMES_SCREEN_COMMITTEE_MS = 60000;/);
  assert.match(INDEX, /no\(new Error\('no committee in 60 s'\)\), GAMES_SCREEN_COMMITTEE_MS\)/);
  const fed = INDEX.slice(INDEX.indexOf('window.ARENA_FED_EARLY = true;'), INDEX.indexOf('federations from the games screen: '));
  assert.doesNotMatch(fed, /20000\)/, 'the games screen\'s own wait');
});
