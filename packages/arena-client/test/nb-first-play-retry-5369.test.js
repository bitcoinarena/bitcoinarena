// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5369 (daily play test 2026-12-17, Next Block paid with a fresh wallet): the first PLAY was refused with "the round's entry closed ...
// before the deposit arrived: nothing was taken" - the welcome sats had to move into the round's federation and took longer than the entry left.
// First fix: the hosted lobby joined the next round once by itself on that refusal. The n3 preview (20:32Z) showed that retry firing at once,
// with no next round open yet ("Could not start ... Tap PLAY again"), the pick of a round closing in 17 s while the move needs ~90 s, and (18:20Z)
// a tap while the wallet still opened: "the link names no federation to make it in". Now the join WAITS, bounded (3 min), with a line on the card,
// until a round of the stake can be made, and joins it once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hostedNoDay } from '../src/handoff.js';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const lobby = () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  return PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
};
const REFUSED = "this round's stake goes into a federation lock, and it was not made: the round's entry closed at 17:36:32 UTC before the deposit arrived: nothing was taken for this round. Tap PLAY again.";
const EARLY = "this round's stake goes into a federation lock, and the link names no federation to make it in - add federation=<invite code>";
const A = 'b1'.repeat(32), B = '33'.repeat(32);
const u8 = (hex) => Uint8Array.from(hex.match(/../g).map((x) => parseInt(x, 16)));

// THE LOBBY'S JOIN AND THE HEAD OF ITS PAINT, run in a sandbox: rows, the pick, the readiness and the clock are the test's
function lobbySandbox({ entersInGame = false, ready = () => ({ go: true, why: '' }), rows = [], join = null } = {}) {
  const b = lobby();
  const a0 = b.indexOf('      const retryMissed = '), a1 = b.indexOf('      window.ARENA_HOSTED_PLAY = join;');
  assert.ok(a0 > 0 && a1 > a0, 'retryMissed and join are in the hosted lobby');
  const p0 = b.indexOf('      const paint = () => {\n'), p1 = b.indexOf('        const open = openRows();', p0);
  assert.ok(p0 > 0 && p1 > p0, 'paint looks at the join first');
  const head = b.slice(p0 + '      const paint = () => {\n'.length, p1);
  const box = { clock: 1797534720000, joined: [], rows, notes: new Map(), entersInGame, Number, String, Math, console: { log() {}, warn() {} }, ARENACLIENT: { hostedNoDay } };   // kanban #5381
  box.Date = { now: () => box.clock };
  box.window = {
    ARENA_JOIN: join, ARENA_HOSTED_TAPPED: join ? { round: '51051dee', stakeSats: 100 } : null,
    ARENA_PAID_PICK: (id) => ({ id, why: '' }), ARENA_HOSTED_READY: (fit, row) => ready(fit, row, box),
    ARENA_LOBBY_ACT: { join: (id) => { box.joined.push(id); return true; } },
  };
  box.openRows = () => box.rows;
  box.pickOf = (rs) => rs[0] || null;
  vm.createContext(box);
  vm.runInContext('var tapped = ' + (join ? "'51051dee'" : 'null') + ';\nvar quiet = false, tapStakes = false, market = false, freeOffered = false, autoDone = false, gaveUp = "", left = new Set(), tapOld = () => false, clockStops = () => false;\n' + b.slice(a0, a1)
    + '\nthis.join = join; this.tick = () => {\n' + head + '};\nthis.state = () => ({ wait: typeof wait === "undefined" ? undefined : wait, autoLeft });\nthis.setLeft = (n) => { autoLeft = n; };', box);
  return box;
}
const row = (id) => ({ id, entryCloseMs: 0, contract: {} });

