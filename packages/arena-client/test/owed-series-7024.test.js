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
import { signedSeats, seatSecret } from './settled-signed.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { seriesRound, seriesId } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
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

// the liar's box, under whatever address it is reached
const isLiar = (u) => /^(liar|alias)\.example\.?$/.test(u.hostname);
/** A seat's answer to GET /identity, as server.js gives it: its key over the nonce, and over the nonce and the host it was asked at. */
function identity(u, who) {
  const secret = seatSecret(who), nonce = fromHex(u.searchParams.get('nonce')), at = identityHostKey(u.host);
  return new Response(JSON.stringify({ node: toHex(schnorr.getPublicKey(secret)), sig: toHex(schnorr.sign(identityProofDigest(nonce), secret)),
    at, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, at), secret)) }));
}

/**
 * Seven seats and `days` series of `each` rounds, every round paid to the player's key. `held`: seats that serve the series' templates;
 * `serving`: seats that have the rounds; `lies`: the first seat serves forged terms; `silent`: takes /series-template and never answers.
 */
function net({ days = 1, each = 1, nodes = NODES, held = nodes, serving = nodes, lies = false, silent = null } = {}) {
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
    const u = new URL(url), id = u.searchParams.get('id'), path = u.pathname.slice(u.pathname.lastIndexOf('/'));
    const who = isLiar(u) ? LIAR : u.origin + u.pathname.slice(0, -path.length);
    asked.push(path);
    if (path === '/identity') return identity(u, who);
    if (path === '/settled') return new Response(JSON.stringify({ since: 0, rounds: settled }));
    if (path === '/round' && n.serving.includes(who) && rounds.has(id))
      return new Response(encodeRoundContract(lies && who === LIAR ? forged(rounds.get(id)) : rounds.get(id)));
    if (path === '/series-template') {
      if (who === silent) return new Promise((_, no) => { if (opts.signal) opts.signal.addEventListener('abort', () => no(opts.signal.reason)); });
      if (n.held.includes(who) && templates.has(id)) return new Response(seriesLineOf(templates.get(id)));
    }
    return new Response('no', { status: 404 });
  };
  const signed = signedSeats(n.seat, nodes);
  n.scan = (list = nodes, { census = true } = {}) => findOwedRounds({ seed: SEED, curve: { ...pageCurve }, nodes: list, fetcher: signed.fetcher,
    bonded: census ? signed.bonded : null });
  return n;
}
const reload = () => { forgetRounds(); forgetOwedRounds(); forgetProofs(); };
const stakes = (owed) => [...new Set(owed.map((o) => o.round.stakeMsat))];
const HONEST_STAKE = 100000n;

for (const [name, order] of [['the lying seat asked first', NODES], ['an honest seat asked first', [...HONEST, LIAR]]]) {
  test(`the owed scan keeps only the round its series derives, ${name}`, async () => {
    reload();
    const n = net({ lies: true });
    assert.equal(toHex(roundId(forged(n.rounds.get(n.ids[0])))), n.ids[0]);
    assert.deepEqual(stakes(await n.scan(order)), [HONEST_STAKE]);
    assert.ok(!n.asked.includes('/identity'), 'with a template no seat is asked who it is');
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
  assert.equal(n.asked.filter((p) => p === '/identity').length, NODES.length, 'who the seats are is asked once a scan');
});

test('a template one honest seat holds is found while another is silent', async () => {
  reload();
  const n = net({ held: [HONEST[5]], silent: LIAR, lies: true, each: 3 });
  const owed = await n.scan();
  assert.deepEqual([owed.length, stakes(owed)], [3, [HONEST_STAKE]]);
});

// one box under two addresses, both listed first: two equal copies from it, one seat's word all the same
const ALIASES = { 'another scheme': 'http://liar.example', 'an explicit port': 'https://liar.example:443', 'upper case': 'https://LIAR.example',
  'a trailing dot': 'https://liar.example.', 'a second path': 'https://liar.example/x', 'a second host': 'https://alias.example' };
for (const [name, alias] of Object.entries(ALIASES)) {
  test(`with no template, a seat under ${name} too is still one seat: its forged terms are not taken`, async () => {
    reload();
    const n = net({ held: [], lies: true });
    assert.deepEqual(stakes(await n.scan([LIAR, alias, ...HONEST])), [HONEST_STAKE]);
    reload();
    n.serving = [LIAR, HONEST[0]];
    assert.deepEqual(await n.scan([LIAR, alias, ...HONEST]), []);
  });
}

test('with no template, seats that share one host are seats of their own: every round is found', async () => {
  reload();
  const live = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://live.example/guardian-${i}`);
  const n = net({ nodes: live, held: [], each: 4 });
  assert.equal((await n.scan()).length, 4);
});

test('with no template and no census no seat can be told apart: the round waits', async () => {
  reload();
  const n = net({ held: [] });
  assert.deepEqual(await n.scan(NODES, { census: false }), []);
});
