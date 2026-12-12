// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE SEAT DOES NOT SET A CONTRIBUTOR'S SHARE OR BLOCK THE DONATION (kanban #4547, from wf20 d0-outsider-donate-2): contributionSharesAgreed
// counted every ROW of one seat's GET /contribution-shares answer as a vote. One seat of five
//   (a) repeating { recipient: <the contributor>, shareBps: 10000 } as often as there are nodes won the "majority" (payout redirection), or
//   (b) adding one row naming a recipient nobody else names made the page answer ok:false (every paid join with that set failed).
// Safe: one vote per node per recipient; only the set's contribution recipients are read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contributionSharesAgreed } from '../src/donation-pay.js';

const R = '02' + 'c1'.repeat(32);
const nodes = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5'];
const honest = [{ recipient: R, shareBps: 300 }];
const fetcherWith = (evil, evilNodes = ['http://s5']) => async (url) => {
  const node = url.split('/contribution-shares')[0];
  const shares = evilNodes.includes(node) ? evil : honest;
  return { status: 200, json: async () => ({ shares }) };
};

test('(a) one seat repeating a contributor row does not outvote the other four seats', async () => {
  const evil = Array.from({ length: 8 }, () => ({ recipient: R, shareBps: 10000 }));
  const got = await contributionSharesAgreed({ rid: 'aa'.repeat(32), nodes, fetcher: fetcherWith(evil), recipients: [R] });
  assert.equal(got.ok, true, got.why);
  assert.equal(got.shares.get(R), 300, `one seat of five set the contributor's share to ${got.shares.get(R)} bps`);
  const bare = await contributionSharesAgreed({ rid: 'aa'.repeat(32), nodes, fetcher: fetcherWith(evil) });
  assert.equal(bare.ok, true, bare.why);
  assert.equal(bare.shares.get(R), 300);
});

test('(b) one seat naming a made-up recipient does not stop the page paying the donation', async () => {
  const evil = [...honest, { recipient: '03' + 'ee'.repeat(32), shareBps: 1 }];
  const got = await contributionSharesAgreed({ rid: 'aa'.repeat(32), nodes, fetcher: fetcherWith(evil), recipients: [R] });
  assert.equal(got.ok, true, `one seat of five blocked the donation: ${got.why}`);
  assert.equal(got.shares.get(R), 300);
  assert.equal(got.shares.size, 1);
});

test('(c) a seat naming one recipient with two shares is not counted; three such seats leave no majority', async () => {
  const evil = [{ recipient: R, shareBps: 300 }, { recipient: R, shareBps: 10000 }];
  const two = await contributionSharesAgreed({ rid: 'aa'.repeat(32), nodes, fetcher: fetcherWith(evil, ['http://s4', 'http://s5']), recipients: [R] });
  assert.equal(two.ok, true, two.why);
  assert.equal(two.shares.get(R), 300);
  const three = await contributionSharesAgreed({ rid: 'aa'.repeat(32), nodes, fetcher: fetcherWith(evil, ['http://s3', 'http://s4', 'http://s5']), recipients: [R] });
  assert.equal(three.ok, false);
});
