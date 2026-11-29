// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3716: on ?game=orange-pill-run, ARENA_OPR_START shows the wallet bar's #arena-wb-back
// (body.arena-own-client) without running loadTheGameClient, so #arena-wb-back needs its own
// click handler on the OPR path to drop game/round/play and open the games screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');

function startOpr(search = '?game=orange-pill-run', hash = '') {
  const from = HTML.indexOf('    window.ARENA_OPR_START = () => {');
  assert.ok(from > 0, 'index.html holds ARENA_OPR_START');
  const end = HTML.indexOf('\n    };\n', from);
  assert.ok(end > from, 'ARENA_OPR_START has a closing brace');
  const src = HTML.slice(from, end + 8);

  const bodyClasses = new Set();
  const appended = [];
  const wbBack = {
    id: 'arena-wb-back',
    onclick: null,
    listeners: [],
    addEventListener(ev, fn) { if (ev === 'click') this.listeners.push(fn); },
    click() {
      if (typeof this.onclick === 'function') this.onclick();
      for (const fn of this.listeners) fn();
    },
  };
  let openSheet = null;
  let sheetClosed = 0;

  const document = {
    body: {
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
        contains: (c) => bodyClasses.has(c),
      },
      appendChild: (el) => { appended.push(el); return el; },
    },
    createElement: (tag) => ({ tag, addEventListener() {} }),
    getElementById: (id) => (id === 'arena-wb-back' ? wbBack : null),
    querySelector: (q) => (openSheet && q.includes(openSheet) ? { click: () => { sheetClosed++; } } : null),
  };
  const window = {
    ARENA_OPR_BASE: 'https://example.test/api/opr',
    ARENA_TRACK() {},
  };
  const location = { search, hash };
  const fetch = () => Promise.resolve({ json: async () => ({ ok: true, round: { entrySats: 0 } }) });

  pageFunction(
    PAGE,
    ['document', 'window', 'location', 'URLSearchParams', 'fetch', 'AbortSignal', 'walletSeed', 'setTimeout', 'console'],
    src,
  )(document, window, location, URLSearchParams, fetch, { timeout: () => undefined }, () => null, () => 0, { log() {} });

  window.ARENA_OPR_START();
  return {
    wbBack,
    bodyClasses,
    appended,
    window,
    location,
    setOpenSheet: (s) => { openSheet = s; },
    sheetClosed: () => sheetClosed,
  };
}

test('#3716: clicking #arena-wb-back on Orange Pill Run leaves the OPR page without ARENA_GAME', () => {
  assert.match(HTML, /body\.arena-own-client #arena-wb-back \{ display: inline-flex;/);
  const opr = startOpr('?game=orange-pill-run', '#board');
  assert.ok(opr.bodyClasses.has('arena-own-client'), 'OPR shows the wallet bar with #arena-wb-back');
  assert.equal(opr.window.ARENA_GAME, undefined, 'OPR does not load the node-game bridge');
  assert.ok(typeof opr.wbBack.onclick === 'function' || opr.wbBack.listeners.length > 0, '#arena-wb-back has a click handler on OPR');

  opr.wbBack.click();
  assert.equal(opr.location.search, '', 'drops game=orange-pill-run to open the games screen');
});

test('#3716: #arena-wb-back on OPR drops game/round/play, keeps other params, and closes an open sheet', () => {
  const opr = startOpr('?game=orange-pill-run&round=ab12&play=1&fed=b');
  opr.wbBack.click();
  assert.equal(opr.location.search, 'fed=b', 'drops game, round, play while keeping unrelated query params');

  for (const s of ['#arena-season.show .back', '#arena-shop.show .back']) {
    opr.location.search = '?game=orange-pill-run&round=ab12&play=1&fed=b';
    opr.setOpenSheet(s);
    opr.wbBack.click();
    assert.equal(opr.location.search, 'fed=b', `leaves OPR when ${s} is open`);
  }
  assert.equal(opr.sheetClosed(), 2, 'closes open season/shop sheet before leaving');
});
