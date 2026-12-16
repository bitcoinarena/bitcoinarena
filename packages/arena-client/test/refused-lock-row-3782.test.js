// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3782 (feedback #512, round a045a388): a stake lock the guardians rejected ("The note is already spent", #3665) past the relock
// window. saveLock had written its stake row when the lock was submitted; the rejected transaction moved nothing, and its good input notes
// came back by the mint client's own refund (fedimint#9497) - no page code involved, so no row. The balance grew back by the inputs while the
// history kept the stake taken off: 1,962 sat credited with no row, the history short of the wallet by the stake. The fake lock client below
// is the #3665 one: notes read from the wallet's storage at join, a lock spends the smallest notes that cover it, and a rejected transaction's
// notes are refunded one by one - a spent one dropped, a good one issued back a little later.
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

function federation({ spent = [] } = {}) {
  const spentAtFed = new Set(spent);
  const handedIn = [];
  let n = 0;
  const clients = [];
  class Fake {
    static async join(_inv, _fed, _secret, store) {
      const c = new Fake();
      c.store = store;
      c.notes = new Map(JSON.parse(store.entries()).filter(([k]) => k.startsWith('aa')).map(([k, v]) => [k, BigInt(parseInt(v, 16))]));
      c.txs = new Map();
      clients.push(c);
      return c;
    }
    static lockAllowanceMsat(msat) { return String(2000n + BigInt(msat) * 3000n / 1000000n); }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
    async balanceMsat() { return String([...this.notes.values()].reduce((s, v) => s + v, 0n)); }
    async issuingMsat() { return '0'; }
    async lockSubmit(point, stakeMsat, hash, feeMsat, claim, refund, delta) {
      const want = BigInt(stakeMsat) + BigInt(hash ? feeMsat : 0);
      // the smallest notes first, until they cover the lock (the change would be issued back by an accepted transaction)
      const take = [];
      let sum = 0n;
      for (const [k, v] of [...this.notes].sort((a, b) => (a[1] < b[1] ? -1 : 1))) { if (sum >= want) break; take.push(k); sum += v; }
      if (sum < want) throw new Error('insufficient funds');
      const vals = new Map(take.map((k) => [k, this.notes.get(k)]));
      for (const k of take) { this.notes.delete(k); this.store.remove(k); }   // the inputs leave the wallet with the submission
      const txid = (++n).toString(16).padStart(2, '0').repeat(32);
      handedIn.push({ txid, notes: take });
      const ok = !take.some((k) => spentAtFed.has(k));
      if (ok) { for (const k of take) spentAtFed.add(k); }
      this.txs.set(txid, { ok, vals, change: sum - want });
      const exp = 1000 + delta;
      const outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: `s${n}`, computed_expiration: exp, amount_msat: Number(stakeMsat) }];
      if (hash) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: `f${n}`, computed_expiration: exp, amount_msat: Number(feeMsat) });
      return JSON.stringify({ operation: `op${n}`, txid, block_count_at_lock: 1000, expiry_delta: delta, with_fee: !!hash, outputs });
    }
    async lockAccepted(sub) {
      const s = JSON.parse(sub);
      const tx = this.txs.get(s.txid);
      if (!tx.ok) {
        await new Promise((r) => setTimeout(r, 20));
        // fedimint#9497: the rejected transaction's notes refunded one by one by the mint client itself: a spent one dropped, a good one back
        for (const [k, v] of tx.vals) {
          if (spentAtFed.has(k)) continue;
          setTimeout(() => { this.notes.set(k, v); this.store.put(k, v.toString(16)); }, 30);
        }
        throw new Error('the guardians did not accept the lock transaction: The transaction had an invalid input: 2-The note is already spent');
      }
      await new Promise((r) => setTimeout(r, 30));
      if (tx.change > 0n) { const k = `aac${s.txid.slice(0, 4)}`; this.notes.set(k, tx.change); this.store.put(k, tx.change.toString(16)); }
      const one = (o) => ({ txid: s.txid, out_idx: o.out_idx, computed_contract_id: o.computed_contract_id, stored_contract_id: o.computed_contract_id,
        ids_match: true, computed_expiration: o.computed_expiration, stored_expiration: o.computed_expiration, amount_msat: o.amount_msat });
      return JSON.stringify({ stake: one(s.outputs[0]), fee: s.with_fee ? one(s.outputs[1]) : null, donations: [] });
    }
    async lockStatus(txid) { return JSON.stringify({ block_count: 1001, stored: null, txid }); }
  }
  return { LockClient: Fake, handedIn, clients };
}

const dealt = () => stakeFor({ ...round, id: rid }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve,
  random: (k) => new Uint8Array(k).fill(9), playerPubkey: player, needed: 2 });

/** The page's lock step (index.html): lockStake with `keep`; `relockUntilMs` 1 = past the relock window (the #512 case). */
const pageLocks = async (storage, LockClient, extra = {}) => PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake: await dealt(), claimKey, playerPubkey: player,
  LockClient, storage, keep: true, federationId: round.federationId, ...extra });
const settle = () => new Promise((r) => setTimeout(r, 150));
const walletNow = async (F) => BigInt(await F.clients[F.clients.length - 1].balanceMsat());

/** The history as the #512 player had it: a deposit, and a spend another tab made from note aa01 that this tab's storage still lists. */
function history(S) {
  S.setItem(`arena.ledger.${fed}`, JSON.stringify([{ atMs: 1, kind: 'deposit', msat: '4000000' }, { atMs: 2, kind: 'withdrawal', msat: '50000' }]));
}

