// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DEPOSIT WINDOW IN REACT (kanban #564): the offer's tabs with the first one chosen and its invoice made (QR, Copy, the gateway named
// under it), Custom typed into an invoice after the last key, the payment's end said by the watcher, a paid deposit that falls short asking
// the rest of the fees in the same window, and the connected wallet's balance against the invoice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DepositModal, DepositWait, satNum, restWords } from '../dist/test/deposit.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function offerOf(over = {}) {
  const asked = [], watchers = [];
  let paid; const claimed = new Promise((r) => { paid = r; });
  const o = { choices: [{ key: 'r1', label: '1 round', rounds: 1, msat: 101000n }, { key: 'r5', label: '5 rounds', rounds: 5, msat: 505000n }, { key: 'custom', label: 'Custom' }],
    perRoundStake: 100000n, restMsat: null, claimed, closed: 0,
    invoice: async (msat) => { asked.push(msat); return { invoice: `lntbs${msat}n1x`, amountMsat: String(msat), gateway: 'https://gw-a.example:8443/v1' }; },
    watch: (w) => watchers.push(w), close() { o.closed++; }, ...over };
  return { o, asked, watchers, paid: () => paid() };
}
function mount(props) {
  const m = new DepositModal({ qrSvg: (i) => `<svg data-i="${i}"></svg>`, whyLine: () => 'why one round', onDone() { m.doneCalls = (m.doneCalls || 0) + 1; }, ...props });
  m.setState = (u, cb) => { Object.assign(m.state, typeof u === 'function' ? u(m.state) : u); if (cb) cb(); };
  m.componentDidMount();
  return m;
}
const html = (m) => renderToStaticMarkup(React.createElement(React.Fragment, null, m.render()));

// first in the file: no timer of an earlier test is still running
test('a paid deposit that funds the round leaves no two-minute timer behind (kanban #7588)', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  const { o, paid } = offerOf({ outcome: Promise.resolve({ funded: true }) });
  const before = timers();
  const m = mount({ offer: o });
  paid();
  await wait(0);
  assert.equal(timers(), before + 1, 'only the window\'s close, 2.5 s later');
  m.componentWillUnmount();
  assert.equal(timers(), before);
});

test('the tabs, the first chosen: its invoice, the QR, Copy, the gateway named; Close closes the offer', async () => {
  const { o, asked } = offerOf();
  const m = mount({ offer: o, title: 'Deposit into your player wallet' });
  await wait(0);
  assert.deepEqual(asked, [101000n]);
  const h = html(m);
  assert.match(h, /^<button type="button" class="dep-close" title="Close">×<\/button><div class="dep-title">Deposit into your player wallet<\/div><div class="dep-backup-host" style="display:contents"><\/div>/);
  assert.match(h, /<button type="button" data-key="r1" class="on">1 round<\/button><button type="button" data-key="r5">5 rounds<\/button><button type="button" data-key="custom">Custom<\/button>/);
  assert.match(h, /<div class="dep-custom" style="visibility:hidden">/);
  assert.match(h, /<div class="dep-amount">Pay 101 sat from any Lightning wallet to top up your player wallet\.<\/div><div class="dep-why">why one round<\/div>/);
  assert.match(h, /<svg data-i="lntbs101000n1x"><\/svg>/);
  assert.match(h, /<code class="dep-invoice">lntbs101000n1x<\/code><button type="button" class="dep-copy">Copy invoice<\/button>/);
  assert.match(h, /<a class="dep-copy dep-open" href="lightning:lntbs101000n1x">Open in wallet<\/a>/, 'a wallet on this device opens the invoice with a tap (kanban #1018)');
  assert.match(h, /<div class="pay-status busy"><div class="pay-status-text">Waiting for your Lightning payment of 101 sat via gw-a\.example:8443 …<\/div><div class="pay-bar"><div class="pay-bar-fill" style="width:66\.66666666666666%"><\/div>/);
  m.close();
  assert.deepEqual([o.closed, m.doneCalls], [1, 1]);
});

