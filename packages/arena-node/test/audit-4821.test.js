// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4821 (audit wf20 e0 collusion/census #1): the #4470 guard "a key that reaches threshold attestations before block H stops the reseat at that seat"
// keeps only the LAST tip at which the seat saw the key attested (attestedAt.set overwrites, and is memory only). server.js
// earlyReseatWatchTable runs unattestedTable (attestPass -> attestStep with the current tip) right before evaluate, so once the tip is at or
// past H every pass writes at >= H and the guard no longer holds. Chain: one honest member that missed the DKG (restart) signs a FAILED
// STALLED word; two colluding members release their own STALLED words only after block H is mined (or an honest seat restarts after H):
// the healthy, attested table is reseated at every seat, and the members the three words name absent (the honest holders) are left out.
// SAFE (until 2026-12-17): a seat that saw the key at threshold attestations before H (and every pass since) did not reseat.
// kanban #5371, spec ruling #5370 comment 16021 (correcting #4470 13636 (1)(ii) and this card): that stop was each seat's own view and split
// honest seats holding the same words (2026-12-17: 9 of 14 took reseat A, 5 did not). Dropped: f+1 valid STALLED words always reseat at H,
// whatever a seat saw of the old key since; a rare unneeded reseat is the accepted cost (ruling (3)). The cases below now assert the reseat.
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
const ANCHOR = toHex(new Uint8Array(32).fill(0xa8));
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

test('kanban #5371 (ruling 16021): a seat that saw the table key attested before H (and on every pass since) still reseats on f+1 words at H', async () => {
  const secrets = Array.from({ length: 20 }, () => new Uint8Array(randomBytes(32)));
  const keys = secrets.map((s) => schnorr.getPublicKey(s));
  const hex = keys.map(toHex);
  const S = keys.slice(0, 7);               // the table's seating: 0 this honest seat, 1 honest X (missed the DKG), 5 + 6 colluders
  const Shex = S.map(toHex).sort();
  const entries = keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [NEXTBLOCK_GAME_ID],
    roles: ['game', 'settlement'], spent: false }));
  const round = new Round(openStore(':memory:'));
  // this seat is member 0: sign with its own secret
  const meSecret = secrets[0];
  const tip = { h: 100 };
  const hashAt = (h) => toHex(Uint8Array.from(Buffer.from(String(h).padStart(64, '0'), 'hex')));
  const er = createEarlyReseat({ db: round.db, me: keys[0], sign: (d) => schnorr.sign(d, meSecret), verify, fetcher: async () => new Response('none', { status: 404 }),
    seats: () => [], tipHeight: async () => tip.h, blockHashAt: async (h) => (h <= tip.h ? hashAt(h) : null), blockTimeAt: async (h) => h,
    censusEntriesAt: async () => entries, fromMs: 0, log: () => {} });
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: Shex, drawn: S, slots: 7 };
  const holders = Shex;
  const claimPkHex = toHex(b32(0x55));
  // the key formed and is at threshold attestations here, pass after pass, from tip 100 on (server.js unattestedTable, every minute)
  for (const h of [100, 101]) { tip.h = h; assert.equal(er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders, attestedBy: [], attested: true, nowMs: h, tip: h }).attested, true); }
  // honest X (member 1) missed the DKG, its epoch FAILED there: it signs STALLED at tip 100 naming every member it held nothing from
  const honestHonest = [0, 2, 3, 4].map((i) => hex[i]);
  const wordX = makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: Shex, absent: [...honestHonest, hex[5], hex[6]], signer: hex[1] }, (d) => schnorr.sign(d, secrets[1]));
  // the colluders (5, 6) sign theirs at tip 100 too (H = 102) but release them only once block 102 is mined
  const words = [wordX, ...[5, 6].map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: Shex, absent: honestHonest, signer: hex[i] }, (d) => schnorr.sign(d, secrets[i])))];
  // block 102 (= H) is mined; the seat's pass: its attestation watch first (still attested), then the words pulled and evaluated
  tip.h = 102;
  assert.equal(er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders, attestedBy: [], attested: true, nowMs: 102, tip: 102 }).attested, true);
  er.takeWords(words, ctx);
  const e = await er.evaluate(ctx, CONTRACT);
  assert.ok(e.reseated, `f+1 words held, block H mined: no reseat (${JSON.stringify(e)})`);
  assert.equal(e.reseated.H, 102);
});

