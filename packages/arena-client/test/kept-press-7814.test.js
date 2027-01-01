// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { join, onTile, shown, slice, store, RID } from './page-join-fixture.mjs';
import { entryChoice, joinPress, buildChosenEntry } from '../src/entry-before-lock.js';
import { fillEntry, playerFor } from '../src/join.js';
import { decodeEntryContract, entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { STAKE_ELSEWHERE, STAKE_FIND_MS, refusalParts, stakesOf, stakeWords } from '../src/stakes.js';
import { CONFIRM_WHY_MAX, confirmAnswer, tileWords } from '../src/handoff.js';
import { entryProofHeadersFor } from '../src/client.js';
import { STAKE_CHECKED, STILL_PLACED, firstChoiceSaid, bindLockEntry, keptLocks, takeUpStake, lockRecordOf, lockStake, markLockCommitted, onLockRecord, saveLock, savedLockRaw, seatCommittedLock } from '../src/page-lock.js';
import { dropOldPresses, entryToSend, pressFromKept, pressRefused, pressToKeep, stakesTold } from '../src/kept-press.js';

// A PLAYER WHOSE STAKE IS LOCKED OPENS THE ROUND AGAIN (kanban #7814): `disk` is the browser's storage, which outlives the page
const NOTHING = /nothing (was|is|new was) (locked|staked|paid|taken)/i, bytes = (e) => toHex(encodeEntryContract(e)), kind = (e) => (e.commit ? 'move' : e.limitPrice ? 'order' : 'run');
const KINDS = { asked: 'move', move: 'move', pick: 'order', run: 'run' }, WAYS = Object.keys(F.WAYS);
const idOf = (hex) => toHex(entryId(decodeEntryContract(fromHex(hex))));
const recordsOf = (disk) => keptLocks(disk, RID).map((l) => l.record), whole = (e) => (e.sessionPubkey ? e : { ...e, roundId: F.fill(7), sessionPubkey: F.fill(1) });
const BACK = /No other stake was made now\. If the round does not take it, it comes back to your wallet while Arena is open in this browser, at the latest once its lock has expired/;
const ME = { tab16: toHex(F.seed).slice(0, 16) };
const openPress = (disk) => stakesOf(disk, RID).find((l) => l.row !== 6).press;
/** The kept stakes as they are after the ten minutes in which no other one is made beside them. */
const later = (disk) => { const at = Date.now() - STAKE_FIND_MS - 1000; for (const { key, record } of keptLocks(disk, RID)) disk.setItem(key, JSON.stringify({ ...record, atMs: at, pressedMs: at })); return disk; };
/** The same, and the player has read of them: by the words and the step that notes it, as the page has them. */
const aged = async (disk) => { const all = stakesOf(later(disk), RID, ME); await stakesTold(disk, RID, all, stakeWords(all)); assert.ok(recordsOf(disk).every((r) => r.told || r.state === 'committed')); return disk; };
const noManifest = () => { throw new Error('the game of this round is not known yet'); };
// the bridge's part of a run: its session key is put on the entry, and the entry is named on the lock before the post
const runOut = async (got) => { const e = whole(got.sent); await got.window.ARENA_JOINED[RID].stakeLock.onNamed(entryId(e), encodeEntryContract(e)); return e; };

test('#7814 the page: closed after its lock and opened again by the round\'s own address, the entry goes out with that lock and nothing more is locked', async () => {
  for (const way of WAYS) for (const manifest of [true, false]) {
    const disk = store(), first = await join(way, { disk, closed: 'lock' });
    assert.deepEqual([first.moved.at(-1), first.sent], ['LOCK', null], way);
    const again = await join(way, { disk, address: true, manifest, build: manifest ? buildChosenEntry : noManifest });
    assert.deepEqual([again.threw, again.refused, again.moved], [null, null, []], way);
    assert.equal(kind(whole(again.sent)), KINDS[way]);
    assert.deepEqual(again.sent.stakeLockOutpoint, F.lockOf(F.roundOf(F.WAYS[way].game)).outpoint);
    if (way === 'asked') assert.equal(toHex(again.sent.commit), F.WAYS.asked.choice.asked.commit);
    if (way === 'pick') assert.deepEqual([again.sent.pick, Number(again.sent.limitPrice)], [1, 60000]);
  }
});

test('#7814 the page: closed while its entry was out, the very bytes named on the lock go out again', async () => {
  for (const way of WAYS) {
    const disk = store(), first = await join(way, { disk, closed: 'post' }), was = way === 'run' ? await runOut(first) : first.sent;
    assert.ok(was, way);
    const again = await join(way, { disk, address: true, build: noManifest });
    assert.deepEqual([again.threw, again.refused, again.moved], [null, null, []], way);
    assert.equal(bytes(again.sent), bytes(was), way);
  }
});

test('#7814 the page: a press of the kept choice goes in with the kept lock, whatever gift is chosen now; one of another choice or amount locks nothing and reads which one is played', async () => {
  const order = (limitPrice, stakeMsat) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice, stakeMsat } }), first = 'buy NO at a price of at most 0.6, for 500 sat';
  for (const [limitPrice, stakeMsat, waits] of [[60000, '500000', false], [41000, '500000', true], [60000, '700000', true]]) {
    const disk = store(); await join('pick', { disk, closed: 'lock', choice: order(60000, '500000') });
    const got = await join('pick', { disk, choice: order(limitPrice, stakeMsat), gift: 5000n });
    assert.deepEqual([got.moved, got.all.map((e) => Number(e.limitPrice)), got.shown], [[], [60000], waits ? firstChoiceSaid(first) + ' Another order can go in once that one is in.' : null], `${limitPrice}, ${stakeMsat}`);
  }
  const disk = store(); await join('move', { disk, closed: 'lock' });
  const got = await join('move', { disk, choice: { hiding: { move: 1 } } });
  assert.deepEqual([got.moved, got.all.length, got.shown], [[], 1, firstChoiceSaid()]);
});

test('#7814 the page: a further order that is refused says why, and what is known of the first one: neither hides the other', async () => {
  const disk = store(), order = (orderIndex) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex } }), IN = 'Your stake went in with your entry. No other stake was made now.', first = await join('pick', { disk, choice: order(0) }); await first.window.ARENA_ORDER_TOLD(RID, recordsOf(disk)[0].entry);
  const said = async (orderIndex, why) => (await join('pick', { disk, choice: order(orderIndex), lockFails: why + '. Nothing was locked, your sats stay in your wallet.' })).shown;
  assert.equal(await said(1, 'the player wallet holds less than this round\'s stake'), 'Not enough sats in your wallet for this round. Add some with Deposit or Get 300 sats. ' + IN);
  assert.equal(await said(2, 'words nobody has written yet'), 'This order did not go in. ' + IN);
});

test('#7814 the tile: a deposit the player closed says that nothing was paid only while no earlier stake of the round is known', async () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), from = page.indexOf('const NOT_KNOWN = '), to = page.indexOf('window.ARENA_ORDER_WORDS = refusedWords;', from);
  const disk = store(), words = (window) => new Function('window', 'ARENACLIENT', `${page.slice(from, to)} return refusedWords;`)(window, { refusalParts })('the deposit was closed'), got = await join('pick', { disk, closed: 'lock' });
  assert.match(shown(got.window, got.window.ARENA_STAKE_WORDS(RID, 'the deposit was closed: nothing was paid')), /^The deposit was cancelled\. Your stake is locked, .*comes back to your wallet/, 'as the join hands it on');
  got.window.ARENA_JOIN = { round: RID }; assert.match(words(got.window), /^The deposit was cancelled\. Your stake is locked, /); assert.match(words(got.window), BACK);
  got.window.ARENA_JOIN = { round: '08'.repeat(32) }; assert.equal(words(got.window), 'The deposit was cancelled - nothing was paid.');
});

