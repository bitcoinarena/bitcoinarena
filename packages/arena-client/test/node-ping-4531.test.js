// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE LIST BY PING (kanban #4531, the owner 2026-12-13): the round trip of each node's first small request (its signed /identity) is
// measured and shown on its card ("23 ms"); the cards are sorted fastest first and the suggested node is the fastest that passed the release
// check; re-sorted as answers come in, frozen 2 s after the first card or at the player's first touch of the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

test('#4531 each node\'s ping is its first request\'s round trip, kept with its facts', () => {
  assert.match(js, /if \(pingMs === null\) pingMs = Math\.max\(1, Math\.round\(performance\.now\(\) - t0\)\)/);
  assert.match(js, /return \{ endpoint: base, node, pingMs, operatorId:/);
});

test('#4531 the cards: ping shown, sorted fastest first, the fastest passed node suggested, frozen after 2 s or a touch', () => {
  assert.match(js, /el\('span', \{ cls: 'ping', text: Number\.isFinite\(n\.pingMs\) \? `\$\{n\.pingMs\} ms` : '' \}\)/);
  assert.match(js, /\.sort\(\(a, b\) => \(Number\(b\.li\.classList\.contains\('suggested'\)\) - Number\(a\.li\.classList\.contains\('suggested'\)\)\) \|\| \(pingOf\(a\.n\) - pingOf\(b\.n\)\)\)/);
  assert.match(js, /filter\(\(r\) => passed\(r\.n\)\)\.sort\(\(a, b\) => pingOf\(a\.n\) - pingOf\(b\.n\)\)\[0\]/);
  assert.match(js, /if \(rows\.size === 1\) setTimeout\(freeze, 2000\);/);
  assert.match(js, /for \(const ev of \['pointerdown', 'touchstart', 'focusin'\]\) \$\('nodes'\)\.addEventListener\(ev, freeze/);
  assert.match(js, /const arrange = \(\) => \{\n\s+if \(frozen\) return;/);
  assert.ok(!/\$\('nodes'\)\.prepend\(r\.li\); statusOf\(n\); \}/.test(js), 'the first that passed is no longer put on top whatever its ping');
});

test('#4531 the suggested card says it could be the home base, with a fold that says what a home base is - as the design does it', () => {
  assert.match(js, /el\('p', \{ text: 'This is the fastest node for your connection and could be your home base\.' \}\)/);
  assert.match(js, /el\('summary', \{ text: 'What is a home base\?' \}\)/);
  assert.match(js, /best\.li\.insertBefore\(homeNote\(\), best\.li\.lastChild\)/, 'only on the suggested card');
  assert.match(js, /const h = r\.li\.querySelector\('\.home'\); if \(h\) h\.remove\(\);/, 'gone from a card no longer suggested');
  assert.match(js, /HOME_BASE_TEXT = 'Like a Mastodon server, your home base is where you open the arena/);
});

