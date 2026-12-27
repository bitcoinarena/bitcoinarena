// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 / #5122 (owner playtest 2026-12-15 14:12-14:23): a hosted game's tile goes straight into a round the page picks itself (as 1.9 did:
// free or the stake chosen, no list of rounds, no Join buttons, no "Its rounds are played at one of their nodes" sentence); the stake of the entry
// the player just started is not asked again; the result card after a day round says the run, its score and its attempt in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hostedKinds, hostedPick, hostedAutoJoin, hostedPlayLabel, confirmStakeStarted, hostedResult, handoffRemember, handoffRecordOf, dayRunOf } from '../src/handoff.js';

const TEXT = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = (id, closeMs, stakeSats) => ({ id, entryCloseMs: closeMs, free: stakeSats === 0, stakeMsat: String(stakeSats * 1000) });
const NOW = 1_800_000_000_000;

test('#5122 the kinds of a hosted game: free first, then each stake', () => {
  const rows = [R('a', NOW + 60000, 100), R('b', NOW + 60000, 0), R('c', NOW + 120000, 100), R('d', NOW + 90000, 1000)];
  assert.deepEqual(hostedKinds(rows, { nowMs: NOW }).map((k) => k.stakeSats), [0, 100, 1000]);
  assert.deepEqual(hostedKinds([R('x', NOW + 1000, 0)], { nowMs: NOW }), [], 'a round closing within 3 s is no kind');
  assert.equal(hostedPlayLabel(0), 'Play free');
  assert.equal(hostedPlayLabel(1000), 'Play for 1,000 sat');
});

test('#5122 the round picked: the soonest of the kind with time left to choose and enter, else the one that closes last', () => {
  const rows = [R('soon', NOW + 20000, 100), R('next', NOW + 80000, 100), R('later', NOW + 140000, 100), R('free', NOW + 30000, 0)];
  assert.equal(hostedPick(rows, { stakeSats: 100, nowMs: NOW, minLeftMs: 45000 }).id, 'next');
  assert.equal(hostedPick(rows, { stakeSats: 100, nowMs: NOW, minLeftMs: 10000 }).id, 'soon');
  assert.equal(hostedPick(rows, { stakeSats: 0, nowMs: NOW, minLeftMs: 45000 }).id, 'free', 'none with enough time: the one closing last');
  assert.equal(hostedPick(rows, { stakeSats: 5, nowMs: NOW, minLeftMs: 0 }), null);
});

test('#5121 straight in: a fresh open of a game with one free kind joins by itself; a stake, a choice or a way back never does', () => {
  assert.equal(hostedAutoJoin([{ stakeSats: 0 }], { fresh: true }), true);
  assert.equal(hostedAutoJoin([{ stakeSats: 0 }], { fresh: false }), false);
  assert.equal(hostedAutoJoin([{ stakeSats: 100 }], { fresh: true }), false);
  assert.equal(hostedAutoJoin([{ stakeSats: 0 }, { stakeSats: 100 }], { fresh: true }), false);
  assert.equal(hostedAutoJoin([], { fresh: true }), false);
});

test('#5122 the stake of the entry the player started is its consent: the same round, its own stake, no entry yet', () => {
  const rec = { round: 'aa'.repeat(32), entry: null, stake: 100 };
  const req = { kind: 'stake', round: 'aa'.repeat(32), stake: 100, roundStakeSats: 100 };
  assert.equal(confirmStakeStarted(rec, req), true);
  assert.equal(confirmStakeStarted(rec, { ...req, stake: 200 }), false, 'another amount is asked');
  assert.equal(confirmStakeStarted(rec, { ...req, roundStakeSats: 200 }), false, 'the lobby says another stake');
  assert.equal(confirmStakeStarted({ ...rec, entry: 'bb'.repeat(32) }, req), false, 'an entry made already');
  assert.equal(confirmStakeStarted({ ...rec, stake: undefined }, req), false, 'a record without the tapped stake');
  assert.equal(confirmStakeStarted(rec, { ...req, kind: 'order' }), false, 'an order is still asked');
  assert.equal(confirmStakeStarted({ ...rec, stake: 0 }, { ...req, stake: 0, roundStakeSats: 0 }), true, 'a free round');
  // the record keeps the stake tapped
  const m = new Map(), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  handoffRemember(store, { round: rec.round, stake: 100, expires: NOW });
  assert.equal(handoffRecordOf(store, rec.round).stake, 100);
});