test('#7814 the page: a further order waits with a bar for the earlier one, which is asked for again without a notice and beside every other join; the end of the wait is said as it is', async () => {
  const order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000 } }, closeMs = Date.now() + 600000, checked = async () => { throw new Error(STAKE_CHECKED); };
  const waits = async () => {
    const x = await cutOff('pick'), at = performance.timeOrigin + 1; let asks = 0, answer = checked;
    x.disk.setItem(x.intent, JSON.stringify({ ...recordsOf(x.disk)[0], atMs: at, pressedMs: at }));
    const got = await join('pick', { disk: x.disk, choice: order, listed: true, closeMs, takeUp: () => { asks++; return answer(); } }), w = got.window, line = (ms = 0) => w.ARENA_ORDER_WAIT(Date.now() + ms);
    w.ARENA_JOIN = { state: 'refused', round: RID };
    assert.deepEqual([got.moved, got.all.length, got.refused, asks], [[], 0, STAKE_CHECKED, 1]); assert.match(got.shown, CHECKED);
    return { ...x, got, w, line, asks: () => asks, say: (f) => { answer = f; }, again: async () => { line(30001); await new Promise((go) => setTimeout(go, 40)); } };
  };
  const a = await waits(); assert.match(a.line().words, /^Waiting for your earlier order in this round \(buy NO at a price of at most 0\.6\)\. The next one can go in once it is settled, in 10 min at the latest\.$/);
  assert.ok(a.line().done < 0.1); const half = a.line(300000).done; assert.ok(half > 0.49 && half < 0.6, String(half)); await new Promise((go) => setTimeout(go, 40));
  await a.again(); await a.again(); assert.deepEqual([a.asks(), a.got.notices], [4, []], 'asked again, and no notice');
  // the guardians are silent: nothing another round's join reads is held, and one asking is under way at most
  a.say(() => new Promise(() => {})); const join0 = a.w.ARENA_JOIN; await a.again(); await a.again(); assert.equal(a.asks(), 5); assert.equal(a.w.ARENA_JOIN, join0); assert.ok(!(a.w.ARENA_ORDER_BUSY_UNTIL > 0));
  assert.deepEqual(a.line(600001), { round: RID, done: null, words: 'The entry of this round has closed. No other order goes in.' });
  const b = await waits(); assert.ok(b.line().done !== null); b.say(b.found); await b.again();
  assert.deepEqual([b.got.moved, b.got.all.map((e) => Number(e.limitPrice)), b.got.notices], [[], [60000], []], 'found, it goes in by itself, and the refused one does not');
  const went = { round: RID, done: null, words: 'Your earlier order went in. A new one is a second stake.', reads: [RID, recordsOf(b.disk)[0].entry] }; assert.deepEqual(b.line(), went);
  await b.w.ARENA_ORDER_TOLD(...b.line().reads); assert.deepEqual(b.line(), went, 'read of, and it still stands there'); assert.equal((await join('pick', { disk: b.disk, choice: order })).moved.at(-1), 'LOCK', 'the next press goes');
  // the entry closes while the line stands there: it says so, which is no word of the order, so it is not read of
  const shut = await waits(); shut.say(shut.found); await shut.again(); assert.equal(shut.line(595000).words, went.words); assert.deepEqual(shut.line(600001), { round: RID, done: null, words: 'The entry of this round has closed. No other order goes in.' });
  // the stake came back: nothing of it is in
  const back = await waits(); back.line(); back.disk.removeItem(back.intent); assert.deepEqual(back.line(), { round: RID, done: null, words: 'Your earlier order is settled. The next one can go in now.' });
  b.w.ARENA_JOIN = { state: 'joining', round: RID }; assert.equal(b.line(), null, 'the player\'s next order is not called the earlier one');
  const c = await waits(); c.line(); c.disk.setItem(c.intent, JSON.stringify({ ...recordsOf(c.disk)[0], pressedMs: Date.now() - STAKE_FIND_MS - 1 }));
  assert.deepEqual(c.line(), { round: RID, done: null, words: 'Your earlier order has no answer yet. You can place another one now, which is a second stake.' }); assert.equal(c.line(11000), null);
});

test('#7814 the page: an order whose end is past is not sent, and the player reads that and when the stake comes back', async () => {
  const disk = store(), chosen = { ...F.WAYS.pick.choice.chosen, orderExpiryMs: Date.now() + 1500 };
  await join('pick', { disk, closed: 'lock', choice: { chosen } });
  await new Promise((go) => setTimeout(go, chosen.orderExpiryMs + 20 - Date.now()));
  const again = await join('pick', { disk, address: true });
  assert.deepEqual([again.sent, again.moved], [null, []]);
  assert.match(again.shown, /^The entry closed before yours went in\. No other stake.*, in about a day\. A new one is a second stake\.$/); assert.match(again.shown, BACK);
});

test('#7814 the page: once the entry has closed, a kept one is not sent and the player reads when the stake comes back', async () => {
  for (const way of WAYS) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const again = await join(way, { disk, address: true, closeMs: Date.now() - 60000 });
    assert.deepEqual([again.sent, again.moved], [null, []], way); assert.match(again.shown, /^The entry closed before yours went in\./, way); assert.match(again.shown, BACK, way);
  }
});

const SENT = /^Your entry was on its way, and this browser does not know whether it went in\. No other stake was made now\. If the round does not take it, it comes back to your wallet while/, NOT_IN = /before (yours went|it went) in/;
test('#7814 the page: closed while its entry was out and opened again after the close, the player is not told that it did not go in', async () => {
  for (const way of WAYS) {
    const disk = store(), first = await join(way, { disk, closed: 'post' }); if (first.sent && !recordsOf(disk)[0].entry) await runOut(first);
    const again = await join(way, { disk, address: true, closeMs: Date.now() - 20000 }); assert.deepEqual([again.sent, again.moved], [null, []], way); assert.match(again.shown, SENT, way); assert.doesNotMatch(again.shown, NOT_IN, way);
    const never = store(); await join(way, { disk: never, closed: 'lock' }); const late = await join(way, { disk: never, address: true, closeMs: Date.now() - 20000 });
    assert.match(late.shown, /^The entry closed before yours went in\. No other stake/, way + ', never sent'); assert.doesNotMatch(late.shown, SENT);
  }
  const no = store(); await join('pick', { disk: no, answers: [{ status: 409, why: 'the round is over' }] }); const told = await join('pick', { disk: no, address: true, closeMs: Date.now() - 20000 });
  assert.match(told.shown, /^The seats refused your entry: the round is over/); assert.doesNotMatch(told.shown, SENT);
});

test('#7814 the page: a commit whose note was lost, to another tab\'s write or to the page\'s end, is not told as an entry that did not go in', async () => {
  const over = async (lose) => { const disk = store(); await join('move', { disk, closed: 'post' }); await lose(disk); const again = await join('move', { disk, address: true, closeMs: Date.now() - 20000 }); assert.match(again.shown, SENT); assert.doesNotMatch(again.shown, NOT_IN); };
  // the guardians' acceptance is written over the commit, with what was read before it
  await over((disk) => { const [{ key, record }] = keptLocks(disk, RID), who = playerFor({ ...F.roundOf('tally', { ...F.WAYS.move.more, named: true }), id: F.fill(7) }, { seed: F.seed, curve: F.curve });
    markLockCommitted(disk, { roundId: F.fill(7), playerPubkey: who.pubkey, entryId: fromHex(record.entry) }); assert.equal(keptLocks(disk, RID)[0].state, 'committed'); disk.setItem(key, JSON.stringify({ ...record, state: 'accepted' })); });
  // the page is gone while its commit waits for its turn
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: () => new Promise(() => {}) } } });
  let disk = store(); try { const [mine] = (await join('move', { disk, closed: 'lock' }), keptLocks(disk, RID)); disk.setItem(mine.key, JSON.stringify({ ...mine.record, entry: idOf(mine.record.press.entry) }));
    const who = playerFor({ ...F.roundOf('tally', { ...F.WAYS.move.more, named: true }), id: F.fill(7) }, { seed: F.seed, curve: F.curve }); seatCommittedLock(disk, { roundId: F.fill(7), playerPubkey: who.pubkey, entryId: fromHex(idOf(mine.record.press.entry)) }); } finally { if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator; }
  assert.equal(keptLocks(disk, RID)[0].state, 'accepted'); const again = await join('move', { disk, address: true, closeMs: Date.now() - 20000 }); assert.match(again.shown, SENT); assert.doesNotMatch(again.shown, NOT_IN);
});

test('#7814 the page: refused by every seat, a kept entry is told as refused and no other one is built for its lock', async () => {
  const answers = [{ status: 400, why: 'the fee of this round is another one' }, { status: 409, why: 'the round is closed' }];
  for (const way of ['asked', 'move', 'pick']) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const told = await join(way, { disk, address: true, answers });
    assert.ok(told.sent && told.refused, way); assert.doesNotMatch(told.refused, NOTHING);
    const [{ press }] = recordsOf(disk); assert.deepEqual([press.key, press.salt], [null, null], `${way}: the key and the salt are gone`);
    const again = await join(way, { disk, address: true });
    assert.deepEqual([again.sent, again.moved], [null, []], way);
    assert.match(again.shown, /^The seats refused your entry: the fee of this round is another one\. No other/, way); assert.match(again.shown, BACK, way);
  }
});

test('#7814 the page: however much a seat writes, the game still hears that a new stake is a second one: with the reason kept in the record, and with it in front of the words', async () => {
  const SECOND = /A new one is a second stake\.$/, long = 'no room here '.repeat(400), disk = store(), order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex: 4 } };
  await join('pick', { disk, closed: 'lock' }); await join('pick', { disk, address: true, answers: [{ status: 400, why: long }] });
  const [{ key, record }] = keptLocks(disk, RID); assert.ok(record.press.over.length < 300, String(record.press.over.length));
  disk.setItem(key.replace('.saved.', '.orphan.') + '.7', JSON.stringify({ ...record, press: undefined, outpoint: { txid: '34'.repeat(32), outIdx: '0' } }));
  const got = await join('pick', { disk, choice: order }); assert.deepEqual(got.moved, []); assert.match(got.shown, /^This order did not go in\. The seats refused your entry: no room here/); assert.match(confirmAnswer({ id: '1', ok: false, why: got.refused }).why, SECOND);
  // the window's own step before the answer, with the seat's text first
  const step = slice('          try { const out = await f(req, rec);', '\n'), act = new Function('window', 'C', 'rid', 'req', 'rec', 'f', `return (async () => { ${step} })();`);
  const out = await act(got.window, { refusalParts, CONFIRM_WHY_MAX }, RID, {}, {}, async () => ({ ok: false, why: long + '. Nothing was locked.' })); assert.match(confirmAnswer({ id: '1', ...out }).why, SECOND);
});