test('Custom: nothing typed says so, a typed amount is made 450 ms after the last key; an older invoice never shows over it', async () => {
  const { o, asked } = offerOf();
  const m = mount({ offer: o });
  m.choose(o.choices[2]);
  assert.equal(m.state.tab, 'custom'); assert.equal(m.state.why, '');
  assert.deepEqual([m.state.amount, m.state.status.words, m.state.invoice], ['Enter an amount in sat.', 'Enter an amount in sat.', null]);
  assert.match(html(m), /<div class="dep-custom" style="visibility:visible">.*<div class="qr-hold">The QR code appears as soon as you enter an amount<\/div>/);
  m.typed('2'); m.typed('25');
  assert.equal(m.state.amount, 'Pay 25 sat from any Lightning wallet to top up your player wallet.');
  await wait(600);
  assert.deepEqual(asked, [101000n, 25000n]);
  assert.equal(m.state.invoice, 'lntbs25000n1x');
  m.componentWillUnmount();
});

test('the watcher says the payment\'s end; a paid deposit that falls short asks the rest in the same window, the tabs unseen', async () => {
  const rest = offerOf({ restMsat: 3000n, restPayMsat: 5000n, choices: [] });
  const { o, watchers, paid } = offerOf({ outcome: Promise.resolve({ funded: false, rest: rest.o }) });
  const m = mount({ offer: o });
  await wait(0);
  watchers[0]({ invoice: 'lntbs101000n1x', amountMsat: '101000' }, 'Claimed');
  assert.deepEqual([m.state.status.step, m.state.status.words, m.state.status.kind], [3, 'Payment received! 101 sat are now in your wallet.', 'ok']);
  paid();
  await wait(2200);
  assert.deepEqual(rest.asked, [5000n]);
  assert.equal(restWords(rest.o), 'This round needs 3 more sat for fees. The smallest Lightning deposit is 5 sat. Pay 5 sat to join.');
  const h = html(m);
  assert.match(h, /<div class="dep-title">This round needs 3 more sat for fees\. The smallest Lightning deposit is 5 sat\. Pay 5 sat to join\.<\/div>/);
  assert.match(h, /<div class="dep-tabs" style="visibility:hidden">/);
  watchers[0]({ invoice: 'lntbs5000n1x', amountMsat: '5000' }, 'Expired');   // the first offer's watcher no longer speaks
  assert.equal(m.state.status.step, 2);
  rest.watchers[0]({ invoice: 'lntbs5000n1x', amountMsat: '5000' }, 'Expired');
  assert.equal(m.state.status.words, 'This invoice has expired and nothing was charged.');
  m.componentWillUnmount();
});

test('a connected wallet: its balance against the invoice, the button off when short; exact msat amounts', async () => {
  const N = { nwcBalance: async () => 50000n };
  const seen = [];
  const { o } = offerOf();
  const m = mount({ offer: o, nwc: { uri: () => 'nostr+walletconnect://x', load: async () => N, keep() {}, forget() {} }, onNwc: (x) => seen.push(x) });
  await wait(0); await wait(0);
  assert.deepEqual(seen, [{ balanceMsat: '50000' }]);
  assert.match(html(m), /<button type="button" class="dep-nwc-pay" disabled="".*>My wallet has 50 sat - not enough for this<\/button>/);
  assert.match(html(m), /Wallet connected in this browser · <a href="#"/);
  assert.equal(satNum(1234567n), '1,234.567'); assert.equal(satNum(5000n), '5');
  const none = mount({ offer: offerOf().o });
  assert.match(html(none), />Connect my wallet to pay in one tap \(Nostr Wallet Connect\)<\/button>/);
  // kanban #2917: before a wallet is connected, the list of wallets we tested; not once one is
  assert.match(html(none), /<a class="dep-nwc-tested" href="https:\/\/bitcoinarena\.io\/compatibility\/#pay" target="_blank" rel="noopener"[^>]*>Which wallets work\? The ones we tested<\/a>/);
  assert.doesNotMatch(html(m), /dep-nwc-tested/);
  assert.doesNotMatch(html(none), /dep-webln-pay/);
});

