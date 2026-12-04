// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4114, ruling #4404 (version 40): ONE CUT FOR EVERY SEAT. The objection window of a market with terms ends at its resolve time + W at
// every seat, whatever moment each received the first attestation; FINAL waits the grace past the cut; a contradiction counts only when it was
// taken (here, or by peers' proof, filed at their time) before the cut. wf1489-r60-attest-2's split: seat a took Up first, seat b later, the
// attacker posted Down after a's own window end and before b's - one VOID, one FINAL. Below 40 the window is each seat's own, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marketTransition, marketCutOf, marketTimes, MARKET_CUT_GRACE_MS, MARKET_STATE as S } from '../src/attested.js';

const TERMS = { resolveAfterCloseMs: 60000n, deadlineAfterResolveMs: 3600000n };
const W = 600000;
const contract = (protocolVersion) => ({ protocolVersion, entryCloseMs: 1_000_000n, objectionWindowMs: BigInt(W) });
const { resolveAtMs, deadlineMs } = marketTimes({ entryCloseMs: 1_000_000n, terms: TERMS });
const up = (at) => ({ outcome: 0, observedAtMs: resolveAtMs, receivedMs: at });
const down = (at) => ({ outcome: 1, observedAtMs: resolveAtMs, receivedMs: at });
const state = (v, held, nowMs) => marketTransition(null, held, { deadlineMs, windowMs: W, nowMs, protocolVersion: v, cutMs: marketCutOf(contract(v), TERMS) });
const R = Number(resolveAtMs);

test('#4114 at 40: seats that took the first attestation minutes apart have one window end, and the contradiction between the old ends voids both', () => {
  const cut = Number(marketCutOf(contract(40), TERMS));
  assert.equal(cut, R + W);
  const a = [up(R + 1000)], b = [up(R + 200000)];
  assert.equal(state(40, a, R + 1500).finalAtMs, state(40, b, R + 200500).finalAtMs, 'one window end at every seat');
  // the attacker's Down after a's own old end (R + 1000 + W) and before b's (R + 200000 + W) - and so before the common cut? no: after the cut
  const t = R + 1000 + W + 100;
  assert.ok(t > cut);
  // posted after the cut: evidence only at every seat; FINAL once the grace has passed, at both
  for (const held of [[...a, down(t)], [...b, down(t)]]) {
    assert.equal(state(40, held, cut + MARKET_CUT_GRACE_MS - 1).state, S.ATTESTED, 'no FINAL inside the grace');
    assert.equal(state(40, held, cut + MARKET_CUT_GRACE_MS).state, S.FINAL);
  }
  // posted before the cut at seat b; handed on to seat a inside the grace and filed at the peers' proven time: VOID at both
  const before = cut - 50;
  const atB = state(40, [...b, down(before)], cut + MARKET_CUT_GRACE_MS);
  const atA = state(40, [...a, down(before)], cut + MARKET_CUT_GRACE_MS);
  assert.deepEqual([atA.state, atA.reason, atB.state, atB.reason], [S.VOID, 'dispute', S.VOID, 'dispute']);
});

test('#4114 below 40 the window is each seat\'s own (firstMs + W), byte for byte as before', () => {
  assert.equal(marketCutOf(contract(39), TERMS), null);
  const s = state(39, [up(R + 1000)], R + 1500);
  assert.equal(s.finalAtMs, R + 1000 + W);
  assert.equal(state(39, [up(R + 1000)], R + 1000 + W).state, S.FINAL);
});