test('#5369 (1) a refusal "before the deposit arrived" waits for the next round that can be made, then joins it once', () => {
  let ok = false;
  const box = lobbySandbox({ join: { round: '51051dee', state: 'refused', why: REFUSED }, ready: () => ({ go: ok, why: 'Your sats are still arriving - waiting.' }) });
  box.setLeft(1);   // a player's tap gives one retry
  box.tick();
  assert.deepEqual(box.joined, [], 'no round open yet: nothing joined at once (n3 20:32Z)');
  assert.equal(box.state().wait && box.state().wait.after, true, 'it waits');
  assert.match(box.notes.get(100), /Waiting for the next round/);
  for (let i = 0; i < 30; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, [], 'still none open after 30 s: still waiting');
  box.rows = [row('e6c1ef42')];
  for (let i = 0; i < 5; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, [], 'a round that cannot be made (17 s left, the move needs ~90 s) is not joined');
  assert.match(box.notes.get(100), /still arriving/);
  ok = true; box.rows = [row('7f00aa11')];
  box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['7f00aa11'], 'the round that can be made is joined');
  box.window.ARENA_JOIN = { round: '7f00aa11', state: 'refused', why: REFUSED };
  for (let i = 0; i < 5; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, ['7f00aa11'], 'once per tap: a second refusal is said, not retried');
  assert.equal(box.state().wait, null);
});

test('#5369 (1) the wait is bounded: after 3 minutes with no round that can be made the refusal is said', () => {
  const box = lobbySandbox({ join: { round: '51051dee', state: 'refused', why: REFUSED }, ready: () => ({ go: false, why: 'Waiting.' }), rows: [row('e6c1ef42')] });
  box.setLeft(1);
  box.tick();
  for (let i = 0; i < 179; i++) { box.clock += 1000; box.tick(); }
  assert.ok(box.state().wait, 'still waiting at 179 s');
  box.clock += 2000; box.tick();
  assert.equal(box.state().wait, null, 'the wait ends');
  assert.deepEqual(box.joined, [], 'nothing joined that could not be made');
});

test('#5369 (3) a tap while the wallet still opens ("the link names no federation to make it in") waits and joins once', () => {
  const box = lobbySandbox({ join: { round: '51051dee', state: 'refused', why: EARLY }, rows: [row('aa11bb22')] });
  box.setLeft(1);
  box.tick();
  box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['aa11bb22']);
});

test('#5369 other refusals, a stake chosen in the game, a free kind, a join still going and no retry left are left alone', () => {
  const run = (opts, join, left = 1) => { const box = lobbySandbox({ ...opts, join, rows: [row('aa11bb22')] }); box.setLeft(left); for (let i = 0; i < 3; i++) { box.clock += 1000; box.tick(); } return box; };
  assert.deepEqual(run({}, { round: '51051dee', state: 'refused', why: 'the game servers did not answer' }).joined, []);
  assert.deepEqual(run({ entersInGame: true }, { round: '51051dee', state: 'refused', why: REFUSED }).joined, []);
  assert.deepEqual(run({}, { round: '51051dee', state: 'joining', why: '' }).joined, []);
  assert.deepEqual(run({}, { round: '51051dee', state: 'refused', why: REFUSED }, 0).joined, [], 'a second refusal is said, not retried');
  const free = lobbySandbox({ join: { round: '51051dee', state: 'refused', why: REFUSED }, rows: [row('aa11bb22')] });
  free.window.ARENA_HOSTED_TAPPED = { round: '51051dee', stakeSats: 0 };
  free.setLeft(1); free.tick(); free.clock += 1000; free.tick();
  assert.deepEqual(free.joined, [], 'a free kind waits for no deposit');
});

test('#5369 (2) a tap whose round cannot be made waits for one that can, and after 3 minutes joins as before (#5119)', () => {
  let ok = false;
  const box = lobbySandbox({ ready: () => ({ go: ok, why: 'Waiting for the next round of this stake.' }), rows: [row('e6c1ef42')] });
  box.join(100);
  assert.deepEqual(box.joined, [], 'the round closing in 17 s is not joined');
  assert.equal(box.state().wait && box.state().wait.after, false);
  for (let i = 0; i < 10; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, []);
  ok = true; box.rows = [row('7f00aa11')]; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['7f00aa11'], 'the next round, once it can be made');
  box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['7f00aa11'], 'joined once');
  const late = lobbySandbox({ ready: () => ({ go: false, why: 'w' }), rows: [row('e6c1ef42')] });
  late.join(100);
  for (let i = 0; i < 181; i++) { late.clock += 1000; late.tick(); }
  assert.deepEqual(late.joined, ['e6c1ef42'], 'after 3 minutes the round is joined as before, the move starts');
  assert.equal(late.state().wait, null);
});

