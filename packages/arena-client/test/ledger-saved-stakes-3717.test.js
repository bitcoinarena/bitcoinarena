// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3717 Wallet history must not copy one federation's saved stake locks as 'earlier' rows into another federation's ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  saveLock,
  markLockCommitted,
  ledgerRows,
  ledgerHistory,
  ledgerReadSavedStakes,
  ledgerFederations,
  ledgerKey,
} from '../src/page-lock.js';
import { lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const FED_A = b32(0x33);
const FED_B = b32(0xb1);
const FED_A_HEX = toHex(FED_A);
const FED_B_HEX = toHex(FED_B);
const RID = b32(0x41);
const RID_HEX = toHex(RID);
const PLAYER = b32(0x62);
const PLAYER_16 = toHex(PLAYER).slice(0, 16);
const ENTRY_ID = b32(0x0e);

function tabStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function makeLock({ stakeMsat = '90000', feeMsat = '4000', donationMsat = 6000n } = {}) {
  const fields = lockFieldsFromJson({
    amountMsat: stakeMsat,
    paymentImage: { kind: 'hash', bytes: 'aa'.repeat(32) },
    claimPk: '02' + 'bb'.repeat(32),
    refundPk: '02' + 'cc'.repeat(32),
    expiration: '154698',
  });
  const feeLock = feeMsat ? {
    preimage: b32(0x55),
    outpoint: { txid: b32(0xab), outIdx: 1n },
    fields: lockFieldsFromJson({
      amountMsat: feeMsat,
      paymentImage: { kind: 'hash', bytes: 'dd'.repeat(32) },
      claimPk: '02' + 'bb'.repeat(32),
      refundPk: '02' + 'cc'.repeat(32),
      expiration: '154698',
    }),
  } : null;
  const donations = donationMsat > 0n
    ? [{ txid: b32(0xab), outIdx: 2n, recipientPk: b32(0x77), amountMsat: donationMsat }]
    : [];
  return {
    outpoint: { txid: b32(0xab), outIdx: 0n },
    fields,
    feeLock,
    donations,
  };
}

test('#3717 two federations ledgers and one saved lock: second federation does not copy the first federation stake as an earlier row', () => {
  const tab = tabStorage();
  const lock = makeLock();
  // Seed a deposit in FED_B so both federations exist in ledgerFederations (e.g. after a move/merge)
  tab.setItem(`${ledgerKey(FED_B)}.dep1`, JSON.stringify([{ atMs: 1791160000000, kind: 'deposit', msat: '500000' }]));

  // Save and commit a 100 sat join (94 sat lock+fee + 6 sat donation) under FED_A
  saveLock(tab, {
    roundId: RID,
    playerPubkey: PLAYER,
    stake: { preimage: b32(0x44), body: new Uint8Array(0) },
    lock,
    federationId: FED_A,
  });
  markLockCommitted(tab, { roundId: RID, playerPubkey: PLAYER, entryId: ENTRY_ID });

  // Simulate paintHistory reading saved stakes for every federation in the tab
  const feds = [...new Set([FED_A_HEX, ...ledgerFederations(tab)])];
  assert.ok(feds.includes(FED_A_HEX) && feds.includes(FED_B_HEX));

  assert.equal(ledgerReadSavedStakes(tab, FED_A), 0, 'FED_A already holds the stake row');
  assert.equal(ledgerReadSavedStakes(tab, FED_B), 0, 'FED_B must not copy FED_A saved lock into its own ledger');

  const histA = ledgerHistory(ledgerRows(tab, FED_A));
  const histB = ledgerHistory(ledgerRows(tab, FED_B));
  assert.deepEqual(
    histA.filter((r) => r.kind === 'stake').map((r) => ({ round: r.round, msat: r.msat, entry: r.entry })),
    [{ round: RID_HEX, msat: '100000', entry: toHex(ENTRY_ID) }],
  );
  assert.equal(histB.filter((r) => r.kind === 'stake').length, 0, 'FED_B must have no duplicate stake row');
  assert.equal(histB.filter((r) => r.kind === 'deposit').length, 1, 'FED_B keeps its own deposit row');
});

test('#3717 legacy saved lock without federationId: skipped when another federation already holds the stake row, and read at most once across federations', () => {
  // Case 1: legacy lock (no federationId on saved lock JSON) with stake already recorded in FED_A
  const tab1 = tabStorage();
  const lock = makeLock();
  saveLock(tab1, {
    roundId: RID,
    playerPubkey: PLAYER,
    stake: { preimage: b32(0x44), body: new Uint8Array(0) },
    lock,
    federationId: FED_A,
  });
  // Strip federationId from the saved lock record to simulate a lock saved by an older version
  const sk = `arena.lock.saved.${RID_HEX}.${PLAYER_16}`;
  const raw = JSON.parse(tab1.getItem(sk));
  delete raw.federationId;
  tab1.setItem(sk, JSON.stringify(raw));

  assert.equal(ledgerReadSavedStakes(tab1, FED_B), 0, 'legacy lock already staked in FED_A must not be added to FED_B');
  assert.equal(ledgerRows(tab1, FED_B).filter((r) => r.kind === 'stake').length, 0);

  // Case 2: truly pre-history legacy lock with no stake row in any federation yet
  const tab2 = tabStorage();
  saveLock(tab2, {
    roundId: RID,
    playerPubkey: PLAYER,
    stake: { preimage: b32(0x44), body: new Uint8Array(0) },
    lock: makeLock({ stakeMsat: '94000', feeMsat: null, donationMsat: 0n }),
  });
  assert.equal(ledgerReadSavedStakes(tab2, FED_A), 1, 'read once into the first federation');
  assert.equal(ledgerReadSavedStakes(tab2, FED_B), 0, 'not duplicated into the second federation');
  assert.equal(ledgerRows(tab2, FED_A).filter((r) => r.kind === 'stake').length, 1);
  assert.equal(ledgerRows(tab2, FED_B).filter((r) => r.kind === 'stake').length, 0);
});

test('#3717 saved lock naming its federation is read only into that federation even if another federation reads first', () => {
  const tab = tabStorage();
  const lock = makeLock({ stakeMsat: '94000', feeMsat: null, donationMsat: 0n });
  saveLock(tab, {
    roundId: RID,
    playerPubkey: PLAYER,
    stake: { preimage: b32(0x44), body: new Uint8Array(0) },
    lock,
    federationId: FED_A,
  });
  // Drop FED_A's ledger row to simulate a lock whose ledger write failed or was absent
  for (let i = tab.length - 1; i >= 0; i--) {
    const k = tab.key(i);
    if (k && k.startsWith(ledgerKey(FED_A))) tab.removeItem(k);
  }
  assert.equal(ledgerRows(tab, FED_A).length, 0);

  // FED_B reads first: must skip because the saved lock names FED_A
  assert.equal(ledgerReadSavedStakes(tab, FED_B), 0, 'FED_B must not claim a saved lock belonging to FED_A');
  assert.equal(ledgerRows(tab, FED_B).length, 0);

  // FED_A reads second: claims its own saved lock
  assert.equal(ledgerReadSavedStakes(tab, FED_A), 1, 'FED_A reads its own saved lock');
  assert.equal(ledgerRows(tab, FED_A).filter((r) => r.kind === 'stake').length, 1);
});

test('#3717 pre-existing duplicate read:true row written in another federation by an older page is hidden from ledgerRows', () => {
  const tab = tabStorage();
  const lock = makeLock();
  saveLock(tab, {
    roundId: RID,
    playerPubkey: PLAYER,
    stake: { preimage: b32(0x44), body: new Uint8Array(0) },
    lock,
    federationId: FED_A,
  });
  markLockCommitted(tab, { roundId: RID, playerPubkey: PLAYER, entryId: ENTRY_ID });

  // Simulate what the buggy older page already persisted into FED_B's ledger
  tab.setItem(`${ledgerKey(FED_B)}.dep1`, JSON.stringify([{ atMs: 1791160000000, kind: 'deposit', msat: '500000' }]));
  tab.setItem(
    `${ledgerKey(FED_B)}.read-${RID_HEX}-${PLAYER_16}`,
    JSON.stringify([{ atMs: null, kind: 'stake', round: RID_HEX, player: PLAYER_16, entry: toHex(ENTRY_ID), msat: '94000', read: true }]),
  );
  tab.setItem(`arena.ledger.read.${FED_B_HEX}`, String(Date.now()));

  const rowsA = ledgerHistory(ledgerRows(tab, FED_A));
  const rowsB = ledgerHistory(ledgerRows(tab, FED_B));
  assert.equal(rowsA.filter((r) => r.kind === 'stake').length, 1);
  assert.equal(rowsA.find((r) => r.kind === 'stake').msat, '100000');
  assert.equal(rowsB.filter((r) => r.kind === 'stake').length, 0, 'duplicate read:true stake row under FED_B must be hidden');
  assert.equal(rowsB.filter((r) => r.kind === 'deposit').length, 1, 'FED_B keeps its own deposit row');
});
