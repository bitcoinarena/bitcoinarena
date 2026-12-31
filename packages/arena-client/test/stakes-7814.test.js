// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TABLE OF A STAKE'S STATES (kanban #7814): what this browser knows of each kept stake of a round, what it may do, who can collect it, and the words
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECOND_STAKE, STAKE_ELSEWHERE, STAKE_FIND_MS, lostWords, refusalParts, stakesOf, stakeWords } from '../src/stakes.js';
import { stakesTold } from '../src/kept-press.js';
import { CONFIRM_WHY_MAX, confirmAnswer } from '../src/handoff.js';
import { onTile, inTabs, places, shown, store, toGame } from './page-join-fixture.mjs';

const RID = 'ab'.repeat(32), P = 'cd'.repeat(8), TX = 'ef'.repeat(32), ID = '12'.repeat(32), NOW = 1_000_000_000, CLOSE = NOW + 3_600_000, ME = '01'.repeat(8), OTHER = '02'.repeat(8);
const owner = (wallet = ME, more = {}) => ({ wallet, order: 0, framed: false, ...more });
const lock = (x) => ({ v: 2, state: 'accepted', outpoint: { txid: TX, outIdx: '0' }, fields: { expiration: 1144 }, stakeMsat: '100000', pressedMs: NOW - 1000, owner: owner(), press: { way: 'pick', choice: 'a', entry: '00', own: {} }, entry: null, committedTo: null, ...x });
const intent = (x) => ({ v: 4, state: 'intent', atMs: NOW - 1000, pressedMs: NOW - 1000, submitting: true, txid: null, owner: owner(), press: { way: 'pick', choice: 'a' }, ...x });
const disk = (kind, r, tail = '') => { const s = store(); if (r) s.setItem(`arena.lock.${kind}.${RID}.${P}${tail}`, JSON.stringify(r)); return s; };
const look = (s, x = {}) => stakesOf(s, RID, { tab16: ME, nowMs: NOW, closeMs: CLOSE, ...x });

test('#7814 every state of a kept stake has one row, what may be done from it, and whether another stake is shut out', () => {
  const old = { pressedMs: NOW - STAKE_FIND_MS - 1, atMs: NOW - STAKE_FIND_MS - 1 }, after = { closeMs: NOW - 1 }, ended = { press: { way: 'pick', choice: 'a', entry: '00', own: { orderExpiryMs: NOW - 1 } } };
  for (const [name, s, [row, may, blocks], x] of [
    ['handed over, no answer', disk('intent', intent()), [2, 'find', true]],
    ['the same, longer than it can be found out', disk('intent', intent(old)), [9, 'new', false]],
    ['the same, in a round with one entry', disk('intent', intent(old)), [2, 'find', true], { oneEntry: true }],
    ['"failed" as an older page wrote it, also over a stake that was out', disk('intent', intent({ failed: 'no' })), [2, 'find', true]],
    ['nobody can tell what became of it', disk('intent', intent({ closed: 5 })), [2, 'wait', true]],
    ['the same, longer than it shuts out another order', disk('intent', intent({ ...old, closed: 5 })), [9, 'new', false]],
    ['the same, in a round with one entry', disk('intent', intent({ ...old, closed: 5 })), [2, 'wait', true], { oneEntry: true }],
    ['handed over, its transaction known', disk('intent', intent({ txid: TX })), [3, 'find', true]],
    ['submitted, the guardians\' answer open', disk('saved', lock({ state: 'submitted' })), [3, 'send', true]],
    ['accepted, its entry not sent', disk('saved', lock()), [4, 'send', true]],
    ['the same, longer than it is waited for', disk('saved', lock(old)), [4, 'send', false]],
    ['the same, after the close', disk('saved', lock()), [4, 'wait', false], after],
    ['the same, after the order\'s own end', disk('saved', lock(ended)), [4, 'wait', false]],
    ['its entry sent, not noted as in', disk('saved', lock({ entry: ID })), [5, 'send', true]],
    ['the same, after the close', disk('saved', lock({ entry: ID })), [5, 'ask', false], after],
    ['noted as in', disk('saved', lock({ state: 'committed', entry: ID, committedTo: ID })), [6, 'none', false]],
    ['refused by every seat', disk('saved', lock({ entry: ID, press: { way: 'pick', choice: 'a', entry: '00', over: 'the seats refused your entry: full' } })), [7, 'wait', false]],
    ['an older page\'s lock', disk('saved', lock({ press: undefined, pressedMs: undefined })), [8, 'choose', false]],
    ['an older page\'s lock with its entry named', disk('saved', lock({ press: undefined, pressedMs: undefined, entry: ID })), [8, 'wait', false]],
    ['"not stored" read by an older page, which is no refusal', disk('saved', lock({ state: 'refused', readFrom: 'lockStatus' })), [3, 'send', true]],
    ['kept aside for a newer one', disk('orphan', lock(), '.7'), [9, 'new', false]],
  ]) {
    const [l, ...more] = look(s, x);
    assert.ok(l, name); assert.equal(more.length, 0, name);
    assert.deepEqual([l.row, l.may, l.blocks], [row, may, blocks], name);
  }
  for (const [name, s] of [['no record', disk('saved', null)], ['an intent that failed', disk('intent', intent({ failed: 'no', failedRule: 2 }))], ['an intent never handed over', disk('intent', intent({ submitting: false }))],
    ['refused by the guardians for good', disk('saved', lock({ state: 'refused' }))], ['the same, known before it was kept', disk('intent', intent({ txid: TX, gone: 5 }))]]) assert.deepEqual(look(s), [], name);
});

