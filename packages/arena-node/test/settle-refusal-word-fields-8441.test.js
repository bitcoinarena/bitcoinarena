// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #8441 : one seat's refusal of POST /settle-sends with a word whose entry has no usable toString throws out of planSends.
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LockSettlement } from '../src/settlement.js';
import { unreachableWordsStanding } from '../src/winnings-send.js';
import * as curve from '../src/curve.js';

const RID = new Uint8Array(32).fill(0x93);
const E = new Uint8Array(32).fill(0x55);
const BAD = `no [unreachable-word {"entry":"${'55'.repeat(32)}","node":{"toString":1}}]`;

test('CRITIC (node field) a crafted refusal of the send plan does not throw out of planSends', async () => {
  const round = { ...moneyWriters(), get: () => null, lockSettlement: () => null, identity: { secret: new Uint8Array(32).fill(1) }, pubkey: new Uint8Array(32).fill(2),
    sendAttemptsOf: () => [], dropPlannedSends: () => 0 };
  // p1 is the bad seat; p2 and p3 refuse honestly, so the plan is not agreed on this ask
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(n).fill(7), peersFor: () => ['http://p1', 'http://p2', 'http://p3'],
    peerAskMs: 400, peerReadMs: 400, peerGraceMs: 100,
    fetcher: async (u, o) => (o && o.method === 'POST' ? new Response(new URL(u).origin === 'http://p1' ? BAD : 'not final yet', { status: 409 }) : new Response('[]')) });
  s.planOf = async () => ({ ok: true, base: {}, contract: { nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((c) => new Uint8Array(32).fill(c.charCodeAt(0))), settlementSlots: 7 } });
  s.turn = async () => ({ mine: true });
  s.winnings = { check: async () => ({ ok: false }), propose: async () => ({ ok: true, rows: [{ entryId: E, roundId: RID, attempt: 0, address: 'a@b.example', invoice: 'lntb1x', paymentHash: 'ab'.repeat(32), invoiceMsat: 1n, payoutMsat: 1n, owedMsat: 1n, gatewayUrl: '', gatewayPk: '', expiration: 1n, donation: true }] }), heldNeedsWords: () => true,
    standingWords: (rid, entryId, address, words) => unreachableWordsStanding(words, { roundId: rid, entryId, address, seats: ['61'.repeat(32)] }) };
  let got; let threw = null;
  try { got = await s.planSends(RID); } catch (e) { threw = e.message; }
  console.log(`  FACTS: planSends threw ${threw}; answer ${got && got.why && got.why.slice(0, 80)}`);
  assert.equal(threw, null);
});