test('#5121 a day run comes back in plain words: saved, its score, its attempt, when the day is final', () => {
  const board = { day: { attempts: 5 }, runs: [{ entryId: 'ee'.repeat(32), attempt: 1, score: 471, outcome: 'DELIVERED' }] };
  const run = dayRunOf([board, board, { day: { attempts: 5 }, runs: [] }], 'ee'.repeat(32));
  assert.deepEqual({ score: run.score, attempt: run.attempt, attempts: run.attempts }, { score: 471, attempt: 1, attempts: 5 });
  const r = hostedResult({ day: true, run, attempt: 1 });
  assert.equal(r.title, 'Run saved');
  assert.equal(r.lines[0], 'Your score: 471 (attempt 2 of 5).');
  assert.match(r.lines[1], /final at 00:00 UTC/);
  assert.equal(r.again, true);
  assert.equal(hostedResult({ day: true, run: { ...run, attempt: 4 }, attempt: 4 }).again, false, 'no attempt left');
  const none = hostedResult({ day: true, run: null, attempt: 0 });
  assert.match(none.lines[0], /saved/);
});

test('#5121 a round\'s result in plain words, the technical line behind Details only', () => {
  const won = hostedResult({ got: { ok: true, final: true, outcome: 'DELIVERED', score: 2 }, headToHead: true });
  assert.equal(won.title, 'You won');
  const wait = hostedResult({ got: { ok: false, why: 'no node of the committee has signed a result for this entry yet' } });
  assert.equal(wait.title, 'Your result is not in yet');
  for (const r of [won, wait]) for (const l of [r.title, ...r.lines]) assert.doesNotMatch(l, /committee|signed|node|not checked|its own word/i, l);
});

test('#5121 #5122 the page bundle carries the helpers the page calls', () => {
  const BUNDLE = readFileSync(new URL('../../../src/arena-ui/arena-client.js', import.meta.url), 'utf8');
  for (const n of ['hostedKinds', 'hostedPick', 'hostedAutoJoin', 'hostedPlayLabel', 'confirmStakeStarted', 'dayRunOf', 'hostedResult', 'dayGameOf'])
    assert.match(BUNDLE, new RegExp(`${n}: ${n}`), n);
});