test('#7814 who is here decides what may be done and what the player reads of the way back, not what is known', () => {
  const says = (s, x) => { const [l] = look(s, x); return [l.row, l.who, l.may, l.collect, stakeWords([l])]; };
  const at = (o) => disk('saved', lock({ owner: o })), tail = (w) => w.replace(/^.*No other stake was made now\. /, '');
  let [row, who, may, collect, words] = says(at(owner()));
  assert.deepEqual([row, who, may, collect], [4, 'tab', 'send', true]); assert.match(tail(words), /^If the round does not take it, it comes back to your wallet while Arena is open in this browser, at the latest once its lock has expired/);
  [row, who, may, collect, words] = says(at(owner(OTHER)), { kept16: [OTHER] });
  assert.deepEqual([row, who, may, collect], [4, 'kept', 'wait', true]); assert.match(tail(words), /to the wallet you staked with/);
  for (const tab16 of [null, ME]) { [row, who, may, collect, words] = says(at(owner(OTHER)), { tab16 });
    assert.deepEqual([row, who, may, collect], [4, 'away', 'wait', false]); assert.equal(tail(words), 'Only the wallet you staked with can collect it: sign in with it here.'); }
  const framed = at(owner(ME, { framed: true }));
  assert.deepEqual(says(framed, { frame: true }).slice(1, 4), ['tab', 'send', true]);
  [row, who, may, collect, words] = says(framed, { frame: false });
  assert.deepEqual([row, who, may, collect], [4, 'frame', 'wait', false]); assert.equal(tail(words), 'It comes back once your wallet is connected here again.');
  // a stake of somebody else shuts out no press of the one who is here
  assert.equal(look(at(owner(OTHER)))[0].blocks, false);
});

test('#7814 a record of an older page names no wallet: its collect note does, and without one it is not here', () => {
  const s = disk('saved', lock({ owner: undefined })), note = (seed, x = {}) => s.setItem(`arena.collect.${RID}.${seed}${x.order ? '.o' + x.order : ''}`, JSON.stringify({ stakeLock: { outpoint: `${TX}:0` }, ...x }));
  assert.equal(look(s)[0].who, 'away');
  note(OTHER); assert.equal(look(s)[0].who, 'away'); assert.equal(look(s, { kept16: [OTHER] })[0].who, 'kept');
  const t = disk('saved', lock({ owner: undefined })); t.setItem(`arena.collect.${RID}.${ME}.o3`, JSON.stringify({ stakeLock: { outpoint: `${TX}:0` }, order: 3 }));
  assert.deepEqual([look(t)[0].who, look(t)[0].order], ['tab', 3]);
});

