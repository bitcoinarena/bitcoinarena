// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A SEND PLAN WHOSE INVOICE HAS RUN OUT MAY GO, AND WHEN IT STAYS (kanban #7533): settlement.js runOutPlanStays at one seat of seven, its six peers' kept plans
// signed by their own keys as the door GET /settle-sends hands them out. send-plan-expired-7533.test.js plays the whole round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as curve from '../src/curve.js';
import { LockSettlement } from '../src/settlement.js';
import { planRanOut } from '../src/winnings-send.js';
import { INVOICE_CLOCK_MARGIN_MS } from '../src/one-payout.js';
import { sendPlanAskHeaders, SEND_PLAN_ASK_HEADER, PLAN_ASK } from '../src/send-plan-ask.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { testInvoice } from './bolt11-fixture.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { GAME_MARKET_VERSION, acksSettlement } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const OLD = [{ entry: toHex(b32(1)), paymentHash: '00'.repeat(32) }], NEW = [{ entry: toHex(b32(1)), paymentHash: 'ff'.repeat(32) }];

/** `said`: what each of the six peers answers - a plan (rows), null for silent, or { rows, by } with another seat's or a stranger's store signing it. */
function seat({ version = 42, said }) {
  const stores = Array.from({ length: 8 }, () => new Round(openStore(':memory:')));   // the eighth is no seat of the round
  const [me] = stores, contract = { protocolVersion: version, networkId: b32(0x4e), configHash: b32(0), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(3), simCoreHash: b32(0),
    startTimeMs: 0n, entryCloseMs: 1000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000n, bondMinSats: 100000n, blockTicks: 9000,
    exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: stores.slice(0, 7).map((s) => s.pubkey) };
  const rid = roundId(contract);
  me.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 1)').run(rid, encodeRoundContract(contract));
  const fetcher = async (url) => {
    const i = Number(new URL(url).hostname.replace('seat', '')), a = said[i - 1];
    if (a === null) throw new Error('that seat does not answer');
    const rows = Array.isArray(a) ? a : a.rows, body = JSON.stringify(rows), by = Array.isArray(a) ? stores[i] : a.by === undefined ? null : stores[a.by];
    return new Response(body, { status: 200, headers: by ? { [SEND_PLAN_ASK_HEADER]: sendPlanAskHeaders(by, { kind: PLAN_ASK.KEPT, roundId: rid, body })[SEND_PLAN_ASK_HEADER] } : {} });
  };
  const ls = new LockSettlement(me, { dkg: { signerNodeFor: () => ({ ok: false }) }, port: null, curve, random: (n) => crypto.getRandomValues(new Uint8Array(n)), stakeSecrets: null,
    peersFor: () => [1, 2, 3, 4, 5, 6].map((i) => `http://seat${i}`), fetcher, winnings: null, peerAskMs: 2000, peerGraceMs: 50 });
  return { me, rid, contract, stays: () => ls.runOutPlanStays(rid, OLD) };
}

for (const [version, acks] of [[42, true], [GAME_MARKET_VERSION, false]]) test(`#7533 a round settled ${acks ? 'with' : 'without'} acks: the run-out plan goes only where it cannot have been signed`, async () => {
  assert.equal(acksSettlement({ protocolVersion: version }), acks);
  const ask = (said) => seat({ version, said }).stays();
  assert.equal(await ask([OLD, NEW, NEW, NEW, NEW, null]), null, 'two keep it, one is silent, four say they keep another');
  assert.equal(await ask([OLD, [], [], [], [], null]), null, 'a seat with no plan does not keep it either');
  assert.equal(await ask([NEW, NEW, NEW, NEW, null, null]), null);
  assert.match(await ask([OLD, OLD, NEW, NEW, NEW, NEW]), /^3 seats keep it, more than may be wrong/);
  assert.match(await ask([OLD, NEW, NEW, NEW, null, null]), /^only 3 other seats said .*: 5 could still have signed it, and 5 are needed/);
  assert.match(await ask([null, null, null, null, null, null]), /^only 0 other seats/);
  // only a seat of the round, by its own signature, says what it keeps
  assert.match(await ask([OLD, NEW, NEW, NEW, { rows: NEW }, null]), /^only 3 other seats/, 'an answer nobody signed counted');
  assert.match(await ask([OLD, NEW, NEW, NEW, { rows: NEW, by: 7 }, null]), /^only 3 other seats/, 'an outside node counted');
  assert.match(await ask([OLD, NEW, NEW, NEW, { rows: NEW, by: 2 }, null]), /^only 3 other seats/, 'one seat counted twice');
  assert.match(await ask([OLD, NEW, NEW, NEW, { rows: NEW, by: 0 }, null]), /^only 3 other seats/, 'this seat\'s own key counted');
  assert.match(await ask([OLD, NEW, NEW, NEW, { rows: NEW, by: 1 }, null]), /^only 3 other seats/, 'a seat that said both was counted as one that does not keep it');
});

test('#7533 a seat that joined a signing of the settlement keeps the plan it signed', async () => {
  const said = [OLD, NEW, NEW, NEW, NEW, null];
  const acked = seat({ said });
  acked.me.putSettlementAcks({ roundId: acked.rid, scope: '', txid: 'ab'.repeat(32), tableId: b32(5), table: b32(6), acks: b32(7) });
  assert.match(await acked.stays(), /joined a signing/);
  const older = seat({ version: GAME_MARKET_VERSION, said });
  older.me.putLockFate({ outpoint: `${'cd'.repeat(32)}:0`, roundId: older.rid, state: 'CLAIMING', txid: 'ab'.repeat(32), why: 'a settlement share given' });
  assert.match(await older.stays(), /joined a signing/);
  // asked at the ack door alone, by anyone: no share of it exists, and the plan is not held for good
  const poked = seat({ said });
  poked.me.putLockFate({ outpoint: `${'cd'.repeat(32)}:0`, roundId: poked.rid, state: 'CLAIMING', txid: 'ab'.repeat(32), why: 'acked at the door' });
  assert.equal(await poked.stays(), null);
});

test('#7533 a plan has run out once one invoice of it is past its end by the clocks\' margin, and not before', () => {
  const now = Date.now(), at = (agoMs) => ({ invoice: testInvoice({ amountMsat: 1000n, paymentHash: b32(4), descriptionHash: b32(5), timestamp: Math.floor((now - agoMs) / 1000) - 3600 }) });
  assert.equal(planRanOut([at(INVOICE_CLOCK_MARGIN_MS - 60000)], now), false, 'inside the margin');
  assert.equal(planRanOut([at(0), at(INVOICE_CLOCK_MARGIN_MS + 60000)], now), true);
  assert.equal(planRanOut([{ invoice: '' }], now), false, 'a held share has no invoice to run out');
  assert.equal(planRanOut([], now), false);
});
