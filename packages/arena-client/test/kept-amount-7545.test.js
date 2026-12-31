// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID } from './page-join-fixture.mjs';
import { playerFor } from '../src/join.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { STAKE_FIND_MS } from '../src/stakes.js';
import { keptLocks, keptStakeMsat, lockRecordOf } from '../src/page-lock.js';

// A STAKE THE PAGE BEFORE THIS ONE KEPT (kanban #7545, #7814): with what it stakes, and without the press it was made for. The records are that page's own
const KEPT = JSON.parse(readFileSync(new URL('./fixtures/kept-before-the-press.json', import.meta.url), 'utf8'));
const SECOND = /A new one is a second stake\.$/, CHECKED = /still being checked: no second stake is sent/;
const order = (sats, orderIndex = 4) => ({ chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: String(sats * 1000), orderIndex } });
const locks = (got) => got.moved.filter((m) => m === 'LOCK').length, stakes = (disk) => keptLocks(disk, RID).map((l) => String(keptStakeMsat(l.record))).sort();
const put = (disk, { key, record }, change = {}) => { disk.setItem(key, JSON.stringify({ ...record, ...change })); return disk; };
/** Every order that went out stakes what the lock it went out on was made for. */
const onItsOwnLock = (disk, got) => { for (const e of got.all) assert.equal(keptStakeMsat(lockRecordOf(disk, { roundId: F.fill(7), playerPubkey: e.playerPubkey }).record), e.stakeMsat); };
/** An order of another amount: the player reads that a new one is a second stake before one is locked, and only the next press locks it, with an entry of its own. */
async function secondOnlyOnceRead(disk, more = {}) {
  const first = await join('pick', { disk, choice: order(500), ...more }); assert.deepEqual([first.threw, locks(first), first.all], [null, 0, []]); assert.match(first.shown, SECOND);
  const next = await join('pick', { disk, choice: order(500), ...more }); onItsOwnLock(disk, next);
  assert.deepEqual([next.threw, next.refused, locks(next), next.all.map((e) => e.stakeMsat)], [null, null, 1, [500000n]]); return next;
}

test('#7545 a stake kept without its press: an order of the same amount goes in on it and nothing more is locked', async () => {
  for (const page of ['own', 'noAmount']) {
    const disk = put(store(), KEPT[page].saved), got = await join('pick', { disk, choice: order(100) }); onItsOwnLock(disk, got);
    assert.deepEqual([got.threw, got.refused, locks(got), got.all.map((e) => e.stakeMsat), stakes(disk)], [null, null, 0, [100000n], ['100000']], page);
  }
});

test('#7545 a stake kept without its press: an order of another amount never goes out on it, and the player reads that a new one is a second stake before one is locked', async () => {
  for (const page of ['own', 'noAmount']) {
    const disk = put(store(), KEPT[page].saved); await secondOnlyOnceRead(disk); assert.deepEqual(stakes(disk), ['100000', '500000'], page);
    // and the first one still takes an order of its own amount
    const back = await join('pick', { disk, choice: order(100, 5) }); onItsOwnLock(disk, back); assert.deepEqual([locks(back), back.all.map((e) => e.stakeMsat)], [0, [100000n]], page);
  }
});

test('#7545 a hand-over that page never heard of again: while nobody can say what became of it no order locks another; found, it takes an order of its own amount alone', async () => {
  const cut = () => put(store(), KEPT.own.intent, { atMs: Date.now() - 180000 }), dumb = { locksByRefundKey: async () => { throw new Error('no answer'); } };
  for (const sats of [100, 500]) { const disk = cut(), got = await join('pick', { disk, choice: order(sats), lockClient: dumb }); assert.deepEqual([locks(got), got.all], [0, []]); assert.match(got.shown, CHECKED); }
  const takeUp = async (disk) => { if (disk.getItem(KEPT.own.intent.key) === null) return 'none'; disk.removeItem(KEPT.own.intent.key); put(disk, KEPT.own.saved, { stakeMsat: KEPT.own.intent.record.stakeMsat }); return 'held'; };
  const same = cut(), got = await join('pick', { disk: same, choice: order(100), takeUp }); onItsOwnLock(same, got); assert.deepEqual([got.refused, locks(got), got.all.map((e) => e.stakeMsat)], [null, 0, [100000n]]);
  await secondOnlyOnceRead(cut(), { takeUp });
});

