// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5093: the pairing popup's address is built in one place, and the wallet page takes a sealed wallet only from its parent's origin
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pairPopupUrl } from '../src/wallet-frame.js';

test('#5093 pairPopupUrl: pair, pocket and the node origin, once each', () => {
  const u = new URL(pairPopupUrl('https://login.example/verify.html?x=1', 'https://node.example'));
  assert.equal(u.searchParams.get('pair'), '1');
  assert.deepEqual(u.searchParams.getAll('pocket'), ['1']);
  assert.deepEqual(u.searchParams.getAll('node'), ['https://node.example']);
  assert.equal(u.searchParams.get('x'), '1');
  assert.equal(new URL(pairPopupUrl('https://login.example/verify.html', null)).searchParams.has('node'), false);
});

test('#5093 no second hand-built popup address; sealed only from the parent window at the parent origin', () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  for (const f of ['wallet-frame.js', 'wallet-page.js']) assert.equal((src(f).match(/searchParams\.set\('pocket'/g) || []).length, f === 'wallet-frame.js' ? 1 : 0, f);
  assert.match(src('wallet-page.js'), /t === WALLET_MSG\.sealed && ev\.source === window\.parent && walletOriginOf\(ev\.origin\) === PARENT/);
});