test('the wait before the offer: its close, its title, the place of the backup warning, what it waits for', () => {
  let closed = 0;
  const w = new DepositWait({ title: 'Deposit into your player wallet', line: 'Opening your wallet and making the invoice … (the first time takes up to 20 s)', onClose: () => closed++ });
  assert.equal(renderToStaticMarkup(React.createElement(React.Fragment, null, w.render())),
    '<button type="button" class="dep-close" title="Close">×</button><div class="dep-title">Deposit into your player wallet</div>'
    + '<div class="dep-backup-host" style="display:contents"></div><div class="dep-why">Opening your wallet and making the invoice … (the first time takes up to 20 s)</div>');
  w.render().props.children[0].props.onClick();
  assert.equal(closed, 1);
});

test('the faucet\'s button: this offer\'s invoice goes to the faucet, a refusal is said, and a round\'s rest has no button (kanban #926)', async () => {
  const asked = [], invoices = [];
  const offer = { choices: [{ key: 'a', msat: 1000n }], claimed: new Promise(() => {}), close() {}, restMsat: null, invoice: async (m) => { invoices.push(m); return { invoice: 'lntb1', amountMsat: m, gateway: '' }; } };
  const mk = (ask) => { const m = new DepositModal({ offer, qrSvg: () => '', faucet: { sats: 300, invoiceMsat: 300000n, ask }, onDone() {} }); m.setState = (u) => { m.state = { ...m.state, ...(typeof u === 'function' ? u(m.state) : u) }; }; return m; };
  const ok = mk(async (i) => { asked.push(i); });
  await ok.useFaucet();
  assert.deepEqual(invoices, [300000n]);
  assert.deepEqual(asked, ['lntb1']);
  assert.match(ok.state.status.words, /300 sats arrive/);
  const no = mk(async () => { throw new Error('the faucet gives an account 5 top-ups a day: try again tomorrow'); });
  await no.useFaucet();
  assert.equal(no.state.status.kind, 'fail');
  assert.match(no.state.status.words, /5 top-ups a day: try again tomorrow/);
  assert.equal(no.state.faucetBusy, false);
});

test('the foot\'s "Get 300 sats" opens the window on the faucet: its invoice only, no first tab\'s beside it; without the faucet the first tab as before (kanban #1088)', async () => {
  const run = async (props) => {
    const invoices = [], asked = [];
    const offer = { choices: [{ key: 'a', msat: 1000n }], claimed: new Promise(() => {}), close() {}, restMsat: null, invoice: async (m) => { invoices.push(m); return { invoice: 'lntb1', amountMsat: m, gateway: '' }; } };
    const m = new DepositModal({ offer, qrSvg: () => '', onDone() {}, ...props(asked) });
    m.setState = (u, cb) => { m.state = { ...m.state, ...(typeof u === 'function' ? u(m.state) : u) }; if (cb) cb(); };
    m.componentDidMount();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    return { m, invoices, asked };
  };
  const now = await run((asked) => ({ faucetNow: true, faucet: { sats: 300, invoiceMsat: 300000n, ask: async (i) => { asked.push(i); } } }));
  assert.deepEqual(now.invoices, [300000n]);
  assert.deepEqual(now.asked, ['lntb1']);
  assert.equal(now.m.state.tab, null);
  assert.match(now.m.state.status.words, /The faucet paid\. Your 300 sats arrive/);
  const plain = await run(() => ({ faucet: { sats: 300, invoiceMsat: 300000n, ask: async () => { throw new Error('not asked'); } } }));
  assert.deepEqual(plain.invoices, [1000n]);
  assert.equal(plain.m.state.tab, 'a');
  const none = await run(() => ({ faucetNow: true }));
  assert.deepEqual(none.invoices, [1000n]);
});

test('#2947 Custom: a sign, a decimal point or a letter is refused - never read as another amount', async () => {
  const { o, asked } = offerOf();
  const m = mount({ offer: o });
  m.choose(o.choices[2]);
  for (const t of ['-100', '1.5', '100abc']) {
    m.typed(t);
    assert.equal(m.state.amount, 'Enter a whole number of sat (digits only).', t);
    assert.equal(m.state.invoice, null, t);
  }
  m.typed('1,000');
  assert.equal(m.state.amount, 'Pay 1,000 sat from any Lightning wallet to top up your player wallet.');
  await wait(600);
  assert.deepEqual(asked, [101000n, 1000000n]);
  m.componentWillUnmount();
});

