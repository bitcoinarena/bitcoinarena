// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { join, store, RID, slice } from './page-join-fixture.mjs';
import { entryChoice, joinPress, buildChosenEntry } from '../src/entry-before-lock.js';
import { fillEntry, playerFor } from '../src/join.js';
import { entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { runJoinPast } from '../src/late-join.js';
import * as D from '../src/day-entry.js';
import { readFileSync } from 'node:fs';
import { bindLockEntry, keptLocks, lockRecordOf, lockStake, markLockCommitted, releaseUntakenEntry, saveLock, savedLockRaw } from '../src/page-lock.js';
import * as K from '../src/kept-press.js';
import { dropOldPresses, entryToSend, openLocks, pressFromKept, pressPast, pressRefused, pressToKeep, stakeWords, takePress } from '../src/kept-press.js';

// A PLAYER WHOSE STAKE IS LOCKED OPENS THE ROUND AGAIN (kanban #7814): `disk` is the browser's storage, which outlives the page
const NOTHING = /nothing (was|is|new was) (locked|staked|paid|taken)/i, bytes = (e) => toHex(encodeEntryContract(e)), kind = (e) => (e.commit ? 'move' : e.limitPrice ? 'order' : 'run');
const KINDS = { asked: 'move', move: 'move', pick: 'order', run: 'run' }, WAYS = Object.keys(F.WAYS);
const recordsOf = (disk) => keptLocks(disk, RID).map((l) => l.record), whole = (e) => (e.sessionPubkey ? e : { ...e, roundId: F.fill(7), sessionPubkey: F.fill(1) });
const noManifest = () => { throw new Error('the game of this round is not known yet'); };
// the bridge's part of a run: its session key is put on the entry, and the entry is named on the lock before the post
const runOut = async (got, more = {}) => { const e = { ...whole(got.sent), ...more }; await got.window.ARENA_STAKE_LOCK.onNamed(entryId(e), encodeEntryContract(e)); return e; };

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

test('#7814 the page: a press on the kept lock goes in with it, and is kept with it', async () => {
  const disk = store(); await join('pick', { disk, closed: 'lock' });
  const order = (limitPrice) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice } });
  await join('pick', { disk, closed: 'press', choice: order(39000) }); assert.equal(recordsOf(disk)[0].press.own.limitPrice, 39000);
  const other = await join('pick', { disk, closed: 'post', choice: order(41000) });
  assert.deepEqual([other.moved, Number(other.sent.limitPrice)], [[], 41000]);
  // one stake carries one choice: that entry may be at a seat, so a third choice does not take its place, and the first goes out again
  const third = await join('pick', { disk, choice: order(45000) });
  assert.match(third.refused || '', /first choice/);
  assert.deepEqual([third.moved, third.all.map(bytes)], [[], [bytes(other.sent)]]);
});

test('#7814 the page: an order whose end is past is not sent, and the player reads that and when the stake comes back', async () => {
  const disk = store(), chosen = { ...F.WAYS.pick.choice.chosen, orderExpiryMs: Date.now() + 250 };
  await join('pick', { disk, closed: 'lock', choice: { chosen } });
  await new Promise((go) => setTimeout(go, 100));
  const again = await join('pick', { disk, address: true });
  assert.deepEqual([again.sent, again.moved], [null, []]);
  assert.match(again.refused, /your order ended before it went in.*locked already.*comes back to your wallet by itself.*in about a day/);
});

test('#7814 the page: once the entry has closed, a kept one is not sent and the player reads when the stake comes back', async () => {
  for (const way of WAYS) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const again = await join(way, { disk, address: true, closeMs: Date.now() - 60000 });
    assert.deepEqual([again.sent, again.moved], [null, []], way); assert.match(again.refused, /entry closed.*comes back to your wallet by itself/, way);
  }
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
    assert.match(again.refused, /the seats refused your entry: the fee of this round is another one.*comes back to your wallet by itself/, way);
  }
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

