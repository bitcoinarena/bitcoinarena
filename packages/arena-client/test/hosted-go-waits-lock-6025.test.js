// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6025 (devnet 2026-12-21, Next Block v14): the page handed a paid hosted entry over to the hoster while Client.join was still handing
// its stake lock to the seats in the background; the tab left, the hand-over ended, and all 7 seats answered every batch "stake not seen" -
// the run was signed FORFEIT 0. ARENA_HOSTED_GO now waits for the needed seats to take the stake lock before ARENA_HANDOFF.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const go = (() => { const i = page.indexOf('window.ARENA_HOSTED_GO = async'); return page.slice(i, page.indexOf('window.ARENA_HOSTED_LOOK = async', i)); })();

test('#6025 a paid hosted entry waits for the seats to take its stake lock before the hand-over', () => {
  assert.ok(go.length > 1000, 'ARENA_HOSTED_GO is in the page');
  const join = go.indexOf('await client.join(entry)');
  const wait = go.search(/while \(!over && !enough\(\) && Date\.now\(\) < lastMs\)/);
  const hand = go.indexOf('return window.ARENA_HANDOFF(');
  assert.ok(join > 0 && hand > join, 'join, then the hand-over');
  assert.ok(wait > join && wait < hand, 'the stake lock is waited for between the join and the hand-over');
  assert.match(go.slice(wait, hand), /throw new Error\('the round\\'s seats did not take this entry\\'s stake lock/, 'a lock no seat took stops the hand-over with words');
});
