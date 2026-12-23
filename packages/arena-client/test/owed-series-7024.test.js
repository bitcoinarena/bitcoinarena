// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SERIES ROUND'S ID COVERS ONLY ITS SERIES AND INDEX (kanban #7024, gap in #3041): the owed scan took the first /round answer whose id
// fitted and put it into the round cache the join reads from, so one seat could set the federation and the stake a later join of that round
// was shown. Here one seat of three serves such a copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRound, forgetRounds, playerFor } from '../src/join.js';
import { findOwedRounds, forgetOwedRounds } from '../src/page-lock.js';
import { pageCurve } from '../src/page-curve.js';
import { signedSeats } from './settled-signed.js';
import { seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n), PERIOD = 900000n, START = 1788201000000n - (1788201000000n % PERIOD);
const TEMPLATE = {
  protocolVersion: 3, networkId: b32(0x4e), configHash: b32(0), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(7),
  simCoreHash: b32(0), startTimeMs: START, entryCloseMs: START, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], seriesPeriodMs: PERIOD, seriesCount: 96,
};
const HONEST = seriesRound(TEMPLATE, 4), ID = toHex(roundId(HONEST)), SEED = b32(0x51);
const FORGED = { ...HONEST, federationId: b32(0x66), stakeMsat: 5000000n, stakeExpiryBlocks: 4000 };
const NODES = ['https://liar.example', 'https://good.example', 'https://other.example'];

/** The three seats' answers: the one round as paid to the player's key; `liar` serves the forged copy, `held` says the series is still served. */
function seats({ liar = null, held = true } = {}) {
  const mine = toHex(refundKeyOf(playerFor({ id: roundId(HONEST) }, { seed: SEED, curve: pageCurve, order: 0 }).pubkey));
  const seat = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/settled') return new Response(JSON.stringify({ since: 0, rounds: [{ id: ID, madeMs: 5, payouts: [mine], refunds: [] }] }));
    if (u.pathname === '/round') return new Response(encodeRoundContract(u.origin === liar ? FORGED : HONEST));
    if (u.pathname === '/series-template' && held) return new Response(seriesLineOf(TEMPLATE));
    return new Response('no', { status: 404 });
  };
  const signed = signedSeats(seat, NODES);
  const scan = (nodes) => findOwedRounds({ seed: SEED, curve: { ...pageCurve }, nodes, fetcher: signed.fetcher, bonded: signed.bonded });
  return { seat, scan };
}
const found = (owed) => owed.map((o) => [o.roundIdHex, o.round.stakeMsat]);

for (const [name, order] of [['the lying seat asked first', NODES], ['an honest seat asked first', [NODES[1], NODES[2], NODES[0]]]]) {
  test(`the owed scan keeps only the round its series derives, ${name}`, async () => {
    forgetRounds(); forgetOwedRounds();
    assert.equal(toHex(roundId(FORGED)), ID);
    const { seat, scan } = seats({ liar: NODES[0] });
    assert.deepEqual(found(await scan(order)), [[ID, HONEST.stakeMsat]]);
    const joined = await fetchRound(ID, NODES, { fetcher: seat });
    assert.equal(joined.contract.stakeMsat, HONEST.stakeMsat);
    assert.equal(toHex(joined.contract.federationId), toHex(HONEST.federationId));
  });
}

test('a round whose series no seat serves any more is still found as owed, and is not kept for a join', async () => {
  forgetRounds(); forgetOwedRounds();
  const { seat, scan } = seats({ held: false });
  assert.deepEqual(found(await scan(NODES)), [[ID, HONEST.stakeMsat]]);
  await assert.rejects(fetchRound(ID, NODES, { fetcher: seat }), /no seat handed the template of its series/);
});