// a run of a day round names the tick it joins at, and a seat takes it as a new one until 10 s after that (round.js LATE_ENTRY_TICK_SLACK_MS)
const tickAgo = (ms) => Number(ticksForMs(BigInt(Date.now() - Number(F.roundOf('tally').startTimeMs) - ms)).ticks);
test('#7814 the page: a kept run goes out again as it is while a seat can take it; past that, and at no seat, it goes in at the round\'s time of now with the same lock', async () => {
  for (const address of [true, false]) for (const [name, ago, heldBy, goes] of [['in time', 5000, [], 'kept'], ['past', 40000, [], 'new'], ['past, at a seat', 40000, ['seat'], null]]) {
    const disk = store(), was = await runOut(await join('run', { disk, closed: 'post' }), { attempt: 1, joinTick: tickAgo(ago) });
    const again = await join('run', { disk, address, heldBy }); assert.deepEqual([again.threw, again.moved], [null, []], name);
    if (goes === 'kept') { assert.equal(bytes(again.sent), bytes(was), name); continue; }
    if (!goes) { assert.equal(again.sent, null, name); assert.doesNotMatch(again.refused, NOTHING); assert.match(again.refused, /a node may have your entry.*locked already.*comes back to your wallet by itself/); assert.equal(recordsOf(disk)[0].entry, toHex(entryId(was))); continue; }
    assert.deepEqual([again.sent.attempt, again.sent.sessionPubkey, again.sent.stakeLockOutpoint], [undefined, undefined, was.stakeLockOutpoint], name);
    const next = await runOut(again, { attempt: 1, joinTick: tickAgo(0) }); assert.equal(recordsOf(disk)[0].entry, toHex(entryId(next)), name);
  }
});

test('#7814 the page: a run that was still in time when the seats were asked keeps its entry, though it is late by their answer: its post may have come in after that', async () => {
  const disk = store(), now = Date.now; let asked = false, was = null; await join('run', { disk, closed: 'lock' });
  try { const got = await join('run', { disk, on: { seats: async () => { was = await runOut(await join('run', { disk, address: true, closed: 'post' }), { attempt: 1, joinTick: tickAgo(5000) }); }, held: () => { asked = true; Date.now = () => now() + 60000; } } }); assert.deepEqual([asked, got.sent, got.moved], [true, null, []]); } finally { Date.now = now; }
  assert.equal(recordsOf(disk)[0].entry, toHex(entryId(was)));
});

test('#7814 only a run past its join moment may be made again: not a move or an order, and not a round whose runs all start together', () => {
  const c = { startTimeMs: 1000000n }, late = 1000000 + 15001;
  assert.deepEqual([runJoinPast({ attempt: 0, joinTick: 0 }, c, late), runJoinPast({ attempt: 0, joinTick: 0 }, c, late - 1), runJoinPast({ joinTick: 0 }, c, late)], [true, false, false]);
});

test('#7814 the hand-over to a seat: a day run\'s entry kept with its lock goes out as it is named there, with its own attempt, tick and key', async () => {
  const kept = { ...whole((await join('run', { disk: store() })).sent), attempt: 1, joinTick: tickAgo(0), sessionPubkey: F.fill(3) }, round = F.roundOf('tally'), out = [], asked = [], seats = ['https://a.example'];
  const day = { start: new Date(Number(round.startTimeMs)).toISOString(), entryOpen: new Date(Number(round.startTimeMs)).toISOString(), entryClose: new Date(Date.now() + 3600000).toISOString(), attempts: 3, runTicks: 10800 };
  const w = { console: { log() {}, warn() {}, error() {} }, location: { hostname: 'arena.example' }, sessionStorage: store(), ARENA_ROUND: round, ARENA_CHAIN: { headers: [], bonds: [] }, ARENA_ADVERT: null, ARENA_ENTRY: kept, ARENA_ROW_NODES: () => seats,
    ARENA_GAMES_FULL: [{ id: toHex(round.gameId), manifest: { duty: [{ kind: 4 }], clients: ['11'.repeat(32)] } }], ARENA_HOSTED_COMMITTEE: async () => seats, ARENA_HANDOFF: async (x) => x,
    ARENA_HOSTED_SESSION_KEY: async (id, index, draw) => { asked.push([index, draw]); const n = index === 1 && draw === 2 ? 3 : 4; return { priv: {}, pub: F.fill(n), pubHex: toHex(F.fill(n)), pkcs8Hex: '00' }; } };
  const C = { ...D, toHex, fromHex, entryId, encodeEntryContract, handoffStartByMs: () => 0, Client: { at: async () => ({ openRound: async () => {}, join: async (e) => { out.push(e); } }) } };
  const answer = async () => ({ ok: true, json: async () => ({ day, level: { seed: 1 }, runs: [], node: '01'.repeat(32) }) });
  new Function('window', 'ARENACLIENT', 'fetch', 'location', 'console', slice('    const dayBoardsKept = new Map();', '    // LOOKING (kanban #3978'))(w, C, answer, w.location, w.console);
  await w.ARENA_HOSTED_GO(RID);
  assert.deepEqual(out.map(bytes), [bytes(kept)]); assert.deepEqual(asked.at(-1), [1, 2]);
});

