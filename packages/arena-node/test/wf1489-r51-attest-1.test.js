// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r51 (attest): GET /outcome's table counts entries the settlement does not count. A scalar POOL round (no certified
// batch holding an order) settles its plain picks only (settlement.js: entries with no limitPrice) and the return door decides its
// refund from the same kind (forfeit.js #marketRefund). server.js outcomeOf builds the table every page rebuilds and shows from ALL
// stake-seen entries, orders too. A stranger's one order on the other side (never certified, its stake comes back) turns a round the
// settlement REFUNDS (one side only) into a table where the honest LONG pick "gets 400k of its 1M" - the page rebuilds that table from
// the seat's rows and the verified value and shows the loss as verified, while the seats refund the stake whole.
// SAFE: the GET /outcome table counts exactly the entries the settlement counts - here the plain pick alone, refunded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeValueAttestation, scalarPayoutTable } from '../../arena-protocol/src/scalar.js';
import { SCALAR_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { testAttestedGame, attestorSignValue } from './plugins/sign.js';
import { opts } from './window-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const TERMS = { nodeFeeBps: 100, donationBps: 50, question: 'An index at 18:00 UTC, 0..100?', resolveAfterCloseMs: 600000n,
  deadlineAfterResolveMs: 3600000n, sourceRule: 'the index as printed at the resolution time' };
const MARKET = testAttestedGame({ name: 'index-at-18-r51', outcomes: ['LONG', 'SHORT'], marketTerms: TERMS, scalar: { low: 0n, high: 100n, unit: 'points' },
  requiredProtocolVersion: SCALAR_VERSION });
const [A0, , A2] = MARKET.attestors;
const S = 1788200000000n;
const STAKE = 1_000_000n;
const RESOLVE_AT = S + TERMS.resolveAfterCloseMs;
const M = {
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, simCoreHash: new Uint8Array(32),
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656,
  spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [],
  protocolVersion: SCALAR_VERSION, gameId: MARKET.registration.gameId, startTimeMs: S - 900000n, entryCloseMs: S, stakeMsat: STAKE,
};

test('wf1489-r51-attest-1: GET /outcome\'s table of a scalar pool counts only the plain picks the settlement counts (not a stranger\'s uncertified order)', async () => {
  const d = await serve(openStore(':memory:'), { plugins: [MARKET.registration], port: 0, ...opts, roundClock: () => Number(RESOLVE_AT) + 1000 });
  try {
    const rid = roundId(M);
    d.round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(M), 1);
    // THE HONEST PLAYER: a plain LONG pick. THE STRANGER: one SHORT order (limit 0.50) that no batch ever certified - the round stays a pool
    const mk = (i, pick, extra = {}) => ({ entryId: b32(0x30 + i), entry: { roundId: rid, playerPubkey: schnorr.getPublicKey(b32(0x70 + i)), stakeMsat: STAKE, feeMsat: 0n,
      donationMsat: 0n, pick, feePreimage: new Uint8Array(32), ...extra } });
    const honest = mk(0, 0), stranger = mk(1, 1, { limitPrice: 50000, orderExpiryMs: 0n });
    d.round.entriesOf = () => [honest, stranger];
    d.round.stakeSeen = () => ({ paidMsat: STAKE, seenMs: 1 });
    // THE VALUE 20 of 0..100, signed by 2 of the 3 attestors, posted at the door
    const body = { roundId: rid, value: 20n, observedAtMs: RESOLVE_AT };
    const att = encodeValueAttestation({ ...body, signatures: [A0, A2].map((a) => attestorSignValue(a, body)) });
    const r = await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`, { method: 'POST', body: att });
    assert.equal(r.status, 201, await r.text());
    const o = await (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`)).json();
    // WHAT THE SETTLEMENT PAYS (settlement.js: the pool's plain picks only)
    const settled = scalarPayoutTable({ entries: [honest].map(({ entryId, entry }) => ({ entryId, stakeMsat: entry.stakeMsat, feeMsat: 0n, donationMsat: 0n, pick: entry.pick })),
      value: 20n, bounds: { low: 0n, high: 100n } });
    const mine = o.table && o.table.rows.find((x) => x.entryId === toHex(honest.entryId));
    console.log('  SETTLEMENT:', JSON.stringify({ refunded: settled.refunded, payout: String(settled.rows[0].payoutMsat) }),
      'GET /outcome:', JSON.stringify({ refunded: o.table && o.table.refunded, rows: o.table && o.table.rows.length, honestPayout: mine && mine.payoutMsat, honestWon: mine && mine.won }));
    assert.equal(settled.refunded, true, 'the settlement refunds the honest pick whole: nobody on the SHORT side of the pool');
    assert.equal(o.table.rows.length, 1, 'GET /outcome\'s table counts the uncertified order of a pool round, which the settlement never counts');
    assert.equal(o.table.refunded, true, 'GET /outcome tells the page the honest pick lost 600k msat of its 1M, while the seats refund it whole');
  } finally { await d.close(); }
});
