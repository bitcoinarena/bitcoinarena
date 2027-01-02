// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmCheck, confirmWords, confirmCostSats, CONFIRM_REQUEST, HANDOFF_VERSION } from '../src/handoff.js';

const round = 'ab'.repeat(32), origin = 'https://node1.example', opener = {};
const record = { round, game: 'cd'.repeat(32), entry: null, session: 'ef'.repeat(32), sent: [{ origin }], expires: Date.now() + 600000 };
// what a hoster's page posts, as postMessage delivers it (structured clone keeps arrays)
const ask = (data) => confirmCheck({ event: { source: opener, origin, data: structuredClone({ type: CONFIRM_REQUEST, v: HANDOFF_VERSION, id: 'r1', round, ...data }) }, opener, record, round });
const order = { side: 0, price: 99999, size: 1000000, expiry: 0 };

test('au1-filep2-u65-an order whose kind is a list is not taken', () => {
  const chk = ask({ kind: ['order'], ...order });
  assert.equal(chk.ok, false, `accepted as ${JSON.stringify(chk.request)}`);
});

test('au1-filep2-u65-what the page accepts and would sign is named in its words', () => {
  const chk = ask({ kind: ['order'], ...order });
  if (!chk.ok) return;
  // index.html act(): const f = (window.ARENA_CONFIRM_ACTS || {})[req.kind]
  const acts = { order: 'the order act' };
  const words = confirmWords(chk.request, { title: 'Up or Down', outcomes: ['UP', 'DOWN'], feeBps: 100 });
  assert.ok(!acts[chk.request.kind] || /The most you can lose/.test(words),
    `the page runs ${acts[chk.request.kind]} after showing only: "${words}" (cost counted ${confirmCostSats(chk.request)} sat)`);
});

test('au1-filep2-u65-a kind the page does not know is not taken (Object.prototype names)', () => {
  for (const kind of ['constructor', 'toString']) assert.equal(ask({ kind }).ok, false, `"${kind}" accepted`);
});
