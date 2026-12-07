// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4452 (ruling #4444 item 5): the wallet history's rows in browser storage are capped - the oldest rolled up into one row per month
// that keeps the net and every row id (and invoice hash) it replaced, so an id-keyed row (dep-op-*, zap-*, dep-faucet-*) is not written
// again and counted twice; a row a roll-up names that is still there is counted once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';

function mem() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}
const FED = 'ab'.repeat(32);
const base = `arena.ledger.${FED}`;
const DAY = 86400000, T0 = Date.UTC(2026, 6, 1);
// 520 rows over ~6 months: deposits by operation id, zaps by outpoint, stakes of random ids, a few with no time
function fill(st) {
  for (let i = 0; i < 520; i++) {
    const atMs = i < 5 ? null : T0 + i * (DAY / 3);
    const [id, row] = i % 3 === 0 ? [`dep-op-${i}`, { kind: 'deposit', msat: '5000', invoiceHash: i % 6 === 0 ? (i.toString(16).padStart(64, '0')) : null }]
      : i % 3 === 1 ? [`zap-${i}`, { kind: 'zap-in', msat: '1000', outpoint: String(i) }]
      : [`r${i.toString(36)}-00${'0'.repeat(12)}`, { kind: 'stake', msat: '2000', round: 'cd'.repeat(32) }];
    st.setItem(`${base}.${id}`, JSON.stringify([{ atMs, ...row }]));
  }
}
const rowKeys = (st) => [...st.m.keys()].filter((k) => k.startsWith(`${base}.`) && !k.startsWith(`${base}.rollup-`));

test('#4452 the history past the cap is rolled up per month; the net is the same', () => {
  const st = mem(); fill(st);
  const before = PL.ledgerNetMsat(st, FED);
  const c = PL.compactLedger(st, FED);
  assert.equal(rowKeys(st).length, PL.LEDGER_ROWS_KEEP);
  assert.equal(c.rolled, 520 - PL.LEDGER_ROWS_KEEP);
  const ups = [...st.m.keys()].filter((k) => k.startsWith(`${base}.rollup-`));
  assert.ok(ups.includes(`${base}.rollup-earlier`) && ups.includes(`${base}.rollup-2026-07`), ups.join());
  assert.equal(PL.ledgerNetMsat(st, FED), before);
  const hist = PL.ledgerHistory(PL.ledgerRows(st, FED));
  assert.equal(hist.length, PL.LEDGER_ROWS_KEEP + ups.length);
  assert.ok(hist.filter((r) => r.kind === 'rollup').every((r) => r.month && r.rows > 0 && /^\d+$/.test(r.msat) && typeof r.plus === 'boolean'));
  // a second pass under the cap changes nothing
  assert.deepEqual(PL.compactLedger(st, FED), { removed: 0, bytes: 0, rolled: 0 });
  assert.equal(PL.ledgerNetMsat(st, FED), before);
});

test('#4452 a rolled-up id-keyed row is not written again (no deposit counted twice)', () => {
  const st = mem(); fill(st);
  PL.compactLedger(st, FED);
  const net = PL.ledgerNetMsat(st, FED);
  assert.equal(st.getItem(`${base}.zap-1`), null, 'zap-1 rolled up');
  PL.recordReceived(st, FED, { kind: 'zap-in', msat: 1000, outpoint: '1' });
  assert.equal(st.getItem(`${base}.zap-1`), null);
  assert.equal(PL.recordReturned(st, FED, { msat: 1000, outpoint: '1' }), true, 'held by its roll-up');
  assert.equal(PL.ledgerNetMsat(st, FED), net);
  // a deposit deduped by its invoice hash: the roll-up names it
  const up = PL.ledgerRows(st, FED).find((r) => r.kind === 'rollup' && r.invoices && r.invoices.deposit);
  assert.ok(up && PL.ledgerRowNames(up, 'deposit', up.invoices.deposit[0]));
  assert.equal(PL.ledgerRowNames(up, 'moved-in', up.invoices.deposit[0]), false);
  // a new row is still written
  PL.recordReceived(st, FED, { kind: 'zap-in', msat: 1000, outpoint: 'new' });
  assert.equal(PL.ledgerNetMsat(st, FED), net + 1000n);
});

test('#4452 a pass stopped between the roll-up and the removal counts each row once, and the next pass removes it', () => {
  const st = mem(); fill(st);
  const before = PL.ledgerNetMsat(st, FED);
  const keep = new Map(st.m);
  PL.compactLedger(st, FED);
  // put the removed rows back: the roll-ups name them
  for (const [k, v] of keep) if (!st.m.has(k)) st.m.set(k, v);
  assert.equal(PL.ledgerNetMsat(st, FED), before);
  const c = PL.compactLedger(st, FED);
  assert.equal(c.removed, 520 - PL.LEDGER_ROWS_KEEP);
  assert.equal(rowKeys(st).length, PL.LEDGER_ROWS_KEEP);
  assert.equal(PL.ledgerNetMsat(st, FED), before);
});

test('#4452 tidyStorage caps every federation history it knows', () => {
  const st = mem(); fill(st);
  const before = PL.ledgerNetMsat(st, FED);
  const r = PL.tidyStorage(st, {});
  assert.ok(r.removed >= 520 - PL.LEDGER_ROWS_KEEP);
  assert.equal(rowKeys(st).length, PL.LEDGER_ROWS_KEEP);
  assert.equal(PL.ledgerNetMsat(st, FED), before);
});

test('#4452 the page draws a roll-up row with its sign', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /r\.kind === 'rollup' \? `Earlier activity/);
  assert.match(html, /const plus = r\.kind === 'rollup' \? r\.plus !== false :/);
});
