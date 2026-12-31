// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWED SCAN WITHOUT A CENSUS, AND WITH A SILENT SEAT (kanban #7858, #7859): a series round whose template no seat hands any more is taken by the votes of several seats. Without a checked
// census one box's addresses were as many seats; and one seat that took the template's question and never answered cost every series 8 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetRounds, playerFor } from '../src/join.js';
import { findOwedRounds, forgetOwedRounds } from '../src/page-lock.js';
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
const isLiar = (u) => u.hostname === 'liar.example';
/** A seat's answer to GET /identity, as server.js gives it: its key over the nonce, and over the nonce and the host it was asked at. */
function identity(u, who) {
  const secret = seatSecret(who), nonce = fromHex(u.searchParams.get('nonce')), at = identityHostKey(u.host);
  return new Response(JSON.stringify({ node: toHex(schnorr.getPublicKey(secret)), sig: toHex(schnorr.sign(identityProofDigest(nonce), secret)),
    at, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, at), secret)) }));
}

/**
 * Seven seats and `days` series of `each` rounds, every round paid to the player's key. `held`: seats that serve the series' templates;
 * `serving`: seats that have the rounds; `lies`: the first seat serves forged terms; `silent`: takes /series-template and never answers;
 * `liars`: more seats that serve them; `slow`: how long a seat takes to answer it, in ms (host -> ms).
 */
function net({ days = 1, each = 1, nodes = NODES, held = nodes, serving = nodes, lies = false, silent = null, slow = {}, liars = [] } = {}) {
  const templates = new Map(), rounds = new Map();
  for (let day = 0; day < days; day++) {
    const template = templateOfDay(day);
    templates.set(toHex(seriesId(template)), template);
    for (let i = 0; i < each; i++) { const r = seriesRound(template, i); rounds.set(toHex(roundId(r)), r); }
  }
  const settled = [...rounds].map(([id, r], k) => ({ id, madeMs: 5 + k, refunds: [],
    payouts: [toHex(refundKeyOf(playerFor({ id: roundId(r) }, { seed: SEED, curve: pageCurve, order: 0 }).pubkey))] }));
  const n = { votes: 0 };
  n.seat = async (url, opts = {}) => {
    const u = new URL(url), id = u.searchParams.get('id'), path = u.pathname.slice(u.pathname.lastIndexOf('/'));
    const who = isLiar(u) ? LIAR : u.origin + u.pathname.slice(0, -path.length);
    if (path === '/identity') return identity(u, who);
    if (path === '/settled') return new Response(JSON.stringify({ since: 0, rounds: settled }));
    if (path === '/round') n.votes += 1;
    if (path === '/round' && serving.includes(who) && rounds.has(id))
      return new Response(encodeRoundContract(lies && (who === LIAR || liars.includes(who) || who.startsWith('https://box.example')) ? forged(rounds.get(id)) : rounds.get(id)));
    if (path === '/series-template') {
      if (who === silent) return new Promise((_, no) => { if (opts.signal) opts.signal.addEventListener('abort', () => no(opts.signal.reason)); });
      if (slow[who]) await new Promise((go) => setTimeout(go, slow[who]));
      if (held.includes(who) && templates.has(id)) return new Response(seriesLineOf(templates.get(id)));
    }
    return new Response('no', { status: 404 });
  };
  const signed = signedSeats(n.seat, nodes);
  n.scan = () => findOwedRounds({ seed: SEED, curve: { ...pageCurve }, nodes, fetcher: signed.fetcher, bonded: signed.bonded });
  return n;
}
const reload = () => { forgetRounds(); forgetOwedRounds(); forgetProofs(); };
const stakes = (owed) => [...new Set(owed.map((o) => o.round.stakeMsat))];
const HONEST_STAKE = 100000n;

