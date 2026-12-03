// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// (fixture lifted from page-balance-moving-3561.test.js) A MOVE ON ITS WAY STAYS IN THE BALANCE, AND ITS FEE HAS A ROW (kanban #3561, feedback #406/#426/#598, UI 759/763): "my wallet balance fell from
// 2,961 sats to 205 sats ... Federation b18947f0, which had read 2,806 sats at 09:14 UTC, read 0 sats at 10:03 UTC ... no withdrawal, move, stake or
// fee row"; the same report's debug at 13:48Z read 2,800 sat in 337ae01a. The evacuation out of a CRITICAL federation (migrateFromDraining) paid
// b18947f0's notes out through a gateway; the claim in 337ae01a was still pending, and the page summed only wallet balances - the sats were in
// neither. Its out row came only after the claim (a later page's resume writes only the in row), and the 161 sat of fees were written nowhere:
// 2,961 = 2,806 (b18947f0) + 155 (337ae01a); the move sent 2,645 (what the wallet could send after its fees), 155 + 2,645 = 2,800.
// Here: the same numbers, the claim held open. The out row is written with its fee as the payment leaves, movesInFlight names the leg, and the
// page's ARENA_SUM_BALANCES (lifted from index.html) still shows 2,800 sat - 2,645 of it moving - while the claim is pending.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as PL from '../src/page-lock.js';
import { bech32Encode, convertBits } from '../../arena-protocol/src/bech32.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const OLD = 'b18947f0'.padEnd(64, 'a'), NEW = '337ae01a'.padEnd(64, 'c'), PHRASE = 'de'.repeat(32);

function bolt11For(amountMsat, n = 0) {
  const amount = amountMsat % 100n === 0n ? `${amountMsat / 100n}n` : `${amountMsat * 10n}p`;
  const ts = 1788700000 + n; const words = [];
  for (let i = 6; i >= 0; i--) words.push(Math.floor(ts / 32 ** i) % 32);
  const field = (type, bytes) => { const w = convertBits([...bytes], 8, 5, true); words.push(type, w.length >> 5, w.length & 31, ...w); };
  field(1, new Uint8Array(32).fill(0x70 + n)); field(23, new Uint8Array(32).fill(0x78));
  for (let i = 0; i < 104; i++) words.push(0);
  return bech32Encode(`lnbcrt${amount}`, words);
}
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
const FEE = 161000n;
function wallets() {
  let bal = 2806000n, toBal = 155000n, n = 0; const inv = new Map();
  let land = null;
  // a listed gateway under the fee cap on both sides (2.0's moves pay only through one)
  const from = {
    gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }),
    balanceMsat: async () => String(bal),
    withdrawableMsat: async () => String(bal > FEE ? bal - FEE : 0n),
    withdraw: async (invoice) => { const a = inv.get(invoice); bal -= a + FEE; return JSON.stringify({ state: 'Success', invoice_msat: String(a) }); },
  };
  const to = {
    gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }),
    balanceMsat: async () => String(toBal),
    receive: async (msat) => { ++n; const invoice = bolt11For(BigInt(msat), n); inv.set(invoice, BigInt(msat)); return JSON.stringify({ invoice, operation: 'op' + n }); },
    // the claim is held open (the gateway / the federation slow across a seat roll) until the test lets it land
    awaitReceive: () => new Promise((r) => { land = () => { toBal += [...inv.values()].reduce((t, x) => t + x, 0n); r('Claimed'); }; }),
  };
  return { from, to, land: () => land && land(), fromBal: () => bal, toBal: () => toBal };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

// index.html's ARENA_SUM_BALANCES, lifted, over the two wallets
function sumOf(storage, w) {
  const a = PAGE.indexOf('      window.ARENA_SUM_BALANCES = () => summing || (summing = (async () => {');
  const end = '      })().finally(() => { summing = null; }));';
  const b = PAGE.indexOf(end, a) + end.length;
  assert.ok(a > 0 && b > a, 'ARENA_SUM_BALANCES not found in index.html');
  const window = { ARENA_WALLETS: new Map([[OLD, w.from], [NEW, w.to]]), ARENA_FED_LOADS: new Map(), ARENA_LOCK_WASM: async () => ({ default: async () => {} }) };
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? PHRASE : null) };
  window.sessionStorage = sessionStorage;
  const ARENACLIENT = { ...PL, fromHex, ledgerFederations: () => [OLD, NEW], seedRecovers: () => false, issuingMsat: async () => 0n };
  const make = new Function('window', 'ARENACLIENT', 'sessionStorage', 'walletSeed', 'vault', 'lastBalance', 'console', 'setTimeout',
    `let summing = null;\n${PAGE.slice(a, b)}\nreturn window;`);
  return make(window, ARENACLIENT, sessionStorage, () => new Uint8Array(32), () => storage, () => {}, { log() {}, warn() {} }, () => 0);
}


// WF1489 sm1 page-12 (state-machine audit on b1de476a5, SM-C5 x SM-MA1): A MOVE'S LEG IS "STILL IN THE PAYING WALLET" AS SOON AS ANY SAT
// ARRIVES THERE. ARENA_SUM_BALANCES decides whether a pending leg left its paying wallet by one comparison: fromNow + msat > beforeMsat means
// "not paid yet, counted there already". The paying wallet's balance is not frozen while the claim in the other federation is pending (hours,
// across a seat roll, #3561): a payout collected, a deposit or a zap into that federation raises it. Once what arrived is more than the move's
// fee, the leg reads as unpaid, is not counted anywhere, and the balance drops by the whole moving amount - the #3561 symptom ("my wallet
// balance fell ... no withdrawal, move, stake or fee row") reached again by an inflow, while the out row says the notes left.
test('sm1 page-12: a Move on its way stays in the balance when 200 sat arrive in the paying federation meanwhile', async () => {
  const L = store(); const w = wallets();
  const run = PL.swapForRound({ from: w.from, to: w.to, amountMsat: 1000000n, storage: L, fromFederationId: fromHex(OLD), toFederationId: fromHex(NEW),
    rows: ['moved-out', 'moved-in'], phrase16: PHRASE.slice(0, 16) });
  void run;
  await tick();
  const win = sumOf(L, w); await win.ARENA_SUM_BALANCES();
  const before = win.ARENA_WALLET_BALANCE.sats;
  assert.equal(before, 2800, 'the fixture: 2,961 less the 161 sat fee while the claim is pending');
  // a payout of 200 sat is collected into the paying federation's wallet while the claim is still pending
  w.from.balanceMsat = async () => String(BigInt(2806000n - 1000000n - 161000n + 200000n));
  const win2 = sumOf(L, w); await win2.ARENA_SUM_BALANCES();
  console.log(`  FACTS sm1-page-12: balance ${before} sat while moving 1000; after +200 sat in ${OLD.slice(0, 8)}: ${win2.ARENA_WALLET_BALANCE.sats} sat, moving ${win2.ARENA_WALLET_BALANCE.moving}; out rows ${PL.ledgerRows(L, fromHex(OLD)).filter((r) => r.kind === 'moved-out').length}`);
  assert.equal(win2.ARENA_WALLET_BALANCE.sats, 3000, `200 sat arrived, so the balance should read 3,000 sat; it reads ${win2.ARENA_WALLET_BALANCE.sats} - the 1,000 sat on their way vanished from it`);
});
