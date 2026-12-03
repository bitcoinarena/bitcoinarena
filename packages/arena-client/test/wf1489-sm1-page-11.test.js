// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 sm1 page-11 (state-machine audit on b1de476a5, SM-C5 Move/Swap legs x SM-L4 pending deposit x SM-L5 ledger rows):
// A MOVE WHOSE TAB CLOSED WHILE THE PAYMENT WAS ON ITS WAY NEVER GETS ITS OUT ROW.
// #3561 writes the out row (moved-out / swapped-out, with its fee) only in the tab that saw `from.withdraw` answer Success. The receive leg
// is written ahead (arena.deposit.pending, kind 'move'), so a tab closed while the Lightning payment is still in flight leaves the leg for
// the next page: its resumeDeposits claims it and writes ONLY the in row (depositEnded -> depositRowOnce), then drops the entry. The notes
// left `from` (the funding transaction accepted), and from then on nothing in the browser names them there: the history of the paying
// federation shows its balance fall with no withdrawal, move, stake or fee row - the very symptom #3561 (feedback #406/#426/#598) fixed
// for the claim-left-to-a-later-page case, reached again one step earlier (the payment, not the claim, outlived the tab).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { bech32Encode, convertBits } from '../../arena-protocol/src/bech32.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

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
const tick = () => new Promise((r) => setTimeout(r, 20));
const gw = { gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }) };

test('sm1 page-11: a Move whose tab closed during the payment has its out row once the next page claims it', async () => {
  const L = store();   // localStorage: shared by the closed tab and the next page
  let bal = 2806000n, toBal = 155000n, n = 0; const inv = new Map();
  const from = { ...gw, balanceMsat: async () => String(bal), withdrawableMsat: async () => String(bal - FEE),
    // the funding transaction is accepted (the notes leave the wallet), the Lightning payment is still in flight when the tab closes
    withdraw: async (invoice) => { bal -= inv.get(invoice) + FEE; return new Promise(() => {}); } };
  const to = { ...gw, balanceMsat: async () => String(toBal),
    receive: async (msat) => { ++n; const invoice = bolt11For(BigInt(msat), n); inv.set(invoice, BigInt(msat)); return JSON.stringify({ invoice, operation: 'op' + n }); },
    awaitReceive: () => new Promise(() => {}) };
  void PL.movePlayerWallet;   // the player's Move runs swapForRound with these rows
  void PL.swapForRound({ from, to, amountMsat: 1000000n, storage: L, fromFederationId: fromHex(OLD), toFederationId: fromHex(NEW),
    rows: ['moved-out', 'moved-in'], phrase16: PHRASE.slice(0, 16) });
  await tick();
  assert.equal(bal, 2806000n - 1000000n - FEE, 'the notes left the paying wallet');
  assert.equal(PL.movesInFlight(L, PHRASE.slice(0, 16)).length, 1, 'the leg was written ahead');
  // --- the tab is closed here. The next page opens the target wallet and resumes the deposits an earlier page left ---
  const to2 = { awaitReceive: async () => { toBal += 1000000n; return 'Claimed'; } };
  const finals = await PL.resumeDeposits({ client: to2, storage: L, federationId: fromHex(NEW) });
  const inRows = PL.ledgerRows(L, fromHex(NEW)).filter((r) => r.kind === 'moved-in');
  const outRows = PL.ledgerRows(L, fromHex(OLD)).filter((r) => r.kind === 'moved-out');
  console.log(`  FACTS sm1-page-11: resume ${JSON.stringify(finals)}; ${OLD.slice(0, 8)} balance ${bal} msat (was 2806000); rows there ${JSON.stringify(PL.ledgerRows(L, fromHex(OLD)).map((r) => r.kind))}; `
    + `${NEW.slice(0, 8)} rows ${JSON.stringify(PL.ledgerRows(L, fromHex(NEW)).map((r) => r.kind))}; legs in flight ${PL.movesInFlight(L, PHRASE.slice(0, 16)).length}`);
  assert.equal(inRows.length, 1, 'the claim wrote its in row');
  assert.equal(PL.movesInFlight(L, PHRASE.slice(0, 16)).length, 0, 'the leg is no longer in flight');
  // the invariant: money that left a federation's wallet is named by a row of that federation's history
  assert.equal(outRows.length, 1, `the 1,000 sat (and the 161 sat fee) that left ${OLD.slice(0, 8)} are named by no row there: the history shows the balance fall from 2,806 to 1,645 sat with nothing`);
});
