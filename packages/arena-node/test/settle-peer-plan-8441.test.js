// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8441 (beside #4243): what one seat answers about its send plan never ends another seat's settlement pass.
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LockSettlement } from '../src/settlement.js';
import { isSendPlan } from '../src/winnings-send.js';
import * as curve from '../src/curve.js';

const RID = new Uint8Array(32).fill(0x92);
const BAD = '[{"paymentHash":{"toString":1}}]';
const HONEST = [{ entry: 'aa'.repeat(32), paymentHash: 'bb'.repeat(32), invoice: 'lntb1honest', attempt: 0 }];

function seat({ mine, answers }) {
  const round = { ...moneyWriters(), get: () => null, lockSettlement: () => null, identity: { secret: new Uint8Array(32).fill(1) }, pubkey: new Uint8Array(32).fill(2),
    sendAttemptsOf: () => mine };
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(n).fill(7), peersFor: () => ['http://p1', 'http://p2', 'http://p3'],
    peerAskMs: 400, peerReadMs: 400, peerGraceMs: 100, fetcher: async (u) => new Response(answers[new URL(u).origin] || '[]') });
  s.winnings = { check: async () => ({ ok: false, why: 'no' }) };
  return s;
}
const run = async (s) => { try { await s.adoptPeerPlan(RID, {}); return null; } catch (e) { return e.message; } };

test('#8441 a coordinator that keeps a plan is not stopped by one seat\'s unprintable paymentHash', async () => {
  const s = seat({ mine: [{ paymentHash: 'bb'.repeat(32), invoice: 'lntb1honest', attempt: 0 }], answers: { 'http://p1': BAD } });
  const threw = await run(s);
  console.log(`  FACTS keeps-a-plan: ${threw ? `THREW ${threw}` : 'no throw'}`);
  assert.equal(threw, null);
});

test('#8441 a takeover coordinator reading one honest plan and one bad row is not stopped', async () => {
  const s = seat({ mine: [], answers: { 'http://p1': BAD, 'http://p2': JSON.stringify(HONEST) } });
  const threw = await run(s);
  console.log(`  FACTS takeover: ${threw ? `THREW ${threw}` : 'no throw'}`);
  assert.equal(threw, null);
});

test('#8441 planSends (the step settle waits on) goes on past that answer', async () => {
  const s = seat({ mine: [{ paymentHash: 'bb'.repeat(32), invoice: 'lntb1honest', attempt: 0 }], answers: { 'http://p1': BAD } });
  s.planOf = async () => ({ ok: true, base: {}, contract: { nodes: ['a'] } });
  s.turn = async () => ({ mine: true });
  let proposed = false;
  s.winnings.propose = async () => { proposed = true; return { ok: false, why: 'stop here' }; };
  let threw = null;
  try { await s.planSends(RID); } catch (e) { threw = e.message; }
  console.log(`  FACTS planSends: threw ${threw}; reached propose ${proposed}`);
  assert.equal(threw, null);
  assert.ok(proposed);
});

test('#8441 rows with a text, an empty or no payment hash are a plan; any other type is none', () => {
  for (const ok of [[], [{ paymentHash: 'bb'.repeat(32) }], [{ paymentHash: '' }, { paymentHash: null }], [{}]]) assert.equal(isSendPlan(ok), true, JSON.stringify(ok));
  for (const bad of [null, {}, 'x', [null], [[]], ['x'], [{ paymentHash: 7 }], [{ paymentHash: { toString: 1 } }], [{ paymentHash: 'bb' }, { paymentHash: [] }]]) assert.equal(isSendPlan(bad), false, JSON.stringify(bad));
});
