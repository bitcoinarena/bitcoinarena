// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RESERVE KEY THE ARBITER PAYS (kanban #8032).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reservePayee, setReserveKeys } from '../src/reserve-payee.js';

const FED = 'aa'.repeat(32), OTHER = 'ab'.repeat(32), K1 = '02' + '11'.repeat(32), K2 = '03' + '22'.repeat(32);

test('the first key used is kept; the same pays, another one waits', () => {
  const kept = {}; let saves = 0;
  const pay = (named) => reservePayee({ federation: FED, named, kept, keep: () => { saves += 1; } });
  assert.equal(pay(K1).key, K1);
  assert.deepEqual([kept[FED], saves], [K1, 1]);
  assert.equal(pay(K1).key, K1);
  const no = pay(K2);
  assert.equal(no.key, undefined);
  assert.ok(no.why.includes(K2.slice(0, 12)) && no.why.includes(K1.slice(0, 12)), no.why);
  assert.deepEqual([kept[FED], saves], [K1, 1]);
  assert.match(pay(null).why, /no reserve key named/);
  assert.equal(reservePayee({ federation: OTHER, named: K2, kept }).key, K2, 'each federation its own');
});

test('a key the operator set rules over the kept one, and is kept once used', () => {
  const kept = { [FED]: K1 }, set = setReserveKeys(K2.toUpperCase(), FED);
  assert.equal(reservePayee({ federation: FED, named: K1, set, kept }).key, undefined, 'the kept key waits once another is set');
  assert.equal(reservePayee({ federation: FED, named: K2, set, kept }).key, K2);
  assert.equal(kept[FED], K2);
  assert.equal(reservePayee({ federation: FED, named: K2, kept: {}, set: setReserveKeys(K1, FED) }).key, undefined, 'set rules on the first use too');
});

test('the variable: a key of the paying federation or federation=key; a wrong form is refused', () => {
  assert.deepEqual(setReserveKeys('', FED), {});
  assert.deepEqual(setReserveKeys(`${K1}, ${OTHER}=${K2}`, FED), { [FED]: K1, [OTHER]: K2 });
  for (const bad of ['yes', K1.slice(2), `${K1}0`, `${OTHER}=`, `x=${K1}`, `${K1},${FED}=${K2}`]) assert.throws(() => setReserveKeys(bad, FED), /ARENA_LIQ_PAY_RESERVE_KEY/, bad);
  assert.throws(() => setReserveKeys(K1, ''), /ARENA_LIQ_PAY_RESERVE_KEY/, 'a plain key with no paying federation');
});
