// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER THAT WENT IN AND WAS NOT READ OF (kanban #7814): the seats have taken it, and the tab closes before its player reads so. The next press says it once and stakes nothing, the one after
// it goes. Every press here is a page of its own, on one browser's store
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { join, slice, store, RID } from './page-join-fixture.mjs';
import { keptLocks } from '../src/page-lock.js';
import { giveUpOrder, orderTraded } from '../src/kept-press.js';
import { stakesOf } from '../src/stakes.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const press = async (disk, orderIndex, { sats = 100, ...more } = {}) => {
  const got = await join('pick', { disk, choice: { chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: String(sats * 1000), orderIndex } }, takeUp: async () => 'none', ...more });
  assert.equal(got.threw, null); return { locks: got.moved.filter((m) => m === 'LOCK').length, reads: got.shown, window: got.window };
};
const entries = (disk) => keptLocks(disk, RID).map((l) => l.record.entry), IN = /Your stake went in with your entry\. No other stake was made now\. A new one is a second stake\.$/;
const goes = ({ locks, reads }, why) => assert.deepEqual([locks, reads], [1, null], why), held = ({ locks, reads }, why) => { assert.equal(locks, 0, why); assert.match(String(reads), IN, why); };

test('control: beside an order whose post got no answer another one locks nothing and reads why', async () => {
  const disk = store(); await press(disk, 0, { closed: 'post' }); const next = await press(disk, 1, { sats: 200 }); assert.equal(next.locks, 0); assert.ok(next.reads);
});
test('an order that went in while its tab closed: the next press says so once and locks nothing, the one after it is a new stake', async () => {
  // the join is through and its lock's record says "in"; the page's answer to the game, a step of its own after it, never ran
  const disk = store(); goes(await press(disk, 0)); assert.deepEqual(keptLocks(disk, RID).map((l) => l.state), ['committed'], 'the seats took it');
  held(await press(disk, 1)); goes(await press(disk, 1));
});
test('an order the player has read of holds no press back: told that it is placed, or that it did trade after all', async () => {
  const disk = store(), first = await press(disk, 0); await first.window.ARENA_ORDER_TOLD(RID, entries(disk)[0]); goes(await press(disk, 1), 'placed');
  const late = store(); await press(late, 0); const [entry] = entries(late); await giveUpOrder(late, entry, { round: RID, index: 0, why: 'x', closeMs: Date.now() + 600000, state: 'open' }); await orderTraded(late, RID, entry); goes(await press(late, 1), 'traded');
});
test('a round that takes one entry says nothing of a further stake', () => press(store(), 0).then(({ window }) => {
  const of = (oneEntry) => stakesOf(window.ARENA_BROWSER_STORE(), RID, { tab16: toHex(F.seed).slice(0, 16), oneEntry }).map((l) => [l.row, l.second]); assert.deepEqual([of(false), of(true)], [[[6, true]], [[6, false]]]);
}));

// the page's own step that shows a line, from its source
const shows = (window, wait, document) => new Function('window', 'wait', 'document', 'box', 'bar', 'rep', 'txt', `let shownKey = '', closedKey = ''; ${slice('        if (wait) {\n          const at', "box.classList.add('on'); return;\n        }")} box.classList.add('on'); }`)(
  Object.assign(window, { ArenaText: { say() {} } }), wait, document, { classList: { add() {}, remove() {} } }, {}, {}, {});
test('an order that went in by itself after a reload: read of on the order line, the next press goes; not while the tab is hidden', async () => {
  for (const hidden of [false, true]) {
    const disk = store(); await press(disk, 0, { closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID), before = performance.timeOrigin - 1000; disk.setItem(key, JSON.stringify({ ...record, atMs: before, pressedMs: before }));
    const { window } = await join('pick', { disk, lobby: true }), wait = window.ARENA_ORDER_WAIT(Date.now()); assert.match(wait.words, /^Your earlier entry went in\./);
    shows(window, wait, { hidden }); await new Promise((r) => setTimeout(r, 20)); (hidden ? held : goes)(await press(disk, 1), `hidden: ${hidden}`);
  }
});
test('an order with no confirmation is read of as its join ends, a confirmed one by its confirmation only', () => {
  for (const [was, told] of [[{ confirmed: false }, [['r', 'e']]], [{ confirmed: true }, []], [null, []]]) {
    const noted = [], window = { ARENA_ORDER_TOLD: (...x) => noted.push(x) };
    new Function('done', 'press', 'id', 'join', 'window', 'history', 'location', 'back', 'console', 'readMarketOutcomes', slice("if (done && done.way === 'pick') {", '\n                return;\n') + ' } ')({ way: 'pick', label: 'x', was }, { picked: { entryIdHex: 'e' } }, 'r', {}, window, { replaceState() {} }, {}, '', { log() {} }, async () => {});
    assert.deepEqual(noted, told, JSON.stringify(was));
  }
});
