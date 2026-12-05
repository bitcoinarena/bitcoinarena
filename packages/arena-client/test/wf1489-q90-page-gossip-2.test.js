// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90-page-gossip-2: #3880 DOES NOT HOLD WHERE THE ROUND'S SEATS SHARE ONE HOST (the live network's shape).
// #3880 made ARENA_GAME.market.cancel stand only when `took.size >= Math.min(2, hosts.size)` hosts took the cancel - one host
// one vote. The live seats sit on one tunnel host and differ by path (https://tn4.bitcoin-arena.io/guardian-1 .. -7, the
// shape #3204 / #3829 measured for the h2h reveal), so hosts.size is 1 and the bar is 1: the first seat path that answers 200
// is "the round's seats took it" again. One seat of seven (guardian-1) that answers 200 and keeps nothing, while the book
// seats are busy (503), marks the order cancelled for good; it stays resting - and filling - in every honest seat's book.
// Safe behaviour: with five seat paths of the round named, one path's 200 against four 503s is not a cancel (as #3829 does
// for reveals: on a one-host list a thing needs two listed addresses).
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

test('on a one-host seat list (the live tunnel shape) one seat path\'s 200 to POST /cancel does not mark the order cancelled', async () => {
  const src = block(html, 'cancel: async (entryIdHex) => {').replace(/^cancel: /, '');
  const ENTRY = 'ab'.repeat(32), ROUND = 'cd'.repeat(32);
  const nodes = [1, 2, 3, 4, 5].map((i) => `https://tn4.bitcoin-arena.io/guardian-${i}`);
  const pick = { entryIdHex: ENTRY, roundIdHex: ROUND, nodes, order: { limitPrice: 48000 } };
  const fetchStub = async (url) => (url.startsWith('https://tn4.bitcoin-arena.io/guardian-1/')
    ? { ok: true, status: 200, text: async () => '' }
    : { ok: false, status: 503, text: async () => 'busy, try again' });
  const ARENACLIENT = { fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), orderCancelId: () => new Uint8Array(32) };
  const cryptoStub = { subtle: { importKey: async () => ({}), sign: async () => new ArrayBuffer(64) } };
  const cancel = new Function('readPicks', 'orderKeyOf', 'crypto', 'ARENACLIENT', 'fetch', 'rememberPick', 'AbortSignal', `return (${src});`)(
    () => [pick], async () => '00', cryptoStub, ARENACLIENT, fetchStub, () => {}, { timeout: () => undefined });
  const got = await cancel(ENTRY);
  const took = got.seats.filter((s) => s.status === 200).map((s) => s.node);
  assert.equal(pick.order.cancelled, undefined,
    `the order was marked cancelled on ${took.length} seat's 200 (${took.join(', ')}) while ${got.seats.length - took.length} of the round's ${nodes.length} seats answered 503`);
  assert.equal(got.ok, false, 'the cancel is not reported done on one seat\'s word');
});