test('#7814 the page: a round link opened again with nothing kept locks nothing before the player says yes to it; a kept lock is gone on with', async () => {
  const disk = store(), none = await join('run', { disk, link: true }); assert.deepEqual([none.sent, none.moved], [null, []]); assert.match(none.refused, NOTHING);
  await join('pick', { disk, closed: 'lock' }); const got = await join('pick', { disk, link: true }); assert.deepEqual([got.moved, kind(got.sent)], [[], 'order']);
});

test('#7814 the bundle hands the page every rule of the kept press it uses', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), made = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
  const used = Object.keys(K).filter((n) => page.includes('ARENACLIENT.' + n)); assert.ok(used.length > 8);
  assert.deepEqual(used.filter((n) => !made.includes(`${n}: ${n}`)), []);
});

test('#7814 the page: a lock of an older page names no way in: a run goes on, the others read the truth and choose again on the same lock', async () => {
  for (const way of WAYS) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const k = [...Array(disk.length).keys()].map((i) => disk.key(i)).find((x) => x.startsWith('arena.lock.saved.')), { press: _, ...old } = JSON.parse(disk.getItem(k)); disk.setItem(k, JSON.stringify(old));
    // a lock of another order number is looked for by its number, which only the press names
    const again = await join(way, { disk, address: true });
    assert.deepEqual(again.moved, [], way);
    if (way === 'run') { assert.equal(again.refused, null); assert.equal(kind(whole(again.sent)), 'run'); continue; }
    assert.equal(again.sent, null, way); assert.doesNotMatch(again.refused, NOTHING, way); assert.match(again.refused, /locked already.*comes back to your wallet by itself/, way);
    const chosen = await join(way, { disk }); assert.deepEqual([chosen.moved, chosen.refused, kind(chosen.sent)], [[], null, KINDS[way]], way);
  }
});

test('#7814 the page: a join that has ended goes on with every other kept lock of its round', async () => {
  const order = (orderIndex, limitPrice) => ({ chosen: { pick: 1, limitPrice, orderIndex } });
  for (const [name, next] of [['by address', { address: true }], ['a third order pressed', { choice: order(9, 30000) }]]) {
    const disk = store(); await join('pick', { disk, closed: 'lock', choice: order(3, 60000) }); await join('pick', { disk, closed: 'lock', choice: order(5, 52000) });
    const again = await join('pick', { disk, ...next });
    assert.deepEqual(again.all.map((e) => Number(e.limitPrice)).sort(), name === 'by address' ? [52000, 60000] : [30000, 52000, 60000], name);
    assert.deepEqual(again.moved.filter((m) => m === 'LOCK').length, name === 'by address' ? 0 : 1, name);
    assert.ok(recordsOf(disk).every((r) => r.committedTo));
  }
});

test('#7814 the page: opened again in two tabs at once, each kept lock carries one entry', async () => {
  const disk = store(); for (const orderIndex of [3, 5]) await join('pick', { disk, closed: 'lock', choice: { chosen: { pick: 1, limitPrice: 50000 + orderIndex, orderIndex } } });
  const tabs = await Promise.all([join('pick', { disk, address: true }), join('pick', { disk, address: true })]);
  assert.deepEqual(tabs.map((t) => [t.threw, t.moved]), [[null, []], [null, []]]);
  assert.equal(new Set(tabs.flatMap((t) => t.all.map(bytes))).size, 2);
});