test('#7545 a hand-over that page never heard of again, not found out in ten minutes: the player reads that a new one is a second stake before one is locked, whatever its amount', async () => {
  for (const sats of [100, 500]) {
    const disk = put(store(), KEPT.own.intent, { atMs: Date.now() - STAKE_FIND_MS - 1000 }), more = { choice: order(sats), lockClient: { locksByRefundKey: async () => { throw new Error('no answer'); } } };
    const first = await join('pick', { disk, ...more }); assert.deepEqual([locks(first), first.all], [0, []]); assert.match(first.shown, SECOND);
    const next = await join('pick', { disk, ...more }); onItsOwnLock(disk, next); assert.deepEqual([next.refused, locks(next)], [null, 1]);
  }
});

/** The wallet frame on: its keys come from another seed, by the number they are asked for with. `next`: the number its next entry takes; `asked`: the numbers this tab asked for before. */
const framed = { ...KEPT.frame, seed: F.fill(6) };
const numberOf = (e) => [0, 1, 2, 3, 4, 5].find((n) => framed.keyOf(n) === toHex(e.playerPubkey)); framed.keyOf = (n) => toHex(playerFor({ ...F.roundOf('updown'), id: F.fill(7) }, { seed: framed.seed, curve: F.curve, order: n }).pubkey);
const inFrame = (kept = null, next = 3) => { const disk = store({ [`arena.pocket.next.${RID}`]: String(next) }); return kept ? put(disk, kept) : disk; };

test('#7814 the wallet frame: a stake kept under an earlier number than its next one is found, and nothing is locked beside it', async () => {
  const disk = inFrame(framed.saved), got = await join('pick', { disk, choice: order(100, 0), frameSeed: framed.seed }); onItsOwnLock(disk, got);
  assert.deepEqual([got.threw, got.refused, locks(got), got.all.map(numberOf), stakes(disk)], [null, null, 0, [framed.order], ['100000']]);
});

test('#7814 the wallet frame: beside a stake kept under an earlier number the player reads that a new one is a second stake; it takes the frame\'s next number, as a first one does', async () => {
  const disk = inFrame(framed.saved), next = await secondOnlyOnceRead(disk, { choice: order(500, 0), frameSeed: framed.seed }); assert.deepEqual(next.all.map(numberOf), [3]); assert.deepEqual(stakes(disk), ['100000', '500000']);
  const first = await join('pick', { disk: inFrame(), choice: order(100, 0), frameSeed: framed.seed }); assert.deepEqual([first.refused, locks(first), first.all.map(numberOf)], [null, 1, [3]]);
});

/** A stake of 100 sat locked with the wallet frame off, under order number `n`, its page gone before the entry; then the frame is on, and this tab has a pocket's phrase. */
async function beforeTheFrame(n, more = FRAME_ON) {
  const disk = store(); await join('pick', { disk, choice: order(100, n), closed: 'lock' }); assert.deepEqual(stakes(disk), ['100000']);
  if (more === FRAME_ON) disk.setItem('arena.player.seed', '0a'.repeat(32)); return disk;
}
const FRAME_ON = { frameSeed: F.seed }, keyOf = (n) => toHex(playerFor({ ...F.roundOf('updown'), id: F.fill(7) }, { seed: F.seed, curve: F.curve, order: n }).pubkey);

