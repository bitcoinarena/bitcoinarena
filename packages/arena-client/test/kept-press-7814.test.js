// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { join, slice, store, RID } from './page-join-fixture.mjs';
import { entryChoice, joinPress, buildChosenEntry } from '../src/entry-before-lock.js';
import { fillEntry, playerFor } from '../src/join.js';
import { entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { bindLockEntry, keptLocks, lockRecordOf, lockStake, markLockCommitted, onLockRecord, saveLock, savedLockRaw, seatCommittedLock } from '../src/page-lock.js';
import { dropOldPresses, entryToSend, openLocks, pressFromKept, pressPast, pressRefused, pressToKeep, stakeWords, takePress } from '../src/kept-press.js';

// A PLAYER WHOSE STAKE IS LOCKED OPENS THE ROUND AGAIN (kanban #7814): `disk` is the browser's storage, which outlives the page
const NOTHING = /nothing (was|is|new was) (locked|staked|paid|taken)/i, bytes = (e) => toHex(encodeEntryContract(e)), kind = (e) => (e.commit ? 'move' : e.limitPrice ? 'order' : 'run');
const KINDS = { asked: 'move', move: 'move', pick: 'order', run: 'run' }, WAYS = Object.keys(F.WAYS);
const recordsOf = (disk) => keptLocks(disk, RID).map((l) => l.record), whole = (e) => (e.sessionPubkey ? e : { ...e, roundId: F.fill(7), sessionPubkey: F.fill(1) });
const noManifest = () => { throw new Error('the game of this round is not known yet'); };
// the bridge's part of a run: its session key is put on the entry, and the entry is named on the lock before the post
const runOut = async (got) => { const e = whole(got.sent); await got.window.ARENA_STAKE_LOCK.onNamed(entryId(e), encodeEntryContract(e)); return e; };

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
  const disk = store(), chosen = { ...F.WAYS.pick.choice.chosen, orderExpiryMs: Date.now() + 1500 };
  await join('pick', { disk, closed: 'lock', choice: { chosen } });
  await new Promise((go) => setTimeout(go, chosen.orderExpiryMs + 20 - Date.now()));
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

test('#7814 the page: a round link opened again with nothing kept locks nothing before the player says yes to it; a kept lock is gone on with', async () => {
  const disk = store(), none = await join('run', { disk, link: true }); assert.deepEqual([none.sent, none.moved], [null, []]); assert.match(none.refused, NOTHING);
  await join('pick', { disk, closed: 'lock' }); const got = await join('pick', { disk, link: true }); assert.deepEqual([got.moved, kind(got.sent)], [[], 'order']);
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
    const got = await join('run', { disk, address }); assert.ok(!got.steps.includes('open'), 'no wallet is opened to pay');
    assert.deepEqual([got.sent, got.moved], [null, []]); assert.match(got.refused, /nobody can tell yet.*No other stake is made for this round.*comes back/); assert.doesNotMatch(got.refused, NOTHING);
  }
});

