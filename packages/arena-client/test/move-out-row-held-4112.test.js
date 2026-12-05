// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WF1489 sm1 page-13 (state-machine audit on abf56bc20, SM-C5 Move legs x SM-L4 pending deposit x SM-L5 ledger rows, storage full):
// #4072 MADE THE CLAIM WRITE THE PAYING SIDE'S OUT ROW - BUT A REFUSED OUT ROW STILL DROPS THE LEG.
// depositEnded (Claimed) guards only the IN row: "the entry is dropped only once the row is held (#2534)". The out row the #4072 fix added
// (moveOutRowOfClaim -> ledgerAppend, a raw setItem whose refusal answers false) is written after that guard and its answer is ignored, so a
// browser at its storage quota that still takes the in row but refuses the (longer) out row drops the pending leg anyway: from then on nothing
// in the browser names the move in the paying federation - its balance fell with no row, the very state #4072 fixed (#3561 symptom).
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
// a browser's localStorage with a quota (characters of keys and values, as Chrome/Safari count them): a write past it throws QuotaExceededError
function store(init = {}) {
  const s = {}; let cap = Infinity;
  const used = () => Object.keys(s).reduce((t, k) => t + k.length + String(s[k]).length, 0);
  Object.assign(s, init);
  Object.defineProperties(s, {
    getItem: { value: (k) => (Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null) },
    setItem: { value: (k, v) => {
      const was = Object.prototype.hasOwnProperty.call(s, k) ? k.length + String(s[k]).length : 0;
      if (used() - was + k.length + String(v).length > cap) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; }
      s[k] = String(v);
    } },
    removeItem: { value: (k) => { delete s[k]; } },
    key: { value: (i) => Object.keys(s)[i] ?? null },
    length: { get: () => Object.keys(s).length },
    used: { value: used },
    setCap: { value: (c) => { cap = c; } },
    entries: { value: () => Object.fromEntries(Object.keys(s).map((k) => [k, s[k]])) },
  });
  return s;
}
const FEE = 161000n;
const tick = () => new Promise((r) => setTimeout(r, 20));
const gw = { gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }) };

test('#4112 (sm1-page-13): a claimed Move leg is not dropped while its paying side\'s out row could not be written (storage full)', async () => {
  const L = store();
  let bal = 2806000n, n = 0; const inv = new Map();
  const from = { ...gw, balanceMsat: async () => String(bal), withdrawableMsat: async () => String(bal - FEE),
    // the funding transaction is accepted (the notes leave the wallet); the payment is still in flight when the tab closes
    withdraw: async (invoice) => { bal -= inv.get(invoice) + FEE; return new Promise(() => {}); } };
  const to = { ...gw, balanceMsat: async () => '155000',
    receive: async (msat) => { ++n; const invoice = bolt11For(BigInt(msat), n); inv.set(invoice, BigInt(msat)); return JSON.stringify({ invoice, operation: 'op' + n }); },
    awaitReceive: () => new Promise(() => {}) };
  void PL.swapForRound({ from, to, amountMsat: 1000000n, storage: L, fromFederationId: fromHex(OLD), toFederationId: fromHex(NEW),
    rows: ['moved-out', 'moved-in'], phrase16: PHRASE.slice(0, 16) });
  await tick();
  assert.equal(PL.movesInFlight(L, PHRASE.slice(0, 16)).length, 1, 'the leg was written ahead');
  // --- the tab is closed. What the next page's claim writes, measured on a copy with room: the in row (NEW) and the out row (OLD) ---
  const probe = store(L.entries());
  await PL.resumeDeposits({ client: { awaitReceive: async () => 'Claimed' }, storage: probe, federationId: fromHex(NEW) });
  const added = Object.keys(probe).filter((k) => !Object.prototype.hasOwnProperty.call(L, k));
  const sizeOf = (k) => k.length + String(probe[k]).length;
  const inKey = added.find((k) => k.startsWith(`arena.ledger.${NEW}.`)), outKey = added.find((k) => k.startsWith(`arena.ledger.${OLD}.`));
  assert.ok(inKey && outKey, `the claim with room writes both rows (written: ${JSON.stringify(added)})`);
  assert.ok(sizeOf(outKey) > sizeOf(inKey), 'the out row is the longer write');
  // --- the browser is at its quota: room for the in row, not for the out row (a few characters short) ---
  L.setCap(L.used() + sizeOf(inKey) + Math.floor((sizeOf(outKey) - sizeOf(inKey)) / 2));
  const finals = await PL.resumeDeposits({ client: { awaitReceive: async () => 'Claimed' }, storage: L, federationId: fromHex(NEW) });
  const inRows = PL.ledgerRows(L, fromHex(NEW)).filter((r) => r.kind === 'moved-in');
  const outRows = PL.ledgerRows(L, fromHex(OLD)).filter((r) => r.kind === 'moved-out');
  const legs = PL.pendingDeposits(L, fromHex(NEW)).length;
  console.log(`  FACTS sm1-page-13: resume ${JSON.stringify(finals)}; in row ${sizeOf(inKey)} chars, out row ${sizeOf(outKey)} chars; `
    + `${OLD.slice(0, 8)} balance ${bal} msat (was 2806000), rows there ${JSON.stringify(outRows.map((r) => r.kind))}; ${NEW.slice(0, 8)} rows ${JSON.stringify(inRows.map((r) => r.kind))}; `
    + `pending legs left ${legs}`);
  assert.equal(inRows.length, 1, 'the in row fitted');
  // the invariant (#2534 for the in row, #4072 for the out row): a claimed leg's entry goes only once the rows it owes are held - else the next page writes them
  assert.ok(outRows.length === 1 || legs === 1,
    `the leg was dropped with no out row in ${OLD.slice(0, 8)}: the 1,000 sat and the 161 sat fee that left it are named by no row, and no later page can write one`);
});
