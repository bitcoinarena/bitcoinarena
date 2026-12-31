// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AFTER A MOVE, THE OLD SPLIT (kanban #3786, feedback #521, UI 760): "Moved 100 sat", the history -100 / +100, yet the Federations tab kept 337ae01a
// 3,000 / b18947f0 0 until the wallet was closed and opened again (then 2,900 / 100), and the Move window's From said '3,000 sats' beside a fee line of
// 2,900. The Move's onMoved asked ARENA_SUM_BALANCES - which answers a sum already running, read before the move - painted nothing again, and handed
// the window nothing. Here: index.html's openMove and ARENA_SUM_BALANCES, run as written, the move landing while a sum is under way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import * as ET from '../src/ecash-transfer.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { moveTargets } from '../src/federations.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const TEXT = readFileSync(PAGE, 'utf8');
const between = (a, b, withEnd = false) => { const i = TEXT.indexOf(a); const j = TEXT.indexOf(b, i); assert.ok(i > 0 && j > i, 'not in index.html: ' + a.trim().slice(0, 40)); return TEXT.slice(i, withEnd ? j + b.length : j); };
const FROM = '337ae01a'.padEnd(64, 'a'), TO = 'b18947f0'.padEnd(64, 'b'), PHRASE = 'de'.repeat(32);
const tick = () => new Promise((r) => setTimeout(r, 15));

function store() {
  const s = {};
  Object.defineProperties(s, {
    getItem: { value: (k) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null) },
    setItem: { value: (k, v) => { s[k] = String(v); } },
    removeItem: { value: (k) => { delete s[k]; } },
    key: { value: (i) => Object.keys(s)[i] ?? null },
    length: { get: () => Object.keys(s).length },
  });
  return s;
}

function page() {
  const L = store();
  const bal = { [FROM]: 3000000n, [TO]: 0n };
  let hold = null;   // a gate the next read of FROM's issuing waits on (a sum under way)
  const client = (fid) => ({ balanceMsat: async () => String(bal[fid]), issuing: async () => { if (fid === FROM && hold) { const h = hold; hold = null; await h; } return 0n; } });
  const window = {
    ARENA_WALLETS: new Map([[FROM, client(FROM)], [TO, client(TO)]]),
    ARENA_FED_LOADS: new Map([[FROM, { federation: FROM, status: 'OPEN', invite: 'fed1-from' }], [TO, { federation: TO, status: 'OPEN', invite: 'fed1-to' }]]),
    ARENA_TRACK: () => {}, ArenaText: { say: () => {} },
    sessionStorage: { getItem: (k) => (k === 'arena.player.seed' ? PHRASE : null) },
  };
  const painted = [];
  window.ARENA_REPAINT_SPLIT = () => painted.push(window.ARENA_WALLET_BALANCE.parts.map((p) => p.federation.slice(0, 8) + ' ' + p.sats).join(' / '));
  let props = null;
  window.ArenaMove = { open: (_host, p) => { props = p; } };
  const box = { classList: { add() {}, remove() {} }, querySelector: () => ({}) };
  const document = { getElementById: (id) => (id === 'arena-move' ? box : null) };
  const ARENACLIENT = { ...PL, ...ET, moveTargets, federationIsKnown: () => true, fromHex, ledgerFederations: () => [FROM, TO], seedRecovers: () => false, issuingMsat: (c) => c.issuing() };
  const run = pageFunction(PAGE, ['window', 'document', 'ARENACLIENT', 'sessionStorage', 'walletSeed', 'vault', 'lastBalance', 'paintHistory', 'paintMoney', 'console', 'setTimeout'],
    [between('    function openMove(asked) {', '    window.ARENA_OPEN_MOVE = openMove;'), between('      let summing = null;\n', '      window.ARENA_SUM_HELD = ')],
    'return openMove;');
  const openMove = run(window, document, ARENACLIENT, window.sessionStorage, () => fromHex(PHRASE), () => L, () => {}, () => {}, () => {}, { log() {}, warn() {} }, setTimeout);
  return { window, painted, openMove, props: () => props, bal, holdNext: () => { let open; hold = new Promise((r) => { open = r; }); return open; } };
}

test('#3786: after a Move the split and the Move window read one balance taken after the move, though a sum was under way', async () => {
  const p = page();
  await p.window.ARENA_SUM_BALANCES();
  p.openMove();
  const props = p.props();
  assert.deepEqual(props.feds.filter((f) => f.from).map((f) => [f.id.slice(0, 8), f.sats]), [['337ae01a', 3000]]);
  // a sum starts (the lobby's paint, a timer) and reads 337ae01a's 3,000 sat; then the move of 100 sat lands
  const open = p.holdNext();
  const running = p.window.ARENA_SUM_BALANCES();
  await tick();
  p.bal[FROM] = 2900000n; p.bal[TO] = 100000n;
  const after = props.onMoved({ ok: true, movedMsat: 100000n });
  await tick(); open(); await running;
  const feds = await after;
  assert.deepEqual(p.window.ARENA_WALLET_BALANCE.parts.map((x) => [x.federation.slice(0, 8), x.sats]), [['337ae01a', 2900], ['b18947f0', 100]],
    'the balance after the move was the sum read before it');
  assert.deepEqual(p.painted, ['337ae01a 2900 / b18947f0 100'], 'the Federations tab was not painted again after the move');
  assert.ok(Array.isArray(feds), 'the Move window was handed no federations after the move');
  assert.deepEqual(feds.map((f) => [f.id.slice(0, 8), f.sats, f.from]), [['337ae01a', 2900, true], ['b18947f0', 100, true]]);
});

test('#3786: ARENA_SUM_FRESH with no sum under way is one sum', async () => {
  const p = page();
  await p.window.ARENA_SUM_FRESH();
  assert.equal(p.window.ARENA_WALLET_BALANCE.sats, 3000);
});