const BOX = Array.from({ length: 8 }, (_, i) => `https://box.example/${i}`), CROWD = [...BOX, ...HONEST];
/** The scan over a box of eight addresses, each signing with a key of its own, and six seats of the census. */
const crowd = (n, census) => findOwedRounds({ seed: SEED, curve: { ...pageCurve }, nodes: CROWD, fetcher: signedSeats(n.seat, CROWD).fetcher, bonded: census ? signedSeats(n.seat, HONEST).bonded : null });

test('no census, no template: eight addresses of one box decide nothing, the round is left for the next scan - which finds it with a census', async () => {
  reload(); const n = net({ held: [], lies: true, nodes: CROWD });
  assert.deepEqual(stakes(await crowd(n, false)), []);
  assert.deepEqual(stakes(await crowd(n, true)), [HONEST_STAKE]);
});
test('no census, but one seat still holds the template: the round is found as before', async () => {
  reload(); const n = net({ held: [HONEST[5]], lies: true, nodes: CROWD });
  assert.deepEqual(stakes(await crowd(n, false)), [HONEST_STAKE]);
});
let used = 0;
/** Seven seats no test asked before: join.js remembers for 30 s which one was silent, and asks it last. */
const fresh = () => { used += 1; return NODES.map((_, i) => `https://s${i}.net${used}.example`); };
for (const place of [0, 3, 5]) test(`seat ${place + 1} of seven silent on the template: 12 series of 2 are all found, not 8 s for each`, { timeout: 100000 }, async () => {
  reload(); const nodes = fresh(), n = net({ nodes, held: [], days: 12, each: 2, silent: nodes[place] }), at = Date.now(), got = await n.scan(), ms = Date.now() - at;
  assert.equal(got.length, 24); assert.deepEqual(stakes(got), [HONEST_STAKE]); assert.ok(ms < 10000, `took ${ms} ms`);
});
test('the only seat with the template is slow, and too few seats have the round for a vote: it is waited for, and the round is found', { timeout: 60000 }, async () => {
  reload(); const n = net({ held: [HONEST[5]], serving: HONEST.slice(4), slow: { [HONEST[5]]: 4000 } });
  assert.deepEqual(stakes(await n.scan()), [HONEST_STAKE]);
});
test('no vote while a seat is still to be asked for the template: the last of seven holds it, the first is silent', { timeout: 60000 }, async () => {
  reload(); const nodes = fresh(), n = net({ nodes, held: [nodes[6]], silent: nodes[0] });
  assert.deepEqual(stakes(await n.scan()), [HONEST_STAKE]); assert.equal(n.votes, 1, 'the round is read once');
});
test('no vote while a seat was asked less than a second ago: the first says no late, the last holds the template', { timeout: 60000 }, async () => {
  reload(); const nodes = fresh(), n = net({ nodes, held: [nodes[6]], slow: { [nodes[0]]: 2400, [nodes[6]]: 800 } });
  assert.deepEqual(stakes(await n.scan()), [HONEST_STAKE]); assert.equal(n.votes, 1, 'the round is read once');
});
test('votes that agree on nothing are read once, not again when the silent seat is given up', { timeout: 60000 }, async () => {
  reload(); const nodes = fresh(), n = net({ nodes, held: [], serving: nodes.slice(5), silent: nodes[0] });
  assert.deepEqual(await n.scan(), []); assert.ok(n.votes <= 14, `${n.votes} reads of the round`);
});
for (const place of [0, 3, 6]) test(`three of seven seats lie and one honest seat has the round: the slow holder of the template at place ${place + 1} is waited for`, { timeout: 60000 }, async () => {
  reload(); const nodes = fresh(), others = nodes.filter((_, i) => i !== place), liars = others.slice(0, 3);
  const n = net({ nodes, held: [nodes[place]], slow: { [nodes[place]]: 4000 }, lies: true, liars, serving: [...liars, others[3]] });
  assert.deepEqual(stakes(await n.scan()), [HONEST_STAKE]);
});
