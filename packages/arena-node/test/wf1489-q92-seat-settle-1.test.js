// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92-seat-settle-1: ONE SEAT'S GET /settle-sends ANSWER OF [null] STOPS THE ASKER'S SETTLEMENT.
// planSends -> adoptPeerPlan reads every peer's kept send plan, JSON.parse's it and only checks Array.isArray && length. A row
// that is null reaches planKey (String(r.paymentHash) on null) or WinningsSend.check (p.entry on null) OUTSIDE askPeers' catch:
// adoptPeerPlan throws, planSends throws, #settleOnce throws - every pass, at every asker in the takeover ring (each one reads
// the same seat). One seat of seven so keeps the round from ever being settled: the winners are never paid.
// Safe behaviour: a malformed peer plan is skipped like a refused one, and the honest plan is still adopted.
import { moneyWriters } from './money-store-stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LockSettlement } from '../src/settlement.js';
import { WinningsSend } from '../src/winnings-send.js';
import * as curve from '../src/curve.js';

const RID = new Uint8Array(32).fill(0x92);

function planner(answer) {
  const round = { ...moneyWriters(), get: () => null, lockSettlement: () => null, identity: { secret: new Uint8Array(32).fill(1) }, pubkey: new Uint8Array(32).fill(2),
    sendAttemptsOf: () => [] };
  const s = new LockSettlement(round, { curve, random: (n) => new Uint8Array(n).fill(7), peersFor: () => ['http://p1', 'http://p2', 'http://p3'],
    peerAskMs: 400, peerReadMs: 400, peerGraceMs: 100, fetcher: async (u) => answer(new URL(u).origin) });
  return s;
}

test('one seat answering [null] at GET /settle-sends does not stop the asker adopting the honest plan', async () => {
  const honest = [{ entry: 'aa'.repeat(32), paymentHash: 'bb'.repeat(32), invoice: 'lntb1honest', attempt: 0 }];
  const s = planner((origin) => new Response(JSON.stringify(origin === 'http://p1' ? [null] : honest)));
  const seen = [];
  s.winnings = { check: async (_, __, rows) => { seen.push(rows); return { ok: true, rows }; } };
  let got; let threw = null;
  try { got = await s.adoptPeerPlan(RID, {}); } catch (e) { threw = e; }
  console.log(`  FACTS: adoptPeerPlan with p1=[null]: ${threw ? `THREW ${threw.message}` : `answered ${JSON.stringify(got && got.ok)}`}`);
  assert.equal(threw, null, `adoptPeerPlan threw on one seat's plan: ${threw && threw.message}`);
  assert.ok(got && got.ok, 'the honest seats\' plan was not adopted');
});

test('the same [null] plan from the only answering seat does not throw out of the real WinningsSend.check', async () => {
  // the asker's own winnings check (real code): its settlement owes one winning to an address, so [null] has the right length
  const w = Object.create(WinningsSend.prototype);
  w.round = { sendAttemptsOf: () => [] };
  w.dropIfStale = () => {};
  w.portFor = async () => ({ gateways: async () => ({ gateways: [], height: 100 }) });
  w.wanting = () => [{ entryId: new Uint8Array(32).fill(0xaa), address: 'win@example.com', payout: { msat: 1000n } }];
  const s = planner((origin) => (origin === 'http://p1' ? new Response('[null]') : new Response('nope', { status: 404 })));
  s.winnings = w;
  let threw = null;
  try { await s.adoptPeerPlan(RID, {}); } catch (e) { threw = e; }
  console.log(`  FACTS: adoptPeerPlan -> real check with [null]: ${threw ? `THREW ${threw.message}` : 'no throw'}`);
  assert.equal(threw, null, `one seat's [null] plan threw out of the asker's settle pass: ${threw && threw.message}`);
});
