// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 / #5128 (owner ruling 2026-12-15: "Spiel wird in die Lobby eingebettet"; "Keine neuen Tabs fuer Einsaetze"): the hoster's
// /play/<round> opens in a full-size frame in the lobby's own tab; a framed client says hello, asks its stake or order from the lobby (the
// parent) and gets the answer there as an overlay; "Back to the lobby" is a message, not a navigation. A client that never says hello (an old
// one, or a hoster that refuses the frame) is sent to in the tab as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRAME_HELLO, FRAME_BACK, FRAME_HELLO_MS, frameSpeaks, frameMessageOf } from '../src/handoff.js';

const TEXT = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const ROUND = 'ab'.repeat(32), HOSTER = 'https://seat3.testnet.bitcoinarena.io';

test('#5121 the message names and the wait for a hello', () => {
  assert.equal(FRAME_HELLO, 'arena-hosted-hello');
  assert.equal(FRAME_BACK, 'arena-hosted-back');
  assert.ok(FRAME_HELLO_MS >= 5000 && FRAME_HELLO_MS <= 15000);
});

test('#5121 a frame message is taken only from the frame, from the hoster\'s origin, for its round, of a known type', () => {
  const win = {};
  const ev = (data, o = {}) => ({ source: win, origin: HOSTER, data, ...o });
  assert.deepEqual(frameMessageOf(ev({ type: FRAME_HELLO, v: 1, round: ROUND }), { win, origin: HOSTER, round: ROUND }), { type: FRAME_HELLO, via: [] });
  assert.deepEqual(frameMessageOf(ev({ type: FRAME_BACK, v: 1, round: ROUND, via: ['cd'.repeat(32), 'x'] }), { win, origin: HOSTER, round: ROUND }), { type: FRAME_BACK, via: ['cd'.repeat(32)] });
  assert.equal(frameMessageOf(ev({ type: FRAME_HELLO, v: 1, round: ROUND }, { source: {} }), { win, origin: HOSTER, round: ROUND }), null, 'another window');
  assert.equal(frameMessageOf(ev({ type: FRAME_HELLO, v: 1, round: ROUND }, { origin: 'https://evil.example' }), { win, origin: HOSTER, round: ROUND }), null, 'another origin');
  assert.equal(frameMessageOf(ev({ type: FRAME_HELLO, v: 1, round: 'cd'.repeat(32) }), { win, origin: HOSTER, round: ROUND }), null, 'another round');
  assert.equal(frameMessageOf(ev({ type: 'arena-other', v: 1, round: ROUND }), { win, origin: HOSTER, round: ROUND }), null);
  assert.equal(frameMessageOf(ev('hello'), { win, origin: HOSTER, round: ROUND }), null);
});

test('#5121 the frame is the default: only a page switched off sends to the play page in the tab', () => {
  assert.equal(frameSpeaks({}), true);
  assert.equal(frameSpeaks({ off: true }), false);
  assert.equal(frameSpeaks({ loginFrame: true }), false, 'in the login page\'s own frame the login page opens the round, as before');
});

test('#5121 the lobby frames the play page, answers its requests in the tab and takes its way back as a message', () => {
  assert.match(TEXT, /id = 'arena-play-frame'/);
  assert.match(TEXT, /confirmPage\(h\.round, \{ opener: f\.contentWindow, embedded: true \}\)/);
  assert.match(TEXT, /C\.FRAME_BACK/);
  assert.match(TEXT, /C\.FRAME_HELLO_MS/);
  // an old client sends the frame back to the lobby with ?returned=: the lobby in the frame hands the address to its own top
  assert.match(TEXT, /window\.top !== window/);
  assert.match(BUNDLE, /FRAME_HELLO: FRAME_HELLO, FRAME_BACK: FRAME_BACK, FRAME_HELLO_MS: FRAME_HELLO_MS, frameSpeaks: frameSpeaks, frameMessageOf: frameMessageOf/);
});