test('#7814 the page: a hidden move that may already lie at a seat stays in the browser when every seat refuses it sent again; one refused at its first post goes', async () => {
  const answers = [{ status: 409, why: 'the seats are full' }], disk = store();
  assert.deepEqual((await join('move', { disk: store(), answers })).forgot, [RID]);
  await join('move', { disk, closed: 'post' });
  const again = await join('move', { disk, address: true, answers });
  assert.equal(again.all.length, 1); assert.deepEqual(again.forgot, [], 'nobody could open that move any more');
});

test('#7814 the page: while no seat answers, the entry stays kept and goes out again', async () => {
  for (const way of ['asked', 'move', 'pick']) {
    const disk = store(), first = await join(way, { disk, answers: [{ status: 0, why: 'no answer' }, { status: 503, why: 'busy' }] });
    const again = await join(way, { disk, address: true }); assert.equal(bytes(again.sent), bytes(first.sent), way);
  }
});

test('#7814 the page: refused by some seats and not answered by the others, the entry stays kept with its key and salt', async () => {
  const disk = store(), first = await join('move', { disk, answers: [{ status: 409, why: 'the round is closed' }, { status: 503, why: 'busy' }] });
  const [{ press }] = recordsOf(disk); assert.ok(press.key && press.salt); assert.equal(press.over, undefined);
  assert.equal(bytes((await join('move', { disk, address: true })).sent), bytes(first.sent));
});

test('#7814 the page: a round link opened again with nothing kept locks nothing before the player says yes to it; a kept lock is gone on with', async () => {
  const disk = store(), none = await join('run', { disk, link: true }); assert.deepEqual([none.sent, none.moved], [null, []]); assert.match(none.tile, NOTHING);
  await join('pick', { disk, closed: 'lock' }); const got = await join('pick', { disk, link: true }); assert.deepEqual([got.moved, kind(got.sent)], [[], 'order']);
});

test('#7814 the page: a lock of an older page names no way in: a run goes on, the others read the truth and choose again on the same lock', async () => {
  for (const way of WAYS) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const k = [...Array(disk.length).keys()].map((i) => disk.key(i)).find((x) => x.startsWith('arena.lock.saved.')), { press: _, ...old } = JSON.parse(disk.getItem(k)); delete old.owner; disk.setItem(k, JSON.stringify(old));
    // no wallet and no order number is named by it: its collect note says them, and of the first order of a round its key does
    if (way === 'pick') disk.setItem(`arena.collect.${RID}.${ME.tab16}.o${F.WAYS.pick.playerOrder}`, JSON.stringify({ stakeLock: { outpoint: `${old.outpoint.txid}:${old.outpoint.outIdx}` }, order: F.WAYS.pick.playerOrder }));
    const again = await join(way, { disk, address: true });
    assert.deepEqual(again.moved, [], way);
    if (way === 'run') { assert.equal(again.refused, null); assert.equal(kind(whole(again.sent)), 'run'); continue; }
    assert.equal(again.sent, null, way); assert.doesNotMatch(again.shown, NOTHING, way); assert.match(again.shown, /^Your stake is locked already\./, way); assert.match(again.shown, BACK, way);
    const chosen = await join(way, { disk }); assert.deepEqual([chosen.moved, chosen.refused, kind(chosen.sent)], [[], null, KINDS[way]], way);
  }
});

test('#7814 the page: a join that has ended goes on with every other kept lock of its round', async () => {
  const order = (orderIndex, limitPrice) => ({ chosen: { pick: 1, limitPrice, orderIndex } });
  for (const [name, next] of [['by address', { address: true }], ['a third order pressed', { choice: order(9, 30000) }]]) {
    const disk = store(); for (const o of [order(3, 60000), order(5, 52000)]) { await join('pick', { disk, closed: 'lock', choice: o }); await aged(disk); }
    const again = await join('pick', { disk, ...next });
    assert.deepEqual(again.all.map((e) => Number(e.limitPrice)).sort(), name === 'by address' ? [52000, 60000] : [30000, 52000, 60000], name);
    assert.deepEqual(again.moved.filter((m) => m === 'LOCK').length, name === 'by address' ? 0 : 1, name);
    assert.ok(recordsOf(disk).every((r) => r.committedTo));
  }
});

test('#7814 the page: opened again in two tabs at once, each kept lock carries one entry', async () => {
  const disk = store(); for (const orderIndex of [3, 5]) { await join('pick', { disk, closed: 'lock', choice: { chosen: { pick: 1, limitPrice: 50000 + orderIndex, orderIndex } } }); await aged(disk); }
  const tabs = await Promise.all([join('pick', { disk, address: true }), join('pick', { disk, address: true })]);
  assert.deepEqual(tabs.map((t) => [t.threw, t.moved]), [[null, []], [null, []]]);
  assert.equal(new Set(tabs.flatMap((t) => t.all.map(bytes))).size, 2);
});

