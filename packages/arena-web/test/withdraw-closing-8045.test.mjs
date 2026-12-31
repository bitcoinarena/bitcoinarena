// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NOBODY IS SENT INTO A CLOSING FEDERATION (kanban #8045): the line about the other federations' money advised to move it into the one the
// withdraw sends from, also when that one is closing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { WithdrawPanel } from '../dist/test/withdraw.mjs';

const others = [{ federation: 'b18947f0', sats: 150 }];
const line = (closing, target) => {
  const m = new WithdrawPanel({ knownSat: 2861, fed: '337ae01a', others, closing, target, readExact: () => new Promise(() => {}), invoiceAmount: () => ({ ok: false, why: '' }), send: async () => ({ ok: true }), say: () => {} });
  return /id="arena-wd-others">([^<]*)</.exec(renderToStaticMarkup(m.render()))[1];
};
const said = 'Your wallet holds 3,011 sat in all. One Lightning withdraw sends from one federation only, here federation 337ae01a; 150 sat are in federation b18947f0. ';

test('a closing federation: withdraw the others one after the other', () => {
  assert.equal(line(true, false), said + 'Withdraw the others one after the other: this federation is closing.');
});

test('the Move window offers it: move them into it first, as before', () => {
  assert.equal(line(false, true), said + 'To withdraw everything in one go, move them into federation 337ae01a with Move first.');
});

test('neither closing nor offered by Move (unverified, full, held): one after the other, and no reason that is not known', () => {
  for (const t of [false, undefined]) assert.equal(line(false, t), said + 'Withdraw the others one after the other.');
});

test('the page hands `closing` over from the shown federation\'s status', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = page.indexOf('function openWithdraw(ctx) {'), body = page.slice(from, page.indexOf('window.ARENA_STILL_LOADING', from));
  const run = (st) => {
    let props = null;
    const panel = { style: {} };
    const window = { ARENA_WALLET_BALANCE: { parts: [] }, ARENA_FED_LOADS: st ? new Map([['aa'.repeat(32), st]]) : new Map(), ArenaText: { say() {} },
      ArenaWithdraw: { open: (p, x) => { props = x; } } };
    new Function('window', 'document', 'ARENACLIENT', body + '\nreturn openWithdraw;')(window, { getElementById: () => panel },
      { toHex: (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''), moveTargets: () => [] })({ round: { federationId: new Uint8Array(32).fill(0xaa) } });
    return props.closing;
  };
  assert.equal(run({ status: 'OPEN', allows: { deposit: true } }), false);
  assert.equal(run({ status: 'OPEN', allows: { deposit: false } }), false);
  assert.equal(run({ status: 'CLOSED', allows: { deposit: false } }), true);
  assert.equal(run({ status: 'DRAINING' }), true);
  assert.equal(run(null), false);
});

const panelOf = (more) => renderToStaticMarkup(new WithdrawPanel({ knownSat: 2861, fed: '337ae01a', others, readExact: () => new Promise(() => {}), invoiceAmount: () => ({ ok: false, why: '' }), send: async () => ({ ok: true }), say: () => {}, ...more }).render());

test('asked for one that cannot pay out: said, with the one this withdraws from', () => {
  assert.match(panelOf({ askedNot: 'eeeeeeee' }), /id="arena-wd-asked-not">Federation eeeeeeee cannot pay out now; this withdraws from federation 337ae01a\.</);
  assert.doesNotMatch(panelOf({}), /arena-wd-asked-not/);
});

test('the others line sends nobody to move money out of one that cannot send: it is named with why', () => {
  const halted = { federation: 'eeeeeeee', sats: 500, why: 'is halted: nothing can leave it now' };
  const said = (o, closing, target = !closing) => /id="arena-wd-others">([^<]*)</.exec(panelOf({ others: o, closing, target }))[1];
  const head = (all, rest, where) => `Your wallet holds ${all} sat in all. One Lightning withdraw sends from one federation only, here federation 337ae01a; ${rest} sat are in ${where}. `;
  const why = 'Federation eeeeeeee is halted: nothing can leave it now.';
  for (const c of [false, true]) assert.equal(said([halted], c), head('3,361', '500', 'federation eeeeeeee') + why);
  const two = head('3,511', '650', '2 other federations (b18947f0 150 sat, eeeeeeee 500 sat)') + why;
  assert.equal(said([...others, halted], false), two + ' To withdraw the rest in one go, move what is in federation b18947f0 into federation 337ae01a with Move first.');
  assert.equal(said([...others, halted], true), two + ' After this, withdraw what is in federation b18947f0: this federation is closing.');
  assert.equal(said([...others, halted], false, false), two + ' After this, withdraw what is in federation b18947f0.');
});

test('the page hands over askedNot, and why another one cannot send', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const from = page.indexOf('function openWithdraw(ctx) {'), body = page.slice(from, page.indexOf('window.ARENA_STILL_LOADING', from));
  const A = 'aa'.repeat(32), H = 'ee'.repeat(32), GONE = 'cc'.repeat(32), KEPT = 'dd'.repeat(32), OK = 'bb'.repeat(32);
  const run = (askedNot) => {
    let props = null;
    const window = { ARENA_WALLET_BALANCE: { parts: [A, H, GONE, KEPT, OK].map((federation) => ({ federation, sats: 5 })) },
      ARENA_FED_LOADS: new Map([[H, { status: 'HALTED', invite: 'i' }], [OK, { status: 'OPEN', invite: 'i' }]]), ArenaText: { say() {} }, ArenaWithdraw: { open: (p, x) => { props = x; } } };
    new Function('window', 'document', 'ARENACLIENT', 'vault', page.match(/function stuckWhy\(.*\n/)[0] + body + '\nreturn openWithdraw;')(window, { getElementById: () => ({ style: {} }) },
      { toHex: (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''), rememberedInvite: (s, f) => (f === KEPT ? 'kept' : null) }, () => ({}))({ round: { federationId: new Uint8Array(32).fill(0xaa) }, askedNot });
    return props;
  };
  assert.deepEqual(run('eeeeeeee').others.map((o) => [o.federation, o.why]), [['eeeeeeee', 'is halted: nothing can leave it now'],
    ['cccccccc', 'its record could not be read. Try again later'], ['dddddddd', undefined], ['bbbbbbbb', undefined]]);
  assert.equal(run('eeeeeeee').askedNot, 'eeeeeeee');
  assert.equal(run('aaaaaaaa').askedNot, null);
  assert.equal(run(null).askedNot, null);
});