test('#7814 the words: nothing was locked is said only without a stake, and what is not known is not promised', () => {
  const w = (s, said, x) => stakeWords(look(s, x), said), NONE = /nothing (was|is) (locked|staked|paid)(?! now)/i;
  assert.equal(w(disk('saved', null), 'The table is full. Nothing was staked.'), 'The table is full. Nothing was staked.');
  assert.equal(w(disk('saved', lock()), 'The table is full.'), 'The table is full.', 'words that say nothing of a stake stay as they are');
  for (const [name, s, says, x] of [
    ['2', disk('intent', intent()), /^The table is full\. Your earlier stake for this round is still being checked: no second stake is sent and nothing is paid now\. Try again in a moment\.$/],
    ['4 before', disk('saved', lock()), /Your stake is locked, and your entry is going in\. No other stake was made now/],
    ['4 after', disk('saved', lock()), /The entry closed before yours went in\./, { closeMs: NOW - 1 }],
    ['5 after', disk('saved', lock({ entry: ID })), /Your entry was on its way, and this browser does not know whether it went in\./, { closeMs: NOW - 1 }],
    ['6', disk('saved', lock({ state: 'committed', entry: ID, committedTo: ID })), /Your stake went in with your entry\./],
    ['7', disk('saved', lock({ entry: ID, press: { over: 'the seats refused your entry: full' } })), /The seats refused your entry: full\./],
    ['2, which nobody can tell, in a round with one entry', disk('intent', intent({ closed: 5 })), /^The table is full\. This page got no answer about an earlier payment for this round, so it cannot tell whether your stake went out\. To be safe, it pays nothing more for this round now\. Other rounds are not affected by this\.$/, { oneEntry: true }],
    ['9', disk('orphan', lock(), '.7'), /An earlier stake for this round may be locked, and this page could not find out\. A new one is a second stake\./],
  ]) { const said = w(s, 'The table is full. Nothing was staked.', x); assert.match(said, says, name); assert.doesNotMatch(said, NONE, name); }
  for (const s of [disk('intent', intent()), disk('orphan', lock(), '.7')]) assert.doesNotMatch(w(s, 'Nothing was staked.'), /comes back|expire/, 'nobody measured that it comes back by itself');
  for (const said of [STAKE_CHECKED, STAKE_UNFINISHED]) assert.equal(w(disk('intent', intent({ closed: 5 })), said), said, 'what the lock step says of it stands');
  assert.match(w(disk('intent', intent({ owner: owner(OTHER) })), ''), /^This page closed while your stake was being locked/, 'one of a wallet that is not here is not being checked');
  const both = disk('saved', lock()); both.setItem(`arena.lock.orphan.${RID}.${P}.7`, JSON.stringify(lock({ outpoint: { txid: '34'.repeat(32), outIdx: '0' } })));
  assert.match(w(both, 'Nothing was staked.'), /Your stake is locked.*An earlier stake for this round may be locked/s, 'the stake that is known first, then the other');
});

test('#7814 a payment nobody can name: it is not said that nothing was paid, nor that this round is never paid again, as a round of many orders takes another one later', () => {
  const at = (ms, oneEntry) => look(disk('intent', intent({ closed: 5, pressedMs: NOW - ms, atMs: NOW - ms })), { oneEntry }), says = (l) => stakeWords(l, 'The table is full. Nothing was staked.');
  for (const oneEntry of [true, false]) { assert.ok(at(1000, oneEntry)[0].blocks); assert.ok(says(at(1000, oneEntry)).includes(STAKE_UNFINISHED)); }
  assert.deepEqual(at(STAKE_FIND_MS + 1, false).map((l) => [l.may, l.blocks, l.second]), [['new', false, true]]);
  assert.match(STAKE_UNFINISHED, /cannot tell whether your stake went out/); assert.doesNotMatch(STAKE_UNFINISHED, /nothing (new )?(was|is) |again|never/i);
});