// shared set-up of the variants below
function setup() {
  const secrets = Array.from({ length: 20 }, () => new Uint8Array(randomBytes(32)));
  const keys = secrets.map((s) => schnorr.getPublicKey(s));
  const hex = keys.map(toHex);
  const entries = keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [NEXTBLOCK_GAME_ID],
    roles: ['game', 'settlement'], spent: false }));
  const round = new Round(openStore(':memory:'));
  const tip = { h: 100 };
  const hashAt = (h) => toHex(Uint8Array.from(Buffer.from(String(h).padStart(64, '0'), 'hex')));
  const make = () => createEarlyReseat({ db: round.db, me: keys[0], sign: (d) => schnorr.sign(d, secrets[0]), verify, fetcher: async () => new Response('none', { status: 404 }),
    seats: () => [], tipHeight: async () => tip.h, blockHashAt: async (h) => (h <= tip.h ? hashAt(h) : null), blockTimeAt: async (h) => h,
    censusEntriesAt: async () => entries, fromMs: 0, log: () => {} });
  const words = (S) => {
    const Shex = S.map(toHex).sort();
    const honest = [0, 2, 3, 4].map((i) => hex[i]);
    return [makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: Shex, absent: [...honest, hex[5], hex[6]], signer: hex[1] }, (d) => schnorr.sign(d, secrets[1])),
      ...[5, 6].map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 0, tip: 100, nodes: Shex, absent: honest, signer: hex[i] }, (d) => schnorr.sign(d, secrets[i])))];
  };
  return { keys, hex, tip, make, words, claimPkHex: toHex(b32(0x55)) };
}

test('kanban #5371 (ruling 16021): a seat restarted after H takes the reseat as every other seat does, whatever it saw of the key before', async () => {
  const { keys, tip, make, words, claimPkHex } = setup();
  const S = keys.slice(0, 7);
  const Shex = S.map(toHex).sort();
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: Shex, drawn: S, slots: 7 };
  let er = make();
  for (const h of [100, 101]) { tip.h = h; er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: true, nowMs: h, tip: h }); }
  tip.h = 102;
  er = make();   // the restart: every in-memory map is gone
  er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: true, nowMs: 102, tip: 102 });
  er.takeWords(words(S), ctx);
  const e = await er.evaluate(ctx, CONTRACT);
  assert.ok(e.reseated, `no reseat after a restart: ${JSON.stringify(e)}`);
  assert.equal(e.reseated.H, 102);
});

test('kanban #5371 (ruling 16021): words of a superseded seating taken while it was the table\'s reseat at H, whatever this seat saw of the current key', async () => {
  const { keys, tip, make, words, claimPkHex } = setup();
  const Sold = keys.slice(0, 7);
  const Snew = [0, 2, 3, 4, 7, 8, 9].map((i) => keys[i]);
  const er = make();
  // the words were taken while the old seating was the table's
  er.takeWords(words(Sold), { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 11, ownNodes: Sold.map(toHex).sort(), drawn: Sold, slots: 7 });
  // the table now runs on the new seating, whose key is at threshold attestations here from tip 100 on
  for (const h of [100, 101, 102]) { tip.h = h; er.attestStep({ anchorHex: ANCHOR, nodes: Snew, keyEpoch: 0, claimPkHex, holders: Snew.map(toHex).sort(), attestedBy: [], attested: true, nowMs: h, tip: h }); }
  const e = await er.evaluate({ anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: Snew.map(toHex).sort(), drawn: Snew, slots: 7 }, CONTRACT);
  assert.ok(e.reseated, `no reseat on the words held: ${JSON.stringify(e)}`);
  assert.equal(e.reseated.H, 102);
});

test('kanban #4821: a key attested only before the words were signed (and not since) still lets the reseat run', async () => {
  const { keys, tip, make, words, claimPkHex } = setup();
  const S = keys.slice(0, 7);
  const Shex = S.map(toHex).sort();
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: Shex, drawn: S, slots: 7 };
  const er = make();
  for (const h of [90, 91]) { tip.h = h; er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: true, nowMs: h, tip: h }); }
  tip.h = 95; er.attestStep({ anchorHex: ANCHOR, nodes: S, keyEpoch: 0, claimPkHex, holders: Shex, attestedBy: [], attested: false, nowMs: 95, tip: 95 });
  tip.h = 102;
  er.takeWords(words(S), ctx);
  const e = await er.evaluate(ctx, CONTRACT);
  assert.ok(e.reseated, `no reseat: ${JSON.stringify(e)}`);
  assert.equal(e.reseated.H, 102);
});
