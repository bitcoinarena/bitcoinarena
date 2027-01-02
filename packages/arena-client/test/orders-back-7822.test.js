// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GAME OPENED AGAIN LISTS THE PLAYER'S ORDERS: the tab was closed, the order's lock is still in this browser, and what it bought stands at the seats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as F from './entry-before-lock-fixture.mjs';
import { join, slice, store, RID } from './page-join-fixture.mjs';
import { keptLocks } from '../src/page-lock.js';
import { giveUpOrder, orderKeyOn } from '../src/kept-press.js';
import { stakesOf } from '../src/stakes.js';
import { framedPlayer } from '../src/pocket-lobby.js';
import { playerFor } from '../src/join.js';
import { marketForRound, pickRecord, orderPlacedSeats, ENTRY_WAIT_MS } from '../src/market.js';
import { orderAtSeats } from '../src/orders-back.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), FRAME = F.fill(9), OTHER = F.fill(8), HOUR = 3600000;
const kept = (disk) => JSON.stringify(Array.from({ length: disk.length }, (_, i) => [disk.key(i), disk.getItem(disk.key(i))]));
const pair = () => ({ pub: F.fill(0x54), pkcs8Hex: '54' });
/** One order placed by the real join, up to its lock's record. `frameSeed`: with the wallet frame on. */
async function placed(frameSeed, disk = store()) {
  const got = await join('pick', { disk, frameSeed, choice: { chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: '100000', orderIndex: 0 } }, takeUp: async () => 'none', listed: true, more: { ARENA_ORDER_SESSION_KEY: async () => pair() } });
  assert.equal(got.threw, null); const e = got.all[0], id = toHex(entryId(e)), lock = keptLocks(disk, RID).find((l) => l.record.entry === id);
  assert.equal(lock.state, 'committed'); return { disk, e, id, lock, round: got.window.ARENA_LOBBY_ROWS[0].contract };
}
/** What the seats answer: `cancel` one seat's word on a cancel, `entry` the bytes it hands out. */
const seatsOf = ({ e, id }, { cancel = () => ({ held: false, cancelled: false }), entry = () => encodeEntryContract(e), gone = () => false, log = [] } = {}) => async (u, o = {}) => {
  const url = new URL(u), i = SEATS.indexOf(url.origin); log.push([o.method || 'GET', url.pathname]);
  if (gone(i)) throw new TypeError('Failed to fetch');
  if (url.pathname === '/entry') { const b = entry(i); return { ok: !!b, status: b ? 200 : 404, arrayBuffer: async () => Uint8Array.from(b || []).buffer }; }
  const c = cancel(i); return { ok: !!c, status: c ? 200 : 404, json: async () => ({ entry: id, ...c }) };
};
/** The page opened again in a new tab: its own reading of the stakes and its own order acts. `wallet` the tab's seed, `frame` the wallet frame's. -> what the game was handed and what the player reads. */
async function opened({ disk, round }, fetch, { wallet = F.seed, frame = null, closeMs = Date.now() + HOUR, listens = true, during = null, times = 1, tab = false, pocket = undefined } = {}) {
  const handed = [], said = [], picks = [], w = {}, session = store({ 'arena.player.seed': toHex(wallet) });
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: session, Date, Promise, setTimeout, clearTimeout, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, fetch,
    vault: () => disk, ARENA_BROWSER_STORE: () => disk, readPicks: () => picks, rememberPick: (x) => picks.push(JSON.parse(JSON.stringify(x))), ARENA_ENTRY_ENDS: () => closeMs, ARENA_LOBBY_ROWS: [{ id: RID, contract: round }],
    ARENA_POCKET: pocket !== undefined ? pocket : frame && { framedKeys: async () => true, key: async (_, order) => ({ ok: true, order, player: toHex(playerFor({ ...round, id: fromHex(RID) }, { seed: frame, curve: F.curve, order }).pubkey) }) },
    ARENA_PLAY_FRAME_AT: { round: RID }, ARENA_PLAY_FRAME_ORDER: (o) => { if (listens) handed.push(JSON.parse(JSON.stringify(o))); return listens; }, ARENA_HOSTED_SAY: (title, lines) => said.push([title, ...lines].join(' ')),
    ARENACLIENT: { fromHex, toHex, keptLocks, orderKeyOn, giveUpOrder, stakesOf, marketForRound, pickRecord, framedPlayer, encodeRoundContract: () => new Uint8Array(1), ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: SEATS.map((origin) => ({ origin })) }),
      orderAtSeats: async (o) => { const got = await orderAtSeats({ ...o, fetcher: fetch }); if (during) await during(); return got; } } });
  vm.createContext(w);
  vm.runInContext(slice('    const seedTag = (x) =>', '    // A STAKE FOUND UNDER A KEY') + slice('    // THE 90 S RUN FROM THE JOIN', '    function openMoney('), w);
  const before = kept(disk); for (let i = 0; i < times; i++) await w.ARENA_ORDER_ACTS.listKept(RID);
  if (!during) assert.equal(kept(disk), before, 'nothing kept here is changed'); return tab ? picks : { handed, said };
}
const theOrder = ({ e, id }, cancelled = false) => [{ round: RID, entry: id, pick: e.pick, limitPrice: Number(e.limitPrice), expiry: Number(e.orderExpiryMs || 0n), stakeMsat: Number(e.stakeMsat), cancelled }];