// the lock step's own two sentences, and nothing after them
const CHECKED = /^your earlier stake for this round is still being checked: no second stake is sent and nothing is paid now\. Try again in a moment\.?$/i;
const UNFINISHED = /^This page got no answer about an earlier payment for this round, so it cannot tell whether your stake went out\. To be safe, it pays nothing more for this round now\. Other rounds are not affected by this\.$/;
test('#7814 the page: a stake whose hand-over was cut off is told as being checked, then as not finished, and no other stake is made, by address or by a press', async () => {
  const disk = store(), who = playerFor({ ...F.roundOf('tally'), id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  disk.setItem(`arena.lock.intent.${RID}.${toHex(who.pubkey).slice(0, 16)}`, JSON.stringify({ v: 4, state: 'intent', atMs: Date.now() - 180000, submitting: true, untagged: true, txid: null }));
  // while its wallet gives no answer it is asked again at the next press; once it answered and knows of none, this round is paid no more with that key
  const dumb = { locksByRefundKey: async () => { throw new Error('no answer'); } };
  for (const [address, lockClient] of [[true, dumb], [false, dumb], [true], [false]]) {
    const got = await join('run', { disk, address, lockClient }); assert.equal(!!recordsOf(disk)[0].closed, !lockClient);
    assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.shown, lockClient ? CHECKED : UNFINISHED);
  }
});

// THE GAME RAN IN ITS FRAME: the address names no round, so after a reload the page opens at the lobby (window.ARENA_STAKES_ON)
test('#7814 the lobby after a reload in the middle of a framed game\'s entry: the kept stake goes in, and nothing more is locked', async () => {
  for (const closed of ['lock', 'post']) {
    const disk = store(), first = await join('asked', { disk, closed }); later(disk);
    const got = await join('asked', { disk, lobby: true });
    assert.deepEqual([got.threw, got.moved, got.all.length, got.notices, got.done], [null, [], 1, [], false], closed); assert.equal(recordsOf(disk)[0].state, 'committed');
    if (first.sent) assert.equal(bytes(got.all[0]), bytes(first.sent));
    assert.equal((await join('asked', { disk, lobby: true })).done, null, 'nothing is left to go on with');
  }
});
// AND NO GAME IS CHOSEN THERE (kanban #6120, measured 2027-01-01): a reload leaves the player at the list of apps, and the lobby lists no round before one is tapped. The stake waited for that list
// until the table had closed: no seat had its lock, the choice was never opened, the round was void for both
test('#6120 the list of apps after a reload right after the lock: the kept stake goes in with no game tapped', async () => {
  for (const closed of ['lock', 'post']) {
    const disk = store(), first = await join('asked', { disk, closed }); later(disk);
    const got = await Promise.race([join('asked', { disk, lobby: 'no game yet' }), new Promise((go) => setTimeout(() => go({ moved: 'waits for a tap' }), 3000).unref())]);
    assert.deepEqual([got.threw, got.moved, got.all && got.all.length, got.notices, got.done], [null, [], 1, [], false], closed); assert.equal(recordsOf(disk)[0].state, 'committed');
    if (first.sent) assert.equal(bytes(got.all[0]), bytes(first.sent));
  }
});
test('#6120 the same with a stake whose key is the wallet frame\'s, and the frame connected only later: it is waited for, and the stake goes in', async () => {
  const disk = store(), first = await join('asked', { disk, closed: 'lock', frameSeed: F.fill(0x5a) }); later(disk); assert.equal(recordsOf(disk)[0].owner.framed, true);
  const there = first.window.ARENA_POCKET; let paired = false; const connects = new Promise((go) => setTimeout(() => { paired = true; go({ ok: true }); }, 400));
  const got = await join('asked', { disk, lobby: 'no game yet', frameSeed: F.fill(0x5a), more: { ARENA_POCKET: { ...there, ready: () => connects, framedKeys: async () => paired } } });
  assert.deepEqual([got.threw, got.moved, got.all.length, got.notices, got.done], [null, [], 1, [], false]); assert.equal(recordsOf(disk)[0].state, 'committed');
});
/** The stake as a page leaves it that closed while the wallet was handing it over: no transaction is named. `found` puts back what the guardians hold. */
const cutOff = async (way = 'asked') => {
  const disk = store(); await join(way, { disk, closed: 'lock' }); later(disk);
  const [{ key, record }] = keptLocks(disk, RID), intent = key.replace('.saved.', '.intent.'), saved = JSON.stringify(record); disk.removeItem(key);
  const { press, owner, closeMs } = record, atMs = Date.now() - 180000; disk.setItem(intent, JSON.stringify({ v: 4, state: 'intent', atMs, pressedMs: atMs, submitTag: 't', submitting: true, txid: null, press, owner, closeMs }));
  return { disk, intent, found: async () => { disk.removeItem(intent); disk.setItem(key, saved); return 'held'; } };
};
test('#7814 the lobby after a reload while the stake was on its way: found, it goes in; not findable, the player is told and nothing is paid; no answer, the round is kept for the next time', async () => {
  const a = await cutOff(), there = await join('asked', { disk: a.disk, lobby: true, takeUp: a.found });
  assert.deepEqual([there.moved, there.all.length, there.notices, there.done], [[], 1, [], false]);
  const b = await cutOff(), lost = await join('asked', { disk: b.disk, lobby: true });
  assert.deepEqual([lost.moved, lost.all.length, lost.notices.length, lost.done], [[], 0, 1, false]); assert.match(lost.notices[0], UNFINISHED); assert.ok(recordsOf(b.disk)[0].closed);
  assert.equal((await join('asked', { disk: b.disk, lobby: true })).done, null, 'said once');
  const c = await cutOff(), dumb = await join('asked', { disk: c.disk, lobby: true, takeUp: async () => { throw new Error('your earlier stake for this round is still being checked'); } });
  assert.deepEqual([dumb.moved, dumb.all.length, dumb.done], [[], 0, true]); assert.match(dumb.notices[0], CHECKED);
  // another tab is at it: nothing is said over it
  const d = await cutOff(), other = await join('asked', { disk: d.disk, lobby: true, takeUp: async () => { throw new Error('another tab is locking this round\'s stake right now: no second lock is made'); } });
  assert.deepEqual([other.moved, other.notices, other.done], [[], [], true]);
});
test('#7814 the page: told that a stake is being checked is not told that a new one is a second stake; that is read before any lock, and only the next press locks', async () => {
  const order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex: 4 } }, takeUp = async () => { throw new Error(STAKE_CHECKED); }, SECOND = /A new one is a second stake\.$/;
  // closed with the stake on its way, opened again after three minutes, a further order after ten
  const { disk } = await cutOff('pick'), again = await join('pick', { disk, address: true, takeUp }); assert.deepEqual(again.moved, []); assert.match(again.shown, CHECKED); assert.doesNotMatch(again.shown, SECOND);
  const first = await join('pick', { disk: later(disk), choice: order, takeUp }); assert.deepEqual(first.moved, []); assert.match(first.shown, SECOND);
  const next = await join('pick', { disk, choice: order, takeUp }); assert.deepEqual([next.moved.at(-1), next.refused], ['LOCK', null]);
  // the same for a stake that is locked, its entry never sent
  const held = store(); await join('pick', { disk: held, closed: 'lock' });
  const press = await join('pick', { disk: later(held), choice: order }); assert.ok(!press.moved.includes('LOCK')); assert.match(press.shown, /^This order did not go in\. Your stake is locked, /); assert.match(press.shown, SECOND);
});
test('#7814 the page: an order past its own end in a round that is still open: the player reads that a new one is a second stake before one is locked', async () => {
  const order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex: 4 } }, disk = store(); await join('pick', { disk, closed: 'lock' });
  const [{ key, record }] = keptLocks(disk, RID); disk.setItem(key, JSON.stringify({ ...record, press: { ...record.press, own: { ...record.press.own, orderExpiryMs: Date.now() - 1000 } } }));
  const first = await join('pick', { disk, choice: order }); assert.deepEqual(first.moved, []); assert.match(first.shown, /^This order did not go in\. The entry closed before yours went in\. .* A new one is a second stake\.$/);
  const next = await join('pick', { disk, choice: order }); assert.deepEqual([next.moved.at(-1), next.refused], ['LOCK', null]);
});
test('#7814 the page: the words of a press dropped for a newer one, while the guardians were asked, are read by nobody: they do not count as told', async () => {
  const order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex: 4 } }, { disk } = await cutOff('pick'); let page = null;
  const newer = async () => { Object.assign(page.ARENA_JOIN, { cancelled: true, state: 'refused', why: '' }); page.ARENA_JOIN = { round: '08'.repeat(32), state: 'joining' }; throw new Error(STAKE_CHECKED); };
  const dropped = await join('pick', { disk: later(disk), choice: order, takeUp: newer, on: { read: (window) => { page = window; } } }); assert.deepEqual([dropped.moved, dropped.shown], [[], null]);
  const takeUp = async () => { throw new Error(STAKE_CHECKED); }, first = await join('pick', { disk, choice: order, takeUp }); assert.deepEqual(first.moved, []); assert.match(first.shown, /A new one is a second stake\.$/);
  assert.equal((await join('pick', { disk, choice: order, takeUp })).moved.at(-1), 'LOCK');
});
test('#7814 the page: a market order\'s stake kept without the time of its press is not waited for: the player reads that a new one is a second stake before one is locked, and an older page\'s that no entry names takes the press itself', async () => {
  const order = { chosen: { ...F.WAYS.pick.choice.chosen, limitPrice: 41000, orderIndex: 4 } }, SECOND = /A new one is a second stake\.$/;
  for (const [name, change, second] of [['its press known', {}, true], ['of an older page, named in an entry', { press: undefined, owner: undefined, closeMs: undefined, entry: '12'.repeat(32) }, true], ['of an older page, named in none', { press: undefined, owner: undefined, closeMs: undefined }, false]]) {
    const disk = store(); await join('pick', { disk, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID);
    disk.setItem(key, JSON.stringify({ ...record, atMs: undefined, pressedMs: undefined, ...change }));
    disk.setItem(`arena.collect.${RID}.${ME.tab16}`, JSON.stringify({ stakeLock: { outpoint: `${record.outpoint.txid}:${record.outpoint.outIdx}` }, order: record.owner.order }));
    const first = await join('pick', { disk, choice: order }); assert.ok(!first.moved.includes('LOCK'), name);
    if (!second) { assert.deepEqual([first.refused, first.moved, first.all.length], [null, [], 1], name); continue; }
    assert.match(first.shown, SECOND, name); const next = await join('pick', { disk, choice: order }); assert.deepEqual([next.moved.at(-1), next.refused], ['LOCK', null], name);
  }
});
test('#7814 the lobby leaves a stake alone that this page itself is placing', async () => {
  const x = await cutOff(); x.disk.setItem(x.intent, JSON.stringify({ ...recordsOf(x.disk)[0], atMs: Date.now(), pressedMs: Date.now() }));
  const got = await join('asked', { disk: x.disk, lobby: true, takeUp: async () => { throw new Error('asked'); } }); assert.deepEqual([got.done, got.moved, got.notices], [null, [], []]);
});

test('#7814 the page: an intent an older page left of an Arena lock asks for no deposit either', async () => {
  const round = F.roundOf('tally', { named: true }), who = playerFor({ ...round, id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  for (const [record, pays] of [[{ v: 3, state: 'intent', atMs: Date.now() - 180000, txid: null }, false], [{ v: 3, state: 'intent', atMs: Date.now() - 180000, txid: null, failed: 'x' }, true]]) {
    const disk = store(); disk.setItem(`arena.lock.intent.${RID}.${toHex(who.pubkey).slice(0, 16)}`, JSON.stringify(record));
    const got = await join('run', { disk }); assert.equal(got.moved.length > 0, pays); if (!pays) assert.match(got.shown, UNFINISHED);
  }
});

test('#7814 the page: a wallet short of the stake is asked for no deposit while an earlier hand-over is unclear, also one left beside a refused lock', async () => {
  const round = { ...F.roundOf('tally', { named: true }), id: F.fill(7) }, who = playerFor(round, { seed: F.seed, curve: F.curve }), at = `${RID}.${toHex(who.pubkey).slice(0, 16)}`;
  const atMs = Date.now() - 180000, intent = { v: 4, state: 'intent', atMs, submitting: true, untagged: true, txid: null }, refused = { v: 2, state: 'refused', told: true, outpoint: { txid: 'dd'.repeat(32), outIdx: '0' }, fields: {} };
  for (const [name, kept, asked, reads = UNFINISHED] of [['the intent alone', [intent, null], false], ['beside a refused lock', [intent, refused], false], ['beside a refused lock, from an older page', [{ v: 3, state: 'intent', atMs, txid: null }, refused], false],
    ['one an older page called failed', [{ ...intent, v: 3, failed: 'x' }, null], false, /still being checked: no second stake/], ['one that failed', [{ ...intent, failed: 'x', failedRule: 2 }, null], true], ['a refused lock alone', [null, refused], true]]) {
    const disk = store(); [['intent', kept[0]], ['saved', kept[1]]].forEach(([k, r]) => { if (r) disk.setItem(`arena.lock.${k}.${at}`, JSON.stringify(r)); });
    const got = await join('run', { disk, short: true }); if (asked) { assert.ok(got.moved.length > 0, name); continue; }
    assert.deepEqual(got.moved, [], name); assert.match(got.shown, reads, name);
  }
});

test('#7814 the page: by the round\'s own address with nothing kept, nothing is locked and the player reads that', async () => {
  const got = await join('run', { disk: store(), address: true });
  assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.tile, NOTHING);
});

test('#7814 the page: a reload of a game whose files come first pays nothing, and says so while nothing is out; an earlier stake nobody could find is told, by the address and before a press locks another', async () => {
  const none = await join('run', { disk: store(), onlyKept: true }); assert.deepEqual([none.sent, none.moved], [null, []]); assert.match(none.tile, NOTHING);
  const disk = store(); await join('run', { disk, closed: 'lock' }); const [{ key: was, record }] = keptLocks(disk, RID), key = was.replace('.saved.', '.orphan.') + '.17'; disk.removeItem(was); disk.setItem(key, JSON.stringify(record));
  for (const how of [{ onlyKept: true }, { address: true }]) { const got = await join('run', { disk: store({ [key]: disk.getItem(key) }), ...how }); assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.shown, /^An earlier stake for this round may be locked/); }
  const first = await join('run', { disk }); assert.deepEqual([first.moved, first.shown], [[], 'This order did not go in. An earlier stake for this round may be locked, and this page could not find out. A new one is a second stake.']);
  assert.equal((await join('run', { disk })).moved.at(-1), 'LOCK', 'the next press, having read it');
});

// THE RECORD
const pressOf = async (way, more = {}) => {
  const w = F.WAYS[way], round = F.roundOf(w.game, { ...w.more, named: true }), player = playerFor(round, { seed: F.seed, curve: F.curve, order: w.playerOrder || 0 });
  const pressed = Object.fromEntries(Object.entries(w.choice).map(([k, c]) => [k, { ...c, round: RID }]));
  const joinAs = await entryChoice(round, { ...joinPress(pressed, RID), random: F.counted(), ...F.keys });
  const built = buildChosenEntry(joinAs, round, { seed: F.seed, curve: F.curve, random: F.counted(), stake: F.stake, playerPubkey: player.pubkey, playerOrder: w.playerOrder || 0, frontendPk: F.frontendPk, donationMsat: 0n });
  return { round, player, built, joinAs, press: pressToKeep(joinAs, built, more) };
};
const locked = (round, over = {}) => { const l = F.lockOf(round, over), more = { claimPk: F.fill(1), refundPk: F.fill(2), expiration: 900144, amountMsat: 1n };
  return { ...l, fields: { ...more, ...l.fields }, feeLock: { ...l.feeLock, fields: { ...more, ...l.feeLock.fields } }, donations: [] }; };
const keep = (disk, { round, player, press }, more = {}) => saveLock(disk, { roundId: round.id, playerPubkey: player.pubkey, stake: { preimage: F.fill(3), body: F.fill(4) }, lock: locked(round, more.lock), press, owner: { wallet: ME.tab16, order: 0, framed: false }, ...more.save });
const whoOf = ({ round, player }) => ({ roundId: round.id, playerPubkey: player.pubkey });

test('#7814 a kept press gives the same entry as the join it was kept from, in every way in', async () => {
  for (const way of WAYS) {
    const x = await pressOf(way), late = { stakeLock: F.lockOf(x.round), ...F.WAYS[way].late };
    const back = pressFromKept({ ...JSON.parse(JSON.stringify(x.press)), sent: false }, x.round);
    assert.equal(bytes(whole(fillEntry(back.built, late))), bytes(whole(fillEntry(x.built, late))), way);
    assert.deepEqual([back.joinAs.choice, x.joinAs.way], [x.joinAs.choice, way]);
  }
});

test('#7814 an entry is named only on the lock it was made for, and one lock carries one entry', async () => {
  const disk = store(), x = await pressOf('pick'), who = whoOf(x), lock = F.lockOf(x.round); keep(disk, x);
  const entry = fillEntry(x.built, { stakeLock: lock, ...F.WAYS.pick.late }), other = { ...entry, limitPrice: 41000 };
  await assert.rejects(entryToSend(disk, who, { entry, lock: { outpoint: { txid: F.fill(1), outIdx: 1n } }, press: x.press }), /earlier stake lock/);
  assert.equal(lockRecordOf(disk, who).record.entry, null);
  assert.equal(await entryToSend(disk, who, { entry, lock, press: x.press }), entry);
  assert.equal(bytes(await entryToSend(disk, who, { entry: { ...entry, orderExpiryMs: 1n }, lock, press: x.press })), bytes(entry), 'the first one goes out again');
  await assert.rejects(entryToSend(disk, who, { entry: other, lock, press: { ...x.press, choice: 'another' } }), /one lock is one entry/);
  assert.throws(() => bindLockEntry(disk, { ...who, entryId: entryId(other) }), /one lock is one entry/);
});

test('#7814 the key and the salt lie with the lock until its entry is in, or the round is long over', async () => {
  const x = await pressOf('move', { untilMs: 5000 }), who = whoOf(x); assert.ok(x.press.key && x.press.salt);
  const disk = store(); keep(disk, x); await dropOldPresses(disk, 4999); assert.ok(lockRecordOf(disk, who).record.press.salt);
  await dropOldPresses(disk, 5001); assert.equal(lockRecordOf(disk, who).record.press, undefined);
  for (const kind of ['intent', 'orphan']) { const at = `arena.lock.${kind}.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`, one = store({ [at]: JSON.stringify({ press: x.press }) }); await dropOldPresses(one, 5001); assert.equal(JSON.parse(one.getItem(at)).press, undefined, kind); }
  const noEnd = store(); keep(noEnd, { ...x, press: { ...x.press, untilMs: 0 } }); await dropOldPresses(noEnd, 5001); assert.ok(lockRecordOf(noEnd, who).record.press, 'one that names no end stays');
  const booked = store(); keep(booked, x); const { key, record: was } = lockRecordOf(booked, who); booked.setItem(`arena.ledger.fed.refused-${was.outpoint.txid}`, '[]');
  await dropOldPresses(booked, 5001); assert.equal(JSON.parse(booked.getItem(key)).press, undefined, 'also of a stake that is back already');
  const taken = store(); keep(taken, x); const id = entryId(fillEntry(x.built, { stakeLock: F.lockOf(x.round) }));
  bindLockEntry(taken, { ...who, entryId: id }); markLockCommitted(taken, { ...who, entryId: id });
  const { state, record } = lockRecordOf(taken, who); assert.deepEqual([state, 'press' in record], ['committed', false]);
});

test('#7814 the page: as it opens and every minute after, the keys and salts of rounds long over go, with no join', async () => {
  const x = await pressOf('move', { untilMs: Date.now() - 1 }), y = await pressOf('move', { untilMs: Date.now() + 3600000 }), disk = store(), ticks = []; keep(disk, x);
  const kept = () => lockRecordOf(disk, whoOf(x)).record.press;
  new Function('ARENACLIENT', 'vault', 'setInterval', slice('    const dropOldPresses = ', '\n    // EACH TAB IS A SEPARATE PLAYER'))({ dropOldPresses }, () => disk, (f, ms) => ticks.push([f, ms]));
  const done = () => new Promise((r) => setTimeout(r, 20)); await done(); assert.equal(kept(), undefined); assert.deepEqual(ticks.map(([, ms]) => ms), [60000]);
  const again = (press) => { const { key, record } = lockRecordOf(disk, whoOf(x)); disk.setItem(key, JSON.stringify({ ...record, press })); ticks[0][0](); return done(); };
  await again(y.press); assert.ok(kept().key && kept().salt); await again(x.press); assert.equal(kept(), undefined);
});

test('#7814 a second stake is never locked over a hand-over that was cut off, and one never handed on is let go of', async () => {
  const x = await pressOf('move'), who = whoOf(x), key = `arena.lock.intent.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`;
  const ask = (disk) => lockStake({ ...who, round: x.round, keep: true, storage: disk, stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: x.press, seed: F.seed }), takeUp = (disk) => takeUpStake(disk, { ...who, round: x.round, seed: F.seed, client: {} });
  const disk = store({ [key]: JSON.stringify({ v: 4, state: 'intent', atMs: Date.now() - 180000, submitting: true, untagged: true, txid: null }) });
  for (let i = 0; i < 2; i++) await assert.rejects(takeUp(disk), /cannot tell whether your stake went out/);
  const unsent = store({ [key]: JSON.stringify({ v: 4, state: 'intent', txid: null }) }); assert.equal(keptLocks(unsent, RID).length, 0);
  await assert.rejects(ask(unsent), (e) => !/no second lock/.test(e.message));
});

test('#7814 that nothing was locked is said only while this browser holds no lock of the round', async () => {
  const x = await pressOf('pick'), who = whoOf(x), says = (disk, said, height) => stakeWords(stakesOf(disk, RID, ME), said, { height });
  const disk = store(), empty = store(); keep(disk, x, { save: { pressedMs: Date.now() } });
  for (const said of ['the entry closed before it went in - nothing was locked', 'Nothing was staked', 'You are not in this round. Nothing was paid. Tap the game to play the next one', 'this round takes no stake right now. Nothing was locked, your sats stay in your wallet',
    'You are not in this round, and nothing new was paid. An earlier try is kept', 'These warnings were not accepted. Nothing is staked.', 'too late: nothing was taken - try again in a minute.']) {
    assert.equal(says(empty, said), said); assert.doesNotMatch(says(disk, said), NOTHING); assert.match(says(disk, said), BACK); assert.equal(says(disk, says(disk, said)), says(disk, said), 'said once');
  }
  assert.match(says(disk, 'You are not in this round, and nothing new was paid. An earlier try is kept'), /^You are not in this round\. Your stake is locked.* lock has expired\. An earlier try is kept$/);
  assert.equal(says(disk, 'the seats refused the pick: closed'), 'the seats refused the pick: closed'); assert.equal(says(disk, STILL_PLACED), STILL_PLACED, 'said of the press beside it');
  assert.match(says(disk, '', 900000), /in about a day\.$/); assert.match(says(disk, '', 900138), /in about 1 h\.$/); assert.equal(says(empty, ''), '');
  assert.equal(stakeWords(stakesOf(disk, '08'.repeat(32), ME), 'Nothing was locked'), 'Nothing was locked');
  // read "not stored" a few times is not the guardians' word, their refusal is; booked back, or given back, it is no stake any more
  const refused = store(); keep(refused, x); const { key, record } = lockRecordOf(refused, who); refused.setItem(key, JSON.stringify({ ...record, state: 'refused' })); const MAYBE = /An earlier stake for this round may be locked/;
  const aside = store(); aside.setItem(key.replace('.saved.', '.orphan.') + '.17', JSON.stringify(record)); assert.match(says(aside, 'Nothing was locked'), MAYBE); assert.equal(says(refused, 'Nothing was locked'), 'Nothing was locked');
  refused.setItem(key, JSON.stringify({ ...record, state: 'refused', readFrom: 'lockStatus' })); assert.doesNotMatch(says(refused, 'Nothing was locked'), NOTHING);
  refused.setItem(`arena.ledger.fed.refused-${record.outpoint.txid}`, '[]'); assert.equal(says(refused, 'Nothing was locked'), 'Nothing was locked');
  const back = store(); keep(back, x); back.setItem(`arena.stakeback.${RID}.${toHex(refundKeyOf(who.playerPubkey)).slice(0, 16)}.o3`, '1'); assert.equal(says(back, 'Nothing was locked'), 'Nothing was locked');
  const inIt = store(); keep(inIt, x); markLockCommitted(inIt, { ...who, entryId: F.fill(9) }); assert.equal(says(inIt, 'too late - nothing was paid'), 'too late. Your stake went in with your entry. No other stake was made now. A new one is a second stake.');
  inIt.setItem(key.replace('.saved.', '.orphan.') + '.17', JSON.stringify({ ...record, outpoint: { txid: 'ab'.repeat(32), outIdx: '0' } }));
  assert.match(says(inIt, 'too late - nothing was paid'), /went in with your entry\. No other stake was made now\. An earlier stake for this round may be locked/);
});

test('#7814 an entry of a lock that was refused is not named on the newer one, and its late refusal leaves the newer press alone', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), now = { ...was, outpoint: { txid: F.fill(0xee), outIdx: 0n } }, late = F.WAYS.pick.late;
  const old = fillEntry(x.built, { stakeLock: was, ...late }), entry = fillEntry(x.built, { stakeLock: now, ...late }), disk = store(); keep(disk, x);
  { const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); }
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: now, press: x.press }), /earlier stake lock/); assert.equal(lockRecordOf(disk, who).record.entry, null);
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: was, press: x.press }), /earlier stake lock/, 'a tab that holds the refused lock still');
  await entryToSend(disk, who, { entry, lock: now, press: x.press });
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: was, press: x.press }), /earlier stake lock/, 'nor does it send the entry named on the newer lock beside its own');
  await pressRefused(disk, RID, old, 'the lock is not accepted'); assert.deepEqual([openPress(disk).over, openPress(disk).key], [undefined, x.press.key]);
  await pressRefused(disk, RID, entry, 'closed'); assert.deepEqual([openPress(disk).over, openPress(disk).key], ['the seats refused your entry: closed', null]);
});

