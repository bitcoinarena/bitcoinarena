// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4496 - state audit (kanban #1489, area federation, 2026-12-08): a robbed federation's capped, pro-rata payout (#4482 part 2) is worked out on every
// pass from `escrowsAvailableMsat`, which tools/arbiter.mjs reads from the /liquidations listings of the seats that answered THIS pass
// (escrowsAvailableOf over liquidationOf's listings, 15 s timeout each). The payout is final per note (v.paidNonces). A seat that holds one of the
// guardian-bond escrow chains and is slow or restarting in the pass right after the window closes makes every claim paid at a fraction of its
// share, for good: the next pass sees the full escrows, the ledger then names higher amounts, and nothing tops the paid notes up.
// Invariant: once paid, each claim got its share of min(cap, the guardian-bond escrows available) - the same whatever seat answered first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { CARRIER_PAYOUT_FEE_MSAT, CARRIER_PEGIN_FEE_MSAT } from '../../arena-protocol/src/genesis.js';
import { createLiquidationClaims, payOutLiquidation } from '../src/liquidation-claims.js';

// the arbiter tool's own escrowsAvailableOf (tools/arbiter.mjs, not exported: the tool runs on import), taken from its source as it ships
const src = readFileSync(new URL('../tools/arbiter.mjs', import.meta.url), 'utf8');
const from = src.indexOf('const ESCROW_FEE_ALLOWANCE_MSAT'), to = src.indexOf('async function verifyTheft');
assert.ok(from > 0 && to > from, 'escrowsAvailableOf found in tools/arbiter.mjs');
const escrowsAvailableOf = new Function('CARRIER_PAYOUT_FEE_MSAT', 'CARRIER_PEGIN_FEE_MSAT', 'network', `${src.slice(from, to)}\nreturn escrowsAvailableOf;`)(CARRIER_PAYOUT_FEE_MSAT, CARRIER_PEGIN_FEE_MSAT, 'regtest');

const FID = '39'.repeat(32), PK = (n) => `02${String(n).padStart(2, '0').repeat(32)}`;
// two honest seats list both guardian bonds' census-key escrow chains (1 000 000 sat each); seat 3 lists none
const CHAINS = [{ start: 'aa'.repeat(32), seq: 0, sats: '1000000' }, { start: 'bb'.repeat(32), seq: 0, sats: '1000000' }];
const seat1 = { federation: FID, seat: 'seat1', escrows: CHAINS };
const seat2 = { federation: FID, seat: 'seat2', escrows: CHAINS };
const seat3 = { federation: FID, seat: 'seat3', escrows: [] };
// a theft liquidation whose window closed at 452 (mark 352, regtest clocks), cap read: 2 000 000 000 msat; the verified spent set is empty
const LIQ = { ok: true, federation: FID, haltHeight: 352, haltBy: 'theft', liquidatesAt: 362, claimWindowCloses: 452, lateClaimsUntil: 452, remainderSplitsAt: 453,
  closeFrom: 352, windowOpen: false, spentNonces: [], theftCapMsat: '2000000000' };

