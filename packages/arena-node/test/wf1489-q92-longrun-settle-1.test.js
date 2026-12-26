// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 longrun-settle 1: LockSettlement.built (settlement.js constructor, set in message(), fedMessage(), lateMessage()) keeps every
// settlement this seat ever built - its message bytes, plan, claims (with each loser's opened P) - for the life of the process. Its sibling
// byPlan is capped at 4096 (NODE-OPT-1648), summaries at 4096, fedSummaries/fedSettled capped; built is not, and a byPlan hit even puts the
// entry back. A seat up for weeks (thousands of settled lock rounds a day with market bots) grows its heap by every round it ever settled.
// The safe behaviour: the per-round build cache is bounded like its siblings (finished rounds let go of).
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LockSettlement } from '../src/settlement.js';
import * as curve from '../src/curve.js';

const ROUNDS = 6000;

test('the settlement build cache does not keep every round this seat ever settled', async () => {
  const round = { ...moneyWriters(), get: () => null, lockSettlement: () => null };
  const msg = 'ab'.repeat(2048);   // a settlement transaction's bytes, ~2 KB
  const s = new LockSettlement(round, { curve, random: () => new Uint8Array(32), dkg: {},
    port: { settle: async () => ({ message: msg, txid: 'cd'.repeat(32) }) } });
  s.planOf = async (rid) => ({ ok: true, plan: { claims: [], payouts: [{ payoutPk: rid, msat: 1000n }], nonce: rid }, contract: { settlementSlots: 7, nodes: [] },
    claimPk: new Uint8Array(32), held: { signerNode: 'a' }, locks: new Map(), lockEntry: new Map() });
  for (let i = 0; i < ROUNDS; i++) {
    const rid = new Uint8Array(32); new DataView(rid.buffer).setUint32(0, i);
    const m = await s.message(rid);
    assert.equal(m.ok, true);
  }
  assert.ok(s.byPlan.size <= 4096, `byPlan is bounded (${s.byPlan.size})`);
  assert.ok(s.built.size <= 4096,
    `after ${ROUNDS} settled rounds the seat still keeps ${s.built.size} built settlements (~${Math.round(s.built.size * msg.length / 2 / 1e6)} MB of message bytes alone), with no bound`);
});
