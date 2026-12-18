// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5134 (remainder of #3782): a stake lock the guardians rejected was booked back (recordRefusedLock) only when the tab that submitted it
// heard the answer. A tab closed or reloaded before it wrote no row: the inputs came back by the mint client's own refund, the history kept the
// stake taken off. The kept record now names its submission and a later load asks the lock client for the guardians' result; only their final
// "did not accept" books the row, once; the "stored nowhere in 3 reads" of #1584 books nothing (a slow lock may still be accepted).
import './held-games-3967.js';   // kanban #3967 (2.0): the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { stakeFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { CLAIM } from '../../arena-node/test/lock-fixture.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const now = BigInt(Date.now());
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round);
const seed = b32(0x51);
const claimKey = { ok: true, claimPk: CLAIM, ref: b32(0x9a) };
const player = pageCurve.pointX(b32(0x62));
const fed = toHex(TEST_FEDERATION_ID);

function browser() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
}

/** The wallet as a killed tab left it in storage: `notes` { key: msat }. */
function staleWallet(storage, notes) {
  const st = PL.walletStoreFor(storage, TEST_FEDERATION_ID, PL.walletSecretFor(seed, TEST_FEDERATION_ID));
  st.entries();
  for (const [k, v] of Object.entries(notes)) st.put(k, BigInt(v).toString(16));
}

/**
 * The federation: `accept(c, n)` names how the n-th lockAccepted call (1 first) of client c ends - 'hang' (the tab closed before the answer),
 * 'refuse' (the guardians' final word, after `ms`) or 'accept' (after `ms`). Transactions are the federation's, so a reload's client knows them.
 */
function federation(answer) {
  const txs = new Map();
  let n = 0, asked = 0;
  class Fake {
    static async join(_inv, _fed, _secret, store) {
      const c = new Fake();
      c.store = store;
      c.notes = new Map(JSON.parse(store.entries()).filter(([k]) => k.startsWith('aa')).map(([k, v]) => [k, BigInt(parseInt(v, 16))]));
      return c;
    }
    static lockAllowanceMsat(msat) { return String(2000n + BigInt(msat) * 3000n / 1000000n); }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
    async balanceMsat() { return String([...(this.notes || new Map()).values()].reduce((s, v) => s + v, 0n)); }
    async issuingMsat() { return '0'; }
    async lockSubmit(point, stakeMsat, hash, feeMsat, claim, refund, delta) {
      const want = BigInt(stakeMsat) + BigInt(hash ? feeMsat : 0);
      for (const k of [...this.notes.keys()]) { this.notes.delete(k); this.store.remove(k); }
      const txid = (++n).toString(16).padStart(2, '0').repeat(32);
      txs.set(txid, want);
      const exp = 1000 + delta;
      const outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: `s${n}`, computed_expiration: exp, amount_msat: Number(stakeMsat) }];
      if (hash) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: `f${n}`, computed_expiration: exp, amount_msat: Number(feeMsat) });
      return JSON.stringify({ operation: `op${n}`, txid, block_count_at_lock: 1000, expiry_delta: delta, with_fee: !!hash, outputs, timing: { t: 1 } });
    }
    async lockAccepted(sub) {
      const s = JSON.parse(sub);
      if (!txs.has(s.txid) || !s.operation || !s.outputs) throw new Error('no such operation');
      const a = answer(++asked);
      if (a.how === 'hang') return new Promise(() => {});
      await new Promise((r) => setTimeout(r, a.ms || 0));
      if (a.how === 'refuse') throw new Error('the guardians did not accept the lock transaction: The transaction had an invalid input: 2-The note is already spent');
      const one = (o) => ({ txid: s.txid, out_idx: o.out_idx, computed_contract_id: o.computed_contract_id, stored_contract_id: o.computed_contract_id,
        ids_match: true, computed_expiration: o.computed_expiration, stored_expiration: o.computed_expiration, amount_msat: o.amount_msat });
      return JSON.stringify({ stake: one(s.outputs[0]), fee: s.with_fee ? one(s.outputs[1]) : null, donations: [] });
    }
    async lockStatus(txid) { return JSON.stringify({ block_count: 1001, stored: null, txid }); }   // stored nowhere yet in every read
  }
  return { LockClient: Fake, asked: () => asked };
}

