// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ORANGE PILL RUN TILE SAYS WHAT THE GAME IS (kanban #3563, feedback #409; kanban #3927, owner 2026-11-28: no daily prize any more): a free
// round with a daily leaderboard - no pot, no 2,500 sat prize, no X or Lightning address (packages/orange-pill-run/client/src/rules.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const RULES = readFileSync(new URL('../../../orange-pill-run/client/src/rules.js', import.meta.url), 'utf8');

test('the Orange Pill Run tile names the free round and its leaderboard, no prize, as the rules do', () => {
  const at = PAGE.indexOf('<div class="name">Orange Pill Run</div>');
  assert.ok(at > 0, 'the page draws no Orange Pill Run tile');
  const desc = PAGE.slice(PAGE.indexOf('<div class="desc">', at), PAGE.indexOf('</div>', PAGE.indexOf('<div class="desc">', at)));
  assert.doesNotMatch(desc, /share the pot|best three|2,500|sats|prize|wins|Lightning|@bitcoinarena_io/i);
  assert.match(desc, /free/i);
  assert.match(desc, /leaderboard/i);
  assert.doesNotMatch(RULES, /2,500|real sats|play bounty|Lightning address|X handle|payout/i);
});
