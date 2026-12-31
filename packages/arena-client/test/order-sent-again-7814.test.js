// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER WHOSE ENTRY IS OUT, PRESSED AGAIN (kanban #7814): the same entry is sent once more. What the seats say to that says nothing sure of the first time, so the page neither calls it
// refused nor takes it back. The page's own order step and join, over a record as a closed page leaves it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID } from './page-join-fixture.mjs';
import { orderPlacedSeats, ENTRY_WAIT_MS } from '../src/market.js';
import { keptLocks } from '../src/page-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ENTRY_NOT_FINISHED, goneOnWords, stakesOf } from '../src/stakes.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const order = (sats) => ({ chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: String(sats * 1000), orderIndex: 0 } });

/** The page's own order step and what takes an order back, with its join: `cancels`, the entries the seats are asked to cancel. */
function orders(disk, more, client = {}) {
  const at = (text) => { const i = PAGE.indexOf(text); assert.ok(i > 0, text); return i; }, cancels = [], w = { cancels, all: [], moved: [], ARENA_LOBBY_ROWS: [{ id: RID, joinable: true, entryCloseMs: Date.now() + 600000 }] }, seats = [1, 2, 3, 4].map((i) => `https://s${i}.example`);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: disk, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto, ARENA_BROWSER_STORE: () => null, readPicks: () => [], rememberPick() {}, confirmLobbyFor: async () => {},
    ARENA_STAKES: (id) => stakesOf(disk, id, { tab16: disk.getItem('arena.player.seed').slice(0, 16) }),
    ARENACLIENT: { goneOnWords, ENTRY_NOT_FINISHED, confirmOrderMost: () => 51, ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: seats.map((origin) => ({ origin })) }), ...client },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ positions: [] }) }) });
  w.ARENA_LOBBY_ACT = { join(round, { press: own }) { const j = w.ARENA_JOIN = own.join = { state: 'joining', round };
    join('pick', { disk, own, more: { ARENA_ORDER_ACTS: w.ARENA_ORDER_ACTS }, ...more }).then((got) => { w.all.push(...got.all); w.moved.push(...got.moved); w.reads = got.shown; j.state = got.refused ? 'refused' : 'picked'; j.why = own.refused; }); return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(at('    // THE 90 S RUN FROM THE JOIN'), at('    function openMoney(')), w);
  w.ARENA_ORDER_ACTS.cancel = async (entry) => { cancels.push(entry); return { ok: true, seats: [] }; };
  w.order = (sats, side = 0) => w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: RID, side, price: F.WAYS.pick.choice.chosen.limitPrice, size: 100, costSats: sats, expiry: 0 }, { round: RID, game: 'g', hosters: seats.map((origin) => ({ origin })) });
  return w;
}

const side = F.WAYS.pick.choice.chosen.pick, LATE = [{ status: 400, why: 'that order\'s expiry has passed' }], HOLD = ['https://s1.example', 'https://s2.example', 'https://s3.example'];
const out = async () => { const disk = store({ 'arena.player.seed': toHex(F.seed) }); await join('pick', { disk, choice: order(100), closed: 'post' }); return disk; };
const stake = (disk) => stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16) })[0];
// A seat refuses an order whose expiry has passed, also one it holds (round.js:1070)
test('control: before it is sent again the entry is out, with its press and key', async () => { const l = stake(await out()); assert.deepEqual([l.row, l.press.over, !!l.press.key], [5, undefined, true]); });
test('a press: the same order sent again and refused by every seat as expired, while seats hold the first: it is not called refused, and its press stays', async () => {
  const disk = await out(), w = orders(disk, { answers: LATE, heldBy: HOLD }), got = await w.order(100, side); await new Promise((go) => setTimeout(go, 400)); const l = stake(disk);
  assert.equal(w.all.length, 1, 'it was sent again');
  assert.doesNotMatch(got.why + w.reads, /seats refused your entry/i); });
test('a press: the record', async () => { const disk = await out(), w = orders(disk, { answers: LATE, heldBy: HOLD }); await w.order(100, side); await new Promise((go) => setTimeout(go, 400)); const l = stake(disk); assert.deepEqual([l.press.over, !!l.press.key], [undefined, true]); });
test('by itself after a reload: the same', async () => {
  const disk = await out(), got = await join('pick', { disk, address: true, answers: LATE, heldBy: HOLD }), l = stake(disk);
  assert.equal(got.all.length, 1, 'it was sent again');
  assert.deepEqual([l.press.over, !!l.press.key], [undefined, true]); assert.doesNotMatch(String(got.shown), /seats refused your entry/i); });
// The order line above the game (refusedWords) in the unclear case
test('no answer to the order sent again: neither the game nor the order line says that it did not go in', async () => {
  const disk = await out(), w = orders(disk, { answers: [{ status: 0, why: 'The operation was aborted due to timeout' }] }), got = await w.order(100, side); await new Promise((go) => setTimeout(go, 400));
  assert.doesNotMatch(got.why, /did not go in/i, 'the game'); assert.doesNotMatch(w.reads, /did not go in/i, 'the order line');
  assert.deepEqual([w.all.length, w.cancels], [1, []], 'an earlier press made that entry: this one does not take it back'); });
test('sent again and answered "round full", and the seats hold it: the game hears that it is in', async () => {
  const disk = await out(), asked = [], w = orders(disk, { answers: LATE, heldBy: HOLD }, { joinSaidRoundFull: () => true, ownEntrySeated: async ({ entryIds }) => { asked.push(...entryIds); return entryIds.length ? { entryId: entryIds[0], heldBy: HOLD } : null; } }), named = keptLocks(disk, RID)[0].record.entry, got = await w.order(100, side);
  assert.deepEqual([asked, got.ok, got.result && got.result.entry, w.cancels], [[named], true, named, []]); });