test('#5121 #5122 the page: no round list sentence, the plain result card, the started stake not asked again', () => {
  assert.doesNotMatch(TEXT, /Its rounds are played at one of their nodes/);
  assert.doesNotMatch(TEXT, /No allowance for this round: every request is asked here/);
  assert.match(TEXT, /C\.confirmStakeStarted\(/);
  assert.doesNotMatch(TEXT, /C\.hostedResult\(/, 'kanban #5121b: no result card in the lobby at all');
  assert.match(TEXT, /ARENACLIENT\.hostedPick\(/);
  assert.match(TEXT, /ARENACLIENT\.hostedAutoJoin\(/);
  // the committee is drawn beside the join, not after it (#5121 speed)
  const go = TEXT.slice(TEXT.indexOf('window.ARENA_HOSTED_GO = async'), TEXT.indexOf('window.ARENA_HOSTED_LOOK = async'));
  assert.ok(go.indexOf('committeeP = window.ARENA_HOSTED_COMMITTEE(') > 0 && go.indexOf('committeeP = window.ARENA_HOSTED_COMMITTEE(') < go.indexOf('await client.join(entry)'));
  // the day attempt's index goes into the record (its session key and the result card)
  assert.match(go, /index: entryIndex/);
});

test('#5121 #5122 the committee of each kind\'s next round is drawn before the tap; an entered hosted stake is no refused join', () => {
  const lobby = TEXT.slice(TEXT.indexOf('    function hostedGameLobby(game) {'), TEXT.indexOf('    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(lobby, /warmed\.add\(r\.id\)/);
  assert.match(lobby, /window\.ARENA_HOSTED_COMMITTEE\(r\.id, c, nodes\)/);
  assert.match(TEXT, /else if \(window\.ARENA_STAKE_DONE && window\.ARENA_STAKE_DONE\.round === id && window\.ARENA_STAKE_DONE\.ok\) \{ join\.held = false; join\.state = 'hosted';/);
});

test('#5121b no result card for a day run nor on a later lobby load; a day game joins from its tile with no window', () => {
  const back = TEXT.slice(TEXT.indexOf('      const returned = async (rid) => {'), TEXT.indexOf('      // THE CONFIRMATION PAGE (§25B.4)'));
  assert.match(back, /const firstBack = !!\(rec && !rec\.returned\);/);
  assert.doesNotMatch(back, /show\(\{ title:/, 'kanban #5121b: no card at all');
  assert.match(TEXT, /const quietDay = !!\(game\.manifest && Number\(game\.manifest\.requiredProtocolVersion \|\| 0\) >= 40\)/);   // kanban #5988: every game now, a day game with them
  assert.match(TEXT, /t\.classList\.toggle\('arena-tile-busy', busy\)/);
  const lobby = TEXT.slice(TEXT.indexOf('    function hostedGameLobby(game) {'), TEXT.indexOf('    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(lobby, /if \(!quiet\) drawPage\(\);/);
  const handoff = TEXT.slice(TEXT.indexOf('window.ARENA_HANDOFF = async (o) => {'), TEXT.indexOf('const text = C.handoffNotice('));
  assert.match(handoff, /const quiet = !o\.moved;/);
  assert.match(handoff, /if \(quiet\) \{ C\.handoffPendingKeep\(tab\(\), h, \{ clients, threshold: o\.threshold \}\); [^\n]*goHosted\(url, pick\.hoster\.origin, h\);/);
});

test('#5121b no free rounds offered but a day game\'s', () => {
  const lobby = TEXT.slice(TEXT.indexOf('    function hostedGameLobby(game) {'), TEXT.indexOf('    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(lobby, /const freeOffered = !!\(ARENACLIENT\.dayGameOf && game\.manifest && ARENACLIENT\.dayGameOf\(game\.manifest\)\);/);
  assert.match(lobby, /&& \(freeOffered \|\| !r\.free\)/);
});

test('#5121b a market (Up or Down) goes straight into its window from the tile, with no fixed-stake card', () => {
  assert.match(TEXT, />= 40\) && !window\.ARENA_HOSTED_NO_AUTO/);   // kanban #5988: a market as every other game
  const lobby = TEXT.slice(TEXT.indexOf('    function hostedGameLobby(game) {'), TEXT.indexOf('    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(lobby, /if \(!autoDone && kinds\.length\) \{ autoDone = true; console\.log\([^\n]*started from its tile, no page/);
  assert.match(lobby, /name\.textContent = market \? 'This window\\u2019s market'/);
});

// kanban #5121b (owner playtest 2026-12-15 18:22 local, "Your result is not in yet ... [Details] [Play again] [Close]" on coming back: "Das
// entfernen heute, das muss, wenn, ins aktive App"): the way back draws nothing in the lobby - no card, no overlay
test('#5121b the way back shows the plain lobby: returned() draws no card', () => {
  const ret = TEXT.slice(TEXT.indexOf('      const returned = async (rid) => {'), TEXT.indexOf('      // THE CONFIRMATION PAGE (§25B.4)'));
  assert.ok(ret.length > 500);
  assert.doesNotMatch(ret, /\bcard\(|\bshow\(|hostedResult|Play again|not in yet|Run saved|Reading your result/);
  assert.match(ret, /unname\(\);/);
  assert.match(ret, /shown: false/);
});

// kanban #5121b (measured on b9c: Next Block's card said "Win your opponent's stake"): only a head-to-head game's card names an opponent
test('#5121b the card under a paid kind: an opponent only for a head-to-head game', () => {
  assert.match(TEXT, /k\.stakeSats > 0 \? \(headToHead \? 'Win your opponent’s stake' : 'The best scores win the pot'\)/);
  assert.match(TEXT, /const headToHead = !!\(game\.manifest && Number\(game\.manifest\.resultType\) === 3\);/);
});

// kanban #5121b (OPR live: "Could not start: you played all 5 attempts of today's round" under "Try again")
test('#5121b all of today\'s attempts played: no "Try again" - come back tomorrow, the button off', () => {
  assert.match(TEXT, /const usedUp = !!\(mine && j\.state === 'refused' && \/played all \\d\+ attempts\//);
  assert.match(TEXT, /usedUp \? 'You played all of today\\'s attempts\. Come back tomorrow for a new round\.'/);
  assert.match(TEXT, /here && usedUp \? 'Come back tomorrow'/);
  assert.match(TEXT, /b\.disabled = !!\(here && usedUp\)/);
});
