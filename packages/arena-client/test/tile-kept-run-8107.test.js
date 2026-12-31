// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8107: the tile goes on with the round that is already paid and does not put a second stake into a later one.
// The page's own tile functions; the stubs' LOBBY_ACT.join only records the call and its options.
import { rowSits } from '../src/table-waits.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as H from '../src/handoff.js';
import { takeKeptRun } from '../src/stakes.js';
const src = readFileSync(new URL('./tile-starts-game-5988.test.js', import.meta.url), 'utf8');
const head = src.slice(src.indexOf('const PAGE ='), src.indexOf("\ntest('#5988 the tap joins"));
const { screen, PAGE, cut } = new Function('readFileSync', 'vm', 'H', 'assert', 'process', 'tileReadGap', 'lobbyRowNotOffered', 'Buffer', 'URL', head.replace(/import\.meta\.url/g, JSON.stringify(import.meta.url)) + '\nreturn { screen, PAGE, cut };')(readFileSync, vm, H, assert, process, () => 1000, () => null, Buffer, URL);
const G = '11'.repeat(32), A = 'aa'.repeat(32), B = 'bb'.repeat(32), U8 = (h) => Uint8Array.from(Buffer.from(h, 'hex')), T0 = 1800000000000;
const mk = (id, start) => ({ id, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: start + 32000, startTimeMs: start, contract: { gameId: U8(G), protocolVersion: 42 }, raw: {}, signerNodesAgree: 7, needed: 5 });
const both = (inS) => (w) => [mk(A, T0 + inS * 1000), mk(B, T0 + inS * 1000 + 60000)].filter((x) => x.entryCloseMs > w.now);
const KEPT = [{ row: 3, who: 'tab', may: 'send', player16: 'p', press: { way: 'run' }, record: { atMs: 0 } }];
const idle = { sats: 1000, arriving: 0, pending: 0, moving: 0 };
const tile = (inS, { bal = idle, ready, kept = KEPT, off = {}, more = {}, C = {} } = {}) => { let clock = null; const s = screen({ rows: (w) => { clock = w; return (off.until && !off.until.on ? [] : both(inS)(w)).map(off.sits || ((x) => x)).map((x) => (off.a && x.id === A ? { ...x, joinable: false } : x)); }, price: null, ready, C: { takeKeptRun, lobbyStakeSats: (x) => Number(x.stakeMsat) / 1000, hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: clock.now }), hostedEntryLead: H.hostedEntryLead, loadsFirst: () => true, loadRound: () => ({ ready: true, promise: Promise.resolve(), againMs: 0 }), ...C }, pageTap: false, ...more });
  s.window.ARENA_WALLET_BALANCE = bal; s.kept = kept; s.window.ARENA_STAKES = (id) => (id === A ? s.kept : []);
  const rec = s.window.ARENA_LOBBY_ACT.join; s.calls = []; s.answer = null; s.window.ARENA_LOBBY_ACT.join = (id, o) => { s.calls.push([id, o]); const x = rec(id, o); return s.answer && id === A ? s.answer(o) : x; }; s.window.ARENA_HOSTED_COMMITTEE = async () => null; s.window.ARENA_HOSTERS_OF = async () => []; return s; };
const press = (s) => { s.tick(1); s.mine.dataset.stake = '100'; s.tap(s.mine); s.tick(1); };
const name = (l) => l.map((x) => (x === A ? 'A' : x === B ? 'B' : x));

