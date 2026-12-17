// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5126: a hosted Up or Down asks the login page to cancel or sell an order it made (the order's key is the page's), through the same
// in-tab confirmation as the order. The request kinds and their fields, checked; the page's words for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmCheck, confirmWords, confirmCostSats, CONFIRM_KINDS, CONFIRM_REQUEST } from '../src/handoff.js';

const RID = 'ab'.repeat(32), EID = 'ee'.repeat(32), GAME = 'cd'.repeat(32);
const frame = {};
const record = { round: RID, game: GAME, entry: null, session: '11'.repeat(32), sent: [{ node: '22'.repeat(32), origin: 'https://n2.example', rank: 1 }], expires: 5000 };
const ev = (data, over = {}) => ({ data, origin: 'https://n2.example', source: frame, ...over });
const check = (data, over) => confirmCheck({ event: ev(data, over), opener: frame, record, round: RID, nowMs: 1 });

test('#5126 cancel and sell are request kinds, each with its own fields', () => {
  assert.ok(CONFIRM_KINDS.includes('cancel') && CONFIRM_KINDS.includes('sell'));
  const c = check({ type: CONFIRM_REQUEST, v: 1, id: 'c1', round: RID, kind: 'cancel', entry: EID.toUpperCase() });
  assert.equal(c.ok, true, c.why);
  assert.deepEqual(c.request, { id: 'c1', kind: 'cancel', round: RID, entry: EID });
  const s = check({ type: CONFIRM_REQUEST, v: 1, id: 's1', round: RID, kind: 'sell', entry: EID, side: 1, price: 40000, size: 25 });
  assert.equal(s.ok, true, s.why);
  assert.deepEqual(s.request, { id: 's1', kind: 'sell', round: RID, entry: EID, side: 1, price: 40000, size: 25 });
  // a cancel or sell asked after the entry exists is fine (it is of an order, not the round's one entry)
  assert.equal(confirmCheck({ event: ev({ type: CONFIRM_REQUEST, v: 1, id: 'c2', round: RID, kind: 'cancel', entry: EID }), opener: frame, record: { ...record, entry: EID }, round: RID, nowMs: 1 }).ok, true);
});

test('#5126 a malformed cancel or sell, or one from another frame or origin, is refused', () => {
  const base = { type: CONFIRM_REQUEST, v: 1, id: 'x', round: RID };
  assert.match(check({ ...base, kind: 'cancel', entry: 'zz' }).why, /entry/);
  assert.match(check({ ...base, kind: 'cancel', entry: EID, stake: 5 }).why, /carries no stake/);
  assert.match(check({ ...base, kind: 'sell', entry: EID, side: 2, price: 40000, size: 1 }).why, /side/);
  assert.match(check({ ...base, kind: 'sell', entry: EID, side: 0, price: 100000, size: 1 }).why, /price/);
  assert.match(check({ ...base, kind: 'sell', entry: EID, side: 0, price: 40000, size: 0 }).why, /size/);
  assert.match(check({ ...base, kind: 'cancel', entry: EID }, { source: {} }).why, /only from the window/);
  assert.match(check({ ...base, kind: 'cancel', entry: EID }, { origin: 'https://evil.example' }).why, /not a hoster/);
});

test('#5126 the page says a cancel and a sell in its own words; neither costs the wallet', () => {
  const c = { kind: 'cancel', round: RID, entry: EID }, s = { kind: 'sell', round: RID, entry: EID, side: 0, price: 62000, size: 40 };
  assert.match(confirmWords(c, { title: 'Bitcoin Up or Down' }), /^Bitcoin Up or Down asks to cancel your order eeeeeeee in round abababab\./);
  assert.match(confirmWords(s, { title: 'Bitcoin Up or Down', outcomes: ['Up', 'Down'] }), /sell 40 Up shares of your order eeeeeeee at a price of at least 0\.62\./);
  assert.equal(confirmCostSats(c), 0);
  assert.equal(confirmCostSats(s), 0);
});