test('#7814 "a new one is a second stake" is said where a press can lock one, and a stake counts as told only once that was read or no press can lock beside it', async () => {
  const SECOND = /A new one is a second stake\.$/, old = { pressedMs: NOW - STAKE_FIND_MS - 1, atMs: NOW - STAKE_FIND_MS - 1 }, over = { press: { way: 'pick', choice: 'a', entry: '00', over: 'the seats refused your entry: full' } };
  const beside = (s) => { s.setItem(`arena.lock.saved.${RID}.${'ce'.repeat(8)}`, JSON.stringify(lock({ entry: ID, outpoint: { txid: '34'.repeat(32), outIdx: '0' } }))); return s; };
  for (const [name, s, x, says, told] of [
    ['no answer yet', disk('intent', intent()), {}, false, [false]], ['the same, late', disk('intent', intent(old)), {}, true, [true]],
    ['submitted, late', disk('saved', lock({ ...old, state: 'submitted' })), {}, true, [true]], ['accepted', disk('saved', lock()), {}, false, [false]], ['the same, late', disk('saved', lock(old)), {}, true, [true]],
    ['its entry sent, late', disk('saved', lock({ ...old, entry: ID })), {}, true, [true]], ['an older page\'s, late', disk('saved', lock({ ...old, press: undefined })), {}, true, [true]],
    ['late, in a round with one entry', disk('saved', lock(old)), { oneEntry: true }, false, [false]], ['late, after the close', disk('saved', lock(old)), { closeMs: NOW - 1 }, false, [true]],
    ['late, beside one that still holds a press back', beside(disk('saved', lock(old))), {}, false, [false, false]], ['refused by every seat', disk('saved', lock(over)), {}, false, [true]],
    ['late, of a wallet that is not here', disk('saved', lock({ ...old, owner: owner(OTHER) })), {}, false, [false]],
  ]) {
    const all = look(s, x), said = stakeWords(all); assert.equal(SECOND.test(said), says, `${name}: ${said}`);
    await stakesTold(s, RID, all, said); assert.deepEqual(look(s, x).map((l) => !!l.record.told), told, name);
  }
});