test('#7814 the page: a stake whose hand-over was cut off is told as not known, and no other stake is made, by address or by a press', async () => {
  const disk = store(), who = playerFor({ ...F.roundOf('tally'), id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  disk.setItem(`arena.lock.intent.${RID}.${toHex(who.pubkey).slice(0, 16)}`, JSON.stringify({ v: 4, state: 'intent', submitting: true, untagged: true, txid: null }));
  for (const address of [true, false]) {
    const got = await join('run', { disk, address });
    assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.refused, /nobody can tell yet.*No other stake is made for this round.*comes back/); assert.doesNotMatch(got.refused, NOTHING);
  }
});

test('#7814 the page: by the round\'s own address with nothing kept, nothing is locked and the player reads that', async () => {
  const got = await join('run', { disk: store(), address: true });
  assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.refused, NOTHING);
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
const keep = (disk, { round, player, press }, more = {}) => saveLock(disk, { roundId: round.id, playerPubkey: player.pubkey, stake: { preimage: F.fill(3), body: F.fill(4) }, lock: locked(round, more.lock), press, ...more.save });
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
  takePress(disk, who, { ...x.press, choice: 'another' }); assert.equal(openLocks(disk, RID)[0].press.choice, x.press.choice);
});

test('#7814 the key and the salt lie with the lock until its entry is in, or the round is long over', async () => {
  const x = await pressOf('move', { untilMs: 5000 }), who = whoOf(x); assert.ok(x.press.key && x.press.salt);
  const disk = store(); keep(disk, x); dropOldPresses(disk, 4999); assert.ok(lockRecordOf(disk, who).record.press.salt);
  dropOldPresses(disk, 5001); assert.equal(lockRecordOf(disk, who).record.press, undefined);
  const taken = store(); keep(taken, x); const id = entryId(fillEntry(x.built, { stakeLock: F.lockOf(x.round) }));
  bindLockEntry(taken, { ...who, entryId: id }); markLockCommitted(taken, { ...who, entryId: id });
  const { state, record } = lockRecordOf(taken, who); assert.deepEqual([state, 'press' in record], ['committed', false]);
});

test('#7814 a second stake is never locked over a hand-over that was cut off, and one never handed on is let go of', async () => {
  const x = await pressOf('move'), who = whoOf(x), key = `arena.lock.intent.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`;
  const ask = (disk) => lockStake({ ...who, round: x.round, keep: true, storage: disk, stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: x.press, seed: F.seed });
  const disk = store({ [key]: JSON.stringify({ v: 4, state: 'intent', submitting: true, untagged: true, txid: null }) });
  await assert.rejects(ask(disk), /cannot find it: no second lock is made/);
  const unsent = store({ [key]: JSON.stringify({ v: 4, state: 'intent', txid: null }) }); assert.equal(keptLocks(unsent, RID).length, 0);
  await assert.rejects(ask(unsent), (e) => !/no second lock/.test(e.message));
});

