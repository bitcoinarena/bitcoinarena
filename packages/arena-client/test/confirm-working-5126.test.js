// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (Up or Down v31 framed in the lobby, live 2026-12-16 10:42Z Chrome and 10:47Z WebKit, page b9j): after Confirm the overlay said
// only "Working …" for 59-128 s while the stake was moved between federations (the exchange, then fundPlayerWallet) - nothing said what was
// happening or how long it had taken. The overlay now says the step in a player's words, counted each second, and that nothing is spent before
// the lock. And (2): a framed market whose window ended goes back with { next: 'window-end' }; the lobby then frames the next open window of the
// same version itself instead of drawing the way-back card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRAME_BACK, FRAME_NEXT, frameBackOf, confirmWorkingWords } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const ROUND = 'ab'.repeat(32), HOSTER = 'https://seat7.testnet.bitcoinarena.io';
const HERE = { origin: 'https://seat3.testnet.bitcoinarena.io', pathname: '/site/' };

test('#5126 the working overlay says the step in plain words and counts the seconds', () => {
  const t0 = 1_000_000;
  assert.deepEqual(confirmWorkingWords({ raw: '', startedMs: t0, nowMs: t0 + 400 }), { title: 'Placing your order …', line: 'Preparing your order …' });
  const mv = confirmWorkingWords({ raw: "moving 100 sat from federation 337ae01a into this round's", startedMs: t0, nowMs: t0 + 42_300 });
  assert.equal(mv.line, 'Moving your stake into the round’s federation … 42 s');
  assert.match(mv.note, /can take a minute or two/);
  assert.match(mv.note, /nothing is spent until your stake is locked/i);
  assert.equal(confirmWorkingWords({ raw: 'exchanging at seat2.testnet.bitcoinarena.io', startedMs: t0, nowMs: t0 + 5000 }).line, 'Moving your stake into the round’s federation … 5 s');
  assert.equal(confirmWorkingWords({ raw: 'merging 2,795 sat in from your other wallets in this browser first', startedMs: t0, nowMs: t0 + 3000 }).line, 'Merging your balance from your other wallets … 3 s');
  assert.equal(confirmWorkingWords({ raw: 'locking the stake and the node fee together', startedMs: t0, nowMs: t0 + 61_000 }).line, 'Locking your stake … 61 s');
  assert.equal(confirmWorkingWords({ raw: 'the player wallet is open', startedMs: t0, nowMs: t0 + 2000 }).line, 'Opening your wallet … 2 s');
  assert.equal(confirmWorkingWords({ raw: 'waiting for the deposit into the player wallet', startedMs: t0, nowMs: t0 + 9000 }).line, 'Waiting for your deposit … 9 s');
  assert.equal(confirmWorkingWords({ raw: 'locking x', startedMs: t0, nowMs: t0 + 9000, kind: 'stake' }).title, 'Entering your round …');
  assert.equal(confirmWorkingWords({ raw: '', startedMs: 0, nowMs: t0 }).line, 'Preparing your order …', 'no start: no seconds');
  // b9k live 11:08Z: after the move the join waits for the moved sats as for a deposit ("waiting for the deposit into the player wallet", then
  // "the wallet covers this round now: the invoice is left unpaid") - after a move that is the move arriving, not a deposit the player owes
  const arr = confirmWorkingWords({ raw: 'waiting for the deposit into the player wallet', startedMs: t0, nowMs: t0 + 31_000, moved: true });
  assert.equal(arr.line, 'Waiting for your moved sats to arrive in the round\u2019s federation … 31 s');
  assert.match(arr.note, /Nothing is spent until your stake is locked/);
});

test('#5126 a framed market at its window end goes back with next: the lobby takes it only from its frame, as every way back', () => {
  assert.equal(FRAME_NEXT, 'window-end');
  const win = {};
  const url = HERE.origin + HERE.pathname + '?returned=' + ROUND;
  const ok = { win, origin: HOSTER, round: ROUND, here: HERE };
  const ev = (data, o = {}) => ({ source: win, origin: HOSTER, data, ...o });
  assert.deepEqual(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url, next: FRAME_NEXT }), ok), { search: '?returned=' + ROUND, next: true });
  assert.deepEqual(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url }), ok), { search: '?returned=' + ROUND }, 'a plain way back as before');
  assert.deepEqual(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url, next: 'yes' }), ok), { search: '?returned=' + ROUND }, 'only the named word');
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url, next: FRAME_NEXT }, { source: {} }), ok), null, 'another window');
  assert.match(BUNDLE, /FRAME_NEXT: FRAME_NEXT/);
  assert.match(BUNDLE, /confirmWorkingWords: confirmWorkingWords/);
});

test('#5126 the page: the Confirm overlay shows the working words each second; the frame\'s next goes to the next window of the same version', () => {
  const conf = PAGE.slice(PAGE.indexOf("{ label: 'Confirm', id: 'arena-confirm-yes'"), PAGE.indexOf("if (framed && !emb) window.addEventListener('arena-confirm-in'"));
  assert.match(conf, /const working = workingCard\(req, words\);/);
  assert.doesNotMatch(conf, /card\('Working …'/);
  assert.match(conf, /finally \{ working\.stop\(\); \}/);
  assert.match(PAGE, /const workingCard = \(req, words = null\) => \{/);
  assert.match(PAGE, /C\.confirmWorkingWords\(\{ raw, startedMs: t0, nowMs: Date\.now\(\), kind: req\.kind, moved \}\)/);
  // the stake started on the tap shows it too
  const started = PAGE.slice(PAGE.indexOf('if (C.confirmStakeStarted('), PAGE.indexOf('// WITHIN THE ALLOWANCE'));
  assert.match(started, /const working = workingCard\(req, req\.stake > 0 \?/);
  assert.match(started, /finally \{ working\.stop\(\); \}/);
  const pf = PAGE.slice(PAGE.indexOf('const playFrame = (url, hoster, h) => {'), PAGE.indexOf('const gameOfHandoff = (h) =>'));
  assert.match(pf, /if \(m\.next && window\.ARENA_HOSTED_NEXT && window\.ARENA_HOSTED_NEXT\(\{ game: h\.game, after: h\.round \}\)\) return;/);
  const lob = PAGE.slice(PAGE.indexOf('function hostedGameLobby(game) {'), PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(lob, /window\.ARENA_HOSTED_NEXT = \(\{ game: g, after \}\) => \{/);
  assert.match(lob, /if \(!market\) return false;/);
  assert.match(lob, /const rows = openRows\(\)\.filter\(\(r\) => ARENACLIENT\.toHex\(r\.contract\.gameId\) === gid && r\.id !== after\);/);
});
