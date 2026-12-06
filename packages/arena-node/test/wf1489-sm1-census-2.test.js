// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 sm1 census-2 (state-machine audit, find-only): the early reseat keeper's key scope (#4455, early-reseat-seat.js `scopes`) is keyed
// by the settlement member SET alone, not by table. Once table A is reseated to a set S, the seat's Dkg epochOf(S) answers A's scoped base
// for EVERY committee of those members - also table B, whose regular seating is S and whose claim key (plain epoch id of S) is already
// formed and holds paid locks. At that seat B's key vanishes: signerNodeFor(S) / epochFor(S, { claimPk }) find no share, so B's locks
// cannot settle by it (back by expiry only) and its next rounds make a key under A's scope that seats without A's reseat do not share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { epochId } from '../../arena-protocol/src/dkg.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const GAME = new Uint8Array(32).fill(0x3b);
const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };
const b32 = (n) => new Uint8Array(32).fill(n);
const TABLE_A = toHex(b32(0xa7));
const verify = (s, m, k) => schnorr.verify(s, m, k);
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 40,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};
const census = (keys) => keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [GAME], roles: ['game', 'settlement'], spent: false }));

test('wf1489 sm1 census-2: table A reseated to members S takes table B\'s formed claim key of the same members away at that seat', async () => {
  const size = 10;
  const clock = { now: 1_000_000 };
  const seats = [];
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const { dkg: d } = seats[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') { const a = await d.answerProposal(epoch, String(o.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-attempts') { const a = d.attemptsBytes(epoch); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-agreement') { const a = d.agreementBytes(epoch); return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 }); }
    return new Response('no such door', { status: 404 });
  };
  let keys = [];
  for (let i = 0; i < size; i++) {
    const round = new Round(openStore(':memory:'));
    const er = createEarlyReseat({ db: round.db, me: round.pubkey, sign: (d) => schnorr.sign(d, round.identity.secret), verify,
      fetcher: async () => new Response('none', { status: 404 }), seats: () => [],
      tipHeight: async () => 108, blockHashAt: async (h) => (h <= 108 ? toHex(b32(h & 0xff)) : null), blockTimeAt: null,
      censusEntriesAt: async () => census(keys), log: () => {} });
    const dkg = new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE,
      now: () => clock.now, epochOf: (nodes) => er.epochOf(nodes), plainEpochOf: (nodes) => epochId(nodes) });   // kanban #4463: wired as server.js
    seats.push({ round, er, dkg });
  }
  keys = seats.map((s) => s.round.pubkey);
  // the census: S = nodes 0-6 and X = nodes 7-9
  const Sidx = [0, 1, 2, 3, 4, 5, 6];
  const S = Sidx.map((i) => keys[i]);
  const peersOf = (i, members) => members.filter((j) => j !== i).map((j) => `http://n${j}`);
  // TABLE B is seated S (its regular seating): its claim key forms among the seven (plain epoch id of S)
  for (let s = 0; s < 3; s++) { for (const i of Sidx) await seats[i].dkg.run(S, peersOf(i, Sidx), K5); clock.now += 1000; }
  clock.now += DEADLINE;
  for (let s = 0; s < 12 && !Sidx.every((i) => seats[i].dkg.signerNodeFor(S).ok); s++) {
    for (const i of Sidx) await seats[i].dkg.run(S, peersOf(i, Sidx), K5);
    for (const i of Sidx) await seats[i].dkg.run(S, peersOf(i, Sidx), K5);
    clock.now += WINDOW / 2;
  }
  const before = seats[0].dkg.signerNodeFor(S);
  assert.equal(before.ok, true, before.why);
  const claimPkB = before.pool.groupPublicKey;

  // TABLE A (another table of the game) is seated X + nodes 0-3; X never takes part, so A's epoch fails and nodes 0, 1, 2 sign STALLED
  const Aidx = [7, 8, 9, 0, 1, 2, 3];
  const Anodes = Aidx.map((i) => toHex(keys[i])).sort();
  const absent = [7, 8, 9].map((i) => toHex(keys[i]));
  const words = [0, 1, 2].map((i) => makeStalled({ anchor: TABLE_A, keyEpoch: 0, tip: 108, nodes: Anodes, absent, signer: keys[i] },
    (d) => schnorr.sign(d, seats[i].round.identity.secret)));
  const ctx = { anchorHex: TABLE_A, seriesId: b32(3), roundIndex: 12, ownNodes: Anodes, drawn: Aidx.map((i) => keys[i]), slots: 7 };
  const er0 = seats[0].er;
  er0.takeWords(words, ctx);
  const e = await er0.evaluate(ctx, CONTRACT);
  assert.ok(e.reseated, e.why);
  assert.deepEqual([...e.reseated.seated.settlement].sort(), S.map(toHex).sort(), 'A is reseated to exactly the members of B');

  // TABLE B's key at seat 0 after A's reseat
  const after = seats[0].dkg.signerNodeFor(S);
  const byPk = seats[0].dkg.epochFor(S, { claimPk: claimPkB });
  console.log(`  FACTS: B's key ${toHex(claimPkB).slice(0, 16)} before: held; after A's reseat: signerNodeFor ${after.ok ? 'ok' : after.why}; epochFor(claimPk) ${byPk.ok ? 'ok' : byPk.why}`);
  assert.equal(byPk.ok, true, 'a lock made to table B\'s formed claim key can no longer settle by it at this seat');
  assert.equal(after.ok, true, 'table B lost its claim key share at the seat that holds table A\'s reseat');
});