test('#7814 a seat that commits an earlier lock of the round does not commit the newer one, whose press stays', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), disk = store(); keep(disk, x);
  const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } }));
  for (const outpoint of [was.outpoint, { txid: F.fill(0xee), outIdx: 1n }]) markLockCommitted(disk, { ...who, entryId: F.fill(9), outpoint }); assert.equal(openPress(disk).key, x.press.key);
  markLockCommitted(disk, { ...who, entryId: F.fill(9), outpoint: { txid: F.fill(0xee), outIdx: 0n } }); assert.equal(lockRecordOf(disk, who).state, 'committed');
});

test('#7814 the page: the commit it notes names the lock its entry went in with, in a join and for a kept one', async () => {
  const disk = store(), got = await join('run', { disk }), said = await runOut(got), [mine] = keptLocks(disk, RID), beat = () => new Promise((go) => setTimeout(go, 5));
  const newer = { ...mine.record, entry: null, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } }, who = playerFor({ ...F.roundOf('tally', { named: true }), id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  const page = {}; new Function('window', 'ARENACLIENT', 'vault', slice('    window.ARENA_KEPT_LOCK = ', '\n    };') + '\n    };')(page, { fromHex, toHex, seatCommittedLock, putRoomy: () => {}, savedLock: () => ({ stake: F.stake, lock: got.window.ARENA_JOINED[RID].stakeLock }) }, () => disk);
  for (const [name, commit] of [['join', () => got.window.ARENA_JOINED[RID].stakeLock.onCommitted(entryId(said))], ['kept', () => page.ARENA_KEPT_LOCK(RID, who.pubkey, []).committed(entryId(said))]]) {
    disk.setItem(mine.key, JSON.stringify(newer)); commit(); await beat(); assert.equal(keptLocks(disk, RID)[0].state, 'accepted', name + ': a newer lock is left alone');
    disk.setItem(mine.key, JSON.stringify(mine.record)); commit(); await beat(); assert.equal(keptLocks(disk, RID)[0].state, 'committed', name + ': its own');
  }
});

test('#7814 a seat\'s commit waits while another tab puts a newer lock on the record, and leaves that one alone', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), disk = store(); keep(disk, x);
  let write; const writes = new Promise((go) => { write = go; }), before = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), queue = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name, how, f) => { const turn = (queue.get(name) || Promise.resolve()).then(() => f({ name })); queue.set(name, turn); return turn; } } } });
  try {
    const other = onLockRecord(who, async () => { await writes; const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); });
    const said = seatCommittedLock(disk, { ...who, entryId: F.fill(9), outpoint: was.outpoint }); await new Promise((go) => setImmediate(go)); write(); await Promise.all([other, said]);
    assert.deepEqual([lockRecordOf(disk, who).state, openPress(disk).key], ['accepted', x.press.key]);
    await seatCommittedLock(disk, { ...who, entryId: F.fill(9), outpoint: { txid: F.fill(0xee), outIdx: 0n } }); assert.equal(lockRecordOf(disk, who).state, 'committed');
  } finally { if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator; }
});

