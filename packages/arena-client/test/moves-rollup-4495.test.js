// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4495 - wf1489 sm1 page 21 (state audit 2026-12-08, find-only): the #4452 history roll-up x the #4071 move leg.
// A Move's paying side writes out-<invoiceHash> once the payment left; movesInFlight reads `paid` from that row (kanban #4071) so an inflow in
// the paying wallet afterwards does not read the leg back as "still there". compactLedger (every tidyStorage pass) rolls the paying
// federation's oldest rows into a month roll-up that names the invoice under `invoices[kind]`, not as `invoiceHash` - and movesInFlight still
// compares `r.invoiceHash` only. Invariant: a leg whose out row the paying federation holds (ledgerRowNames finds it) is paid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { bech32Encode, convertBits } from '../../arena-protocol/src/bech32.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';

function mem() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}
function bolt11For(amountMsat, n = 0) {
  const amount = amountMsat % 100n === 0n ? `${amountMsat / 100n}n` : `${amountMsat * 10n}p`;
  const ts = 1788700000 + n; const words = [];
  for (let i = 6; i >= 0; i--) words.push(Math.floor(ts / 32 ** i) % 32);
  const field = (type, bytes) => { const w = convertBits([...bytes], 8, 5, true); words.push(type, w.length >> 5, w.length & 31, ...w); };
  field(1, new Uint8Array(32).fill(0x70 + n)); field(23, new Uint8Array(32).fill(0x78));
  for (let i = 0; i < 104; i++) words.push(0);
  return bech32Encode(`lnbcrt${amount}`, words);
}
const OLD = 'b18947f0'.padEnd(64, 'a'), NEW = '337ae01a'.padEnd(64, 'c'), PHRASE = 'de'.repeat(32);

test('sm1-page-21: a Move leg whose out row was rolled up into its month still reads paid', () => {
  const st = mem();
  const invoice = bolt11For(2645000n, 1);
  const h = toHex(decodeBolt11(invoice).paymentHash);
  const T0 = Date.UTC(2026, 10, 1);
  // the paying side's out row, written as the payment left (the claim in NEW still pending: a gateway slow for hours)
  st.setItem(`arena.ledger.${OLD}.out-${h}`, JSON.stringify([{ atMs: T0, kind: 'moved-out', msat: '2645000', feeMsat: '161000', to: NEW, invoiceHash: h }]));
  st.setItem(`arena.deposit.pending.${NEW}.op1`, JSON.stringify([{ invoice, operation: 'op1', msat: '2645000', kind: 'move', beforeMsat: '2806000',
    row: { kind: 'moved-in', from: OLD }, phrase16: PHRASE.slice(0, 16) }]));
  // an active player: 420 later rows in the paying federation (stakes, winnings)
  for (let i = 0; i < 420; i++) st.setItem(`arena.ledger.${OLD}.r${i}`, JSON.stringify([{ atMs: T0 + 1000 + i, kind: i % 2 ? 'stake' : 'winnings', msat: '1000', round: 'cd'.repeat(32) }]));
  const before = PL.movesInFlight(st, PHRASE.slice(0, 16));
  assert.equal(before.length, 1); assert.equal(before[0].paid, true, 'precondition: paid by its out row');
  // the storage tidy pass (tidyStorage -> compactLedger) rolls the oldest rows up
  PL.compactLedger(st, fromHex(OLD));
  assert.equal(st.getItem(`arena.ledger.${OLD}.out-${h}`), null, 'the out row was rolled up');
  const held = PL.ledgerRows(st, fromHex(OLD)).some((r) => PL.ledgerRowNames(r, 'moved-out', h));
  assert.equal(held, true, 'the paying federation still holds the out row (in its roll-up)');
  const after = PL.movesInFlight(st, PHRASE.slice(0, 16));
  assert.equal(after.length, 1);
  assert.equal(after[0].paid, true, 'the leg reads unpaid once its out row is in a roll-up: the moving sats count in neither balance again (#4071 back)');
});
