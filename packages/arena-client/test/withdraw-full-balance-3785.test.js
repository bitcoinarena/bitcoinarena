// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE PAGE HANDS THE WITHDRAW PANEL ABOUT THE OTHER FEDERATIONS (kanban #3785, feedback #566): the wallet held 2,861 sat in 337ae01a and
// 150 in b18947f0, one federation at 0; Withdraw said only "You have 2,861 sat". index.html's openWithdraw is run against stubs: it hands the
// panel the short id of the federation it sends from and every other federation that holds money (a part kept under its 16-hex prefix, as
// the merge writes it, is the same federation). The panel's words are tested in packages/arena-web/test/withdraw-full-balance-3785.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { ArenaText, ArenaBits } from './arena-text.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const SRC = (() => { const at = HTML.indexOf('    function openWithdraw(ctx) {'); assert.ok(at > 0); return HTML.slice(at, HTML.indexOf('\n    }\n', at) + 6); })();

function open(parts, fid) {
  const els = { 'arena-withdraw-panel': { style: { display: 'none' } }, 'arena-money-why': { textContent: '' } };
  const opened = [];
  const window = { ArenaText, ArenaBits, ARENA_WALLET_BALANCE: { sats: parts.reduce((a, x) => a + x.sats, 0), parts },
    ArenaWithdraw: { open: (host, props) => opened.push(props) } };
  const ARENACLIENT = { toHex: (b) => Buffer.from(b).toString('hex') };
  const fn = pageFunction(PAGE, ['document', 'window', 'ARENACLIENT', 'vault', 'paintHistory'], SRC, 'return openWithdraw;')(
    { getElementById: (id) => els[id] }, window, ARENACLIENT, () => ({}), () => {});
  fn({ round: fid ? { federationId: Buffer.from(fid, 'hex') } : {}, invite: 'fed1x', seed: 's', gateways: [] });
  return { props: opened[0], said: window.ARENA_WITHDRAW_SAID };
}

const A = '337ae01a' + '1'.repeat(56), B = 'b18947f0' + '2'.repeat(56), C = 'c0ffee00' + '3'.repeat(56);

test('feedback #566: 2,861 here, 150 in another federation, one at 0 - the panel is told of the 150', () => {
  const { props, said } = open([{ federation: A, sats: 2861 }, { federation: B, sats: 150 }, { federation: C, sats: 0 }], A);
  assert.equal(props.knownSat, 2861);
  assert.equal(props.fed, '337ae01a');
  assert.deepEqual(props.others, [{ federation: 'b18947f0', sats: 150 }]);
  assert.deepEqual(said.others, [{ federation: 'b18947f0', sats: 150 }]);
});

test('a part kept under the 16-hex prefix of the federation sent from is not counted as another federation', () => {
  const { props } = open([{ federation: A, sats: 2861 }, { federation: A.slice(0, 16), sats: 40 }, { federation: B.slice(0, 16), sats: 7 }], A);
  assert.deepEqual(props.others, [{ federation: 'b18947f0', sats: 7 }]);
});

test('one federation only: nothing else to say; no federation chosen yet: every federation with money is named', () => {
  assert.deepEqual(open([{ federation: A, sats: 999 }], A).props.others, []);
  const none = open([{ federation: A, sats: 10 }, { federation: B, sats: 20 }], '');
  assert.equal(none.props.fed, '');
  assert.deepEqual(none.props.others, [{ federation: '337ae01a', sats: 10 }, { federation: 'b18947f0', sats: 20 }]);
});