const dealt = () => stakeFor({ ...round, id: rid }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve,
  random: (k) => new Uint8Array(k).fill(9), playerPubkey: player, needed: 2 });
const pageLocks = async (storage, LockClient) => PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake: await dealt(), claimKey, playerPubkey: player,
  LockClient, storage, keep: true, federationId: round.federationId, relockUntilMs: 1 });
const who = { roundId: rid, playerPubkey: player };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rowsOf = (S, kind) => PL.ledgerRows(S, fed).filter((r) => r.kind === kind);
function fresh() {
  const S = browser();
  S.setItem(`arena.ledger.${fed}`, JSON.stringify([{ atMs: 1, kind: 'deposit', msat: '4000000' }]));
  staleWallet(S, { aa02: 4000000n });
  return S;
}

test('#5134 a rejection that arrives only after the reload books the stake back, once', async () => {
  const S = fresh();
  // the first tab's acceptance never answers (closed); the reload's client hears the guardians' refusal 60 ms after the reads are done
  const F = federation((i) => (i === 1 ? { how: 'hang' } : { how: 'refuse', ms: 60 }));
  const made = await pageLocks(S, F.LockClient);
  assert.equal(PL.savedLock(S, who).state, 'submitted');
  assert.equal(JSON.parse(S.getItem([...S.m.keys()].find((k) => k.startsWith('arena.lock.saved.')))).submitted.operation, 'op1', 'the record keeps its submission');
  const kept = await PL.reconcileKeptLock(S, { ...who, client: new F.LockClient(), waitMs: 1 });
  assert.equal(kept.state, 'refused', 'read refused by the 3 reads (#1584)');
  assert.equal(rowsOf(S, 'returned').length, 0, 'the reads alone book nothing');
  await pause(150);
  const back = rowsOf(S, 'returned'), stake = rowsOf(S, 'stake');
  console.log(`  MEASURED #5134: asked ${F.asked()}x; rows ${JSON.stringify(PL.ledgerRows(S, fed).map((r) => [r.kind, r.msat, r.refusedTx ? r.refusedTx.slice(0, 8) : '']))}`);
  assert.equal(stake.length, 1);
  assert.equal(back.length, 1, 'the refusal heard after the reload books the stake back');
  assert.equal(back[0].msat, stake[0].msat);
  assert.equal(back[0].refusedTx, toHex(made.outpoint.txid));
  // a second load (another tab, the next reload) asks again: never booked back twice
  assert.equal(await PL.keptLockRefusal(S, { ...who, client: new F.LockClient() }), false);
  assert.equal(rowsOf(S, 'returned').length, 1);
  assert.equal(PL.ledgerNetMsat(S, fed), 4000000n, 'the history is whole again');
});

test('#5134 a slow lock accepted after the reads (the #1584 "refused") gets no row', async () => {
  const S = fresh();
  const F = federation((i) => (i === 1 ? { how: 'hang' } : { how: 'accept', ms: 60 }));
  await pageLocks(S, F.LockClient);
  const kept = await PL.reconcileKeptLock(S, { ...who, client: new F.LockClient(), waitMs: 1 });
  assert.equal(kept.state, 'refused');
  await pause(150);
  assert.equal(F.asked(), 2, 'the reload asked the lock client');
  assert.equal(rowsOf(S, 'returned').length, 0, 'accepted: the stake is locked, nothing came back');
  assert.equal(await PL.keptLockRefusal(S, { ...who, client: new F.LockClient() }), false);
  assert.equal(rowsOf(S, 'returned').length, 0);
});

test('#5134 a rejection seen at submit and again on a reload is booked once', async () => {
  const S = fresh();
  const F = federation(() => ({ how: 'refuse', ms: 5 }));
  const made = await pageLocks(S, F.LockClient);
  await assert.rejects(made.accepted, /did not accept/);
  await pause(30);
  assert.equal(rowsOf(S, 'returned').length, 1, 'the submit path booked it (#3782)');
  await PL.reconcileKeptLock(S, { ...who, client: new F.LockClient(), waitMs: 1 });
  await pause(60);
  assert.equal(await PL.keptLockRefusal(S, { ...who, client: new F.LockClient() }), false);
  assert.equal(rowsOf(S, 'returned').length, 1, 'never twice');
  assert.equal(PL.ledgerNetMsat(S, fed), 4000000n);
});
