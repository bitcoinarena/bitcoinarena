// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WITHDRAW HINT READS AS A SENTENCE (kanban #3793, feedback #540): "... and paste it here - the exact most is being read." Now it says what to do
// and what is being checked. The press on an empty field (the rest of #540) is #2969's: said in the panel, the wallet never asked - kept here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WithdrawPanel } from '../dist/test/withdraw.mjs';

function panel(props) {
  const calls = { send: 0 };
  const m = new WithdrawPanel({ readExact: () => new Promise(() => {}), invoiceAmount: () => ({ ok: false, why: 'Paste a Lightning invoice.' }),
    send: async () => { calls.send++; return { ok: true }; }, say: () => {}, ...props });
  m.setState = (u) => Object.assign(m.state, typeof u === 'function' ? u(m.state) : u);
  m.componentDidMount();
  return { m, calls };
}

test('feedback #540: the hint while the exact amount is read is a clear sentence', () => {
  const { m } = panel({ knownSat: 2861 });
  assert.doesNotMatch(m.state.amount, /exact most|is being read/);
  assert.equal(m.state.amount, 'You have 2,861 sat. Make an invoice in your own wallet for a little less than that (the Lightning fee comes off) and paste it here. Checking the exact amount you can withdraw …');
});

test('#2969 stays: Withdraw pressed with an empty field says so in the panel, nothing is sent', async () => {
  const p = panel({ knownSat: 2861 });
  await p.m.go();
  assert.deepEqual(p.m.state.status, { step: 1, words: 'Paste a Lightning invoice from your own wallet first.', kind: 'fail' });
  assert.equal(p.calls.send, 0);
});