test('#3782 a stake lock the guardians rejected: its good notes come back with no page code, and the history books the stake back', async () => {
  const S = browser();
  history(S);
  staleWallet(S, { aa01: 50000n, aa02: 3950000n });
  const F = federation({ spent: ['aa01'] });
  const made = await pageLocks(S, F.LockClient, { relockUntilMs: 1 });
  await assert.rejects(made.accepted, /already spent/);
  await settle();
  const wallet = await walletNow(F);
  const rows = PL.ledgerRows(S, fed);
  const stake = rows.filter((r) => r.kind === 'stake');
  const back = rows.filter((r) => r.kind === 'returned');
  console.log(`  MEASURED #3782: handed in ${JSON.stringify(F.handedIn)}; wallet ${wallet} msat; history net ${PL.ledgerNetMsat(S, fed)} msat; `
    + `rows ${JSON.stringify(rows.map((r) => [r.kind, r.msat]))}`);
  assert.equal(F.handedIn.length, 1, 'past the relock window: no relock');
  assert.equal(wallet, 3950000n, 'the good note came back by the refund alone');
  assert.equal(stake.length, 1, 'the stake row saveLock wrote at submission');
  // before the fix: no row for the 3,950 sat that came back, and the history stayed short of the wallet by the stake
  assert.equal(back.length, 1, 'one row books the rejected lock back');
  assert.equal(back[0].msat, stake[0].msat, 'what the stake row took off');
  assert.equal(back[0].round, toHex(rid));
  assert.equal(back[0].refusedTx, toHex(made.outpoint.txid));
  assert.equal(PL.ledgerNetMsat(S, fed), wallet, 'the history agrees with the wallet');
});

test('#3782 the row is written once: a second tab, and Rescan\'s reissue (#3087/#3139) after it, add nothing', async () => {
  const S = browser();
  history(S);
  staleWallet(S, { aa01: 50000n, aa02: 3950000n });
  const F = federation({ spent: ['aa01'] });
  const made = await pageLocks(S, F.LockClient, { relockUntilMs: 1 });
  await assert.rejects(made.accepted, /already spent/);
  await settle();
  const wallet = await walletNow(F);
  const stakeRow = PL.ledgerRows(S, fed).find((r) => r.kind === 'stake');
  // another tab of this browser books the same rejected transaction
  assert.equal(PL.recordRefusedLock(S, fed, { roundId: rid, playerPubkey: player, txid: toHex(made.outpoint.txid), msat: BigInt(stakeRow.msat) }), false);
  // Rescan fetches the same notes back (recoverStuck): its row books only what the history still lacks - nothing
  PL.recordReceived(S, fed, { kind: 'returned', msat: '3950000', outpoint: 'reissue:' + toHex(made.outpoint.txid), walletMsat: String(wallet) });
  const back = PL.ledgerRows(S, fed).filter((r) => r.kind === 'returned');
  assert.equal(back.filter((r) => r.refusedTx).length, 1);
  assert.equal(back.filter((r) => !r.refusedTx).every((r) => r.msat === '0'), true, 'the reissue books 0');
  assert.equal(PL.ledgerNetMsat(S, fed), wallet, 'still in agreement, nothing counted twice');
});

test('#3782 a relock the guardians accept (#3665) books nothing back: the refused transaction had no stake row', async () => {
  const S = browser();
  history(S);
  staleWallet(S, { aa01: 50000n, aa02: 3950000n });
  const F = federation({ spent: ['aa01'] });
  const made = await pageLocks(S, F.LockClient);
  assert.equal((await made.accepted).ok, true);
  await settle();
  const rows = PL.ledgerRows(S, fed);
  assert.equal(made.relocked, 1);
  assert.equal(rows.filter((r) => r.kind === 'stake').length, 1, 'one stake row, the accepted lock\'s');
  assert.equal(rows.filter((r) => r.kind === 'returned').length, 0);
  assert.equal(PL.ledgerNetMsat(S, fed), await walletNow(F), 'the history agrees with the wallet');
});

test('#3782 nothing is booked back without a stake row of its own, nor for a refusal that is not the guardians\'', () => {
  const S = browser();
  history(S);
  const txid = 'ab'.repeat(32);
  // the browser refused the stake row: nothing was taken off, nothing is booked back
  assert.equal(PL.recordRefusedLock(S, fed, { roundId: rid, playerPubkey: player, txid, msat: 1000000n }), false);
  // one stake row: one rejected transaction booked back, a second one for the same row not
  S.setItem(`arena.ledger.${fed}.x1`, JSON.stringify([{ atMs: 3, kind: 'stake', round: toHex(rid), player: toHex(player).slice(0, 16), msat: '1000000' }]));
  assert.equal(PL.recordRefusedLock(S, fed, { roundId: rid, playerPubkey: player, txid, msat: 1000000n }), true);
  assert.equal(PL.recordRefusedLock(S, fed, { roundId: rid, playerPubkey: player, txid: 'cd'.repeat(32), msat: 1000000n }), false);
  assert.equal(PL.lockRefusedByFederation(new Error('the guardians did not accept the lock transaction: The transaction had an invalid input')), true);
  assert.equal(PL.lockRefusedByFederation(new Error('the guardians hold the stake lock at another output than the entry names')), false);
});