test('#7814 the page: an entry another tab named meanwhile is not let go of while its post may be on its way: its very bytes go out again', async () => {
  const disk = store(), order = (limitPrice) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice } }); let first = null; await join('pick', { disk, closed: 'lock', choice: order(60000) });
  const other = await join('pick', { disk, choice: order(60000), pocketKept: async () => { first ||= (await join('pick', { disk, address: true, closed: 'post' })).sent; return null; } });
  assert.ok(first); assert.deepEqual([other.moved, other.all.map(bytes)], [[], [bytes(first)]]);
});

test('#7814 the page: an entry that is not sent because its lock was replaced meanwhile is told with what becomes of the stake', async () => {
  for (const way of ['asked', 'move', 'pick']) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const got = await join(way, { disk, address: true, pocketKept: async () => { const k = [...Array(disk.length).keys()].map((i) => disk.key(i)).find((x) => x.startsWith('arena.lock.saved.')), r = JSON.parse(disk.getItem(k)); disk.setItem(k, JSON.stringify({ ...r, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); return null; } });
    assert.equal(got.sent, null, way); assert.match(got.refused, /^Your stake is locked, and your entry is going in\./, way); assert.ok(got.logs.some((x) => /earlier stake lock/.test(x)), way); assert.match(got.shown, BACK, way);
  }
});

test('#7814 the page: a kept lock that cannot be gone on with now is told, and the next one has its turn', async () => {
  const disk = store(), notices = [], on = {}; let reads = 0;
  for (const orderIndex of [3, 5, 7]) { await join('pick', { disk, closed: 'lock', choice: { chosen: { pick: 1, limitPrice: 50000 + orderIndex, orderIndex } } }); await aged(disk); }
  on.read = (window) => { on.read = again; window.ARENA_SHOW_NOTICE = (title, words) => notices.push(words); reads += 1; if (reads === 2) throw new Error('the lookup broke off'); }; const again = on.read;
  const got = await join('pick', { disk, address: true, on });
  assert.deepEqual([reads, got.all.length], [3, 2]); assert.equal(notices.length, 1); assert.match(notices[0], BACK);
});

test('#7814 the press lies in the lock\'s own record alone: not in one kept aside, and not in what the wallet frame is handed', async () => {
  const x = await pressOf('move'), who = whoOf(x), disk = store(); keep(disk, x); assert.ok(lockRecordOf(disk, who).record.press.salt); assert.ok(JSON.parse(savedLockRaw(disk, who)).outpoint); assert.equal(JSON.parse(savedLockRaw(disk, who)).press, undefined);
  const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, state: 'refused' }));
  await assert.rejects(lockStake({ ...who, round: x.round, keep: true, storage: disk, stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: x.press, seed: F.seed }));
  const aside = [...Array(disk.length).keys()].map((i) => disk.key(i)).filter((k) => k.startsWith('arena.lock.orphan.')); assert.equal(aside.length, 1);
  assert.deepEqual([JSON.parse(disk.getItem(aside[0])).outpoint, JSON.parse(disk.getItem(aside[0])).press], [record.outpoint, undefined]);
  const failed = JSON.parse(disk.getItem(key.replace('.saved.', '.intent.'))); assert.ok(failed.failed); assert.equal(failed.press, undefined, 'nor in an intent that failed');
});

