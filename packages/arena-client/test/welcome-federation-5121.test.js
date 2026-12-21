// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (live 2026-12-15 ~14:50Z): every new wallet was handed federation 4dc88be7 by the login page (the lowest load, 8 %), which takes no
// new deposits (known-federations noNewDeposits, #807): the welcome found no e-cash ready there and no invoice may be made - the wallet stayed at 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickFederation, depositFederation } from '../src/federations.js';

const B2 = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98', A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e',   // kanban #6048: B takes no new deposits since 12-21, A is the open one
 
  C = 'c0ffee01' + '0'.repeat(56);
const st = [{ federation: B2, status: 'OPEN', load: 8.01, invite: 'fed1b2' }, { federation: A, status: 'OPEN', load: 14.96, invite: 'fed1a' }, { federation: C, status: 'OPEN', load: 105.7, invite: 'fed1c' }];

test('#5121 a deposit (and so the welcome and the login page\'s handover) never picks a federation that takes no new deposits', () => {
  assert.equal(pickFederation(st, { need: 'deposit' }).federation, A);
  assert.equal(pickFederation(st, { need: 'join' }).federation, B2, 'other needs unchanged');
  assert.equal(pickFederation([st[0]], { need: 'deposit' }), null);
  assert.equal(depositFederation({ lobbyInvite: 'fed1b2', statuses: st }).federation, A);
});

test('#5121 the login page hands over the deposit pick', () => {
  const vp = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  assert.match(vp, /pickFederation\(\[\.\.\.all\.values\(\)\]\.filter\(\(f\) => f && f\.invite\), \{ need: 'deposit' \}\)/);
});
