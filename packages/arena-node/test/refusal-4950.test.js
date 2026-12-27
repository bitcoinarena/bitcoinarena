// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOUND_ELSEWHERE, sharesRefused } from '../src/nonce-pool.js';
import { OrderBook } from '../src/order-batch.js';
import { openStore } from '../src/store.js';

test('#4950 a share refusal uses its status even when the explanation quotes another refusal', () => {
  for (const why of ['unavailable', 'another seat keeps no second pair']) {
    const result = (status) => sharesRefused([{ peer: 'a', value: { status, why } }]);
    assert.equal(result(BOUND_ELSEWHERE).poisoned, true);
    assert.deepEqual(result(503).withheld, ['a']);
    assert.equal(result(409).poisoned, /keeps no second pair/.test(why) || undefined, 'an older seat answers 409 and the wording');
  }
});

test('#4950 a missing order is distinguished from a malformed entry id', (t) => {
  const db = openStore();
  t.after(() => db.close());
  const book = new OrderBook({ db, entry: () => null });
  const rid = new Uint8Array(32);
  book.market = () => ({ ok: true, seats: [rid], contract: { nodes: [rid], entryCloseMs: 10000n, protocolVersion: 22 } });
  const check = (id) => book.certify(rid, { record: { k: '1', leader: '00'.repeat(32), orders: [id] }, sigs: [] });
  assert.equal(check('ab'.repeat(32)).missingEntry, true);
  assert.equal(check('bad').missingEntry, undefined);
});
