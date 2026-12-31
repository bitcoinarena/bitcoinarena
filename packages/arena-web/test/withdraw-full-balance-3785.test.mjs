// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WHOLE BALANCE IN THE WITHDRAW PANEL (kanban #3785, feedback #566): the wallet held 2,861 sat in one federation and 150 in another; Withdraw
// said "You have 2,861 sat" and left the 150 out without a word. With money in other federations the panel names the federation it sends
// from, says the full balance and where the rest is, and that Move puts it all in one federation for a single withdraw. One federation's
// wallet reads as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { WithdrawPanel } from '../dist/test/withdraw.mjs';

const tick = () => new Promise((r) => setTimeout(r, 10));
function panel(props, can) {
  const m = new WithdrawPanel({ readExact: async () => can, invoiceAmount: () => ({ ok: false, why: '' }), send: async () => ({ ok: true }), say: () => {}, ...props });
  m.setState = (u) => Object.assign(m.state, typeof u === 'function' ? u(m.state) : u);
  m.componentDidMount();
  return { m, html: () => renderToStaticMarkup(m.render()) };
}

test('feedback #566: 2,861 sat here and 150 sat in a second federation - the full 3,011 is said, and where the 150 are', async () => {
  const p = panel({ knownSat: 2861, fed: '337ae01a', others: [{ federation: 'b18947f0', sats: 150 }], target: true }, new Promise(() => {}));
  assert.doesNotMatch(p.m.state.amount, /^You have 2,861 sat/, 'the one federation\'s sats are not called the whole balance');
  assert.match(p.m.state.amount, /^Federation 337ae01a holds 2,861 sat\./);
  const html = p.html();
  assert.match(html, /id="arena-wd-others">Your wallet holds 3,011 sat in all\. One Lightning withdraw sends from one federation only, here federation 337ae01a; 150 sat are in federation b18947f0\. To withdraw everything in one go, move them into federation 337ae01a with Move first\.<\/div>/);
  // the exact amount names the federation too
  const q = panel({ knownSat: 2861, fed: '337ae01a', others: [{ federation: 'b18947f0', sats: 150 }], target: true }, 2850000n);
  await tick();
  assert.match(q.m.state.amount, /^You can withdraw up to 2,850 sat from federation 337ae01a\./);
  assert.match(q.html(), /Your wallet holds 3,011 sat in all\./);
});

test('several other federations are listed; one at 0 sat is left out; nothing here but money elsewhere is not "empty"', async () => {
  const p = panel({ knownSat: 1000, fed: 'aaaaaaaa', others: [{ federation: 'bbbbbbbb', sats: 200 }, { federation: 'cccccccc', sats: 0 }, { federation: 'dddddddd', sats: 50 }], target: true }, 0n);
  await tick();
  assert.match(p.html(), /Your wallet holds 1,250 sat in all\. One Lightning withdraw sends from one federation only, here federation aaaaaaaa; 250 sat are in 2 other federations \(bbbbbbbb 200 sat, dddddddd 50 sat\)\. To withdraw everything in one go, move those into federation aaaaaaaa with Move first\./);
  assert.equal(p.m.state.amount, 'There is nothing to withdraw from federation aaaaaaaa.');
});

test('one federation only: no extra line, the words as before', async () => {
  const p = panel({ knownSat: 999, fed: '337ae01a', others: [{ federation: 'b18947f0', sats: 0 }] }, new Promise(() => {}));
  assert.match(p.m.state.amount, /^You have 999 sat\./);
  assert.doesNotMatch(p.html(), /arena-wd-others/);
  const e = panel({ knownSat: 0, fed: '337ae01a', others: [] }, 0n);
  await tick();
  assert.equal(e.m.state.amount, 'Your wallet is empty, so there is nothing to withdraw.');
});
