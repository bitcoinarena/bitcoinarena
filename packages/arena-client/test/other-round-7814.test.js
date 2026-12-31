// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY THAT WENT IN BY ITSELF AFTER A RELOAD (kanban #7814): the player read nothing of it, and could be in two rounds without knowing. Every press here is a page of its own, on one browser's store
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID } from './page-join-fixture.mjs';
import { keptLocks } from '../src/page-lock.js';

const IN = /^Your earlier entry went in\. You are in that round\./;
const order = (sats, orderIndex = 4) => ({ chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: String(sats * 1000), orderIndex } });
const locks = (got) => got.moved.filter((m) => m === 'LOCK').length, line = (got, ms = 0) => { const at = got.window.ARENA_ORDER_WAIT(Date.now() + ms); return at && at.words; };
/** A stake locked before the page was opened, its tab gone before the entry. */
async function leftBehind() {
  const disk = store(); await join('pick', { disk, choice: order(100), closed: 'lock' });
  const [{ key, record }] = keptLocks(disk, RID), before = performance.timeOrigin - 1000; disk.setItem(key, JSON.stringify({ ...record, atMs: before, pressedMs: before })); return disk;
}
const pays = (got) => assert.deepEqual([got.threw, got.refused, locks(got), got.all.length], [null, null, 1, 1]);

test('#7814 an entry that went in by itself is told once, on the order line, and not after the next reload; one the player pressed here is not', async () => {
  const disk = await leftBehind(), got = await join('pick', { disk, lobby: true }); assert.deepEqual([got.all.length, locks(got), got.notices], [1, 0, []]);
  assert.match(line(got), IN); assert.doesNotMatch(line(got), /stake|sat\b|payout|win/i); assert.equal(line(got, 130000), null, 'it goes by itself');
  assert.equal(line(await join('pick', { disk, lobby: true })), null, 'after the next reload');
  const there = await join('pick', { disk: await leftBehind(), address: true, listed: true }); assert.equal(there.all.length, 1); assert.match(line(there), IN, 'and where the page goes on with it by the round\'s own address');
  const own = store(), pressed = await join('pick', { disk: own, choice: order(100), listed: true }); pays(pressed); assert.equal(line(pressed), null); assert.equal(keptLocks(own, RID)[0].record.alone, undefined);
});
