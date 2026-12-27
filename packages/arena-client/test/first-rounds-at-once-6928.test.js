// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6928 (measured 2026-12-23): the first open rounds after a tap lay in the lobby for up to a second, until the tile's own look came round. That look is made at once, one time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.lastIndexOf('\n', PAGE.indexOf('window.ARENA_LOBBY_ROWS = [...mine, ...theirs].filter') - 200), body = PAGE.slice(PAGE.indexOf('for (const r of theirs) rowSearch.set(', from), PAGE.indexOf('// THE FIRST ANSWER IS KNOWN', from));
const draw = new Function('window', 'mine', 'theirs', 'unoffered', 'rowSearch', 'testnet', 'setTimeout', body);
const round = (id, o = {}) => ({ id, joinable: true, ...o });
test('the first round a tap can take is looked at when it is drawn, not with the next look; later draws add none', () => {
  let looks = 0; const later = [], window = { ARENA_HOSTED_PAINT: () => { looks++; assert.equal(window.ARENA_LOBBY_ROWS.length > 0, true); } };
  const d = (rows) => { draw(window, rows, [], new Map(), new Map(), null, (f) => later.push(f)); for (const f of later.splice(0)) f(); };
  d([]); assert.equal(looks, 0); d([round('a', { joinable: false })]); assert.equal(looks, 0, 'nothing a tap can take');
  d([round('a')]); assert.equal(looks, 1); d([round('a'), round('b')]); assert.equal(looks, 1);
  d([]); d([round('c', { joinable: false, short: true })]); assert.equal(looks, 2, 'none was left, then one is there again');
});
test('no tile waits: nothing is called', () => { const later = []; draw({}, [round('a')], [], new Map(), new Map(), null, (f) => later.push(f)); assert.equal(later.length, 0); });
