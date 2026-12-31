// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER SAID TO BE NOT PLACED STAYS CANCELLED IN EVERY TAB (kanban #7814, model spec/tla/cancelled-stays): the tab that said so, a second tab, and one closed and opened again, which has
// nothing but the browser's storage. The page's own confirmation, order acts and join over the real lock records; the seats and the wallet are stubs that count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync, verify } from 'node:crypto';
import * as F from './entry-before-lock-fixture.mjs';
import { inTabs, join, store, RID, PAGE } from './page-join-fixture.mjs';
import * as K from '../src/kept-press.js';
import { goneOnWords, ENTRY_NOT_FINISHED, ORDER_NOT_IN, refusalParts, STAKE_FIND_MS, stakesOf, stakeWords } from '../src/stakes.js';
import { keptLocks, onLockRecord, seatCommittedLock } from '../src/page-lock.js';
import { orderCancelId, orderPlacedSeats, ENTRY_WAIT_MS, submitPick } from '../src/market.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { tabSeed } from '../src/join.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const TEXT = readFileSync(PAGE, 'utf8'), SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), sleep = (ms) => new Promise((go) => setTimeout(go, ms));
const pair = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKey, pub: new Uint8Array(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')), pkcs8Hex: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex') }; };
const OWN = pair(), OTHER = pair(), KEYS = { ARENA_ORDER_SESSION_KEY: async () => OWN }, NONE = [{ status: 0, why: 'The operation was aborted due to timeout' }];
const choice = { chosen: { ...F.WAYS.pick.choice.chosen, stakeMsat: '100000', orderIndex: 0 } }, PRESS = { choice, takeUp: async () => 'none', more: KEYS };

/** One tab of the browser `disk`: the page's order step and what takes an order back; `session` is the tab's own. A press runs the real join. */
const tabs = [];
function tab(disk, { session = store({ 'arena.player.seed': '0a'.repeat(32) }), seat = () => 202, book = () => [], answers = NONE, key = OTHER, more = {}, press = {}, times = 1 } = {}) {
  const at = (text) => { const i = TEXT.indexOf(text); assert.ok(i > 0, text); return i; }, w = { session, seat, book, cancels: [], told: [], sent: [], picks: [], ARENA_LOBBY_ROWS: [{ id: RID, joinable: true, entryCloseMs: Date.now() + 600000 }] };
  const t0 = Date.now(); Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: session, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math, Set, Map, Uint8Array, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto,
    ARENA_BROWSER_STORE: () => disk, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, ARENA_ORDER_SESSION_KEY: async () => key, ARENA_HOSTED_SAY: (t, l) => w.told.push([t, ...l].join(' ')),
    ARENA_STAKES: (id) => stakesOf(disk, id, { tab16: toHex(F.seed).slice(0, 16) }), ARENA_STAKE_WORDS: (id, said) => stakeWords(w.ARENA_STAKES(id), said),
    ...(times === 1 ? {} : { Date: class extends Date { static now() { return t0 + (Date.now() - t0) * times; } }, setTimeout: (f, ms) => setTimeout(f, ms / times) }),   // its clock runs faster
    ARENACLIENT: { ...K, ORDER_NOT_IN, refusalParts, ...more, keptLocks, goneOnWords, ENTRY_NOT_FINISHED, confirmOrderMost: () => 51, fromHex, toHex, tabSeed, orderCancelId, ENTRY_WAIT_MS, orderPlacedSeats, handoffRecordOf: () => ({ hosters: SEATS.map((origin) => ({ origin })) }) },
    fetch: async (u, o) => { const x = new URL(u); if (x.pathname === '/book') return { ok: true, status: 200, json: async () => ({ positions: w.book() }) };
      const entry = x.searchParams.get('entry'), status = w.seat(x.origin); w.cancels.push({ at: x.origin, entry, good: verify(null, orderCancelId({ roundId: fromHex(RID), entryId: fromHex(entry) }), OWN.publicKey, o.body) });
      return { status, ok: status < 300, text: async () => (status === 404 ? 'this node holds no such entry' : '') }; } });
  w.ARENA_LOBBY_ACT = { join(round, { press: own }) { const j = w.ARENA_JOIN = own.join = { state: 'joining', round };
    join('pick', { disk, own, answers, takeUp: async () => 'none', ...press, more: { ...KEYS, ARENA_ORDER_ACTS: w.ARENA_ORDER_ACTS } }).then((got) => { w.sent.push(...got.all); j.state = got.refused ? 'refused' : 'picked'; j.why = own.refused; w.got = got; }); return true; } };
  vm.createContext(w); vm.runInContext(TEXT.slice(at('    // THE 90 S RUN FROM THE JOIN'), at('    function openMoney(')), w); tabs.push(w);
  w.order = (sats = 100) => w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: RID, side: F.WAYS.pick.choice.chosen.pick, price: F.WAYS.pick.choice.chosen.limitPrice, size: 100, costSats: sats, expiry: 0 }, { round: RID, game: 'g', hosters: SEATS.map((origin) => ({ origin })) });
  return w;
}
test.after(() => { for (const w of tabs) { w.seat = () => 202; w.book = () => w.cancels.map((c) => ({ entry: c.entry, shares: [0, 0], cancelled: true })); } });
/** The browser after a tab said of its order that it is not placed, with no seat taking the cancel yet. */
async function givenUp(more = {}) {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), first = tab(disk, { seat: () => 503, ...more }), got = await first.order(), [{ record }] = keptLocks(disk, RID); for (let i = 0; i < 100 && !first.got; i++) await sleep(50);   // its join has ended
 
  return { disk, first, got, entry: record.entry, lock: () => keptLocks(disk, RID)[0] };
}

