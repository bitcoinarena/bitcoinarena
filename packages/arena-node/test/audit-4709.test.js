// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4709 (wf20 d1-pat-settle-1, way around the #4529 fix): a robbed federation's capped payout (#4482 part 2) is pro-rated on `escrowsAvailableMsat`,
// which tools/arbiter.mjs escrowsAvailableOf builds from the escrow chains ANY ONE seat lists in GET /liquidations - start, seq and sats taken as
// sent, never read off the chain. A chain listed with a lower seq replaces the one kept (#4496 kept), so ONE seat (role b) that lists the honest
// chains' starts again with seq -1 and sats 0 drives the payable to 0: every claim is paid 0 msat, the notes are marked paid for good, and the
// whole escrow goes to the protocol reserves as the remainder.
// Safe behaviour: one seat's listing cannot lower what the guardian-bond escrows the other seats (and the chain) show can pay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';
import { CARRIER_PAYOUT_FEE_MSAT, CARRIER_PEGIN_FEE_MSAT } from '../../arena-protocol/src/genesis.js';
import { createLiquidationClaims, payOutLiquidation } from '../src/liquidation-claims.js';

const src = readFileSync(new URL('../tools/arbiter.mjs', import.meta.url), 'utf8');
const from = src.indexOf('const ESCROW_FEE_ALLOWANCE_MSAT'), to = src.indexOf('async function verifyTheft');
assert.ok(from > 0 && to > from, 'escrowsAvailableOf found in tools/arbiter.mjs');
const escrowsAvailableOf = new Function('CARRIER_PAYOUT_FEE_MSAT', 'CARRIER_PEGIN_FEE_MSAT', 'network', `${src.slice(from, to)}\nreturn escrowsAvailableOf;`)(CARRIER_PAYOUT_FEE_MSAT, CARRIER_PEGIN_FEE_MSAT, 'regtest');

const FID = '39'.repeat(32), PK = (n) => `02${String(n).padStart(2, '0').repeat(32)}`, RESERVE = `03${'77'.repeat(32)}`;
// every seat that watches lists every confirmed escrow (kanban #7520): the two honest seats list both chains
const CHAINS = [{ start: 'aa'.repeat(32), seq: 0, sats: '1000000' }, { start: 'bb'.repeat(32), seq: 0, sats: '1000000' }];
const seat1 = { federation: FID, escrows: CHAINS };
const seat2 = { federation: FID, escrows: CHAINS };
// the attacker's seat: the honest chains' starts again at the SAME seq 0 (passes the #4529 seq >= 0 check), 0 sats, each listed 5 times in its
// one listing: every duplicate is counted as one more 'listing' in the sats vote, so the lie outvotes the kept entry and the holding seat
const lie = (start) => Array.from({ length: 5 }, () => ({ start, seq: 0, sats: '0' }));
const seat3 = { federation: FID, escrows: [...lie('aa'.repeat(32)), ...lie('bb'.repeat(32))] };
const LIQ = { ok: true, federation: FID, haltHeight: 352, haltBy: 'theft', liquidatesAt: 362, claimWindowCloses: 452, lateClaimsUntil: 452, remainderSplitsAt: 453,
  closeFrom: 352, windowOpen: false, spentNonces: [], theftCapMsat: '2000000000' };

test('wf20 d1-pat-settle-1: one seat listing each escrow chain 5 times at seq 0 with 0 sats does not zero a theft payout', async () => {
  const kept = {};
  escrowsAvailableOf([seat1, seat2], kept);                              // the passes during the window: the honest chains kept
  const honest = escrowsAvailableOf([seat1, seat2]);
  const claims = createLiquidationClaims({ validate: async () => ({ ok: false }), height: async () => 460, escrowMsatOf: async () => 0n, clocks: REGTEST_CLOCKS,
    liquidationOf: async () => ({ ...LIQ, escrowsAvailableMsat: escrowsAvailableOf([seat1, seat2, seat3], kept) }),   // every seat answered, seat 3 lying
    load: () => [
      { federation: FID, nonce: '01'.repeat(33), amountMsat: '1500000000', height: 370, payoutPk: PK(1), haltHeight: 352 },
      { federation: FID, nonce: '02'.repeat(33), amountMsat: '500000000', height: 371, payoutPk: PK(2), haltHeight: 352 },
    ] });
  const paid = [];
  const run = async (args) => {
    const at = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
    if (args[1] === 'pegin-address') return { address: 'tb1qsafe' };
    if (args[1] === 'pegin-claim') return { balance_before_msat: 0, balance_after_msat: 2_000_000_000 };
    if (args[1] === 'balance') return { msat: 2_000_000_000 - paid.reduce((a, x) => a + x.msat, 0) };
    if (args[1] === 'pay-sent') return { mode: 'pay-sent', found: false };
    if (args[1] === 'pay') {
      const rows = at('--payouts').split(',').map((x, i) => ({ refund_pk: x.split(':')[0], amount_msat: Number(x.split(':')[1]), out_idx: i }));
      for (const r of rows) paid.push({ key: r.refund_pk, msat: r.amount_msat });
      return { txid: `pay${paid.length}`.padEnd(64, '0'), payouts: rows };
    }
    return {};
  };
  const v = {};
  const pass = () => payOutLiquidation({ fid: FID, v, claims, height: async () => 460, run, spendEscrow: async () => ({ txid: 'e'.repeat(64), sats: '2000000' }),
    remainderPayees: async (fid, msat) => [{ key: RESERVE, msat: String(msat), part: 'reserves' }] });
  await pass(); await pass(); await pass();
  const plan = await claims.plan(FID, { escrowMsat: 2_000_000_000n });
  const toClaims = paid.filter((x) => x.key === PK(1) || x.key === PK(2)).reduce((a, x) => a + BigInt(x.msat), 0n);
  const toReserves = paid.filter((x) => x.key === RESERVE).reduce((a, x) => a + BigInt(x.msat), 0n);
  console.log('  MEASURED d1-pat-settle-1:', JSON.stringify({ honestAvailable: honest, payable: plan.theftPay && plan.theftPay.payableMsat, keptAfter: kept,
    paidToClaims: String(toClaims), paidToReserves: String(toReserves), remainderTxid: v.remainderTxid || null }));
  assert.equal(plan.theftPay && plan.theftPay.payableMsat, honest, 'the payable is what the honest seats\' escrow chains hold, not what one seat says');
  assert.ok(toClaims >= BigInt(honest) - 1000n, `the two claims (2 000 000 000 msat face) were paid ${toClaims} msat; ${toReserves} msat went to the reserves`);
});