test('#7814 whatever the table can say of a stake reaches the player as it is, also behind another reason', async () => {
  const late = NOW - STAKE_FIND_MS - 1, said = new Map(), over = 'the seats refused your entry: full', own = [{}, { orderExpiryMs: NOW - 1 }], wallets = [owner(), owner(OTHER), owner('03'.repeat(8)), owner(ME, { framed: true })];
  for (const o of wallets) for (const at of [NOW - 1000, late]) for (const closeMs of [CLOSE, NOW - 1]) for (const oneEntry of [false, true]) for (const press of [undefined, ...own.map((x) => ({ way: 'pick', choice: 'a', entry: '00', own: x })), { way: 'pick', choice: 'a', entry: '00', own: {}, over }]) {
    const more = { owner: o, pressedMs: at, atMs: at, press };
    for (const s of [disk('intent', intent(more)), disk('intent', intent({ ...more, txid: TX })), disk('intent', intent({ ...more, closed: 5 })), disk('intent', intent({ ...more, txid: TX, closed: 5 })), disk('orphan', lock(more), '.7'),
      ...['submitted', 'accepted', 'committed'].flatMap((state) => [null, ID].map((entry) => disk('saved', lock({ ...more, state, entry }))))]) for (const height of [0, 1000]) {
      const all = look(s, { closeMs, oneEntry, kept16: [OTHER] }); if (all.length) said.set(stakeWords(all, '', { height }), { ...all[0], all, height });
    }
  }
  const rows = [...said.values()]; assert.deepEqual([...new Set(rows.map((l) => l.row))].sort(), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual([...new Set(rows.map((l) => l.who))].sort(), ['away', 'frame', 'kept', 'tab']); assert.deepEqual([...new Set(rows.map((l) => l.second))].sort(), [false, true]);
  const window = { ARENA_STAKE_WORDS: (_, words) => words };
  for (const words of [...said.keys(), firstChoiceSaid(), firstChoiceSaid('buy NO at a price of at most 0.6'), STAKE_UNFINISHED, STAKE_ELSEWHERE]) {
    assert.equal(shown(window, words), words);   // the stake's words alone: the press is that stake's own, or they speak of it themselves
  }
  // EVERY REASON BESIDE EVERY STAKE, in every place: why this press did not go in, in that place's own words, then the stake's as they are. The text is the one the page makes, "nothing was locked"
  // in it replaced by what is known. A reason with no words of its own must not invite to tap again, which would be a second stake
  const NOT_IN = 'This order did not go in.', unknown = 'words nobody has written yet', reasons = ['the player wallet holds less than this round\'s stake', 'the deposit was closed', 'too late for this round', 'replaced by another PLAY', 'not seated yet', 'the seats did not answer',
    'its settlement committee names another', 'that round already seats 2 players', 'the federation is HALTED', 'the window closed 5 s ago', 'your wallet is empty', 'the player declined', 'the game asked for a stake of 5', 'your last order in this round is still going in', 'the entry closed before it went in', NOT_IN.slice(0, -1), unknown];
  const NOTHING = 'Nothing was locked, your sats stay in your wallet.', AGAIN = [' Please try again.', '. Tap PLAY again.', '', ' Try PLAY again.', ' Tap again.', ' Tap again to play the next one.'];
  // beside a stake no place may ask the player to tap again, which would be a second order; what the agreed sentences say of trying goes on after "again"
  const INVITES = /\b(?:tap|try)(?: play)? again(?! in a moment| to go on)/i, asks = { line: [], card: [], game: [], tile: [] }, wrong = []; let turn = 0, texts = 0;
  const want = Object.fromEntries(reasons.map((why) => { const { line, card } = places(window, why); return [why, { line: why === 'the deposit was closed' ? 'The deposit was cancelled.' : line.replace(/\.?$/, '.').replace(/ Tap again(?: to (?:play the next|sit at another) one)?\.$/, '').replace(/^Your order did not go in\. Tap again - .*/, NOT_IN), card: card.replace(/ Nothing was paid\.$/, '') }]; }));
  assert.match(want[reasons[0]].line, /^Not enough sats/); assert.equal(want[unknown].line, NOT_IN); assert.doesNotMatch(want[unknown].card, /again/); let most = 0;
  const ofThePress = (stake) => [STAKE_CHECKED, STAKE_UNFINISHED].some((s) => stake.toLowerCase().startsWith(s.toLowerCase()));
  for (const [stake, { all, height }] of said) for (const why of reasons) for (const again of [0, 1, 2].map(() => AGAIN[turn++ % AGAIN.length])) {
    const text = stakeWords(all, `${why}. ${NOTHING}${again}`, { height }), got = { ...places(window, text), game: await toGame(window, text), tile: stakeWords(all, onTile(window, text)) }; texts += 1;
    for (const k of Object.keys(asks)) if (INVITES.test(got[k])) asks[k].push(got[k]);
    for (const k of ['line', 'card']) { const right = ofThePress(stake) ? stake : `${want[why][k]} ${stake}`; if (got[k] !== right) wrong.push([k, got[k], right]); }
    if (!ofThePress(stake)) assert.ok(got.game.startsWith(why)); assert.ok(got.game.includes(stake), got.game); assert.ok(shown(window, text)); most = Math.max(most, got.game.length);
  }
  assert.ok(!Object.values(asks).flat().length, `of ${texts} texts these ask to tap again: ${Object.entries(asks).map(([k, l]) => `${k} ${l.length}`).join(', ')}, such as "${Object.values(asks).flat()[0]}"`);
  assert.deepEqual(wrong.slice(0, 1), []);
  assert.ok(most > 300 && most < CONFIRM_WHY_MAX, String(most));
  // the lock step's own refusal, with an agreed sentence of the stake in it; and without a stake's words every text stays as it is
  const [{ all: some }] = said.values(); assert.doesNotMatch(await toGame(window, stakeWords(some, `the stake lock was not made: ${STAKE_CHECKED}. Tap PLAY again.`)), INVITES);
  for (const why of reasons) for (const again of AGAIN) for (const [stakes, text] of [[[], `${why}. ${NOTHING}${again}`], [some, `${why}.${again}`]]) assert.equal(stakeWords(stakes, text), text);
  // KNOWN, AS BEFORE THIS RULE, and nothing else may join them:
  const [[first, { all }]] = [...said].filter(([, l]) => l.row === 6), sent = [...said].find(([, l]) => l.row === 5 && !l.closed)[1].all, TAP = /^Your order did not go in\. Tap again/;
  // a reason that does not say that nothing was locked says nothing of the stake either: the page has only that one place to put it
  for (const why of reasons) assert.equal(stakeWords(all, why), why);
  assert.match(places(window, stakeWords(all, unknown)).line, TAP);
  // the same for this press's own entry, sent and not answered by every seat: only the order line over an older framed game says it so, the window and the tile have #6902's words
  assert.match(places(window, stakeWords(sent, 'the seats refused the pick: no answer | busy')).line, TAP);
  // a round opened again whose game cannot be loaded, with a stake nobody could find: over an older framed game the order line has one sentence too many, as nobody pressed
  const [[lost, { all: old }]] = [...said].filter(([, l]) => l.row === 9);
  assert.equal(places(window, stakeWords(old, 'The game of round 07070707 could not be loaded. Nothing was paid. Tap the game to try again')).line, `${NOT_IN} ${lost} Tap the game to try again.`);
  // a seat's text so long that the game's answer passes its limit: the reason goes and the stake's words stay
  assert.equal(await toGame(window, stakeWords(all, `${'no room '.repeat(200)}. ${NOTHING}`)), first);
  for (const words of [STILL_PLACED, STAKE_CHECKED]) assert.equal(shown(window, words), words[0].toUpperCase() + words.slice(1) + '.');
  // the longest: two stakes, and a seat's reason in the first one's words; the warning stands at its end
  const two = disk('saved', lock({ entry: ID, owner: owner(OTHER), fields: { expiration: 1288 }, press: { over: over + ' ' + 'why not '.repeat(50) } })); two.setItem(`arena.lock.orphan.${RID}.${P}.7`, JSON.stringify(lock()));
  const longest = stakeWords(look(two, { kept16: [OTHER] }), '', { height: 1000 }); assert.ok(longest.length > 700 && longest.endsWith(SECOND_STAKE), longest);
  for (const words of [...said.keys(), longest]) assert.equal(confirmAnswer({ id: '1', ok: false, why: words }).why, words);
});

test('#7814 a reason with no sentence of ours about a stake is not cut to a piece, however near a seat\'s own words come', () => {
  for (const words of ['the seats refused the entry: full', 'your wallet is empty', 'the entry closed before it went in', '', 'that round already holds 3 entries with no stake lock: try again in a minute, or once your stake lock is made',
    'the seats refused the entry: your stake is locked in another federation than the round names', 'the seats refused the entry: your stake for this round belongs to another key', 'the seats refused the entry: your stake for this round went to another table',
    'the seats refused the entry: your earlier stake for this round is unknown here', 'the seats refused the entry: an earlier stake for this round may be missing', 'the seats refused the entry: your entry was on its way too long', 'the seats refused the entry: the entry closed before yours came']) {
    assert.equal(refusalParts(words).stake, '', words); if (words) assert.equal(confirmAnswer({ id: '1', ok: false, why: words }).why, words);
  }
});

// the lock step itself: `round` 7, two orders of one wallet, and one of another
const { lockStake, onLockRecord, roundsNotPaidAgain, STAKE_CHECKED, STAKE_UNFINISHED, STILL_PLACED, firstChoiceSaid, takeUpStake } = await import('../src/page-lock.js'), F = await import('./entry-before-lock-fixture.mjs'), { toHex } = await import('../../arena-protocol/src/hash.js');
const { playerFor } = await import('../src/join.js'), { refundKeyOf } = await import('../../arena-protocol/src/stake-lock.js');
const ROUND = { ...F.roundOf(F.WAYS.pick.game), entryCloseMs: BigInt(Date.now() + 3_600_000) }, HEX = toHex(ROUND.id), W16 = toHex(F.seed).slice(0, 16);
const player = (order, seed = F.seed) => playerFor(ROUND, { seed, curve: F.curve, order }), p16 = (order, seed) => toHex(player(order, seed).pubkey).slice(0, 16);
const press = (s, order, x = {}) => lockStake({ roundId: ROUND.id, playerPubkey: player(order, x.seed).pubkey, order, round: ROUND, keep: true, storage: s, stake: { ...F.stake, preimage: F.fill(3), body: F.fill(4) }, press: { way: 'pick', choice: 'b' }, seed: F.seed, ...x });
const goesOn = (p) => assert.rejects(p, (e) => !/no second lock|still being placed/.test(e.message));   // no lock client here: past every check it ends for that

test('#7814 no stake is locked beside one that is not settled, whatever its order number; after ten minutes a press may again', async () => {
  const at = (ms) => ({ pressedMs: Date.now() - ms, atMs: Date.now() - ms, owner: { wallet: W16, order: 0, framed: false } });
  for (const [name, kind, r] of [['no answer', 'intent', intent(at(150_000))], ['transaction known', 'intent', intent({ ...at(150_000), txid: TX })], ['accepted', 'saved', lock(at(1000))], ['entry sent', 'saved', lock({ ...at(1000), entry: ID })]]) {
    const s = store(); s.setItem(`arena.lock.${kind}.${HEX}.${p16(0)}`, JSON.stringify(r));
    await assert.rejects(press(s, 1), new RegExp(STILL_PLACED), name);
    const late = store(); late.setItem(`arena.lock.${kind}.${HEX}.${p16(0)}`, JSON.stringify({ ...r, ...at(STAKE_FIND_MS + 1000) }));
    await goesOn(press(late, 1));
    await assert.rejects(press(late, 1, { oneEntry: true }), new RegExp(STILL_PLACED), name + ', one entry');
  }
  const s = store(); s.setItem(`arena.lock.saved.${HEX}.${p16(0)}`, JSON.stringify(lock({ ...at(1000), state: 'committed', entry: ID, committedTo: ID, told: true })));
  await goesOn(press(s, 1));
  // one that went in after this page's look, from another tab: the player has not read so, and it is asked again here
  const unread = store(); unread.setItem(`arena.lock.saved.${HEX}.${p16(0)}`, JSON.stringify(lock({ ...at(1000), state: 'committed', entry: ID, committedTo: ID })));
  await assert.rejects(press(unread, 1), new RegExp(STILL_PLACED), 'in, not read of'); await goesOn(press(unread, 1, { oneEntry: true }));
  const other = store(); other.setItem(`arena.lock.saved.${HEX}.${p16(0)}`, JSON.stringify(lock({ ...at(1000), owner: { wallet: OTHER, order: 0, framed: false } })));
  await goesOn(press(other, 1));
});

test('#7814 a stake of another round holds no order back, also while the guardians are asked for it and do not answer', async () => {
  const s = store(), now = Date.now(), B = { ...ROUND, id: F.fill(8) }, pubkey = playerFor(B, { seed: F.seed, curve: F.curve, order: 1 }).pubkey, inB = () => press(s, 1, { round: B, roundId: B.id, playerPubkey: pubkey });
  s.setItem(`arena.lock.intent.${HEX}.${p16(0)}`, JSON.stringify(intent({ atMs: now, pressedMs: now, submitTag: 't', owner: { wallet: W16, order: 0, framed: false } })));
  await inTabs(async () => {
    let asked = null; const asking = new Promise((go) => { asked = go; }), silent = () => { asked(); return new Promise(() => {}); };
    takeUpStake(s, { round: ROUND, roundId: ROUND.id, playerPubkey: player(0).pubkey, seed: F.seed, client: { lockKeptUnder: silent, locksByRefundKey: silent } }).catch(() => {});
    await asking; await goesOn(inB()); await assert.rejects(press(s, 1), new RegExp(STILL_PLACED));
  });
});

test('#7814 a round whose stake nobody can tell of is paid no more with that key, and the tile passes over it for that player alone', () => {
  const s = store(), at = `arena.lock.intent.${HEX}.${p16(0)}`, r = intent({ atMs: 5, pressedMs: 5, refundPk: toHex(refundKeyOf(player(0).pubkey)), owner: { wallet: W16, order: 0, framed: false } }), over = (seed) => [...roundsNotPaidAgain(s, { seed, curve: F.curve })];
  s.setItem(at, JSON.stringify(r)); assert.deepEqual(over(F.seed), []);
  s.setItem(at, JSON.stringify({ ...r, closed: 5 })); assert.deepEqual([over(F.seed), over(F.fill(0x44))], [[HEX], []]);
});

test('#7814 the record of a press names its wallet, its order and when it was made, from before the lock on', async () => {
  const s = store(), put = s.setItem; let first = null; s.setItem = (k, v) => { if (!first && k.startsWith('arena.lock.intent.')) first = JSON.parse(v); put(k, v); };
  await goesOn(press(s, 2, { pressedMs: 5 })); assert.deepEqual([first.owner, first.pressedMs], [{ wallet: W16, order: 2, framed: false }, 5]);
});

test('#7814 one browser lock for the round: a second order waits out a step on the first one\'s record, and is refused while that one is being locked', async () => {
  const held = new Map(), locks = { request: async (name, a, b) => { const fn = b || a, soft = b && a.ifAvailable; if (held.has(name)) { if (soft) return fn(null); while (held.has(name)) await held.get(name); }
    let free; held.set(name, new Promise((r) => { free = r; })); try { return await fn({ name }); } finally { held.delete(name); free(); } } };
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  try {
    const step = onLockRecord({ roundId: ROUND.id, playerPubkey: player(0).pubkey }, () => new Promise((r) => setTimeout(r, 200)));
    await goesOn(press(store(), 1)); await step;
    let done; const long = locks.request(`arena.lock.${HEX}`, () => new Promise((r) => { done = r; }));
    await assert.rejects(press(store(), 1), /another tab is locking/); done(); await long;
  } finally { Object.defineProperty(globalThis, 'navigator', was); }
});

test('#7814 the words of a lost round with another stake beside the played one: that it is lost, and apart from it what comes back', () => {
  const lost = 'You lost this round: no payout, the stake went to the round\u2019s pool. Another stake of 1,980 sat, which the round did not take, ';
  assert.equal(lostWords(1980000n, { block: 464 }), lost + 'comes back to your wallet, at the latest from block 464.');
  assert.equal(lostWords('1980000'), lost + 'comes back to your wallet.');
  assert.equal(lostWords(1980000n, { back: true, block: 464 }), lost + 'came back to your wallet.');
});