test('the word is on the lock\'s record, with the order\'s key, by the time the game hears "not placed"', async () => {
  const { got, lock, entry, first } = await givenUp(); assert.equal(got.ok, false); assert.equal(first.sent.length, 1, 'it went out once');
  const { record, state } = lock(); assert.notEqual(state, 'committed'); assert.equal(record.givenUp && record.givenUp.state, 'open'); assert.equal(record.press, undefined, 'nothing is left to send'); assert.equal(K.orderKeyOn(record), OWN.pkcs8Hex); assert.equal(toHex(entryId(first.sent[0])), entry);
});
test('a lock record that takes a while to write: the game hears "not placed" only once the word is on it', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), w = tab(disk, { more: { giveUpOrder: async (...a) => { await sleep(150); return K.giveUpOrder(...a); } } });
  const got = await w.order(); assert.equal(got.ok, false); assert.equal(keptLocks(disk, RID)[0].record.givenUp.state, 'open');
});
test('given up in another tab between its signature and its post: the join sends nothing, and does not say that it is in', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), late = (made) => K.giveUpOrder(disk, made.entries[0], { round: RID, index: 0, why: 'x', closeMs: Date.now() + 600000, nodes: SEATS, state: 'open' });
  const got = await join('pick', { disk, ...PRESS, more: { ...KEYS, ARENA_ORDER_ACTS: { late } } });
  assert.deepEqual([got.threw, got.all.length, got.moved.filter((m) => m === 'LOCK').length], [null, 0, 1]); assert.match(got.refused, /was not placed, and it is being cancelled/); assert.equal(got.press.picked, undefined);
});
test('the lobby goes on with a kept order by itself, but not with one that was given up', async () => {
  const { disk, lock } = await givenUp(), before = performance.timeOrigin - 1000, open = (change) => { disk.setItem(lock().key, JSON.stringify({ ...lock().record, atMs: before, pressedMs: before, ...change })); return join('pick', { disk, lobby: true, more: KEYS }); };
  const got = await open({}); assert.deepEqual([got.threw, got.all.length, got.notices, got.steps], [null, 0, [], []]);
  const own = store({ 'arena.player.seed': toHex(F.seed) }); await join('pick', { disk: own, choice, closed: 'post', more: KEYS }); const [k] = keptLocks(own, RID); own.setItem(k.key, JSON.stringify({ ...k.record, atMs: before, pressedMs: before }));
  assert.equal((await join('pick', { disk: own, lobby: true, more: KEYS })).all.length, 1, 'the control');
});
test('the round\'s own address opens the round as for anybody once its order was given up; a kept order goes in by the address', async () => {
  const { disk, lock } = await givenUp(), dead = stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16) }), back = (disk.setItem(lock().key, JSON.stringify({ ...lock().record, givenUp: { ...lock().record.givenUp, state: 'back' } })), stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16) }));
  const at = TEXT.indexOf('    async function heldRoundLink() {'), run = async (stakes) => { let asked = 0; const w = { ARENA_LINK_CONSENT: RID, ARENA_STAKES: () => stakes };
    await new Function('window', 'location', 'ARENACLIENT', TEXT.slice(at, TEXT.indexOf('      let startMs = NaN', at)) + '}\nreturn heldRoundLink();')(w, { search: `?round=${RID}&play=1` }, { lobbyQuery: () => { asked++; return null; } }); return asked; };
  assert.deepEqual([await run([{ press: { way: 'pick' }, row: 5 }]), await run(dead), await run(back)], [0, 1, 1]);
});
test('another tab opened on the round sends it no more, and says that it is being cancelled', async () => {
  const { disk } = await givenUp(), got = await join('pick', { disk, address: true, more: KEYS });
  assert.deepEqual([got.threw, got.all.length, got.moved.includes('LOCK')], [null, 0, false]); assert.match(got.shown, /was not placed, and it is being cancelled/); assert.doesNotMatch(got.shown, /going in|went in|placed in/);
});
test('the same order pressed in another tab does not send it either, and locks no second stake beside it', async () => {
  const { disk } = await givenUp(), got = await join('pick', { disk, ...PRESS });
  assert.deepEqual([got.threw, got.all.length, got.moved.includes('LOCK')], [null, 0, false]); assert.match(got.refused, /was not placed, and it is being cancelled/);
});
test('a tab closed and opened again: nothing sends the order, and its cancel goes to the seats with the order\'s own key', async () => {
  const { disk, entry, lock } = await givenUp(), again = tab(disk, { seat: () => 503 }); await sleep(400);
  assert.ok(SEATS.every((s) => again.cancels.some((c) => c.at === s)), 'every seat of the round is asked'); assert.ok(again.cancels.every((c) => c.entry === entry && c.good)); assert.equal(lock().record.givenUp.state, 'open');
});
test('a yes that comes late does not make it an order that is in', async () => {
  const { disk, entry, lock, first } = await givenUp(), e = first.sent[0];
  await seatCommittedLock(disk, { roundId: fromHex(RID), playerPubkey: e.playerPubkey, entryId: fromHex(entry), outpoint: e.stakeLockOutpoint });
  assert.notEqual(lock().state, 'committed'); assert.ok(first.ARENA_STAKES(RID).every((l) => l.row !== 6));
});
test('its cancel is in the books: the next order goes in with a stake of its own, and no tab cancels it again', async () => {
  const { disk, entry, lock, first } = await givenUp({ seat: () => 202 }); first.book = () => [{ entry, shares: [0, 0], cancelled: true }];
  for (let i = 0; i < 40 && lock().record.givenUp.state !== 'back'; i++) await sleep(100);
  assert.equal(lock().record.givenUp.state, 'back'); const later = tab(disk); await sleep(300); assert.equal(later.cancels.length, 0);
  const got = await join('pick', { disk, ...PRESS }); assert.deepEqual([got.threw, got.refused, got.all.length, got.moved.filter((m) => m === 'LOCK').length], [null, null, 1, 1]); assert.notEqual(toHex(entryId(got.all[0])), entry);
});
test('it had traded before its cancel: the word goes from the lock, the order is in, and the player is told', async () => {
  const { disk, entry, lock, first } = await givenUp(), again = tab(disk, { book: () => [{ entry, shares: [165000, 0], cancelled: false }] }); await sleep(500);
  assert.equal(again.cancels.length, 0); assert.equal(again.told.length, 1); assert.match(again.told[0], /did go in/);
  assert.deepEqual([lock().state, lock().record.givenUp, lock().record.committedTo, K.orderKeyOn(lock().record)], ['committed', undefined, entry, OWN.pkcs8Hex]);
  await K.giveUpOrder(disk, entry, { round: RID, state: 'back' }); await K.giveUpOrder(disk, entry, { round: RID, state: 'open' }); assert.equal(lock().record.givenUp, undefined, 'the first tab\'s later word does not come back'); first.seat = () => 202;
});
test('what is said of it: nothing once its cancel is in the books, and never that it is in, also where the seats\' yes was noted before the word', async () => {
  const { disk, lock, entry } = await givenUp(), key = lock().key, of = (change) => { disk.setItem(key, JSON.stringify({ ...lock().record, ...change })); return stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16) })[0]; }, word = lock().record.givenUp;
  assert.deepEqual([of({ givenUp: { ...word, state: 'back' } }).second, of({ givenUp: { ...word, state: 'let go' } }).second], [false, true]);
  assert.notEqual(of({ givenUp: word, state: 'committed', committedTo: entry }).row, 6);
});
test('the player is held back no longer than before', async () => {
  const { disk } = await givenUp(), of = (nowMs) => stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16), nowMs })[0];
  assert.deepEqual([of(Date.now()).blocks, of(Date.now() + STAKE_FIND_MS + 1000).blocks], [true, false]);
});

