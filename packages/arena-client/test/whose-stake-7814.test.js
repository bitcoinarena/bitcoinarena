// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE A KEPT STAKE IS (kanban #7814): the one rule, `stakeOwner` in stakes.js, and what a press does with its answers, over records as the page before this one wrote them: those name no owner
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID } from './page-join-fixture.mjs';
import { playerFor } from '../src/join.js';
import { orderPlacedSeats } from '../src/market.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { STAKE_FIND_MS, stakeOwner } from '../src/stakes.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const KEPT = JSON.parse(readFileSync(new URL('./fixtures/kept-before-the-press.json', import.meta.url), 'utf8')).own;
const SECOND = /A new one is a second stake\.$/, CHECKED = /still being checked: no second stake is sent/, POCKET = '0a'.repeat(32), AGED = STAKE_FIND_MS + 1000;
const order = (sats) => ({ chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: String(sats * 1000), orderIndex: 0 } });
const keyOf = (n, seed = F.seed) => toHex(playerFor({ ...F.roundOf('updown'), id: F.fill(7) }, { seed, curve: F.curve, order: n }).pubkey);
/** A stake of 100 sat under number `n` of the main wallet, its page long gone; this tab has a pocket's phrase, unless `mine`. */
function kept(state, n, { note = false, ageMs = 180000, change = {}, mine = false, seed = F.seed } = {}) {
  const intent = state === 'intent', disk = store(mine ? {} : { 'arena.player.seed': POCKET }), record = { ...(intent ? KEPT.intent : KEPT.saved).record, ...(intent ? {} : { state }), atMs: Date.now() - ageMs, ...change };
  const key = `arena.lock.${intent ? 'intent' : 'saved'}.${RID}.${keyOf(n, seed).slice(0, 16)}`; disk.setItem(key, JSON.stringify(record));
  if (note) disk.setItem(`arena.collect.${RID}.${toHex(F.seed).slice(0, 16)}${n ? `.o${n}` : ''}`, JSON.stringify({ stakeLock: { outpoint: `${record.outpoint.txid}:${record.outpoint.outIdx}` }, order: n, framed: false }));
  return { disk, key, was: disk.getItem(key) };
}
/** One press: how many locks, on which keys an entry went out, what the player reads, and whether this tab's pocket was asked. */
async function press(disk, sats, more = {}) {
  let asked = 0; const got = await join('pick', { disk, choice: order(sats), takeUp: async () => { asked++; return 'none'; }, ...more });
  assert.equal(got.threw, null); return { locks: got.moved.filter((m) => m === 'LOCK').length, on: got.all.map((e) => toHex(e.playerPubkey)), stakes: got.all.map((e) => Number(e.stakeMsat) / 1000), reads: got.shown, asked, got };
}
const secondOnlyOnceRead = async (disk, sats, more, name) => {
  const first = await press(disk, sats, more); assert.deepEqual([first.locks, first.on, first.asked], [0, [], 0], name); assert.match(first.reads, SECOND, name);
  const next = await press(disk, sats, more); assert.deepEqual([next.locks, next.stakes, next.reads, next.asked], [1, [sats], null, 0], name);
};
const FRAME = { frameSeed: F.seed };

test('#7814 the rule: who, under which number, whether this tab\'s wallet may be asked, and whether nobody can say', () => {
  const T = '01'.repeat(8), K = '02'.repeat(8), Z = '03'.repeat(8), at = (o) => { const x = stakeOwner({ tab16: T, kept16: [K], ...o }); return [x.who, x.order, x.ask, x.unclear]; };
  for (const [name, asked, want] of [
    ['the frame\'s key of number 2 is that very key', { order: 2, frame: true }, ['tab', 2, false, false]],
    ['this tab\'s own key, no frame', { order: 2 }, ['tab', 2, true, false]],
    ['no owner and no key', {}, ['away', 0, true, true]], ['the same with the frame on', { frame: true }, ['away', 0, false, true]],
    ['made through the frame', { owner: { wallet: T, order: 1, framed: true }, frame: true }, ['tab', 1, true, false]], ['the same from another tab, whose own wallet alone can know of it', { owner: { wallet: Z, order: 1, framed: true }, frame: true }, ['tab', 1, false, false]], ['the same, no frame now', { owner: { wallet: Z, order: 1, framed: true } }, ['frame', 1, false, false]],
    ['made by the main wallet, found under the frame\'s key', { owner: { wallet: Z, order: 1 }, order: 1, frame: true }, ['tab', 1, false, false]],
    ['made by this tab\'s own wallet', { owner: { wallet: T, order: 1 } }, ['tab', 1, true, false]], ['the same, the frame on now', { owner: { wallet: T, order: 1 }, frame: true }, ['tab', 1, false, false]],
    ['another wallet kept here', { owner: { wallet: K, order: 3 } }, ['kept', 3, false, false]], ['another account\'s', { owner: { wallet: Z, order: 3 } }, ['away', 3, false, false]],
  ]) assert.deepEqual(at(asked), want, name);
});