test('#2947 Custom: more than the federation can take is refused with its room', async () => {
  const { o, asked } = offerOf();
  o.maxSat = 135743;
  const m = mount({ offer: o });
  m.choose(o.choices[2]);
  m.typed('999999999');
  assert.equal(m.state.amount, 'At most 135,743 sat fit into this federation now.');
  await wait(600);
  assert.deepEqual(asked, [101000n]);
  m.typed('135743');
  await wait(600);
  assert.deepEqual(asked, [101000n, 135743000n]);
  o.maxSat = 0; m.typed('5');
  assert.equal(m.state.amount, 'This federation takes no deposit now: it is full.');
  m.componentWillUnmount();
});

test('#3781 the faucet\'s "paid" never stands over an end the invoice\'s wait already said (feedback #511)', async () => {
  let watcher = null, answer;
  const offer = { choices: [{ key: 'a', msat: 1000n }], claimed: new Promise(() => {}), close() {}, restMsat: null, watch: (w) => { watcher = w; },
    invoice: async (m) => ({ invoice: 'lntb3u1x', amountMsat: m, gateway: '' }) };
  const faucet = { sats: 300, invoiceMsat: 300000n, ask: () => new Promise((r) => { answer = r; }) };
  const m = new DepositModal({ offer, qrSvg: () => '', onDone() {}, faucetNow: true, faucet });
  m.setState = (u, cb) => { m.state = { ...m.state, ...(typeof u === 'function' ? u(m.state) : u) }; if (cb) cb(); };
  m.componentDidMount();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  watcher({ invoice: 'lntb3u1x', amountMsat: 300000n }, 'Failure: Operation not found');
  answer();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  console.log(`  MEASURED #3781: status after the faucet answered: ${m.state.status.words}`);
  assert.match(m.state.status.words, /did not go through/);
});

test('records under the name not read (kanban #6131): the notice comes first, in place of tabs, faucet, QR and invoice; "mine" shows the deposit, "words" goes back', async () => {
  const said = [];
  const notice = { text: 'Some records under this name could not be read. If this is not your balance, sign in with your words.', onMine: () => said.push('mine'), onWords: () => said.push('words') };
  const asked = [], faucet = { sats: 300, invoiceMsat: 300000n, ask: async () => {} };
  for (const faucetNow of [false, true]) {
    const o = offerOf(), m = mount({ offer: o.o, faucet, faucetNow, notice });
    await new Promise((r) => setTimeout(r, 20));
    let h = html(m);
    assert.ok(h.includes(notice.text) && h.includes('This is my balance') && h.includes('Sign in with my words'), h);
    assert.ok(!/<svg|lntbs|dep-invoice|dep-tabs|dep-faucet|dep-copy|dep-nwc|arena-deposit-qr/.test(h), h);
    assert.equal(o.asked.length, faucetNow ? 0 : 1, 'the faucet is not asked while the notice stands');
    if (!faucetNow) assert.equal(o.watchers.length, 1, 'the deposit is watched behind the notice');
    const buttons = () => { const found = []; const walk = (n) => { if (Array.isArray(n)) return n.forEach(walk); if (!n || !n.props) return; if (n.type === 'button') found.push(n); walk(n.props.children); }; walk(m.render()); return found; };
    const press = (label) => buttons().find((b) => b.props.children === label).props.onClick();
    said.length = 0;
    press('Sign in with my words');
    assert.deepEqual(said, ['words']);
    press('This is my balance');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(said, ['words', 'mine']);
    h = html(m);
    assert.ok(!h.includes(notice.text) && h.includes('dep-invoice') && h.includes('dep-faucet'), h);
    assert.equal(o.asked.length, 1);
    asked.push(String(o.asked[0]));
    m.componentWillUnmount();
  }
  assert.equal(asked[1], '300000', 'the window opened on the faucet asks it after "mine"');
});