test('wf1489 sm1-federation-41: a theft payout made in a pass one escrow-holding seat missed is paid short for good', async () => {
  // the arbiter's kept chains (state.theftEscrows[fid].chains, kanban #4496): its passes during the window saw every seat
  const kept = {};
  escrowsAvailableOf([seat1, seat2, seat3], kept);
  let answered = [seat3];                                             // the pass right after the close: the two seats that list the chains did not answer in 15 s
  const claims = createLiquidationClaims({ validate: async () => ({ ok: false }), height: async () => 460, escrowMsatOf: async () => 0n, clocks: REGTEST_CLOCKS,
    // as tools/arbiter.mjs liquidationOf: got.escrowsAvailableMsat = escrowsAvailableOf(listings) of the seats that answered
    liquidationOf: async () => ({ ...LIQ, escrowsAvailableMsat: escrowsAvailableOf(answered, kept, 3) }),
    load: () => [
      { federation: FID, nonce: '01'.repeat(33), amountMsat: '1500000000', height: 370, payoutPk: PK(1), haltHeight: 352 },
      { federation: FID, nonce: '02'.repeat(33), amountMsat: '500000000', height: 371, payoutPk: PK(2), haltHeight: 352 },
    ] });
  const paid = [];
  const run = async (args) => {
    const at = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
    if (args[1] === 'pegin-address') return { address: 'tb1qsafe' };
    if (args[1] === 'pegin-claim') return { balance_before_msat: 0, balance_after_msat: 3_000_000_000 };
    if (args[1] === 'balance') return { msat: 3_000_000_000 - paid.reduce((a, x) => a + x.msat, 0) };
    if (args[1] === 'pay-sent') return { mode: 'pay-sent', found: false };
    if (args[1] === 'pay') {
      const rows = at('--payouts').split(',').map((x, i) => ({ refund_pk: x.split(':')[0], amount_msat: Number(x.split(':')[1]), out_idx: i }));
      for (const r of rows) paid.push({ key: r.refund_pk, msat: r.amount_msat });
      return { txid: `pay${paid.length}`.padEnd(64, '0'), payouts: rows };
    }
    return {};
  };
  const v = {};
  const pass = () => payOutLiquidation({ fid: FID, v, claims, height: async () => 460, run, spendEscrow: async () => ({ txid: 'e'.repeat(64), sats: '3000000' }) });
  const first = await pass();
  answered = [seat1, seat2, seat3];                                    // every seat answers from the next pass on
  await pass(); await pass();
  const plan = await claims.plan(FID, { escrowMsat: 3_000_000_000n });
  const owed = plan.accepted.reduce((a, c) => a + BigInt(c.amountMsat), 0n);
  const toClaims = paid.filter((x) => x.key === PK(1) || x.key === PK(2)).reduce((a, x) => a + BigInt(x.msat), 0n);
  console.log('  MEASURED sm1-federation-41:', JSON.stringify({ firstPass: first, payableShort: escrowsAvailableOf([seat3], {}, 3), payableFull: plan.theftPay && plan.theftPay.payableMsat,
    ledgerNow: plan.accepted.map((c) => c.amountMsat), paidToClaims: String(toClaims), paidNonces: (v.paidNonces || []).length }));
  assert.equal(toClaims, owed, `the claims were paid ${toClaims} msat; the arbiter's own ledger now names ${owed} msat for them (min of cap and the escrows), and the notes are done`);
});

test('kanban #7368: a chain only a minority of the seats name is left out with a line, never summed; one the unheard seats could still carry holds the sum', () => {
  const real = [{ start: 'aa'.repeat(32), seq: 0, sats: '1000000' }], made = [{ start: 'cc'.repeat(32), seq: 0, sats: '50000000' }, { start: 'dd'.repeat(32), seq: 0, sats: '0' }];
  const of = (lists, n, heard, said = []) => escrowsAvailableOf(lists.map((escrows, i) => ({ federation: FID, seat: `s${i}`, escrows })), {}, n, heard, (o) => said.push(o.escrowChain.slice(0, 2)));
  const honest = of(Array(7).fill(real), 7, 7);
  const said = [];
  assert.equal(of([...Array(6).fill(real), [...real, ...made]], 7, 7, said), honest, 'one seat\'s chains change nothing');
  assert.deepEqual(said.sort(), ['cc', 'dd']);
  assert.equal(of([[made[1]], [], [], []], 7, 7), null, 'a made-up chain alone reads as none, not as 0');
  assert.equal(of([...Array(3).fill(real), []], 7, 4), null, 'three of seven name it, three not yet heard: not read');
  assert.equal(of([...Array(4).fill(real), []], 7, 5), honest, 'four of seven: counted');
  assert.equal(of(Array(7).fill([made[1]]), 7, 7), null, 'chains that hold nothing past the margin: no payable of 0');
  // a seat cannot fill the kept book: at most 64 chains of it, and junk of odd types is skipped without a throw
  const kept = {}, many = Array.from({ length: 200 }, (_, i) => ({ start: i.toString(16).padStart(64, '0'), seq: 0, sats: '1' }));
  escrowsAvailableOf([{ seat: 'x', escrows: [...many, { start: { toString: 1 }, seq: 0, sats: '1' }, { start: 'ee'.repeat(32), seq: { valueOf: 1 }, sats: '1' }, { start: '__proto__', seq: 0, sats: '1' }] }, { seat: 'y', escrows: 7 }], kept, 7, 7);
  assert.equal(Object.keys(kept).length, 64);
});
