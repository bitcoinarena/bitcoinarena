// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-page-gossip-1: ONE SEAT'S 200 TO POST /sell RECORDS A MARKET SELL AS RESTING (the gap #3880 left).
// #3880 fixed ARENA_GAME.market.cancel: a cancel now stands only when two hosts of the round took it. The same card named /sell
// ("Same for /sell, which records a sell on one 2xx"), and index.html ARENA_GAME.market.sell still takes `seats.some(2xx)`:
// one seat that answers 200 and keeps nothing, while the book seats are busy (503) or slow, makes the page write the sell into
// the kept order (`x.order.sells`), report ok, and the client counts those shares as offered. No honest seat's book holds the
// ask, so it never fills, and the player who sold to get out keeps the position and its loss at resolution.
// Safe behaviour: as for a cancel, a sell is recorded only when enough of the round's seats (two hosts at least) took it;
// one seat's 200 against the other four seats' 503 is not a sell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const html = readFileSync(join(root, 'src/arena-ui/index.html'), 'utf8');

function block(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `found ${head}`);
  let i = src.indexOf('{', at + head.length - 1), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(at, j + 1); }
  }
  throw new Error('unbalanced');
}

test('one seat\'s lone 200 to POST /sell (the other 4 seats 503) does not record the sell', async () => {
  const src = block(html, 'sell: async (entryIdHex, outcome, price, sharesMsat) => {').replace(/^sell: /, '');
  const ENTRY = 'ab'.repeat(32), ROUND = 'cd'.repeat(32);
  const nodes = ['http://liar.test', 'http://seat1.test', 'http://seat2.test', 'http://seat3.test', 'http://seat4.test'];
  const pick = { entryIdHex: ENTRY, roundIdHex: ROUND, nodes, order: { limitPrice: 48000 } };
  const remembered = [];
  const asked = [];
  const fetchStub = async (url) => { asked.push(url); return url.startsWith('http://liar.test')
    ? { ok: true, status: 200, text: async () => '' }
    : { ok: false, status: 503, text: async () => 'busy, try again' }; };
  const ARENACLIENT = { fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), toHex: (b) => Buffer.from(b).toString('hex'), orderSellId: () => new Uint8Array(32) };
  const cryptoStub = { subtle: { importKey: async () => ({}), sign: async () => new ArrayBuffer(64) } };
  const sell = new Function('readPicks', 'orderKeyOf', 'crypto', 'ARENACLIENT', 'fetch', 'rememberPick', 'AbortSignal', `return (${src});`)(
    () => [pick], async () => '00', cryptoStub, ARENACLIENT, fetchStub, (x) => remembered.push(JSON.parse(JSON.stringify(x))), { timeout: () => undefined });
  const got = await sell(ENTRY, 1, 60000, 10000);
  assert.equal(asked.length, 5, 'the sell was posted to every seat of the round');
  const refused = got.seats.filter((s) => s.status !== 200).length;
  assert.equal((pick.order.sells || []).length, 0,
    `the sell was recorded as resting on one seat's 200 while ${refused} of the round's 5 seats did not take it (kept: ${JSON.stringify(pick.order.sells)})`);
  assert.equal(got.ok, false, 'the sell is not reported done on one seat\'s word');
});