const joinedWhen = (t) => { let n = 2; while (!t.w.joined.length && n < 100) { t.tick(1); n++; } return name(t.w.joined).join(); };
for (const s of [40, 20]) for (const [n, bal] of [['idle', idle], ['not read yet', null]]) test(`A starts in ${s} s, wallet ${n}: the press on the tile takes A, not B`, () => {
  const t = tile(s, { bal }); press(t); assert.equal(joinedWhen(t), 'A');
});
test('A started 10 s ago with its entry still open: the press takes A', () => { const t = tile(-10); press(t); assert.equal(joinedWhen(t), 'A'); });
test('the call for the kept run carries link: true and no checked', () => {
  const t = tile(20); press(t); assert.equal(t.calls.length, 1); assert.equal(t.calls[0][0], A); assert.equal(t.calls[0][1].link, true); assert.ok(!t.calls[0][1].checked);
});
for (const [n, l] of [['of another wallet', { who: 'kept' }], ['that is closed', { closed: true }], ['that is shut', { shut: true }], ['with nothing left to do', { may: 'wait' }], ['of a choice, not a run', { press: { way: 'pick' } }]]) test('a kept stake ' + n + ': the tile picks as before (B)', () => {
  const t = tile(20, { kept: [{ ...KEPT[0], ...l }] }); press(t); assert.equal(joinedWhen(t), 'B'); assert.ok(t.calls.every(([, o]) => o.checked && !o.link));
});
test('no kept stake: the one call is the tile\'s own', () => { const t = tile(20, { kept: [] }); press(t); assert.equal(joinedWhen(t), 'B'); assert.deepEqual(t.calls.map(([id, o]) => [id, { ...o }]), [[B, { checked: true }]]); });
test('a round picked in the list other than A is joined as picked', () => {
  const t = tile(20); t.tick(1); t.window.ARENA_HOSTED_PLAY(100, { of: B }); assert.equal(joinedWhen(t), 'B'); assert.ok(t.calls.every(([id]) => id === B));
});
test('a kept stake that cannot be read counts as none', () => {
  const t = tile(20); t.window.ARENA_STAKES = () => { throw new Error('no store'); }; press(t); assert.equal(joinedWhen(t), 'B');
});
for (const [n, answer] of [['answers false with nothing going', (w) => () => { w.ARENA_JOIN = undefined; return false; }], ['ends refused', (w) => () => { w.ARENA_JOIN = { state: 'refused', round: A, why: 'x' }; return true; }]]) test('the join of A ' + n + ': the next tap picks B and says first what became of the earlier stake', () => {
  const t = tile(20); t.window.ARENA_PAID_WORDS = (id) => (id === A ? 'WORDS-A.' : ''); t.answer = answer(t.window); press(t); assert.equal(t.calls.length, 1);
  t.tick(2); press(t); t.tick(5); assert.equal(name(t.w.joined).join(), 'A,B', 'joined ' + name(t.w.joined) + ', tile: ' + t.mine.textContent + ', join: ' + JSON.stringify(t.window.ARENA_JOIN)); assert.equal(t.calls.filter(([id]) => id === A).length, 1); assert.match(t.mine.textContent, /WORDS-A\./);
});
test('the tile waits, the link joins A meanwhile: the tile does not join B after it', () => {
  let go = false; const t = tile(20, { bal: null, kept: [], ready: () => ({ go, why: 'Loading' }) }); press(t); assert.deepEqual(t.w.joined, []);
  t.kept = KEPT; t.window.ARENA_JOIN = { round: A, state: 'joining', stage: '' }; go = true; let n = 0; while (n++ < 60) t.tick(1);
  assert.equal(name(t.w.joined).join(), '');
});

// THE ROUND ANOTHER TAB PLAYS IS NOT JOINED A SECOND TIME FROM HERE
const C = 'cc'.repeat(32);
test('another tab plays A: the tap makes no call for A', () => {
  const t = tile(20); t.window.ARENA_PAID_RUN_ELSEWHERE = () => A; press(t); t.tick(5); assert.equal(joinedWhen(t), 'B'); assert.ok(t.calls.every(([id]) => id !== A), 'called ' + name(t.calls.map(([id]) => id)));
});
test('another tab plays A and a join of A stands that is not of this tab: the tap does not take A up', () => {
  const t = tile(20); t.window.ARENA_PAID_RUN_ELSEWHERE = () => A; t.window.ARENA_JOIN = { round: A, state: 'joining', stage: '' }; press(t); t.tick(5);
  assert.ok(t.calls.every(([id]) => id !== A)); assert.notEqual(t.window.ARENA_HOSTED_TAPPED && t.window.ARENA_HOSTED_TAPPED.round, A, 'the tile waits on A');
});
// A NO THAT PASSES BY ITSELF IS NOT THE END OF THE KEPT ROUND: no other round is paid for it
const no = (w, ok, code, join) => () => { w.ARENA_JOIN = join; w.ARENA_JOIN_ANSWER = { ok, code, round: A }; return ok; };
for (const [n, ok, code, join] of [['is busy with another join', false, 'busy', { state: 'joining', round: C, locking: true, stage: '' }], ['is refused for another tab', true, 'elsewhere', { state: 'refused', round: A, why: 'x' }], ['waits for another entry of this tab', false, 'entry-waiting', { state: 'refused', round: A, why: 'x' }], ['waits for a move to be taken back', false, 'move-hidden', { state: 'refused', round: A, why: 'x' }], ['says the order is still being placed', false, 'still-placed', { state: 'refused', round: A, why: 'x' }]]) test('the join of A ' + n + ': the next tap takes A again, not B', () => {
  const t = tile(20); t.answer = no(t.window, ok, code, join); press(t); assert.equal(name(t.calls.map(([id]) => id)).join(), 'A');
  t.window.ARENA_JOIN = undefined; t.answer = null; t.tick(2); press(t); t.tick(5); assert.equal(name(t.calls.map(([id]) => id)).join(), 'A,A', 'tile: ' + t.mine.textContent);
});
test('a join of A that was started and then ends refused for another tab: the next tap takes A again, not B', () => {
  const t = tile(20); t.answer = no(t.window, true, 'started', { state: 'joining', round: A, stage: '' }); press(t);
  no(t.window, true, 'elsewhere', { state: 'refused', round: A, why: 'x' })(); t.answer = null; t.tick(2); press(t); t.tick(5); assert.equal(name(t.calls.map(([id]) => id)).join(), 'A,A', 'tile: ' + t.mine.textContent);
});
test('the join of A answers a no of another code: the next tap takes B', () => {
  const t = tile(20); t.answer = no(t.window, false, 'too-late', undefined); press(t); t.tick(2); press(t); t.tick(5); assert.equal(name(t.calls.map(([id]) => id)).join(), 'A,B');
});