test('#7814 the page: an intent an older page left of an Arena lock asks for no deposit either', async () => {
  const round = F.roundOf('tally', { named: true }), who = playerFor({ ...round, id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  for (const [record, pays] of [[{ v: 3, state: 'intent', txid: null }, false], [{ v: 3, state: 'intent', txid: null, failed: 'x' }, true]]) {
    const disk = store(); disk.setItem(`arena.lock.intent.${RID}.${toHex(who.pubkey).slice(0, 16)}`, JSON.stringify(record));
    const got = await join('run', { disk }); assert.equal(got.moved.length > 0, pays); if (!pays) assert.match(got.refused, /nobody can tell yet/);
  }
});

test('#7814 the page: a wallet short of the stake is asked for no deposit while an earlier hand-over is unclear, also one left beside a refused lock', async () => {
  const round = { ...F.roundOf('tally', { named: true }), id: F.fill(7) }, who = playerFor(round, { seed: F.seed, curve: F.curve }), at = `${RID}.${toHex(who.pubkey).slice(0, 16)}`;
  const intent = { v: 4, state: 'intent', submitting: true, untagged: true, txid: null }, refused = { v: 2, state: 'refused', outpoint: { txid: 'dd'.repeat(32), outIdx: '0' }, fields: {} };
  for (const [name, kept, asked] of [['the intent alone', [intent, null], false], ['beside a refused lock', [intent, refused], false], ['beside a refused lock, from an older page', [{ v: 3, state: 'intent', txid: null }, refused], false],
    ['one that failed', [{ ...intent, failed: 'x' }, null], true], ['a refused lock alone', [null, refused], true]]) {
    const disk = store(); [['intent', kept[0]], ['saved', kept[1]]].forEach(([k, r]) => { if (r) disk.setItem(`arena.lock.${k}.${at}`, JSON.stringify(r)); });
    const got = await join('run', { disk, short: true }); if (asked) { assert.ok(got.moved.length > 0, name); continue; }
    assert.deepEqual(got.moved, [], name); assert.match(got.refused, /nobody can tell yet/, name); assert.doesNotMatch(got.refused, NOTHING, name);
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
  for (const kind of ['intent', 'orphan']) { const at = `arena.lock.${kind}.${RID}.${toHex(x.player.pubkey).slice(0, 16)}`, one = store({ [at]: JSON.stringify({ press: x.press }) }); dropOldPresses(one, 5001); assert.equal(JSON.parse(one.getItem(at)).press, undefined, kind); }
  const noEnd = store(); keep(noEnd, { ...x, press: { ...x.press, untilMs: 0 } }); dropOldPresses(noEnd, 5001); assert.ok(lockRecordOf(noEnd, who).record.press, 'one that names no end stays');
  const booked = store(); keep(booked, x); const { key, record: was } = lockRecordOf(booked, who); booked.setItem(`arena.ledger.fed.refused-${was.outpoint.txid}`, '[]');
  dropOldPresses(booked, 5001); assert.equal(JSON.parse(booked.getItem(key)).press, undefined, 'also of a stake that is back already');
  const taken = store(); keep(taken, x); const id = entryId(fillEntry(x.built, { stakeLock: F.lockOf(x.round) }));
  bindLockEntry(taken, { ...who, entryId: id }); markLockCommitted(taken, { ...who, entryId: id });
  const { state, record } = lockRecordOf(taken, who); assert.deepEqual([state, 'press' in record], ['committed', false]);
});

test('#7814 the page: as it opens and every minute after, the keys and salts of rounds long over go, with no join', async () => {
  const x = await pressOf('move', { untilMs: Date.now() - 1 }), y = await pressOf('move', { untilMs: Date.now() + 3600000 }), disk = store(), ticks = []; keep(disk, x);
  const kept = () => lockRecordOf(disk, whoOf(x)).record.press;
  new Function('ARENACLIENT', 'vault', 'setInterval', slice('    const dropOldPresses = ', '\n    // EACH TAB IS A SEPARATE PLAYER'))({ dropOldPresses }, () => disk, (f, ms) => ticks.push([f, ms]));
  assert.equal(kept(), undefined); assert.deepEqual(ticks.map(([, ms]) => ms), [60000]);
  const again = (press) => { const { key, record } = lockRecordOf(disk, whoOf(x)); disk.setItem(key, JSON.stringify({ ...record, press })); ticks[0][0](); };
  again(y.press); assert.ok(kept().key && kept().salt); again(x.press); assert.equal(kept(), undefined);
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
  assert.match(says(disk, 'You are not in this round, and nothing new was paid. An earlier try is kept'), /^You are not in this round\. A stake of yours .* lock expires\. An earlier try is kept$/);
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
  { const { key, record } = lockRecordOf(refused, who); inIt.setItem(key.replace('.saved.', '.orphan.') + '.17', JSON.stringify({ ...record, outpoint: { txid: 'ab'.repeat(32), outIdx: '0' } })); }
  assert.match(says(inIt, 'too late - nothing was paid'), /went in with your entry.*An earlier stake was sent for this round too.*comes back to your wallet when its lock expires$/);
  // one whose transaction is known is looked up and gone on with, and a press after that may lock: only the one nobody can find says that no other stake is made
  const cut = (more) => says(store({ [`arena.lock.intent.${RID}.${toHex(who.playerPubkey).slice(0, 16)}`]: JSON.stringify({ v: 4, state: 'intent', submitting: true, untagged: true, txid: null, ...more }) }), '');
  assert.match(cut({}), /No other stake is made/); for (const s of [cut({}), says(aside, '')]) assert.doesNotMatch(s, /for this round too/, 'the only one there is, told once'); for (const more of [{ txid: 'ab' }, { untagged: undefined, submitTag: 't' }]) assert.match(cut(more), /through\. If it went through, it comes back/);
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
  await assert.rejects(entryToSend(disk, who, { entry: old, lock: was, press: x.press }), /earlier stake lock/, 'nor does it send the entry named on the newer lock beside its own');
  pressRefused(disk, RID, old, 'the lock is not accepted'); assert.deepEqual([openLocks(disk, RID)[0].press.over, openLocks(disk, RID)[0].press.key], [undefined, x.press.key]);
  pressRefused(disk, RID, entry, 'closed'); assert.deepEqual([openLocks(disk, RID)[0].press.over, openLocks(disk, RID)[0].press.key], ['the seats refused your entry: closed', null]);
});

test('#7814 a seat that commits an earlier lock of the round does not commit the newer one, whose press stays', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), disk = store(); keep(disk, x);
  const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } }));
  for (const outpoint of [was.outpoint, { txid: F.fill(0xee), outIdx: 1n }]) markLockCommitted(disk, { ...who, entryId: F.fill(9), outpoint }); assert.equal(openLocks(disk, RID)[0].press.key, x.press.key);
  markLockCommitted(disk, { ...who, entryId: F.fill(9), outpoint: { txid: F.fill(0xee), outIdx: 0n } }); assert.equal(lockRecordOf(disk, who).state, 'committed');
});

