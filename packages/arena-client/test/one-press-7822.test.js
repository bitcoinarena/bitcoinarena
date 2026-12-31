// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from './entry-before-lock-fixture.mjs';
import { inTabs, join, slice, store, RID } from './page-join-fixture.mjs';
import { entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { firstChoiceSaid, STILL_PLACED, keptLocks, lockRecordOf, markLockCommitted, onLockRecord } from '../src/page-lock.js';
import { dropOldPresses, keptPlayerSig, pressRefused, signedOnce } from '../src/kept-press.js';

// ONE PRESS, ONE RECORD (kanban #7822, #7824, #7825, #7826), and every step on a lock's record in its turn (kanban #7814)
const order = (limitPrice, orderIndex = 0) => ({ chosen: { ...F.WAYS.pick.choice.chosen, limitPrice, orderIndex } }), bytes = (e) => toHex(encodeEntryContract(e)), tx = 'ee'.repeat(32);
const change = (disk, more) => { for (const { key, record } of keptLocks(disk, RID)) disk.setItem(key, JSON.stringify({ ...record, ...more })); };
const hexId = (e) => toHex(entryId(e));

/** The lobby's own answer to a press, up to where the join starts. */
function lobby(going, rows = [RID, 'aa'.repeat(32)]) {
  const list = rows.map((id) => ({ id, join: 'round=' + id, joinable: true, free: false, stakeSats: 100, raw: {} })), window = { ARENA_LOBBY: list, ARENA_LOBBY_ROWS: list, ARENA_JOIN: going };
  const location = { pathname: '/', search: '?game=x' }, history = { replaceState: (a, b, to) => { location.search = to.slice(1); } };
  const act = new Function('window', 'ARENACLIENT', 'pickFor', 'ORDER_CUTOFF_MS', 'console', 'history', 'location', 'withGame', 'sessionStorage', 'return { ' + slice('        join(id, { holdUntilMs = 0, next = false, link = false, leave = false', '          sayJoining(join, holdUntilMs') + " return 'STARTS'; } };")(
    window, { STILL_PLACED, toHex }, () => null, 3000, { log() {}, warn() {} }, history, location, (s) => '?' + s, store());
  return { window, location, tap: (id, press) => act.join(id, { press }) };
}
const asked = (commit) => ({ round: RID, asked: { round: RID, session: '11', commit } }), move = (n) => ({ round: RID, hiding: { round: RID, move: n } }), limit = (p) => ({ round: RID, chosen: { round: RID, pick: 1, limitPrice: p, confirmed: true } });

test('#7824 a second press for the round that is being joined: the same choice is that join, another one is refused and leaves the join alone, before and after its lock', () => {
  for (const locking of [false, true]) {
    const mine = asked('ab'), going = { state: 'joining', round: RID, press: mine, locking }, was = { ...going }, l = lobby(going);
    const same = asked('ab'); assert.equal(l.tap(RID, same), true); assert.equal(same.as, mine);
    for (const other of [asked('cd'), move(1), limit(50000)]) { assert.equal(l.tap(RID, other), false); assert.equal(other.refused, STILL_PLACED); assert.equal(l.window.ARENA_JOIN_ANSWER.why, STILL_PLACED); }
    assert.equal(l.window.ARENA_JOIN, going); assert.deepEqual(going, was); assert.equal(mine.refused, undefined);
  }
  // two orders are two stakes, also at the same price
  const l = lobby({ state: 'joining', round: RID, press: limit(50000) }), two = limit(50000); assert.equal(l.tap(RID, two), false); assert.equal(two.refused, STILL_PLACED);
});

test('#7814 another tab of this browser plays a paid round: the press for this one hears so itself, and the page does not wait for a join nobody started', () => {
  const l = lobby(null), press = limit(50000); l.window.ARENA_PAID_RUN_ELSEWHERE = () => 'aa'.repeat(32);
  assert.equal(l.tap(RID, press), true); assert.match(press.refused, /another tab of this browser is playing a paid round/); assert.equal(press.join, undefined);
});
test('#7824 a press for another round: beside a join that locks it is refused and says why, before the lock it takes its place', () => {
  const other = 'aa'.repeat(32), press = () => ({ round: other, asked: { round: other, commit: 'cd' } });
  const locks = { state: 'joining', round: RID, press: asked('ab'), locking: true }, l = lobby(locks), no = press();
  assert.equal(l.tap(other, no), false); assert.match(no.refused, /still going in/); assert.equal(l.window.ARENA_JOIN, locks); assert.equal(locks.state, 'joining'); assert.equal(locks.press.refused, undefined);
  const early = { state: 'joining', round: RID, press: asked('ab') }; assert.equal(lobby(early).tap(other, press()), 'STARTS'); assert.equal(early.cancelled, true);
});

test('#7826 a second round pressed before the first join\'s lock: the address both go back to is the one from before the first press', () => {
  const l = lobby(null), other = 'aa'.repeat(32), press = (round) => ({ round, asked: { round, commit: 'cd' } });
  assert.equal(l.tap(RID, press(RID)), 'STARTS'); assert.match(l.location.search, new RegExp(RID)); assert.equal(l.tap(other, press(other)), 'STARTS'); assert.match(l.location.search, new RegExp(other));
  assert.deepEqual([l.window.ARENA_LOBBY_BACK, l.window.ARENA_JOIN.back], ['?game=x', '?game=x']);
  // a join that ended has given its address back: the next press goes back to where the page is then
  l.window.ARENA_JOIN.state = 'refused'; l.location.search = '?game=y'; l.tap(RID, press(RID)); assert.equal(l.window.ARENA_LOBBY_BACK, '?game=y');
});

test('#7825 two joins under way: each round\'s run gets the lock and the seats of its own join', async () => {
  const got = [], at = async (discovery, opts) => { got.push([discovery.nodes, opts.stakeLock]); return {}; };
  const window = { ARENA_NODES: ['the last one\'s'], ARENA_JOINED: { [RID]: { stakeLock: 'lock 1', nodes: ['seat 1'] }, [tx]: { stakeLock: 'lock 2', nodes: ['seat 2'] } } };
  const src = slice('        const joined = (opts && opts.roundIdGiven', '          .then(function (client) {');
  const call = new Function('window', 'ARENACLIENT', 'at', 'verify', 'discovery', 'opts', src);
  for (const id of [RID, tx]) await call(window, { toHex }, at, null, {}, { roundIdGiven: fromHex(id) });
  assert.deepEqual(got, [[['seat 1'], 'lock 1'], [['seat 2'], 'lock 2']]);
});

test('#7822 an order takes the first number with no kept record, whatever the tab\'s counter says', async () => {
  const disk = store(), first = await join('pick', { disk, choice: order(60000) }); assert.ok(first.sent); assert.equal(first.press.orderIndex, 0);
  await first.window.ARENA_ORDER_TOLD(RID, hexId(first.sent));
  const again = await join('pick', { disk, choice: order(41000) });   // the page opened again: its counter begins at 0
  assert.equal(again.refused, null); assert.equal(again.press.orderIndex, 1); assert.deepEqual([again.moved.at(-1), Number(again.sent.limitPrice)], ['LOCK', 41000]);
  assert.notEqual(toHex(again.sent.playerPubkey), toHex(first.sent.playerPubkey)); assert.equal(keptLocks(disk, RID).length, 2);
});

test('#7826 two presses, then a reload: the entry that goes out is the first press\'s, and nothing more is locked', async () => {
  const disk = store(); await join('pick', { disk, closed: 'lock', choice: order(60000) });
  const second = await join('pick', { disk, closed: 'lock', choice: order(41000, 1) }); assert.equal(second.shown, firstChoiceSaid('buy NO at a price of at most 0.6') + ' Another order can go in once that one is in.'); assert.ok(!second.moved.includes('LOCK'));
  const again = await join('pick', { disk, address: true });
  // the kept one goes on as the refused press ends, or with the reload
  assert.deepEqual([again.moved, [...second.all, ...again.all].map((e) => Number(e.limitPrice))], [[], [60000]]);
});

test('#7814 a retry whose questions all say "not here" while its first post is still being worked on: the entry stays named and the same bytes go out, never another entry', async () => {
  for (const [name, more] of [['no seat has it', { heldBy: [] }], ['no seat answers', { heldBy: [], silent: 7 }], ['one seat has it', { heldBy: ['https://seat.example'] }]]) {
    const disk = store(), { sent } = await join('pick', { disk, closed: 'post', choice: order(60000) }), named = keptLocks(disk, RID)[0].record.entry; assert.equal(named, hexId(sent));
    const again = await join('pick', { disk, address: true, ...more }); assert.deepEqual([again.moved, again.all.map(bytes)], [[], [bytes(sent)]], name);
    const lost = store(); const was = hexId((await join('pick', { disk: lost, closed: 'post', choice: order(60000) })).sent);
    const late = await join('pick', { disk: lost, address: true, closeMs: Date.now() - 20000, ...more }); assert.match(late.shown, /does not know whether it went in/, name); assert.equal(late.all.length, 0);
    assert.equal(keptLocks(lost, RID)[0].record.entry, was, name + ': still named');
  }
  // two seats that hold it are a yes
  const disk = store(); await join('pick', { disk, closed: 'post' }); const in2 = await join('pick', { disk, address: true, closeMs: Date.now() - 20000, heldBy: ['https://a.example', 'https://b.example'] });
  await new Promise((r) => setTimeout(r, 20)); assert.doesNotMatch(String(in2.refused), /does not know/); assert.equal(keptLocks(disk, RID)[0].state, 'committed');
});

test('#7814 the address of a round staked with another wallet, or with one whose frame is not connected, locks nothing and says who can collect it', async () => {
  for (const [owner, says] of [[{ wallet: '02'.repeat(8), order: 0, framed: false }, /Only the wallet you staked with can collect it: sign in with it here\./], [{ wallet: toHex(F.seed).slice(0, 16), order: 0, framed: true }, /It comes back once your wallet is connected here again\./]]) {
    const disk = store(); await join('pick', { disk, closed: 'lock' }); change(disk, { owner });
    const got = await join('pick', { disk, address: true }); assert.deepEqual([got.moved, got.sent], [[], null]); assert.match(got.shown, says); assert.doesNotMatch(got.shown, /to your wallet while/);
  }
});

// THE RECORD: two tabs, one browser
const PROOF = 'aa'.repeat(64), kept = async (closed = 'lock') => { const disk = store(); await join('pick', { disk, closed, on: { read: (window) => { window.ARENA_ENTRY_PROOF = async () => PROOF; } } }); const { key, record } = keptLocks(disk, RID)[0], who = { roundId: fromHex(RID), playerPubkey: null }; return { disk, key, record, who }; };
const pubkeyOf = async () => (await join('pick', { disk: store() })).sent.playerPubkey;

test('#7814 the sweep of old keys waits for no tab and writes over no commit', () => inTabs(async () => {
  const x = await kept(), who = { roundId: fromHex(RID), playerPubkey: await pubkeyOf() }, old = { ...x.record, press: { ...x.record.press, untilMs: 5 } }; x.disk.setItem(x.key, JSON.stringify(old));
  let go; const other = onLockRecord(who, async () => { await new Promise((r) => { go = r; }); markLockCommitted(x.disk, { ...who, entryId: fromHex(tx) }); });
  await new Promise((r) => setImmediate(r)); await dropOldPresses(x.disk, 10); assert.equal(JSON.parse(x.disk.getItem(x.key)).press.untilMs, 5, 'a round another tab is in has its turn later');
  go(); await other; await dropOldPresses(x.disk, 10); assert.equal(lockRecordOf(x.disk, who).state, 'committed'); assert.equal(lockRecordOf(x.disk, who).record.press, undefined);
}));

test('#7814 a refusal waits its turn, and is not written over the commit that came first', () => inTabs(async () => {
  const x = await kept('post'), who = { roundId: fromHex(RID), playerPubkey: await pubkeyOf() }, entry = { ...(await join('pick', { disk: store() })).sent };
  const eid = JSON.parse(x.disk.getItem(x.key)).entry, first = onLockRecord(who, () => markLockCommitted(x.disk, { ...who, entryId: fromHex(eid) }));
  await Promise.all([first, pressRefused(x.disk, RID, entry, 'too late')]); assert.equal(lockRecordOf(x.disk, who).state, 'committed');
}));

test('#7814 the player\'s signature lies with the entry\'s bytes before the first post: sent again it is the same one, and only one that never came is asked for once more', async () => {
  const x = await kept('post'), who = { roundId: fromHex(RID), playerPubkey: await pubkeyOf() }, { press, entry: eid } = JSON.parse(x.disk.getItem(x.key));
  const { decodeEntryContract } = await import('../../arena-protocol/src/contracts.js'), entry = decodeEntryContract(fromHex(press.entry)), proof = PROOF, sig = 'bb'.repeat(64); let asked = 0;
  assert.equal(press.playerSig, ''); change(x.disk, { press: { ...press, playerSig: undefined } }); assert.equal(keptPlayerSig(x.disk, who, fromHex(eid)), undefined);
  const sign = async () => { asked += 1; return proof + sig; }, once = () => signedOnce(x.disk, who, { entry, proof, order: 0, draw: 0, version: 43 }, sign);
  assert.equal(await once(), proof + sig); assert.equal(await once(), proof + sig); assert.equal(asked, 1);
  const p = JSON.parse(x.disk.getItem(x.key)).press; assert.deepEqual([p.order, p.draw, p.version, p.playerSig], [0, 0, 43, sig]);
  // one that needs none is not asked for again, and a signature is of its own entry alone
  change(x.disk, { press: { ...press, playerSig: '' } }); assert.equal(await once(), proof); assert.equal(asked, 1);
  assert.equal(keptPlayerSig(x.disk, who, fromHex(tx)), undefined);
  // no session proof: nothing to put it behind, and nothing is kept
  assert.equal(await signedOnce(x.disk, who, { entry, proof: null }, async () => null), null);
});
