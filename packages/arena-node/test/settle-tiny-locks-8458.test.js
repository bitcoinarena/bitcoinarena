// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8458: locks no larger than their input fee in one federation never hold the settlement of the others.
import test from 'node:test';
import assert from 'node:assert';
import { splitByFederation } from '../../arena-protocol/src/federation-settlement.js';
const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const claim = (n, msat) => ({ outpoint: { txid: new Uint8Array(32).fill(n), outIdx: 0n }, amountMsat: msat, kind: 'stake' });
const pay = (n, msat) => ({ payoutPk: new Uint8Array(33).fill(n), pubkey: new Uint8Array(32).fill(n), msat });
const run = (small) => splitByFederation({ ok: true, claims: [claim(1, small), claim(2, 1000000n)], payouts: [pay(3, 900000n)], signerNodePayouts: [] },
  { roundId: new Uint8Array(32).fill(9), federationOf: (o) => (o.txid[0] === 1 ? A : B), feesOf: () => ({ ppm: 0n, baseMsat: 1000n }), unreachedFeesStay: true });
for (const small of [3000n, 2000n, 1000n, 500n]) test(`federation B is settled while A holds one lock of ${small} msat`, () => {
  const s = run(small); assert.ok(s.ok, s.why);
  assert.ok(s.settlements.some((x) => x.federation === B));
  assert.ok(s.settlements.every((x) => x.payouts.length && x.unspentMsat >= 0n));
  if (small <= 2000n) { assert.deepEqual(s.settlements.map((x) => x.federation), [B]); assert.equal(s.payHoles.length, 1); assert.equal(s.payHoles[0].federation, A); }
});
test('one federation alone whose locks are eaten by their fees is still refused', () => {
  const s = splitByFederation({ ok: true, claims: [claim(1, 1000n)], payouts: [pay(3, 900n)], signerNodePayouts: [] },
    { roundId: new Uint8Array(32).fill(9), federationOf: () => A, feesOf: () => ({ ppm: 0n, baseMsat: 1000n }), unreachedFeesStay: true });
  assert.equal(s.ok, false); assert.match(s.why, /take the whole/);
});
test('stake locks that pay no line are left out with the fee locks of their federation, though the fee part would pay', () => {
  const nodes = [pay(5, 40000n)], stakes = Array.from({ length: 30 }, (_, i) => pay(40 + i, 30000n));
  const s = splitByFederation({ ok: true, claims: [claim(1, 20000n), { ...claim(2, 40000n), kind: 'fee' }, claim(3, 900000n)], payouts: [...stakes, ...nodes], signerNodePayouts: nodes },
    { roundId: new Uint8Array(32).fill(9), federationOf: (o) => (o.txid[0] === 3 ? B : A), feesOf: () => ({ ppm: 0n, baseMsat: 1000n }), unreachedFeesStay: true });
  assert.ok(s.ok, s.why);
  assert.deepEqual(s.settlements.map((x) => x.federation), [B]);
  assert.equal(s.payHoles.length, 1);
});