// THE WORD IS WRITTEN LATE, OR DOES NOT FIT (model spec/tla/note-late)
const until = async (yes, ms = 6000) => { const end = Date.now() + ms; while (!yes() && Date.now() < end) await sleep(20); return yes(); };
/** A browser that is full from the moment the order is given up: a longer record is refused, one that is not longer fits. */
const full = (disk) => { const set = disk.setItem; disk.setItem = (k, v) => { if (k.startsWith('arena.lock.') && v.length > String(disk.getItem(k) || '').length) throw Object.assign(new Error('the quota has been exceeded'), { name: 'QuotaExceededError' }); return set(k, v); }; };
const long14 = Array.from({ length: 14 }, (_, i) => `https://seat-number-${i}.arena-nodes.example/s${i}/${'x'.repeat(60)}`);
test('the record with the word is shorter than before, also with 14 long seat addresses and the longest reason', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }); await join('pick', { disk, choice, closed: 'post', more: KEYS }); const [was] = keptLocks(disk, RID), before = disk.getItem(was.key).length;
  await K.giveUpOrder(disk, was.record.entry, { round: RID, index: 0, why: 'w'.repeat(200), closeMs: Date.now(), nodes: long14, state: 'open' });
  const after = disk.getItem(was.key).length; assert.equal(keptLocks(disk, RID)[0].record.givenUp.state, 'open'); assert.ok(after < before, `${before} characters before, ${after} after`);
});
test('the browser is full: the word is on the record all the same, and after a reload nothing is sent', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), w = tab(disk, { seat: () => 503, more: { giveUpOrder: (...a) => { full(disk); return K.giveUpOrder(...a); } } }), got = await w.order();
  assert.equal(got.ok, false); assert.equal(keptLocks(disk, RID)[0].record.givenUp?.state, 'open');
  const again = await join('pick', { disk, address: true, more: KEYS }); assert.deepEqual([again.threw, again.all.length], [null, 0]);
});
test('a write that fails is tried again, and until it stands the next order waits', async () => {
  let fails = 2; const disk = store({ 'arena.player.seed': toHex(F.seed) }), w = tab(disk, { times: 10, book: () => w.cancels.map((c) => ({ entry: c.entry, shares: [0, 0], cancelled: true })), more: { giveUpOrder: async (...a) => { if (fails-- > 0) throw new Error('the quota has been exceeded'); return K.giveUpOrder(...a); } } });
  await w.order(); assert.ok(await until(() => w.cancels.length)); await sleep(60); assert.equal(w.ARENA_ORDER_ACTS.takingBack(RID), true, 'its cancel is in the books, and the word is not on the record');
  assert.ok(await until(() => !w.ARENA_ORDER_ACTS.takingBack(RID))); assert.equal(keptLocks(disk, RID)[0].record.givenUp?.state, 'back');
});
test('another tab holds the round\'s locks while the order is given up: the next order waits for the word, and the first is not live afterwards', () => inTabs(async () => {
  let go, held = false; const disk = store({ 'arena.player.seed': toHex(F.seed) }), hold = () => { if (!held) { held = true; onLockRecord({ roundId: fromHex(RID) }, () => new Promise((r) => { go = r; })); } };
  const w = tab(disk, { times: 10, more: { giveUpOrder: (...a) => { hold(); return K.giveUpOrder(...a); } } }); assert.equal((await w.order()).ok, false);
  await sleep(1800); assert.equal(keptLocks(disk, RID)[0].record.givenUp, undefined); assert.equal(w.ARENA_ORDER_ACTS.takingBack(RID), true, 'no book shows it for 18 s of the page, and the word is not on the record'); const at = Date.now();
  go(); assert.ok(await until(() => !w.ARENA_ORDER_ACTS.takingBack(RID))); assert.ok(Date.now() - at > ENTRY_WAIT_MS / 10, 'the wait without a row counts from the word on'); assert.ok(keptLocks(disk, RID)[0].record.givenUp);
  assert.equal((await join('pick', { disk, address: true, more: KEYS })).all.length, 0);
}));
test('a post under way when the order was given up arrives 15 s later: it is not live once the cancel counts as done', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), w = tab(disk, { times: 10 }); await w.order(); const [{ record: { entry, givenUp: word } }] = keptLocks(disk, RID); assert.equal(word.state, 'open');
  await sleep(1500); const before = w.cancels.length, live = () => w.cancels.length === before; assert.ok(before, 'its cancel was with the seats before it');
  w.book = () => [{ entry, shares: [0, 0], cancelled: !live() }];   // a seat takes a cancel only for an entry it holds
  assert.ok(await until(() => !w.ARENA_ORDER_ACTS.takingBack(RID))); assert.equal(live(), false, 'called finished with the order live in every book');
});