test('#7814 the page: the commit it notes names the lock its entry went in with, in a join and for a kept one', async () => {
  const disk = store(), got = await join('run', { disk }), said = await runOut(got), [mine] = keptLocks(disk, RID), beat = () => new Promise((go) => setTimeout(go, 5));
  const newer = { ...mine.record, entry: null, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } }, who = playerFor({ ...F.roundOf('tally', { named: true }), id: F.fill(7) }, { seed: F.seed, curve: F.curve });
  const page = {}; new Function('window', 'ARENACLIENT', 'vault', slice('    window.ARENA_KEPT_LOCK = ', '\n    };') + '\n    };')(page, { fromHex, toHex, seatCommittedLock, putRoomy: () => {}, savedLock: () => ({ stake: F.stake, lock: got.window.ARENA_STAKE_LOCK }) }, () => disk);
  for (const [name, commit] of [['join', () => got.window.ARENA_STAKE_LOCK.onCommitted(entryId(said))], ['kept', () => page.ARENA_KEPT_LOCK(RID, who.pubkey, []).committed(entryId(said))]]) {
    disk.setItem(mine.key, JSON.stringify(newer)); commit(); await beat(); assert.equal(keptLocks(disk, RID)[0].state, 'accepted', name + ': a newer lock is left alone');
    disk.setItem(mine.key, JSON.stringify(mine.record)); commit(); await beat(); assert.equal(keptLocks(disk, RID)[0].state, 'committed', name + ': its own');
  }
});

test('#7814 a seat\'s commit waits while another tab puts a newer lock on the record, and leaves that one alone', async () => {
  const x = await pressOf('pick'), who = whoOf(x), was = F.lockOf(x.round), disk = store(); keep(disk, x);
  let write; const writes = new Promise((go) => { write = go; }), before = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), queue = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name, f) => { const turn = (queue.get(name) || Promise.resolve()).then(f); queue.set(name, turn); return turn; } } } });
  try {
    const other = onLockRecord(who, async () => { await writes; const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, outpoint: { txid: 'ee'.repeat(32), outIdx: '0' } })); });
    const said = seatCommittedLock(disk, { ...who, entryId: F.fill(9), outpoint: was.outpoint }); await new Promise((go) => setImmediate(go)); write(); await Promise.all([other, said]);
    assert.deepEqual([lockRecordOf(disk, who).state, openLocks(disk, RID)[0].press.key], ['accepted', x.press.key]);
    await seatCommittedLock(disk, { ...who, entryId: F.fill(9), outpoint: { txid: F.fill(0xee), outIdx: 0n } }); assert.equal(lockRecordOf(disk, who).state, 'committed');
  } finally { if (before) Object.defineProperty(globalThis, 'navigator', before); else delete globalThis.navigator; }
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