for (const [name, frameSeed] of [['the wallet frame on', FRAME], ['no wallet frame', null]]) {
  test(`${name}: an order placed before the tab was closed is listed again, by reading alone`, async () => {
    const p = await placed(frameSeed), log = [], got = await opened(p, seatsOf(p, { log }), { frame: frameSeed });
    assert.deepEqual(got, { handed: theOrder(p), said: [] }); assert.ok(log.length && log.every(([m]) => m === 'GET'), 'nothing is sent');
  });
  test(`${name}: a cancelled one is listed as cancelled`, async () => {
    const p = await placed(frameSeed), got = await opened(p, seatsOf(p, { cancel: () => ({ held: true, cancelled: true }) }), { frame: frameSeed });
    assert.deepEqual(got, { handed: theOrder(p, true), said: [] });
  });
  test(`${name}: another wallet of this browser is shown nothing of it, and the seats are not asked`, async () => {
    const p = await placed(frameSeed), log = [], got = await opened(p, seatsOf(p, { log }), { frame: frameSeed && OTHER, wallet: OTHER });
    assert.deepEqual([got, log], [{ handed: [], said: [] }, []]);
  });
  test(`${name}: no seat answers: the player reads that an order was placed, and nothing is listed`, async () => {
    const p = await placed(frameSeed), got = await opened(p, seatsOf(p, { gone: () => true }), { frame: frameSeed });
    assert.deepEqual(got.handed, []); assert.equal(got.said.length, 1); assert.match(got.said[0], /^You already placed an order in this round /);
  });
}
test('the frame of another wallet under the same tab seed is shown nothing', async () => {
  const p = await placed(FRAME); assert.deepEqual(await opened(p, seatsOf(p), { frame: OTHER }), { handed: [], said: [] });
});
test('a cancel that no batch carries yet counts, and one seat alone cannot cancel or revive an order', async () => {
  const p = await placed(null), read = async (cancel) => (await opened(p, seatsOf(p, { cancel }))).handed.map((o) => o.cancelled), yes = { held: true, cancelled: false }, no = { held: false, cancelled: false };
  assert.deepEqual(await read(() => yes), [true]); assert.deepEqual(await read((i) => (i < 2 ? yes : no)), [false]); assert.deepEqual(await read((i) => (i < 2 ? no : yes)), [true]);
});
test('too few seats say whether it is cancelled: not listed as open', async () => {
  const p = await placed(null), got = await opened(p, seatsOf(p, { cancel: (i) => (i < 2 ? { held: false, cancelled: false } : null) })); assert.deepEqual(got.handed, []); assert.equal(got.said.length, 1);
});
test('a seat that lies: another order\'s bytes are not taken, the next seat\'s are', async () => {
  const p = await placed(null), lie = encodeEntryContract({ ...p.e, limitPrice: Number(p.e.limitPrice) + 1000 });
  assert.deepEqual((await opened(p, seatsOf(p, { entry: (i) => (i < 6 ? lie : encodeEntryContract(p.e)) }))).handed, theOrder(p));
  const all = await opened(p, seatsOf(p, { entry: () => lie })); assert.deepEqual(all.handed, []); assert.equal(all.said.length, 1);
});
test('an order given up while the seats are read is not listed', async () => {
  const p = await placed(null), got = await opened(p, seatsOf(p), { during: () => giveUpOrder(p.disk, p.id, { round: RID, index: 0, why: 'x', closeMs: Date.now() + HOUR, nodes: [], state: 'open' }) }); assert.deepEqual(got, { handed: [], said: [] });
});
test('a round that is closed: its order is listed, and without the seats nothing is said', async () => {
  const p = await placed(null), closeMs = Date.now() - 1000; assert.deepEqual((await opened(p, seatsOf(p), { closeMs })).handed, theOrder(p)); assert.deepEqual((await opened(p, seatsOf(p, { gone: () => true }), { closeMs })).said, []);
});
for (const cancelled of [false, true]) test(`a listed order${cancelled ? ', cancelled,' : ''} is in the tab's own records once, so that its Cancel and Sell are taken; its key is not copied`, async () => {
  const p = await placed(FRAME), picks = await opened(p, seatsOf(p, { cancel: () => ({ held: cancelled, cancelled }) }), { frame: FRAME, tab: true, times: 2 }), [{ order, ...own }] = picks;
  assert.equal(picks.length, 1); assert.deepEqual([own.roundIdHex, own.entryIdHex, own.pick, own.stakeMsat, own.nodes, own.named], [RID, p.id, p.e.pick, String(p.e.stakeMsat), SEATS, true]);
  assert.deepEqual([order.index, order.limitPrice, order.restored, !!order.cancelled, order.sessionKeyPkcs8], [0, Number(p.e.limitPrice), true, cancelled, null]);
});
test('a frame that cannot take the order, or no seat that answers: nothing is written to the tab\'s records', async () => {
  const p = await placed(null); assert.deepEqual(await opened(p, seatsOf(p), { listens: false, tab: true }), []); assert.deepEqual(await opened(p, seatsOf(p, { gone: () => true }), { tab: true }), []);
});
test('a framed order and no wallet that can be asked: the player reads that one was placed, not that it is his, and the seats are not asked', async () => {
  const p = await placed(FRAME), log = [], refuses = { key: async () => ({ ok: false, why: 'your wallet is not connected' }) };
  for (const pocket of [null, refuses]) for (const wallet of [F.seed, OTHER]) { const got = await opened(p, seatsOf(p, { log }), { pocket, wallet }); assert.deepEqual([got.handed, log], [[], []]); assert.equal(got.said.length, 1); assert.match(got.said[0], /^An order was already placed in this round .* If it is yours, /); }
  assert.deepEqual((await opened(p, seatsOf(p), { pocket: null, closeMs: Date.now() - 1000 })).said, [], 'not of a closed round');
});
test('a lock whose record names no wallet, but its collect note the wallet frame: listed for that wallet, nothing for another one', async () => {
  const p = await placed(FRAME), k = `arena.lock.saved.${RID}.${p.lock.player16}`, { owner, ...rest } = JSON.parse(p.disk.getItem(k)); assert.equal(owner.framed, true); p.disk.setItem(k, JSON.stringify(rest));
  p.disk.setItem(`arena.collect.${RID}.${toHex(F.seed).slice(0, 16)}`, JSON.stringify({ stakeLock: { outpoint: `${rest.outpoint.txid}:${rest.outpoint.outIdx}` }, order: 0, framed: true }));
  assert.deepEqual(await opened(p, seatsOf(p), { frame: OTHER }), { handed: [], said: [] }); assert.deepEqual((await opened(p, seatsOf(p), { frame: FRAME })).handed, theOrder(p));
});
