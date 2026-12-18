// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5087: how a tap pairs is decided by what the browser can do, never by navigator.vendor
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pairingPath } from '../src/wallet-frame.js';

test('#5087 the popup first where the storage-access state cannot be read, after a refusal, when denied or without the API', () => {
  assert.equal(pairingPath({ permissionState: null, hasStorageAccessApi: true }).popup, true);
  assert.equal(pairingPath({ permissionState: 'prompt', refused: true, hasStorageAccessApi: true }).popup, true);
  assert.equal(pairingPath({ permissionState: 'denied', hasStorageAccessApi: true }).popup, true);
  assert.equal(pairingPath({ permissionState: 'prompt', hasStorageAccessApi: false }).popup, true);
  assert.deepEqual(pairingPath({ permissionState: 'prompt', hasStorageAccessApi: true }), { popup: false, why: null });
  assert.deepEqual(pairingPath({ permissionState: 'granted', hasStorageAccessApi: true }), { popup: false, why: null });
});

test('#5087 no vendor sniff left in the wallet page', () => {
  assert.doesNotMatch(readFileSync(new URL('../src/wallet-page.js', import.meta.url), 'utf8'), /navigator\.vendor|\/Apple\//);
});
