// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 / #5128 (owner ruling 2026-12-15: "Spiel wird in die Lobby eingebettet"; "Keine neuen Tabs fuer Einsaetze"): the hoster's
// /play/<round> opens in a full-size frame in the lobby's own tab; a framed client says hello, asks its stake or order from the lobby (the
// parent) and gets the answer there as an overlay; "Back to the lobby" is a message, not a navigation. A client that never says hello (an old
// one, or a hoster that refuses the frame) is sent to in the tab as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRAME_BACK, FRAME_FROM, frameSpeaks, frameBackOf } from '../src/handoff.js';

const TEXT = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const ROUND = 'ab'.repeat(32), HOSTER = 'https://seat3.testnet.bitcoinarena.io';
const HERE = { origin: 'https://seat2.testnet.bitcoinarena.io', pathname: '/site/' };

test('#5121 the message of the way back (kanban #5126 PR #285) and the clients framed', () => {
  assert.equal(FRAME_BACK, 'arena-hosted-back');
  assert.deepEqual({ ...FRAME_FROM }, { 'rock-paper-scissors': 18, 'btc-updown-15m': 30, 'orange-pill-run': 4 });
});

test('#5121 only a client that asks its parent is framed: RPS from v18, Up or Down from v30; switched off or in the login page\'s frame never', () => {
  assert.equal(frameSpeaks({ game: { name: 'rock-paper-scissors', version: 18 } }), true);
  assert.equal(frameSpeaks({ game: { name: 'rock-paper-scissors', version: 17 } }), false, 'v17 opens a window: the navigation as before');
  assert.equal(frameSpeaks({ game: { name: 'btc-updown-15m', version: 30 } }), true);
  assert.equal(frameSpeaks({ game: { name: 'btc-updown-15m', version: 29 } }), false);
  assert.equal(frameSpeaks({ game: { name: 'orange-pill-run', version: 4 } }), true);
  assert.equal(frameSpeaks({ game: { name: 'orange-pill-run', version: 3 } }), false, 'v3 has no way back by message: the whole tab');
  assert.equal(frameSpeaks({ game: null }), false, 'a game the page does not hold');
  assert.equal(frameSpeaks({ off: true, game: { name: 'rock-paper-scissors', version: 18 } }), false);
  assert.equal(frameSpeaks({ loginFrame: true, game: { name: 'rock-paper-scissors', version: 18 } }), false);
});

test('#5121 the way back is taken only from the frame, from its hoster, for its round, to this page\'s own ?returned=', () => {
  const win = {};
  const url = HERE.origin + HERE.pathname + '?returned=' + ROUND + '&via=' + 'cd'.repeat(32);
  const ev = (data, o = {}) => ({ source: win, origin: HOSTER, data, ...o });
  const ok = { win, origin: HOSTER, round: ROUND, here: HERE };
  assert.deepEqual(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url }), ok), { search: '?returned=' + ROUND + '&via=' + 'cd'.repeat(32) });
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url }, { source: {} }), ok), null, 'another window');
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url }, { origin: 'https://evil.example' }), ok), null, 'another origin');
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: 'cd'.repeat(32), url }), ok), null, 'another round');
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url: 'https://evil.example/site/?returned=' + ROUND }), ok), null, 'another page');
  assert.equal(frameBackOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, url: HERE.origin + '/site/?returned=' + 'ef'.repeat(32) }), ok), null, 'another round in the url');
  assert.equal(frameBackOf(ev({ type: 'arena-other', v: 1, round: ROUND, url }), ok), null);
  assert.equal(frameBackOf(ev('back'), ok), null);
});

test('#5121 the lobby frames the play page, answers its requests in the tab and takes its way back as a message', () => {
  assert.match(TEXT, /id = 'arena-play-frame'/);
  assert.match(TEXT, /confirmPage\(h\.round, \{ opener: f\.contentWindow, embedded: true, frame: f \}\)/);
  // listening before the frame loads: the request comes on the tap, no ready is waited for
  const pf = TEXT.slice(TEXT.indexOf('const playFrame = '), TEXT.indexOf('const gameOfHandoff = '));
  assert.ok(pf.indexOf('confirmPage(h.round') < pf.indexOf('f.src = url'));
  assert.match(pf, /C\.frameBackOf/);
  assert.match(TEXT, /window\.top\.location\.replace\(location\.href\)/, 'an old client navigating the frame back hands the address to the top');
  assert.match(BUNDLE, /FRAME_BACK: FRAME_BACK, FRAME_FROM: FRAME_FROM, frameSpeaks: frameSpeaks, frameBackOf: frameBackOf/);
});

// kanban #5121b, #5126 (PR #285 918469eab3): the lobby names the kinds it confirms in its ready, and does a cancel and a sell of an order this
// tab placed in that round through the 1.9 market's own acts (window.ARENA_ORDER_ACTS, which ARENA_GAME.market.cancel/sell call)
test('#5121b the ready names the kinds; cancel and sell are confirm acts over the page\'s own order acts', () => {
  assert.match(TEXT, /type: C\.CONFIRM_READY, v: 1, round: rid, kinds: kinds\(\)/);
  assert.match(TEXT, /window\.ARENA_ORDER_ACTS = \(\(\) => \{/);
  assert.match(TEXT, /cancel: \(entryIdHex\) => window\.ARENA_ORDER_ACTS\.cancel\(entryIdHex\)/);
  const acts = TEXT.slice(TEXT.indexOf('window.ARENA_CONFIRM_ACTS = Object.assign('), TEXT.indexOf('function openMoney('));
  assert.match(acts, /cancel: async \(req\) =>/);
  assert.match(acts, /sell: async \(req\) =>/);
  assert.match(acts, /x\.roundIdHex !== req\.round/, 'only an order of that round');
  assert.match(acts, /req\.size \* 1000/, 'shares to the payout units the sell signs');
});
