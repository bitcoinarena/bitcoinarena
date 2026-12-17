// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5371 (spec ruling #5370 comment 16021, correcting #4470 13636 (1)(ii) and #4821): live 2026-12-17, RPS v19 table 3141a210 - two
// members signed STALLED (unattested) words at tip 166847 (H 166848); five seats saw the key reach threshold attestations between the words'
// tip and H and stopped ("no early reseat (kanban #4470, #4821)"), nine took reseat A. Each seat's own GET /claim-key view decided, so honest
// seats holding the same words split, and every later reseat of the table forked from there. Ruled (a): f+1 valid STALLED words always
// reseat at their H, whatever a seat saw of the old key since; "the key is fine" counts only when a member would sign its word.
// Here: seven in-memory seats, the table's seating; three of them sign STALLED words at tip 100 (H 102); four seats see the old key at
// threshold attestations at tip 101 (after the words, before H), three never do. Every seat must keep the same reseat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x3b);
const b32 = (n) => new Uint8Array(32).fill(n);
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ANCHOR = toHex(new Uint8Array(32).fill(0xa9));
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

test('kanban #5371: seven seats holding the same f+1 STALLED words all keep the same reseat at H, though four saw the old key attested before H', async () => {
  const secrets = Array.from({ length: 20 }, () => new Uint8Array(randomBytes(32)));
  const keys = secrets.map((s) => schnorr.getPublicKey(s));
  const hex = keys.map(toHex);
  const entries = keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [NEXTBLOCK_GAME_ID],
    roles: ['game', 'settlement'], spent: false }));
  const S = keys.slice(0, 7);                  // the table's seating = the seven seats
  const Shex = S.map(toHex).sort();
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: Shex, drawn: S, slots: 7 };
  const hashAt = (h) => toHex(Uint8Array.from(Buffer.from(String(h).padStart(64, '0'), 'hex')));
  const seats = S.map((_, i) => {
    const tip = { h: 100 };
    const er = createEarlyReseat({ db: new Round(openStore(':memory:')).db, me: keys[i], sign: (d) => schnorr.sign(d, secrets[i]), verify,
      fetcher: async () => new Response('none', { status: 404 }), seats: () => [], tipHeight: async () => tip.h,
      blockHashAt: async (h) => (h <= tip.h ? hashAt(h) : null), blockTimeAt: async (h) => h, censusEntriesAt: async () => entries, fromMs: 0, log: () => {} });
    return { tip, er };
  });
  // members 4, 5, 6 waited 30 minutes below threshold attestations and sign STALLED (unattested) at tip 100, naming holder 3 absent (it
  // never attested to them): f = 2 of 7, so three words trigger; H = 102
  const words = [4, 5, 6].map((i) => Object.assign(makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: Shex, absent: [hex[3]], signer: hex[i] },
    (d) => schnorr.sign(d, secrets[i])), { kind: 'unattested' }));
  // the split view: seats 0-3 see the old key at threshold attestations at tip 101 (after the words, before H); seats 4-6 never do
  const claimPkHex = toHex(b32(0x55));
  for (const i of [0, 1, 2, 3]) {
    seats[i].tip.h = 101;
    assert.equal(seats[i].er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: Shex, attested: true, nowMs: 101, tip: 101 }).attested, true);
  }
  // block H = 102 is mined at every seat; each holds the same three words and evaluates (its watch pass first, as server.js runs it)
  const got = [];
  for (const [i, s] of seats.entries()) {
    s.tip.h = 102;
    if (i <= 3) s.er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: Shex, attested: true, nowMs: 102, tip: 102 });
    s.er.takeWords(words, ctx);
    const e = await s.er.evaluate(ctx, CONTRACT);
    got.push(e.reseated ? { H: e.reseated.H, excluded: e.reseated.excluded, seated: e.reseated.seated.settlement.map(toHex).sort() } : { none: e.why || 'none' });
  }
  const took = got.map((g, i) => (g.H ? i : null)).filter((i) => i !== null);
  assert.deepEqual(took, [0, 1, 2, 3, 4, 5, 6], `seats that kept the reseat: ${took.join(',')}; the others: ${JSON.stringify(got.filter((g) => !g.H))}`);
  for (const g of got) assert.deepEqual(g, got[0], 'one reseat at every seat: same H, same exclusions, same seating');
  assert.equal(got[0].H, 102);
  assert.deepEqual(got[0].excluded, [hex[3]]);
  for (const [i, s] of seats.entries()) assert.equal(s.er.reseatsOf(ANCHOR).length, 1, `seat ${i} holds one reseat`);
});

test('kanban #5371 (ruling 16021 (4)): a member whose key reaches threshold attestations before its 30 minutes are up signs no word', async () => {
  const secrets = Array.from({ length: 8 }, () => new Uint8Array(randomBytes(32)));
  const keys = secrets.map((s) => schnorr.getPublicKey(s));
  const S = keys.slice(0, 7);
  const Shex = S.map(toHex).sort();
  const er = createEarlyReseat({ db: new Round(openStore(':memory:')).db, me: keys[0], sign: (d) => schnorr.sign(d, secrets[0]), verify,
    fetcher: async () => new Response('none', { status: 404 }), seats: () => [], tipHeight: async () => 100, shortMs: 30 * 60000, log: () => {} });
  const claimPkHex = toHex(b32(0x56));
  const MIN = 60000;
  for (let m = 0; m < 29; m++) assert.ok(er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: false, nowMs: m * MIN }).short !== undefined);
  assert.equal(er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: Shex, attested: true, nowMs: 29 * MIN }).attested, true);
  const after = er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: false, nowMs: 31 * MIN });
  assert.equal(after.stall, undefined, 'the watch starts again after the attested pass: no word at minute 31');
  assert.equal(er.wordsOf(ANCHOR).length, 0);
});