// A KEPT ROUND THE PAGE DOES NOT OFFER AT THIS MOMENT: said first, no second stake on the first tap
const paid = (off, kept = KEPT) => { const t = tile(20, { off, kept }); t.window.ARENA_PAID_WORDS = (id) => (id === A ? 'WORDS-A.' : ''); return t; };
const called = (t) => name(t.calls.map(([id]) => id)).join();
test('A is kept and not offered: the first tap joins nothing and says it, the second takes B and says it first', () => {
  const t = paid({ a: true }); press(t); t.tick(5); assert.equal(called(t), '', 'tile: ' + t.mine.textContent); assert.match(t.mine.textContent, /WORDS-A\. Tap again to play the next round\./);
  press(t); t.tick(5); assert.equal(called(t), 'B', 'tile: ' + t.mine.textContent); assert.match(t.mine.textContent, /WORDS-A\./);
});
test('A is offered again before the second tap: A is taken up', () => {
  const off = { a: true }, t = paid(off); press(t); t.tick(5); off.a = false; press(t); t.tick(5); assert.equal(called(t), 'A', 'tile: ' + t.mine.textContent);
});
test('nothing kept and A not offered: B at once', () => { const t = paid({ a: true }, []); press(t); t.tick(5); assert.equal(called(t), 'B'); });
test('a kept round that is not offered is said once, also while a tap waits, and is no longer in the way after that', () => {
  const asked = new Map(), row = mk(A, Date.now() + 60000);
  const go = () => takeKeptRun({ asked, rows: [], held: [row], left: new Set(), target: null, stakesAt: () => KEPT, joinNow: () => undefined, ask: () => assert.fail('asked') });
  assert.deepEqual(go(), { waits: A }); assert.deepEqual(go(), { failed: A }); assert.deepEqual(go(), { failed: A });
});
test('the player went Back from A, its join reads hosted: the first tap says what became of A, the second plays B', () => {
  const t = tile(20); t.window.ARENA_PAID_WORDS = (id) => (id === A ? 'WORDS-A.' : ''); t.tick(1); t.window.ARENA_JOIN = { round: A, state: 'hosted' }; t.window.ARENA_HOSTED_LEFT(A); press(t); t.tick(5);
  assert.equal(called(t), '', 'a stake with no word on A'); assert.match(t.mine.textContent, /WORDS-A\. Tap again/);
  t.tap(t.mine); t.tick(5); assert.equal(called(t), 'B', 'tile: ' + t.mine.textContent);
});
// A two-player table where both sit is left out by the pick (#6905), and one of the two can be the player himself: his own round comes before the pick
const full = (kept) => { const sits = (x) => ({ ...x, contract: { ...x.contract, nodes: Array(7).fill(0), gameVerifySlots: 7 }, said: Array.from({ length: 7 }, () => ({ counts: true, joined: x.id === A ? 2 : 0 })) });
  const until = { on: false }, t = tile(20, { kept, off: { sits, until }, more: { entersInGame: true, resultType: 3 }, C: { meetLeftMs: () => 5000, rowSits } }); until.on = true; return t; };   // the rounds come once the kept stakes are read, as on the page
test('two players sit in A and one of them is the player: after a reload the tap goes on with A', () => { const t = full(KEPT); press(t); assert.equal(joinedWhen(t), 'A'); });
test('two others sit in A: the tap takes B', () => { const t = full([]); press(t); assert.equal(joinedWhen(t), 'B'); });