test('#7814 locked with the frame off, pressed with the frame on: an order of its amount goes out on it, for one of another amount nothing is locked for ten minutes, then only once the player has read that it is a second stake; the pocket is never asked', async () => {
  for (const state of ['submitted', 'accepted']) for (const n of [0, 1, 2]) for (const note of [false, true]) {
    const name = `${state}, number ${n}, ${note ? 'with' : 'without'} its collect note`, same = await press(kept(state, n, { note }).disk, 100, FRAME);
    assert.deepEqual([same.locks, same.on, same.stakes, same.reads, same.asked], [0, [keyOf(n)], [100], null, 0], name);
    const young = await press(kept(state, n, { note }).disk, 500, FRAME); assert.deepEqual([young.locks, young.on, young.asked], [0, [], 0], name); assert.match(young.reads, /still being placed\. Nothing was locked for this one/, name);
    await secondOnlyOnceRead(kept(state, n, { note, ageMs: AGED }).disk, 500, FRAME, name);
  }
});

test('#7814 a press refused beside such a stake made nothing, though its number is the kept one\'s, which the record does not name; the next one, of its amount, made the entry that goes out on it', async () => {
  const made = ({ got }) => ((got.press.made || {}).entries || []).length;
  for (const more of [FRAME, {}]) for (const n of [0, 1, 2]) {
    const { disk } = kept('accepted', n, { ageMs: AGED }), asks = (sats, orderIndex) => press(disk, sats, { ...more, choice: { chosen: { ...order(sats).chosen, orderIndex } } });
    const other = await asks(500, n), same = await asks(100, n + 1), name = `number ${n}, frame ${more === FRAME ? 'on' : 'off'}`;
    assert.deepEqual([other.locks, other.on, made(other)], [0, [], 0], name); assert.match(other.reads, SECOND, name); assert.deepEqual([same.locks, same.on, made(same)], [0, [keyOf(n)], 1], name);
  }
});

/** The page's own order step and what takes an order back, with its join: `cancels`, the entries the seats are asked to cancel. */
function orders(disk, more) {
  const at = (text) => { const i = PAGE.indexOf(text); assert.ok(i > 0, text); return i; }, cancels = [], w = { cancels, all: [], ARENA_LOBBY_ROWS: [{ id: RID, joinable: true, entryCloseMs: Date.now() + 600000 }] }, seats = [1, 2, 3, 4].map((i) => `https://s${i}.example`);
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: disk, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto, ARENA_BROWSER_STORE: () => null, readPicks: () => [], rememberPick() {}, confirmLobbyFor: async () => {},
    ARENACLIENT: { confirmOrderMost: () => 51, orderPlacedSeats, handoffRecordOf: () => ({ hosters: seats.map((origin) => ({ origin })) }) },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ positions: [] }) }) });
  w.ARENA_LOBBY_ACT = { join(round, { press: own }) { const j = w.ARENA_JOIN = own.join = { state: 'joining', round };
    join('pick', { disk, own, more: { ARENA_ORDER_ACTS: w.ARENA_ORDER_ACTS }, ...more }).then((got) => { w.all.push(...got.all); j.state = got.refused ? 'refused' : 'picked'; j.why = own.refused; }); return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(at('    // THE 90 S RUN FROM THE JOIN'), at('    function openMoney(')), w);
  w.ARENA_ORDER_ACTS.cancel = async (entry) => { cancels.push(entry); return { ok: true, seats: [] }; };
  w.order = (sats) => w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: RID, side: 0, price: F.WAYS.pick.choice.chosen.limitPrice, size: 100, costSats: sats, expiry: 0 }, { round: RID, game: 'g', hosters: seats.map((origin) => ({ origin })) });
  return w;
}
test('#7814 the order step with its join: a press is refused beside such a stake, and the order of its amount after it goes out on the stake and stays: nobody takes it back', async () => {
  for (const more of [FRAME, {}]) for (const n of [0, 1]) {
    const name = `number ${n}, frame ${more === FRAME ? 'on' : 'off'}`, { disk } = kept('accepted', n, { ageMs: AGED }); disk.setItem(`arena.order.next.${RID}`, String(n)); const w = orders(disk, more);
    const other = await w.order(500); assert.equal(other.ok, false, name); assert.match(other.why, SECOND, name);
    await w.order(100); await new Promise((go) => setTimeout(go, 400));
    assert.deepEqual([w.all.map((e) => toHex(e.playerPubkey)), w.cancels], [[keyOf(n)], []], name);
  }
});