// LONG SEAT ADDRESSES stay in the tab: the record's word has none, so it fits, and a tab opened later takes the round's own seats
const fullWith = () => { let was = false; return (s, e, word) => { if (!was) { was = true; full(s); } return K.giveUpOrder(s, e, { ...word, nodes: long14 }); }; };
test('a full browser and long seat addresses, the tab closed before its cancel is certified: a new tab goes on with the cancel, at every seat of the round', async () => {
  const { disk, entry } = await givenUp({ more: { giveUpOrder: fullWith() } }), again = tab(disk, { seat: () => 503 });
  assert.ok(await until(() => SEATS.every((s) => again.cancels.some((c) => c.at === s)), 2000), 'no cancel'); assert.ok(again.cancels.every((c) => c.entry === entry && c.good)); assert.equal(again.ARENA_ORDER_ACTS.takingBack(RID), true);
});
test('the same while another tab is between its signature and its post: it sends nothing', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), late = (made) => fullWith()(disk, made.entries[0], { round: RID, index: 0, why: 'x', closeMs: Date.now() + 600000, state: 'open' }).catch(() => {});
  const got = await join('pick', { disk, ...PRESS, more: { ...KEYS, ARENA_ORDER_ACTS: { late } } }); assert.deepEqual([got.threw, got.all.length, got.press.picked], [null, 0, undefined]);
});
test('an order said to be not placed whose lock was noted as in, in a full browser: its cancel ends before the close, and the next order goes in', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), { setItem } = disk; await join('pick', { disk, ...PRESS }); const { state, record: { entry } } = keptLocks(disk, RID)[0]; assert.equal(state, 'committed'); full(disk);
  const word = { round: RID, index: 0, why: 'x', closeMs: Date.now() + 600000, nodes: SEATS, state: 'open' }, w = tab(disk, { times: 10, answers: null, book: () => w.cancels.map((c) => ({ entry: c.entry, shares: [0, 0], cancelled: true })), session: store({ 'arena.player.seed': '0a'.repeat(32), 'arena.order.notplaced': JSON.stringify({ [entry]: word }) }) });
  assert.ok(await until(() => w.cancels.length)); assert.ok(await until(() => !w.ARENA_ORDER_ACTS.takingBack(RID)), 'held until the close'); disk.setItem = setItem;   // room again for the next lock
  // the lock's record could not take the word, so it says that the order is in: the next press reads that first
  await w.order(); assert.match(w.got.refused, /Your stake went in with your entry\./); assert.equal(w.sent.length, 0);
  await w.order(); assert.equal(w.got.refused, null); assert.equal(w.sent.length, 1); assert.notEqual(toHex(entryId(w.sent[0])), entry);
});
test('the same with room again before its cancel is done: the word gets onto the lock, and no other tab says that the order is in', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), { setItem } = disk; await join('pick', { disk, ...PRESS }); const { state, record: { entry } } = keptLocks(disk, RID)[0]; assert.equal(state, 'committed'); full(disk);
  const word = { round: RID, index: 0, why: 'x', closeMs: Date.now() + 600000, nodes: SEATS, state: 'open' }, w = tab(disk, { times: 10, answers: null, session: store({ 'arena.player.seed': '0a'.repeat(32), 'arena.order.notplaced': JSON.stringify({ [entry]: word }) }) });
  assert.ok(await until(() => w.cancels.length)); await sleep(300); disk.setItem = setItem; assert.ok(await until(() => keptLocks(disk, RID)[0].record.givenUp), 'the word never got there');
  w.book = () => w.cancels.map((c) => ({ entry: c.entry, shares: [0, 0], cancelled: true })); assert.ok(await until(() => !w.ARENA_ORDER_ACTS.takingBack(RID)));
  assert.deepEqual(stakesOf(disk, RID, { tab16: toHex(F.seed).slice(0, 16) }).map((x) => [x.row === 6, x.dead]), [[false, 'back']]);
});

