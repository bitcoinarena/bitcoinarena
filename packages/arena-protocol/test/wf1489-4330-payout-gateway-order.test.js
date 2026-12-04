// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4330, ruling #4359 1-5 (the rule itself; its use in winnings and reserve sends follows): A PAYOUT GATEWAY IS A SEATED ONE. A guardian's
// union list carried an unseated gateway declaring the smallest Lightning key, the highest fees and a 1440-block delta, and lowestLiveGateway
// named it for every payout. Now only seated gateways carry a payout, ordered by H(tag || payout id || seated node key); fee/delta caps skip;
// a re-send never returns to a seat that failed it, by key, whatever URL; none left -> null (HELD).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payoutGatewayOrder, payoutGateway, lowestLiveGateway } from '../src/winnings-send.js';

const hex = (n, len = 33) => (len === 33 ? '02' : '') + n.toString(16).padStart(2, '0').repeat(32);
const gw = (url, ln, over = {}) => ({ url, lightningPublicKey: ln, modulePublicKey: hex(0x90), live: true,
  sendFeeDefault: { baseMsat: '1000', ppm: '1000' }, expirationDeltaDefault: 100, expirationDeltaMinimum: 50, ...over });
const SEATED = [1, 2, 3, 4, 5].map((i) => ({ node: hex(0x10 + i, 32), url: `https://seat${i}.example/gateway/`, lightningPublicKey: hex(0x30 + i) }));
const HONEST = SEATED.map((s) => gw(s.url.replace(/\/$/, ''), s.lightningPublicKey));
const EVIL = [0, 1, 2, 3].map((i) => gw(`https://evil.example/g${i}`, '02' + '00'.repeat(31) + '0' + (i + 1),
  { sendFeeDefault: { baseMsat: '100000', ppm: '15000' }, expirationDeltaDefault: 1440 }));
const LISTED = [...EVIL, ...HONEST];
const ID = (n) => new Uint8Array(32).fill(n);

test('#4330: the unseated gateway with the smallest key is never named; lowestLiveGateway would have named it', () => {
  assert.equal(lowestLiveGateway(LISTED).url, EVIL[0].url, 'the old rule picks the attacker');
  for (let n = 1; n < 40; n++) {
    const g = payoutGateway({ payoutId: ID(n), seated: SEATED, listed: LISTED });
    assert.ok(g && HONEST.some((h) => h.url === g.url), 'a seated gateway');
  }
});

test('#4330: every seat computes the same order; different payouts spread over different seated gateways', () => {
  const a = payoutGatewayOrder({ payoutId: ID(7), seated: SEATED, listed: LISTED }).map((g) => g.seatedNode);
  const b = payoutGatewayOrder({ payoutId: ID(7), seated: [...SEATED].reverse(), listed: [...LISTED].reverse() }).map((g) => g.seatedNode);
  assert.deepEqual(a, b);
  assert.equal(a.length, 5);
  const firsts = new Set([...Array(40).keys()].map((n) => payoutGateway({ payoutId: ID(n), seated: SEATED, listed: LISTED }).seatedNode));
  assert.ok(firsts.size >= 3, `payouts spread over ${firsts.size} gateways`);
});

test('#4330: a listing at another URL or under another Lightning key does not stand for a seat', () => {
  const fake = [gw('https://evil.example/seat1', SEATED[0].lightningPublicKey), gw(SEATED[1].url, hex(0x77))];
  assert.equal(payoutGatewayOrder({ payoutId: ID(1), seated: SEATED.slice(0, 2), listed: fake }).length, 0);
});

test('#4330: four re-sends of one payout go to four different seated gateways, never back to a failed seat by any URL; none left -> HELD', () => {
  const failed = [];
  const extra = [...LISTED, ...SEATED.map((s) => gw(`${s.url}other`, s.lightningPublicKey))];
  for (let i = 0; i < 4; i++) {
    const g = payoutGateway({ payoutId: ID(9), seated: SEATED, listed: extra, failed });
    assert.ok(g && !failed.includes(g.seatedNode));
    failed.push(g.seatedNode);
  }
  assert.equal(new Set(failed).size, 4);
  failed.push(payoutGateway({ payoutId: ID(9), seated: SEATED, listed: extra, failed }).seatedNode);
  assert.equal(payoutGateway({ payoutId: ID(9), seated: SEATED, listed: extra, failed }), null, 'no seated gateway left: HELD');
  assert.equal(payoutGateway({ payoutId: ID(9), seated: [], listed: extra }), null, 'no seating: HELD, never an unseated gateway');
});

test('#4330: a seated gateway over the fee cap or a 144-block delta is skipped, the next one taken', () => {
  const listed = HONEST.map((g, i) => (i === 0 ? { ...g, sendFeeDefault: { baseMsat: '200000', ppm: '1000' } } : i === 1 ? { ...g, expirationDeltaDefault: 145 } : g));
  const order = payoutGatewayOrder({ payoutId: ID(3), seated: SEATED, listed }).map((g) => g.url);
  assert.equal(order.length, 3);
  assert.ok(!order.includes(HONEST[0].url) && !order.includes(HONEST[1].url));
});