test('#7814 an intent an older page left: an Arena lock\'s may have been handed on, and no other is made with its key; another lock\'s says so itself', async () => {
  const x = await pressOf('move'), who = whoOf(x), key = `arena.lock.intent.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`;
  const s = store(), put = (more) => s.setItem(key, JSON.stringify({ v: 3, state: 'intent', atMs: Date.now() - 180000, submitTag: 't', txid: null, ...more })), up = (round) => takeUpStake(s, { ...who, round, seed: F.seed, client: {} });
  put(); await assert.rejects(up(x.round), /cannot tell whether your stake went out/); put(); assert.equal(await up({ ...x.round, protocolVersion: 39 }), 'refused'); assert.equal(keptLocks(s, RID).length, 0);
  put({ submitting: true }); await assert.rejects(up({ ...x.round, protocolVersion: 39 }), /cannot tell whether your stake went out/);
});

/** A join whose wallet frame gives no answer the first `fails` times it is asked for a kept entry; `asked`: the browser's storage as it was at each question. */
const noFrame = async (way, disk, { fails, wait = null, ...more }) => {
  const asked = [], got = await join(way, { disk, ...more, pocketKept: async () => { asked.push(Object.fromEntries([...Array(disk.length).keys()].map((i) => [disk.key(i), disk.getItem(disk.key(i))]))); if (asked.length > fails) return null; if (wait) await wait(); throw new Error('the wallet did not answer'); } });
  return { ...got, asked };
};

test('#7814 the page: a stake whose entry could not be made as the wallet frame gave no answer goes on once this join has ended, in a round that is no market too', async () => {
  for (const way of ['asked', 'move']) {
    const disk = store(), got = await noFrame(way, disk, { fails: 1 }), reload = await join(way, { disk: store(got.asked[0]), address: true });
    assert.match(got.refused, /^Your stake is locked, and your entry is going in\./, way); assert.deepEqual(got.moved.filter((x) => x === 'LOCK'), ['LOCK'], way);
    assert.deepEqual([got.asked.length, got.all.map(bytes)], [2, [bytes(reload.sent)]], way + ': the entry a reload would send, once');
    assert.equal(recordsOf(disk).length, 1, way);
  }
});

test('#7814 the page: a wallet frame that gives no answer the second time leaves the stake as it is, and it is not asked a third time', async () => {
  for (const way of ['asked', 'move']) {
    const disk = store(), got = await noFrame(way, disk, { fails: 9 }), kept = { ...got.asked[0] }; await new Promise((go) => setTimeout(go, 100));
    assert.deepEqual([got.asked.length, got.all, got.moved.filter((x) => x === 'LOCK').length], [2, [], 1], way); assert.deepEqual(got.asked[1], kept, way);
    assert.deepEqual(recordsOf(disk), recordsOf(store(kept)), way);
  }
});

test('#7814 the page: a stake whose entry could not be made is not gone on with once the round takes no entry: the player reads that and when the stake comes back', async () => {
  for (const way of ['asked', 'move']) {
    const disk = store(), now = Date.now; let got; try { got = await noFrame(way, disk, { fails: 1, listed: true, wait: () => { Date.now = () => now() + 700000; } }); } finally { Date.now = now; }
    assert.deepEqual([got.asked.length, got.all, got.moved.filter((x) => x === 'LOCK').length], [1, [], 1], way); assert.equal(got.notices.length, 1, way); assert.match(got.notices[0], /^The entry closed before yours went in\./, way); assert.match(got.notices[0], BACK, way);
  }
});

test('#7814 the wallet frame signs only for the pocket that locked the stake: in another tab the player reads that and no "try again"; in the same one, or where the record names nobody, the frame\'s own reason', async () => {
  const frameSeed = F.fill(6), WHY = 'your wallet at the login page did not sign this entry: the ask is not from that pocket\'s session key. It was not sent. Try again; a stake left locked comes back when its lock runs out';
  const no = async () => { throw new Error(WHY); }, says = (way, got) => (way === 'asked' ? got.press.done && got.press.done.why : got.refused);
  for (const way of ['asked', 'move', 'pick']) {
    const lockedBy = async (change) => { const disk = store(); await join(way, { disk, frameSeed, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID); assert.equal(record.owner.framed, true, way);
      disk.setItem(key, JSON.stringify({ ...record, owner: change(record.owner) })); disk.setItem(`arena.pocket.next.${RID}`, '4'); return disk; };
    const other = (o) => ({ ...o, wallet: '0b'.repeat(8) }), disk = await lockedBy(other), got = await join(way, { disk, frameSeed, pocketProof: no }), read = says(way, got);
    assert.deepEqual([got.threw, got.moved.includes('LOCK'), got.all], [null, false, []], way); assert.equal(refusalParts(read).stake, STAKE_ELSEWHERE, way);
    for (const text of [shown(got.window, read), onTile(got.window, read), confirmAnswer({ id: '1', ok: false, why: read }).why]) { assert.ok(text.includes(STAKE_ELSEWHERE), `${way}: ${text}`); assert.doesNotMatch(text, /again/i, way); }
    // a wallet that does sign is not kept from it by what the record says
    assert.equal((await join(way, { disk: await lockedBy(other), frameSeed })).all.length, 1, way);
    for (const change of [(o) => o, () => undefined]) assert.match(says(way, await join(way, { disk: await lockedBy(change), frameSeed, pocketProof: no })), /did not sign this entry: the ask is not from/, way);
  }
});

test('#6120 at the list of apps too, the stake of a closed tab is offered with its button (#7940), though the lobby lists no round yet', async () => {
  const frameSeed = F.fill(6), disk = store(); await join('asked', { disk, frameSeed, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID), before = performance.timeOrigin - 1000;
  disk.setItem(key, JSON.stringify({ ...record, atMs: before, pressedMs: before, owner: { ...record.owner, wallet: '0b'.repeat(8) } }));
  const pocketProof = async () => { throw new Error('your wallet at the login page did not sign this entry: the ask is not from that pocket\'s session key. It was not sent'); }, offers = [], taken = [];
  const got = await join('asked', { disk, frameSeed, lobby: 'no game yet', pocketProof, more: { noticed: (words, act) => { offers.push(act && act.label); return null; }, ARENA_BUSY: () => false, ARENA_SEED_KEEPER: { takeBack: (wallet, round) => { taken.push([wallet, round]); return async () => 'stays'; } } } });
  assert.deepEqual([got.threw, got.moved.includes('LOCK'), got.all], [null, false, []]); assert.deepEqual(offers, ['Go on here']); assert.deepEqual(taken[0], ['0b'.repeat(8), RID]);
});
test('#7814 the page: an entry that goes on by itself and does not go out is told where the player looks, once, in every way in: beside the lobby and at the round\'s own address', async () => {
  const frameSeed = F.fill(6), SEATS = 'no seat could be reached', NOT_SIGNED = 'your wallet at the login page did not sign this entry: the ask is not from that pocket\'s session key. It was not sent. Try again; a stake left locked comes back when its lock runs out';
  for (const way of ['asked', 'move', 'pick']) {
    const kept = async (elsewhere) => { const disk = store(); await join(way, { disk, frameSeed, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID);
      const before = performance.timeOrigin - 1000; disk.setItem(key, JSON.stringify({ ...record, atMs: before, pressedMs: before, owner: elsewhere ? { ...record.owner, wallet: '0b'.repeat(8) } : record.owner })); return disk; };   // pressed before this page was opened
    for (const [elsewhere, why] of [[true, NOT_SIGNED], [false, SEATS]]) {
      const pocketProof = async () => { throw new Error(why); }, name = `${way}, ${elsewhere ? 'locked in another tab' : 'not sent'}`;
      const lobby = await join(way, { disk: await kept(elsewhere), frameSeed, lobby: true, pocketProof }), address = await join(way, { disk: await kept(elsewhere), frameSeed, address: true, pocketProof });
      assert.deepEqual([lobby.moved.includes('LOCK'), address.moved.includes('LOCK'), lobby.all, address.all], [false, false, [], []], name);
      assert.equal(lobby.notices.length, 1, name + ': one notice in the lobby'); assert.ok(address.shown, name + ': the page at the round\'s address');
      for (const text of [lobby.notices[0], address.shown]) { if (elsewhere) assert.ok(text.includes(STAKE_ELSEWHERE), `${name}: ${text}`); else assert.match(text, BACK, name); assert.doesNotMatch(text, /again|is going in/i, name); }
      if (!elsewhere) assert.match(lobby.notices[0], new RegExp(SEATS, 'i'), name);
    }
  }
});

test('#7814 the page: a press refused beside an earlier stake promises that one goes in; where it does not, the window behind it says so and does not repeat the promise', async () => {
  const order = (limitPrice) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice } });
  for (const [name, ageMs, opt] of [['goes in', 60000, {}], ...[60000, 660000].flatMap((ms) => [['no answer of the frame', ms, { pocketKept: async () => { throw new Error('the wallet did not answer'); } }], ['the lookup broke off', ms, { broken: true }]])]) {
    const disk = store(); await join('pick', { disk, closed: 'lock', choice: order(60000) }); const [{ key, record }] = keptLocks(disk, RID), at = Date.now() - ageMs; disk.setItem(key, JSON.stringify({ ...record, atMs: at, pressedMs: at }));
    let reads = 0; const on = {}; if (opt.broken) { on.read = () => { on.read = again; if (++reads === 2) throw new Error('the lookup broke off'); }; } const again = on.read;
    const got = await join('pick', { disk, listed: true, choice: order(50000), on, ...opt }); assert.match(got.shown, /That one is sent|your entry is going in/, name); assert.equal(got.moved.includes('LOCK'), false, name);
    if (name === 'goes in') { assert.deepEqual([got.all.length, got.notices], [1, []], name); continue; }
    assert.equal(got.notices.length, 1, name); assert.match(got.notices[0], /^(This page could not finish your entry|The wallet did not answer)\. Your stake is locked already\./, name); assert.match(got.notices[0], BACK, name); assert.doesNotMatch(got.notices[0], /is going in|is sent/, name);
  }
});