test('#7814 that nothing was locked is said only while this browser holds no lock of the round', async () => {
  const x = await pressOf('pick'), who = whoOf(x), says = (disk, said, height) => stakeWords(disk, RID, said, { height });
  const disk = store(), empty = store(); keep(disk, x);
  for (const said of ['the entry closed before it went in - nothing was locked', 'Nothing was staked', 'You are not in this round. Nothing was paid. Tap the game to play the next one', 'this round takes no stake right now. Nothing was locked, your sats stay in your wallet',
    'You are not in this round, and nothing new was paid. An earlier try is kept', 'These warnings were not accepted. Nothing is staked.', 'too late: nothing was taken - try again in a minute.']) {
    assert.equal(says(empty, said), said); assert.doesNotMatch(says(disk, said), NOTHING); assert.match(says(disk, said), /locked already.*comes back to your wallet by itself/); assert.equal(says(disk, says(disk, said)), says(disk, said), 'said once');
  }
  assert.match(says(disk, 'Too few nodes answer. Nothing was staked. Tap again'), /^Too few nodes answer\. A stake of yours .* lock expires\. Tap again$/);
  assert.equal(says(disk, 'the seats refused the pick: closed'), 'the seats refused the pick: closed');
  assert.match(says(disk, '', 900000), /in about a day$/); assert.match(says(disk, '', 900138), /in about 1 h$/); assert.equal(says(empty, ''), '');
  assert.equal(stakeWords(disk, '08'.repeat(32), 'Nothing was locked'), 'Nothing was locked');
  const refused = store(); keep(refused, x); { const { key, record } = lockRecordOf(refused, who); refused.setItem(key, JSON.stringify({ ...record, state: 'refused' })); }
  // read "not stored" a few times, which is not the guardians' word: a slow one may still be accepted, also once it is kept aside for a newer lock
  const slow = /An earlier stake for this round was sent.*If it went through after all, it comes back to your wallet when its lock expires/; assert.match(says(refused, 'Nothing was locked'), slow);
  const aside = store(); { const { key, record } = lockRecordOf(refused, who); aside.setItem(key.replace('.saved.', '.orphan.') + '.17', JSON.stringify(record)); refused.setItem(`arena.ledger.fed.refused-${record.outpoint.txid}`, '[]'); }
  assert.match(says(aside, 'Nothing was locked'), slow); assert.equal(says(refused, 'Nothing was locked'), 'Nothing was locked', 'refused by the guardians and booked back');
  const back = store(); keep(back, x); back.setItem(`arena.stakeback.${RID}.${toHex(refundKeyOf(who.playerPubkey)).slice(0, 16)}.o3`, '1'); assert.equal(says(back, 'Nothing was locked'), 'Nothing was locked');
  const inIt = store(); keep(inIt, x); markLockCommitted(inIt, { ...who, entryId: F.fill(9) }); assert.equal(says(inIt, 'too late - nothing was paid'), 'too late. Your stake for this round went in with your entry, and no other one was made now');
  // one whose transaction is known is looked up and gone on with, and a press after that may lock: only the one nobody can find says that no other stake is made
  const cut = (more) => says(store({ [`arena.lock.intent.${RID}.${toHex(who.playerPubkey).slice(0, 16)}`]: JSON.stringify({ v: 4, state: 'intent', submitting: true, untagged: true, txid: null, ...more }) }), '');
  assert.match(cut({}), /No other stake is made/); for (const more of [{ txid: 'ab' }, { untagged: undefined, submitTag: 't' }]) assert.match(cut(more), /through\. If it went through, it comes back/);
});

test('#7814 why a kept press can no longer go in', () => {
  const now = 1000, p = (own, more) => ({ own, ...more });
  assert.equal(pressPast(p({}), { nowMs: now, closeMs: 1000 }), null); assert.match(pressPast(p({}), { nowMs: now, closeMs: 999 }), /entry closed/);
  assert.match(pressPast(p({ orderExpiryMs: 1000 }), { nowMs: now, closeMs: 5000 }), /order ended/); assert.equal(pressPast(p({ orderExpiryMs: 1001 }), { nowMs: now, closeMs: 5000 }), null);
  assert.equal(pressPast(p({}, { over: 'refused' }), { nowMs: now, closeMs: 5000 }), 'refused'); assert.equal(pressPast(p({}), { nowMs: now, closeMs: 0 }), null);
});

test('#7814 an entry of a lock that was refused is not named on the newer one, and its late refusal leaves the newer press alone', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), now = { ...was, outpoint: { txid: F.fill(0xee), outIdx: 0n } }, late = F.WAYS.pick.late;
  const old = fillEntry(x.built, { stakeLock: was, ...late }), entry = fillEntry(x.built, { stakeLock: now, ...late }), disk = store(); keep(disk, x);
  { const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); }
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: now, press: x.press }), /earlier stake lock/); assert.equal(lockRecordOf(disk, who).record.entry, null);
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: was, press: x.press }), /earlier stake lock/, 'a tab that holds the refused lock still');
  await entryToSend(disk, who, { entry, lock: now, press: x.press });
  pressRefused(disk, RID, old, 'the lock is not accepted'); assert.deepEqual([openLocks(disk, RID)[0].press.over, openLocks(disk, RID)[0].press.key], [undefined, x.press.key]);
  pressRefused(disk, RID, entry, 'closed'); assert.deepEqual([openLocks(disk, RID)[0].press.over, openLocks(disk, RID)[0].press.key], ['the seats refused your entry: closed', null]);
});

