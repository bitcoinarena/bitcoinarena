// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126 (after b9k3, 2026-12-16): the framed market was a fixed 1200 px tall - on a phone a large empty area below "My orders". The frame
// is cross-origin and Up or Down v31 fills any height it gets (a full-height column, the order list grows), so the lobby cannot read its content
// height: for a client that does not say it, the frame is the smallest fixed height v31's content was measured to need (MARKET_FRAME_PX, Compact
// and Advanced, phone and desktop), at least the screen. A client may say its height - FRAME_SIZE { type, v: 1, round, h } - and the lobby then
// sizes the frame to it (at least the screen); v31 does not send it, so nothing changes for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRAME_SIZE, FRAME_SIZE_MAX, frameSizeOf } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const ROUND = 'cd'.repeat(32), HOSTER = 'https://seat7.testnet.bitcoinarena.io';
const WIN = {};
const ev = (data, o = {}) => ({ source: WIN, origin: HOSTER, data, ...o });
const ok = { win: WIN, origin: HOSTER, round: ROUND };

test('#5126 a size message is taken only from the play frame, for its round, as whole px', () => {
  assert.equal(FRAME_SIZE, 'arena-hosted-size');
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: ROUND, h: 742 }), ok), 742);
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: ROUND, h: 742 }, { source: {} }), ok), null, 'another window');
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: ROUND, h: 742 }, { origin: 'https://evil.example' }), ok), null, 'another origin');
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: 'ef'.repeat(32), h: 742 }), ok), null, 'another round');
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 2, round: ROUND, h: 742 }), ok), null, 'another version');
  for (const h of [0, -5, 742.5, '742', NaN, Infinity, FRAME_SIZE_MAX + 1, null]) assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: ROUND, h }), ok), null, String(h));
  assert.equal(frameSizeOf(ev({ type: FRAME_SIZE, v: 1, round: ROUND, h: FRAME_SIZE_MAX }), ok), FRAME_SIZE_MAX);
  assert.equal(frameSizeOf(null, ok), null);
  assert.match(BUNDLE, /FRAME_SIZE: FRAME_SIZE, frameSizeOf: frameSizeOf,/);
});

test('#5126 the market frame is the measured fixed height, not 1200 px, and follows a size message', () => {
  assert.doesNotMatch(PAGE, /height: max\(100%, 1200px\)/, 'no fixed 1200 px');
  assert.match(PAGE, /#arena-play-wrap > #arena-play-frame \{ position: static; display: block; width: 100%; height: max\(100%, var\(--arena-market-frame, \d+px\)\); \}/);
  const pf = PAGE.slice(PAGE.indexOf('const playFrame = (url, hoster, h) => {'), PAGE.indexOf('const gameOfHandoff = (h) =>'));
  // the size message sets the frame's own height (at least the screen), only for a framed market (the wrapper), before the way back is read
  assert.match(pf, /const sized = wrap && C\.frameSizeOf\(event, \{ win: f\.contentWindow, origin: hoster, round: h\.round \}\);\s*if \(sized\) \{ f\.style\.height = 'max\(100%, ' \+ sized \+ 'px\)'; return; \}/);
  assert.ok(pf.indexOf('C.frameSizeOf(') < pf.indexOf('C.frameBackOf('), 'size first, then the way back');
});