// REFUSED BEFORE AN ENTRY WAS NAMED ON THE LOCK: nothing was sent, so there is nothing to cancel, and nothing goes out later either
const NO_NAME = { 'the wallet did not answer': [() => { throw new Error('the wallet did not answer'); }, /^the wallet did not answer\. Your stake is locked already\. No other stake was made now\./], 'the entry did not fit in the full browser': [full, /^This order did not go in\. Your stake is locked already\. No other stake was made now\./] };
for (const [name, [step, reads]] of Object.entries(NO_NAME)) test(`refused before its entry was named, ${name}: the game reads what is so, no tab sends it after a reload, and the next order uses its stake`, async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), { setItem } = disk, w = tab(disk, { press: { pocketKept: async () => { step(disk); return null; } } }), got = await w.order(); await sleep(400); disk.setItem = setItem;
  assert.deepEqual([got.ok, w.sent.length, w.cancels.length], [false, 0, 0]); assert.match(got.why, reads); assert.doesNotMatch(got.why + w.ARENA_JOIN.why, /going in/);
  const again = await join('pick', { disk, address: true, more: KEYS }), lobby = await join('pick', { disk, lobby: true, more: KEYS }); assert.deepEqual([again.all.length, lobby.all.length], [0, 0]);
  const other = await join('pick', { disk, ...PRESS, choice: { chosen: { ...choice.chosen, stakeMsat: '200000' } } }); assert.equal(other.all.length, 0); assert.match(other.refused, /^This order did not go in\. Your stake is locked already\./);
  const next = await join('pick', { disk, ...PRESS }); assert.deepEqual([next.threw, next.refused, next.all.length, next.moved.includes('LOCK')], [null, null, 1, false]);
});
const silent = () => { throw new Error('the wallet did not answer'); };
test('an order pressed on a lock that an earlier page left with the same press, refused before its entry: that press goes too, and no reload sends it', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }); await join('pick', { disk, ...PRESS, closed: 'lock' }); const [{ record: { pressedMs, press } }] = keptLocks(disk, RID); assert.ok(press && pressedMs); await sleep(5);
  const w = tab(disk, { press: { pocketKept: async () => silent() } }), got = await w.order(); assert.deepEqual([got.ok, w.sent.length, w.got.moved.includes('LOCK')], [false, 0, false]); assert.match(got.why, /^the wallet did not answer\. Your stake is locked already\./);
  const { record } = keptLocks(disk, RID)[0]; assert.deepEqual([record.press, record.pressedMs], [undefined, pressedMs]);
  const again = await join('pick', { disk, address: true, more: KEYS }), lobby = await join('pick', { disk, lobby: true, more: KEYS }); assert.deepEqual([again.all.length, lobby.all.length], [0, 0]);
});
test('the same on a lock whose entry an earlier page sent already: that press made it, so this one takes nothing of it back', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }); await join('pick', { disk, ...PRESS, closed: 'post' }); const { entry } = keptLocks(disk, RID)[0].record; assert.ok(entry);
  const w = tab(disk, { press: { pocketKept: async () => silent() } }); assert.equal((await w.order()).ok, false); await sleep(400);
  const { record } = keptLocks(disk, RID)[0]; assert.deepEqual([w.cancels.length, record.givenUp, record.entry, !!record.press], [0, undefined, entry, true]);
});
for (const [name, answers] of [['is placed', null], ['has no answer from a seat yet', NONE]]) test(`the same order pressed in a second tab before the first tab's entry is named, and refused there after that entry was sent: the first tab's order, which ${name}, is not cancelled`, async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }); let go; const gate = new Promise((r) => { go = r; }), a = join('pick', { disk, ...PRESS, answers, pocketKept: async () => { await gate; return null; } }); assert.ok(await until(() => keptLocks(disk, RID)[0]?.record.press));
  const b = tab(disk, { press: { pocketKept: async () => { go(); await a; return silent(); } } }), got = await b.order(); await sleep(400);
  const [{ state, record }] = keptLocks(disk, RID); assert.deepEqual([(await a).all.length, got.ok, b.cancels.length, record.givenUp, !!record.entry, state === 'committed'], [1, false, 0, undefined, true, !answers]);
});
test('a game\'s order refused with its stake locked is not gone on with by the same page, before its press is taken away; what the player pressed on the page itself is', async () => {
  // the first time its entry does not fit on the lock, and from the second on there is room
  const of = () => { const disk = store({ 'arena.player.seed': toHex(F.seed) }), { setItem } = disk; let n = 0; return { disk, listed: true, pocketKept: async () => { if (!n++) full(disk); else disk.setItem = setItem; return null; } }; };
  const { disk, ...press } = of(), w = tab(disk, { press }), got = await w.order(); await sleep(300); assert.deepEqual([got.ok, w.got.all.length], [false, 0]);
  const own = await join('pick', { ...PRESS, ...of() }); await sleep(300); assert.equal(own.all.length, 1, 'the control');
});
test('the order line: it waits while the order may still go in, and once its press is gone it says that the next one uses its stake', async () => {
  const disk = store({ 'arena.player.seed': toHex(F.seed) }), { window } = await join('pick', { disk, choice, listed: true, more: KEYS, pocketKept: async () => { throw new Error('the wallet did not answer'); } }), line = () => { const at = window.ARENA_ORDER_WAIT(Date.now()); return at && at.words; };
  window.ARENA_JOIN.state = 'refused';   // the lobby's, once the join has ended
  assert.match(line(), /^Waiting for your earlier order in this round/); const [{ record }] = keptLocks(disk, RID);
  await K.dropPress(disk, { roundId: fromHex(RID), playerPubkey: K.pressFromKept(record.press, { id: fromHex(RID) }).built.entry.playerPubkey, pressedMs: record.pressedMs });
  assert.match(line(), /^Your earlier order did not go in\. Its stake is still locked, and the next order of the same amount uses it\.$/);
});
test('the press goes from a lock that comes only after the refusal, and from an intent; not from another press\'s, and one that was named meanwhile is told', () => inTabs(async () => {
  const kept = async (closed) => { const disk = store({ 'arena.player.seed': toHex(F.seed) }), got = await join('pick', { disk, choice, closed, more: KEYS }), [l] = keptLocks(disk, RID); return { disk, l, got, who: { roundId: fromHex(RID), playerPubkey: K.pressFromKept(l.record.press, { id: fromHex(RID) }).built.entry.playerPubkey, pressedMs: l.record.pressedMs } }; }, now = (x) => keptLocks(x.disk, RID)[0].record;
  const a = await kept('lock'), saved = a.disk.getItem(a.l.key), intent = a.l.key.replace('.saved.', '.intent.'); a.disk.removeItem(a.l.key); a.disk.setItem(intent, JSON.stringify({ v: 4, submitting: 1, atMs: Date.now(), pressedMs: a.who.pressedMs, press: a.l.record.press }));
  const locking = onLockRecord(a.who, async () => { await sleep(80); a.disk.setItem(a.l.key, saved); a.disk.removeItem(intent); }), gone = K.dropPress(a.disk, a.who); await locking; assert.equal(await gone, null);
  assert.equal(now(a).press, undefined); assert.equal((await join('pick', { disk: a.disk, address: true, more: KEYS })).all.length, 0);
  const b = await kept('lock'); b.disk.removeItem(b.l.key); b.disk.setItem(intent, JSON.stringify({ v: 4, submitting: 1, atMs: Date.now(), pressedMs: b.who.pressedMs, press: b.l.record.press })); await K.dropPress(b.disk, b.who); assert.equal(JSON.parse(b.disk.getItem(intent)).press, undefined);
  const c = await kept('lock'); await K.dropPress(c.disk, { ...c.who, pressedMs: 1 }); assert.ok(now(c).press);
  const d = await kept('post'); assert.equal(await K.dropPress(d.disk, d.who), now(d).entry); assert.ok(now(d).press);
}));