test('#7814 the page: an entry another tab named meanwhile is not let go of while its post may be on its way: its very bytes go out again', async () => {
  const disk = store(), order = (limitPrice) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice } }); let first = null; await join('pick', { disk, closed: 'lock', choice: order(60000) });
  const other = await join('pick', { disk, choice: order(41000), on: { seats: async () => { first = (await join('pick', { disk, address: true, closed: 'post' })).sent; } } });
  assert.ok(first); assert.deepEqual([other.moved, other.all.map(bytes)], [[], [bytes(first)]]);
});

test('#7814 the page: an entry that is not sent because its lock was replaced meanwhile is told with what becomes of the stake', async () => {
  for (const way of ['asked', 'move', 'pick']) {
    const disk = store(); await join(way, { disk, closed: 'lock' });
    const got = await join(way, { disk, address: true, pocketKept: async () => { const k = [...Array(disk.length).keys()].map((i) => disk.key(i)).find((x) => x.startsWith('arena.lock.saved.')), r = JSON.parse(disk.getItem(k)); disk.setItem(k, JSON.stringify({ ...r, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); return null; } });
    assert.equal(got.sent, null, way); assert.match(got.refused, /earlier stake lock.*locked already.*comes back to your wallet by itself/, way);
  }
});

test('#7814 the page: a kept lock that cannot be gone on with now is told, and the next one has its turn', async () => {
  const disk = store(), notices = [], on = {}; let reads = 0;
  for (const orderIndex of [3, 5, 7]) await join('pick', { disk, closed: 'lock', choice: { chosen: { pick: 1, limitPrice: 50000 + orderIndex, orderIndex } } });
  on.read = (window) => { on.read = again; window.ARENA_SHOW_NOTICE = (title, words) => notices.push(words); reads += 1; if (reads === 2) throw new Error('the lookup broke off'); }; const again = on.read;
  const got = await join('pick', { disk, address: true, on });
  assert.deepEqual([reads, got.all.length], [3, 2]); assert.equal(notices.length, 1); assert.match(notices[0], /locked already.*comes back to your wallet by itself/);
});

test('#7814 the press lies in the lock\'s own record alone: not in one kept aside, and not in what the wallet frame is handed', async () => {
  const x = await pressOf('move'), who = whoOf(x), disk = store(); keep(disk, x); assert.ok(lockRecordOf(disk, who).record.press.salt); assert.ok(JSON.parse(savedLockRaw(disk, who)).outpoint); assert.equal(JSON.parse(savedLockRaw(disk, who)).press, undefined);
  const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, state: 'refused' }));
  await assert.rejects(lockStake({ ...who, round: x.round, keep: true, storage: disk, stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: x.press, seed: F.seed }));
  const aside = [...Array(disk.length).keys()].map((i) => disk.key(i)).filter((k) => k.startsWith('arena.lock.orphan.')); assert.equal(aside.length, 1);
  assert.deepEqual([JSON.parse(disk.getItem(aside[0])).outpoint, JSON.parse(disk.getItem(aside[0])).press], [record.outpoint, undefined]);
  const failed = JSON.parse(disk.getItem(key.replace('.saved.', '.intent.'))); assert.ok(failed.failed); assert.equal(failed.press, undefined, 'nor in an intent that failed');
});

test('#7814 an intent an older page left: an Arena lock\'s may have been handed on and is not locked over; another lock\'s says so itself', async () => {
  const x = await pressOf('move'), who = whoOf(x), key = `arena.lock.intent.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`;
  const ask = (round) => lockStake({ ...who, round, keep: true, storage: store({ [key]: JSON.stringify({ v: 3, state: 'intent', submitTag: 't', txid: null }) }), stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: x.press, seed: F.seed });
  await assert.rejects(ask(x.round), /cannot find it: no second lock is made/); await assert.rejects(ask({ ...x.round, protocolVersion: 39 }), (e) => !/no second lock/.test(e.message));
});