test('#7814 the run of a stake another tab locked is told as that too: the wallet frame is asked only as the run goes to its node, and nothing is posted', async () => {
  const frameSeed = F.fill(6), WHY = 'your wallet at the login page did not sign this entry: the ask is not from that pocket\'s session key. It was not sent. Try again; a stake left locked comes back when its lock runs out';
  const SIGN = new Function('window', 'ARENACLIENT', 'vault', 'round', 'entry0', 'console', `const framedPaid = true, dayPlan = null, framedOrder = 0, draw = 1, roundIdHex = '${RID}', keep = () => {}; let signPlayer = null;\n${slice('      if (framedPaid || (!dayPlan', '      const makeKey = async')}\nreturn signPlayer;`);
  const told = async (change, why = WHY) => { const disk = store(); await join('run', { disk, frameSeed, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID); disk.setItem(key, JSON.stringify({ ...record, owner: change(record.owner) }));
    const { window, sent, moved } = await join('run', { disk, frameSeed, address: true }); assert.ok(sent && window.ARENA_JOINED[RID]); assert.equal(moved.includes('LOCK'), false);
    window.ARENA_POCKET_ENTRIES = { sign: async () => { throw Object.assign(new Error(why), { stop: true }); } };
    const sign = SIGN(window, { ...F, keptPlayerSig: () => undefined, STAKE_ELSEWHERE, fromHex, toHex }, () => disk, { stakeMsat: 1n, protocolVersion: 42 }, sent, { log() {} });
    const e = await entryProofHeadersFor(F.fill(9), async () => new Uint8Array(64), sign, new Uint8Array(1)).then(() => null, (x) => x); assert.ok(e && e.stop, 'the entry is not posted');
    return { why: e.message, line: shown(window, e.message), tile: window.ARENA_STAKE_WORDS(RID, tileWords({ tapped: RID, join: { round: RID, state: 'refused', why: e.message, locked: true, entry: 'maybe' } }).words) }; };
  const other = await told((o) => ({ ...o, wallet: '0b'.repeat(8) })); assert.equal(other.why, STAKE_ELSEWHERE);
  for (const text of [other.line, other.tile]) { assert.ok(text.includes(STAKE_ELSEWHERE), text); assert.doesNotMatch(text, /again/i); }
  assert.equal((await told((o) => o)).why, WHY);
});

test('#7814 the page: a join that goes on by itself and breaks off after its post says nothing untrue of the entry: in with its stake, not known, or refused by every seat', async () => {
  for (const way of ['asked', 'move', 'pick']) for (const [name, answers, reads] of [['a seat has it', null, /^Your stake went in with your entry\./], ['no word of the seats', [{ status: 503, why: 'the seats are busy' }], /^This page could not finish your entry\. Your stake is locked already\./],
    ['every seat refused it', [{ status: 422, why: 'entry not taken here' }], /^The seats refused your entry: entry not taken here\./]]) {
    const disk = store(); await join(way, { disk, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID), before = performance.timeOrigin - 1000; disk.setItem(key, JSON.stringify({ ...record, atMs: before, pressedMs: before }));
    const got = await join(way, { disk, lobby: true, answers, on: { read: (window) => { window.ARENA_LOCK_ENTRY = () => { throw new Error('the storage is full'); }; } } });
    assert.equal(got.all.length, 1, 'it was posted'); assert.equal(got.notices.length, 1, `${way}, ${name}`); assert.match(got.notices[0], reads, `${way}, ${name}`); assert.doesNotMatch(got.notices[0], /not be sent|not go out|storage/, `${way}, ${name}`);
  }
});

test('#7814 a run whose entry was named and not signed, in this tab or in another: a press in its round again makes no second lock', async () => {
  const frameSeed = F.fill(6);
  for (const elsewhere of [false, true]) for (const named of [false, true]) {
    const disk = store(); await join('run', { disk, frameSeed, closed: 'lock' }); if (named) await runOut(await join('run', { disk, frameSeed, address: true }));
    const [{ key, record }] = keptLocks(disk, RID); assert.equal(!!record.entry, named); if (elsewhere) disk.setItem(key, JSON.stringify({ ...record, owner: { ...record.owner, wallet: '0b'.repeat(8) } }));
    for (let press = 1; press <= 2; press++) { const got = await join('run', { disk, frameSeed }); assert.equal(got.moved.includes('LOCK'), false, `another tab's ${elsewhere}, named ${named}, press ${press}`); assert.equal(keptLocks(disk, RID).length, 1); }
  }
});

test('#8249 a tab marked as a pocket, with no wallet frame, is asked whose pocket it is before a stake is locked; a plain tab locks', async () => {
  const tab = (from) => join('run', { session: { 'arena.player.seed': 'ab'.repeat(32), 'arena.player.seed.from': from } });
  const pocket = await tab('pocket'), plain = await tab('imported');
  assert.equal(pocket.moved.includes('LOCK'), false, `a logged-out pocket locked a stake: ${pocket.moved}`); assert.equal(plain.moved.includes('LOCK'), true, 'control');
});

test('#8249 a join without a press locks no new stake: where the kept one was refused by the guardians it ends, and whose pocket pays is not asked', async () => {
  const frameSeed = F.fill(6);
  const kept = async () => { const disk = store(); await join('run', { disk, frameSeed, closed: 'lock' }); const [{ key, record }] = keptLocks(disk, RID); disk.setItem(key, JSON.stringify({ ...record, state: 'refused' })); return disk; };
  let asked = 0; const got = await join('run', { disk: await kept(), frameSeed, address: true, more: { ARENA_POCKET_MINE: async () => { asked++; return { ok: true }; } } });
  assert.equal(got.moved.includes('LOCK'), false, `a new stake was locked without a press: ${got.moved}`);
  assert.equal(asked, 0);
});