// THE READINESS ITSELF (ARENA_HOSTED_READY), with #5118's choice as the page has it
function readyBlock(extra = {}) {
  const a = PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118');
  const b = PAGE.indexOf('    // A STAKE AND AN ORDER ASKED FROM A HOSTED ROUND', a);
  assert.ok(a > 0 && b > a);
  const w = { console: { log() {}, warn() {}, error() {} }, Date, Math, Number, String, BigInt, Array, Object, JSON, Map, Set, ArrayBuffer };
  w.window = w;
  w.ARENA_BROWSER_STORE = () => ({ getItem: () => null, setItem() {} });
  w.ARENACLIENT = { inviteNamesFederation: () => true, rememberedInvite: () => null };
  Object.assign(w, extra);
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  assert.equal(typeof w.ARENA_HOSTED_READY, 'function', 'ARENA_HOSTED_READY is defined');
  return w;
}

test('#5369 ARENA_HOSTED_READY: what a paid join waits for', () => {
  const now = 1797534720000;
  const w = readyBlock({ ARENA_FED_LOADS: new Map([[B, { invite: 'inv:' + B }]]) });   // B's record read (its invite known), A's not
  const r = (fed, closeIn, stakeSats = 100) => ({ id: 'e6'.repeat(32), entryCloseMs: now + closeIn, free: stakeSats === 0, contract: { federationId: u8(fed), stakeMsat: String(stakeSats * 1000) } });
  const bal = (parts, arriving = 0) => ({ sats: 3000, arriving, pending: 0, moving: 0, parts });
  const o = { nowMs: now, moveMs: 90000, marginMs: 20000 };
  const fit = (x) => ({ id: 'e6'.repeat(32), move: false, why: '', ...x });
  assert.equal(w.ARENA_HOSTED_READY(fit(), r(B, 17000, 0), { ...o, bal: null }).go, true, 'a free round waits for nothing');
  assert.match(w.ARENA_HOSTED_READY(fit(), r(B, 100000), { ...o, bal: null }).why, /wallet is still opening/, 'no balance read yet: the wallet still opens');
  assert.equal(w.ARENA_HOSTED_READY(fit(), r(A, 100000), { ...o, bal: bal([]) }).go, false, 'the round federation\'s invite not known yet (the early tap)');
  const fb = w.ARENA_HOSTED_READY(fit({ move: true, fallback: true, said: 'Your sats are in federation b1b1b1b1; ...' }), r(B, 17000), { ...o, bal: bal([{ federation: A, sats: 3000 }]) });
  assert.equal(fb.go, false, '#5119 fallback (17 s left, the move needs 90 s): waits');
  assert.match(fb.why, /federation b1b1b1b1.*Waiting for the next round/);
  assert.equal(w.ARENA_HOSTED_READY(fit({ move: true }), r(B, 120000), { ...o, bal: bal([{ federation: A, sats: 3000 }]) }).go, true, 'a move that fits: joined');
  assert.equal(w.ARENA_HOSTED_READY(fit(), r(B, 17000), { ...o, bal: bal([{ federation: B, sats: 3000 }]) }).go, true, 'the round federation holds the stake: joined');
  const arr = w.ARENA_HOSTED_READY(fit(), r(B, 60000), { ...o, bal: bal([{ federation: B, sats: 3000, arriving: 3000 }], 3000) });
  assert.equal(arr.go, false, 'sats still arriving and 60 s left: waits');
  assert.match(arr.why, /still arriving/);
  assert.equal(w.ARENA_HOSTED_READY(fit(), r(B, 115000), { ...o, bal: bal([{ federation: B, sats: 3000, arriving: 3000 }], 3000) }).go, true, 'arriving, but the entry closes after they can be in');
  assert.equal(w.ARENA_HOSTED_READY(fit(), r(B, 17000), { ...o, bal: bal([{ federation: A, sats: 50 }]) }).go, true, 'nothing on its way and nothing to move: the join tops up as before');
});
