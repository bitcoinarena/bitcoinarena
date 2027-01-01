// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8446: a share too small to be paid, first by entry id, does not keep the whole book from being settled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookLedger, bookSettlement } from '../src/book-ledger.js';
import { YES, NO } from '../src/order-book.js';
import { bookLockSettlement } from '../src/lock-settlement.js';
import { entryFeeMsat } from '../src/fee.js';
import { pointKey } from './point-key-fixture.js';

const id = (s) => s.padStart(64, '0');
const FEES = { ppm: 100n, baseMsat: 1000n };
// whole-sat orders, honest: Up 12,222 sat at 0.55, Down 10,000 sat at 0.45 -> Down fills all but 181 msat of its budget
const o = (name, outcome, cents, sat) => { const N = BigInt(sat) * 1000n; return { id: id(name), outcome, price: BigInt(cents) * 1000n, stakeMsat: N, feeMsat: entryFeeMsat(N, 100), expiryMs: 0n }; };

function plan(downName, upName) {
  const orders = [o(upName, YES, 55, 12222), o(downName, NO, 45, 10000)];
  const L = bookLedger({ batches: [{ k: 1, cutoffMs: 1000n, orders }], feeBps: 100 });
  const table = bookSettlement({ positions: L.positions, outcome: YES });
  const entries = orders.map((x, i) => ({ entryId: x.id, pubkey: new Uint8Array(32).fill(i + 1) }));
  const lock = (i, msat, t) => [Buffer.from(entries[i].pubkey).toString('hex'), { outpoint: { txid: new Uint8Array(32).fill(t + i), outIdx: 0n }, amountMsat: msat, refundPk: pointKey(2, 10 + i), preimage: new Uint8Array(32).fill(9) }];
  // each lock holds exactly what the settlement table claims for that entry
  const row = (x) => table.claimed.find((r) => r.entry === x.id);
  const locks = new Map(orders.map((x, i) => lock(i, row(x).stakeMsat, 0x20)));
  const feeLocks = new Map(orders.map((x, i) => lock(i, row(x).feeMsat, 0x40)));
  const contract = { nodes: [1, 2, 3, 4].map((n) => pointKey(2, 30 + n).subarray(1)) };
  const p = bookLockSettlement({ roundId: new Uint8Array(32).fill(7), table, entries, locks, feeLocks, fees: FEES, contract, nodeBps: 100, donationBps: 0 });
  return { p, out: table.claimed.map((r) => [r.entry.slice(-2), String(r.outMsat)]) };
}

test('#8446 control the same two orders settle when the loser is not first by entry id', () => {
  const { p, out } = plan('bb', 'aa');
  console.log('  out', JSON.stringify(out), p.ok ? 'ok' : p.why);
  assert.equal(p.ok, true, p.why);
});

test('#8446 a loser with a sub-fee rest that is first by entry id does not block the book settlement', () => {
  const { p, out } = plan('0a', 'bb');
  console.log('  out', JSON.stringify(out), p.ok ? 'ok' : p.why);
  assert.equal(p.ok, true, p.why);
});
