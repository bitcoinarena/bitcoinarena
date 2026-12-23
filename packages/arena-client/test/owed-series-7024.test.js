// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SERIES ROUND'S ID COVERS ONLY ITS SERIES AND INDEX (kanban #7024, gap in #3041): the owed scan took the first /round answer whose id
// fitted and put it into the round cache the join reads from, so one seat could set the federation and the stake a later join of that round
// was shown. Here one seat of three serves such a copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRound, forgetRounds, playerFor } from '../src/join.js';
import { findOwedRounds, forgetOwedRounds, saveCollect, savedCollects } from '../src/page-lock.js';
import { pageCurve } from '../src/page-curve.js';
import { signedSeats } from './settled-signed.js';
import { seriesRound, seriesId } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n), PERIOD = 900000n, START = 1788201000000n - (1788201000000n % PERIOD);
/** A day's series, `day` days back: every day is a series of its own. */
const templateOfDay = (day) => ({
  protocolVersion: 3, networkId: b32(0x4e), configHash: b32(0), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(7),
  simCoreHash: b32(0), startTimeMs: START - BigInt(day) * 86400000n, entryCloseMs: START - BigInt(day) * 86400000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
  publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840,
  corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [], seriesPeriodMs: PERIOD, seriesCount: 96,
});
const SEED = b32(0x51);
const NODES = ['liar', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6'].map((x) => `https://${x}.example`);
const [LIAR, ...HONEST] = NODES;
const forged = (round) => ({ ...round, federationId: b32(0x66), stakeMsat: 5000000n, stakeExpiryBlocks: 4000 });

/**
 * Seven seats and `days` series of `each` rounds, every round paid to the player's key. `held`: seats that serve the series' templates;
 * `serving`: seats that have the rounds; `lies`: the first seat serves forged terms; `silent`: takes /series-template and never answers.
 */
function net({ days = 1, each = 1, held = NODES, serving = NODES, lies = false, silent = null } = {}) {
  const templates = new Map(), rounds = new Map();
  for (let day = 0; day < days; day++) {
    const template = templateOfDay(day);
    templates.set(toHex(seriesId(template)), template);
    for (let i = 0; i < each; i++) { const r = seriesRound(template, i); rounds.set(toHex(roundId(r)), r); }
  }
  const settled = [...rounds].map(([id, r], k) => ({ id, madeMs: 5 + k, refunds: [],
    payouts: [toHex(refundKeyOf(playerFor({ id: roundId(r) }, { seed: SEED, curve: pageCurve, order: 0 }).pubkey))] }));
  const asked = [];
  const n = { ids: [...rounds.keys()], rounds, asked, held, serving };
  n.seat = async (url, opts = {}) => {
    const u = new URL(url), id = u.searchParams.get('id');
    asked.push(u.pathname);
    if (u.pathname === '/settled') return new Response(JSON.stringify({ since: 0, rounds: settled }));
    if (u.pathname === '/round' && n.serving.includes(u.origin) && rounds.has(id))
      return new Response(encodeRoundContract(lies && u.origin === LIAR ? forged(rounds.get(id)) : rounds.get(id)));
    if (u.pathname === '/series-template') {
      if (u.origin === silent) return new Promise((_, no) => { if (opts.signal) opts.signal.addEventListener('abort', () => no(opts.signal.reason)); });
      if (n.held.includes(u.origin) && templates.has(id)) return new Response(seriesLineOf(templates.get(id)));
    }
    return new Response('no', { status: 404 });
  };
  const signed = signedSeats(n.seat, NODES);
  n.scan = (nodes = NODES) => findOwedRounds({ seed: SEED, curve: { ...pageCurve }, nodes, fetcher: signed.fetcher, bonded: signed.bonded });
  return n;
}
const reload = () => { forgetRounds(); forgetOwedRounds(); };
const stakes = (owed) => [...new Set(owed.map((o) => o.round.stakeMsat))];
const HONEST_STAKE = 100000n;

for (const [name, order] of [['the lying seat asked first', NODES], ['an honest seat asked first', [...HONEST, LIAR]]]) {
  test(`the owed scan keeps only the round its series derives, ${name}`, async () => {
    reload();
    const n = net({ lies: true });
    assert.equal(toHex(roundId(forged(n.rounds.get(n.ids[0])))), n.ids[0]);
    assert.deepEqual(stakes(await n.scan(order)), [HONEST_STAKE]);
    const joined = await fetchRound(n.ids[0], NODES, { fetcher: n.seat });
    assert.equal(joined.contract.stakeMsat, HONEST_STAKE);
    assert.equal(toHex(joined.contract.federationId), toHex(TEST_FEDERATION_ID));
  });
}

test('a round whose series no seat serves any more is still found as owed, and is not kept for a join', async () => {
  reload();
  const n = net({ held: [] });
  assert.equal((await n.scan()).length, 1);
  await assert.rejects(fetchRound(n.ids[0], NODES, { fetcher: n.seat }), /no seat handed the template of its series/);
});

test('with no template, forged terms are not taken: what the page records is right after a reload', async () => {
  reload();
  const n = net({ held: [], lies: true });
  const [owed] = await n.scan();
  assert.equal(owed.round.stakeMsat, HONEST_STAKE);
  // as the page records a find (index.html findTheRoundsOwed), then a reload: the record is all that says the round's terms
  const kept = new Map();
  const storage = { get length() { return kept.size; }, key: (i) => [...kept.keys()][i] ?? null, getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  saveCollect(storage, { roundIdHex: owed.roundIdHex, round: owed.round, invite: 'fed11invite', nodes: NODES, seed: SEED });
  reload();
  const [record] = savedCollects(storage, { seed: SEED });
  assert.equal(toHex(record.round.federationId), toHex(TEST_FEDERATION_ID));
});

test('with no template, one seat\'s word is not taken: the round is left for a later scan', async () => {
  reload();
  const n = net({ held: [], lies: true, serving: [LIAR, HONEST[0]] });   // two seats, two different terms
  assert.deepEqual(await n.scan(), []);
  reload();
  n.serving = [HONEST[0]];
  assert.deepEqual(await n.scan(), []);
  reload();
  n.serving = [HONEST[0], HONEST[1]];
  assert.deepEqual(stakes(await n.scan()), [HONEST_STAKE]);
});

test('a seat silent on the template hides no round: one lookup a series, and it is waited for once', async () => {
  reload();
  const n = net({ held: [], days: 12, each: 2, silent: LIAR });
  const from = Date.now();
  assert.equal((await n.scan()).length, 24);
  // one bound of 2 s once, not one a series (12 series, 4 reads at a time) or one a round
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
  assert.ok(n.asked.filter((p) => p === '/series-template').length <= 12 * NODES.length);
});

test('a template one honest seat holds is found while another is silent', async () => {
  reload();
  const n = net({ held: [HONEST[5]], silent: LIAR, lies: true, each: 3 });
  const owed = await n.scan();
  assert.deepEqual([owed.length, stakes(owed)], [3, [HONEST_STAKE]]);
});