// WHAT IS TAKEN BACK OF AN ORDER THAT IS NOT PLACED IS WHAT ITS OWN PRESS MADE (order-not-placed-6086): never the kept order that this join sends beside it, whatever their numbers (kanban #7814)
test('#7814 an order refused beside a kept one made nothing, though the kept one goes in under the same number; the same order made the kept one\'s entry, noted before it is sent', async () => {
  const made = (got) => ((got.press.made || {}).entries || []), sent = (got) => got.all.map((e) => toHex(entryId(e)));
  for (const more of [{}, FRAME_ON]) for (const index of [0, 1]) {   // the number a tab opened anew counts to, and one the join gives up for the kept one's
    const name = `frame ${more === FRAME_ON ? 'on' : 'off'}, asked for as number ${index}`;
    for (const choice of [order(500, index), { chosen: { ...order(100, index).chosen, pick: 0 } }]) {
      const got = await join('pick', { disk: await beforeTheFrame(0, more), choice, ...more }); assert.match(got.shown, /belongs to your first choice/, name);
      assert.deepEqual([got.all.map((e) => toHex(e.playerPubkey)), locks(got), made(got)], [[keyOf(0)], 0, []], name);
    }
    const same = await join('pick', { disk: await beforeTheFrame(0, more), choice: order(100, index), closed: 'post', ...more }); assert.deepEqual([same.refused, locks(same), made(same)], [null, 0, sent(same)], name); assert.equal(made(same).length, 1, name);
  }
});

test('#7814 the wallet frame was switched on after the stake: the same press goes in on it, another one reads that the first choice stays, that one is sent, and nothing more is locked', async () => {
  for (const n of [0, 2]) {
    const disk = await beforeTheFrame(n), same = await join('pick', { disk, choice: order(100, 0), ...FRAME_ON }); onItsOwnLock(disk, same);
    assert.deepEqual([same.threw, same.refused, locks(same), same.all.map((e) => toHex(e.playerPubkey)), stakes(disk)], [null, null, 0, [keyOf(n)], ['100000']], `number ${n}, the same`);
    const other = await beforeTheFrame(n), got = await join('pick', { disk: other, choice: order(500, 0), ...FRAME_ON }); onItsOwnLock(other, got);
    assert.deepEqual([got.threw, locks(got), stakes(other)], [null, 0, ['100000']], `number ${n}, another`); assert.match(got.shown, /belongs to your first choice/, `number ${n}`);
    assert.deepEqual(got.all.map((e) => [toHex(e.playerPubkey), String(e.limitPrice)]), [[keyOf(n), '60000']], `number ${n}: the first one is sent, as it was said`);
    const read = await join('pick', { disk: other, choice: order(500, 0), ...FRAME_ON }); assert.equal(locks(read), 0); assert.match(read.shown, /Your stake went in with your entry\./, `number ${n}: nobody had said that it is in`);
    const next = await join('pick', { disk: other, choice: order(500, 0), ...FRAME_ON }); assert.deepEqual([next.refused, locks(next)], [null, 1], `number ${n}: then another one goes in`);
  }
});

test('#7814 the wallet frame was switched on while a stake was on its way: this tab\'s wallet, which cannot know it, is not asked and does not close it, and nothing more is locked', async () => {
  const { key, record } = KEPT.own.intent, disk = put(store({ 'arena.player.seed': '0a'.repeat(32) }), { key, record }, { atMs: Date.now() - 180000 }), was = disk.getItem(key), asked = [];
  const got = await join('pick', { disk, choice: order(100, 0), takeUp: async () => { asked.push(1); return 'none'; }, ...FRAME_ON });
  assert.deepEqual([locks(got), got.all, asked, disk.getItem(key)], [0, [], [], was]); assert.match(got.shown, CHECKED);
  assert.deepEqual([got.window.ARENA_STAKES(RID).map((l) => l.who === 'tab'), got.notices], [[false], []], 'nor is it for whoever asks next');
});
