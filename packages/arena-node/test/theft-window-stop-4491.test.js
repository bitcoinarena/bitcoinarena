// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4491 - wf1489 sm1 census (state audit 2026-12-08, find-only): a theft's claims window (kanban #4482 part 1, RULED #4479 Q3: open while the robbed
// federation reissues, the normal window after it STOPS) is closed by ONE reissue that timed out. tools/arbiter.mjs `take` keeps
// state.reissueStopped[fid] = the tip on the first answer with `offline` (fedimint-cli killed at its 120 s timeout counts), and clears it only on a
// later reissue that answers ok. A reissue that timed out but landed (kanban #1352: it happens) is re-presented and the federation refuses it as
// spent: liquidation-claims accepts the claim (the earlier reissue landed), but the wrapper sees ok:false and the stop stays. The federation
// demonstrably still reissues, yet the window closes on the schedule from that timeout and every later holder is refused "the holder's loss".
// The wrapper is run from tools/arbiter.mjs's own source (as the #4386 harnesses run server.js source).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { liquidationFromSeats } from '../src/arbiter.js';
import { createLiquidationClaims } from '../src/liquidation-claims.js';
import { REGTEST_CLOCKS } from '../../arena-protocol/src/federation-slash.js';

const src = readFileSync(fileURLToPath(new URL('../tools/arbiter.mjs', import.meta.url)), 'utf8');
const start = src.indexOf('take: async (fid, ecash) => {');
const end = src.indexOf('\n    validate:', start);
assert.ok(start > 0 && end > start, 'the arbiter tool\'s take wrapper');
const wrapperSrc = src.slice(start + 'take: '.length, end).trim().replace(/,$/, '');
// eslint-disable-next-line no-new-func
const makeTake = new Function('reissueInto', 'state', 'keep', 'rpc', `return (${wrapperSrc});`);

const FID = '5b'.repeat(32), SPEND = 'ee'.repeat(32), MARK = 352;
const listing = { federation: FID, haltRecord: null, record: null, haltProof: null, spentSet: null, alarm: { federation: FID, kind: 'unbacked-spend', height: MARK, txid: SPEND, state: 'CONFIRMED' } };

test('sm1-census-14: a reissue that timed out but landed does not close a still-running robbed federation\'s claims window', async () => {
  let tip = MARK + 20;
  const state = {};
  const landed = new Set();
  // the robbed federation still runs: the first reissue of 'A' is slow - the CLI is killed at its timeout (offline) - but it lands; presented again,
  // the federation answers that those notes are spent
  let slow = true;
  const reissueInto = async (fid, ecash) => {
    if (landed.has(ecash)) return { ok: false, offline: false, why: 'the notes are already spent' };
    landed.add(ecash);
    if (slow) { slow = false; return { ok: false, offline: true, why: 'killed: timed out' }; }
    return { ok: true };
  };
  const take = makeTake(reissueInto, state, () => {}, async () => tip);
  const liq = async () => liquidationFromSeats(FID, Array.from({ length: 7 }, () => listing), { seatCount: 7, clocks: REGTEST_CLOCKS, verifyHalt: async () => ({ ok: false, why: 'none' }),
    verifyTheft: async () => ({ ok: true, markHeight: MARK, capMsat: '10000000' }), reissueStoppedAt: (state.reissueStopped || {})[FID] ?? null });
  const notes = { A: 'aa'.repeat(32), B: 'bb'.repeat(32) };
  const claims = createLiquidationClaims({ validate: async (fid, ecash) => ({ ok: true, notes: [{ nonce: notes[ecash], amountMsat: '1000' }] }), liquidationOf: liq,
    height: async () => tip, escrowMsatOf: async () => 50_000_000n, clocks: REGTEST_CLOCKS, take });
  const first = await claims.offer({ federation: FID, payoutPk: '02' + '11'.repeat(32), ecash: 'A' });
  // whether the first offer is accepted outright (#4488) or answered 503 "present them again", the holder presents again
  if (!first.ok) {
    const again = await claims.offer({ federation: FID, payoutPk: '02' + '11'.repeat(32), ecash: 'A' });
    assert.equal(again.ok, true, `the landed reissue is claimed: ${JSON.stringify(again)}`);
  }
  const l = await liq();
  assert.equal(l.ok, true, l.why);
  // later, past the window the timeout scheduled, while the federation still reissues: holder B presents notes
  tip = (Number.isInteger(l.lateClaimsUntil) ? Math.min(l.lateClaimsUntil, 10_000_000) : MARK) + 1;
  const late = await claims.offer({ federation: FID, payoutPk: '02' + '22'.repeat(32), ecash: 'B' });
  assert.equal(l.windowOpen, true, `one timed-out (and landed) reissue recorded the federation as stopped at ${(state.reissueStopped || {})[FID]}: window closes ${l.claimWindowCloses}; holder B at ${tip}: ${late.why}`);
  assert.equal(late.ok, true, `a holder of a federation that still reissues is refused: ${late.why}`);
});