test('#7814 the order step with its join: a press of another amount is refused beside a stake kept with its press, whose order goes in and stays, whether the press asked for its number or for another', async () => {
  for (const more of [FRAME, {}]) for (const next of [0, 1]) {
    const name = `next number ${next}, frame ${more === FRAME ? 'on' : 'off'}`, disk = store(); await join('pick', { disk, choice: order(100), closed: 'lock' }); if (more === FRAME) disk.setItem('arena.player.seed', POCKET); disk.setItem(`arena.order.next.${RID}`, String(next));
    const w = orders(disk, more), got = await w.order(500); assert.equal(got.ok, false, name); assert.match(got.why, /belongs to your first choice/, name); await new Promise((go) => setTimeout(go, 400));
    assert.deepEqual([w.all.map((e) => toHex(e.playerPubkey)), w.cancels], [[keyOf(0)], []], name);
  }
});

test('#7814 an open hand-over from before the frame: this tab\'s pocket cannot know it, is not asked and closes nothing; nothing is locked while it is looked for, then only once read', async () => {
  for (const n of [0, 1, 2]) for (const sats of [100, 500]) {
    const name = `number ${n}, ${sats} sat`, { disk, key, was } = kept('intent', n), got = await press(disk, sats, FRAME);
    assert.deepEqual([got.locks, got.on, got.asked, disk.getItem(key)], [0, [], 0, was], name); assert.match(got.reads, CHECKED, name);
    await secondOnlyOnceRead(kept('intent', n, { ageMs: AGED }).disk, sats, FRAME, name);
  }
});

test('#7814 no owner and no key that is this player\'s: no stake is locked before the player has read that it is a second one; what another account read does not count', async () => {
  const seed = F.fill(6);
  for (const [state, ageMs] of [['submitted', 1000], ['accepted', 1000], ['intent', 1000], ['intent', AGED]]) for (const more of [FRAME, {}]) await secondOnlyOnceRead(kept(state, 1, { ageMs, seed }).disk, 100, more, `${state}, ${ageMs} ms old, frame ${more === FRAME ? 'on' : 'off'}`);
  await secondOnlyOnceRead(kept('accepted', 40).disk, 100, FRAME, 'a number the frame is not asked for');
  const { disk } = kept('accepted', 1, { seed, ageMs: AGED }); await secondOnlyOnceRead(disk, 100, {}, 'a stranger first'); disk.setItem('arena.player.seed', '0b'.repeat(32));
  const owner = await press(disk, 500, { frameSeed: seed }); assert.deepEqual([owner.locks, owner.on], [0, []]); assert.match(owner.reads, SECOND, 'its own player still reads it');
});

test('#7814 an amount that cannot be read or is missing throws nowhere: no order goes out on that stake, and the player reads that a new one is a second stake; nor does another account\'s stand in the way', async () => {
  const r = KEPT.saved.record, bad = { 'no number': { stakeMsat: 'abc' }, 'a fraction': { stakeMsat: '100.5' }, 'below nothing': { stakeMsat: '-1000' }, 'the lock\'s': { stakeMsat: undefined, fields: { ...r.fields, amountMsat: 'abc' } }, 'missing': { stakeMsat: undefined, fields: { ...r.fields, amountMsat: undefined } },
    'the fee\'s': { stakeMsat: undefined, feeLock: {} }, 'a gift\'s': { stakeMsat: undefined, donations: [null] }, 'the gifts\'': { stakeMsat: undefined, donations: 'bad' } };
  for (const [name, change] of Object.entries(bad)) { await secondOnlyOnceRead(kept('accepted', 0, { change, mine: true }).disk, 100, {}, name); await secondOnlyOnceRead(kept('accepted', 1, { change }).disk, 100, FRAME, name + ', frame on'); }
  const { disk } = kept('accepted', 1, { change: { stakeMsat: 'abc', owner: { wallet: '0b'.repeat(8), order: 1, framed: false } } }), got = await press(disk, 100); assert.deepEqual([got.locks, got.stakes, got.reads], [1, [100], null], 'another account\'s');
});