// EVERY POST LOOKS AGAIN: the entry waits for its seat's handout, the locks for the federation and for a seat that did not take them
const fields = { paymentImage: { kind: 'point', bytes: F.fill(1) }, amountMsat: 1n, claimPk: F.fill(1), refundPk: F.fill(2), expiration: 900144 };
async function posts(when) {
  let out = false; const paths = [], entry = (await givenUp()).first.sent[0], at = new Map(SEATS.map((n) => [n, sleep(60)])), seen = [];
  const got = submitPick({ entry, nodes: SEATS, handedOut: when === 'handout' ? at : null, stopped: () => out, placedSeats: 3, onSubmitted: () => seen.push('submitted'),
    stakeLock: { fields, needed: 5, handForMs: 50, accepted: when === 'accepted' ? sleep(80) : Promise.resolve(), onCommitted: () => seen.push('committed') },
    fetcher: async (u) => { paths.push(new URL(u).pathname); return { status: 201, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0), headers: new Map() }; } });
  setTimeout(() => { if (when !== 'never') out = true; }, 30); return { got: await got, paths, seen, entry };
}
test('control: nobody gives it up, and the entry and its lock go to every seat', async () => { const { got, paths, seen } = await posts('never'); assert.equal(got.ok, true); assert.deepEqual([paths.filter((p) => p === '/entry').length, paths.filter((p) => p === '/lock').length], [7, 7]); assert.deepEqual(seen, ['submitted', 'committed']); });
test('given up while the entry waits for the seats\' handouts: it is not posted', async () => { const { got, paths, seen } = await posts('handout'); assert.deepEqual([got.ok, paths.length, seen], [false, 0, []]); });
test('given up while its lock is being accepted: the lock is handed to nobody, and it is not called placed', async () => { const { got, paths } = await posts('accepted'); assert.deepEqual([got.ok, paths.filter((p) => p === '/lock').length], [false, 0]); });
