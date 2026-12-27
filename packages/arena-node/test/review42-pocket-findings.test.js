// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Independent review of F4/F2/#5239 at 08eae3c325: each test is red at that head and names a finding.
// Since the fixes (kanban #5247): a pocket ticket signs its issue time (spec ruling #5226 comment 15743), so the tickets below name one; F4's
// gossip of a ticket of no round is refused at the door (it was taken at 08eae3c325).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk, pocketTicketHeard, pocketTicketRateLimit, POCKET_RATE_CALLERS_MAX } from '../src/pocket-door.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest, slashClaimStands, slashPayoutDue } from '../../arena-protocol/src/served-file.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1_800_000_000_000;
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const HOSTER = key(90);

// ---- F1: in-order payout pays one claim key twice when a later claim names an earlier atMs ----
const T0 = 1_900_000_000_000;
const SLASH = { id: 'ab'.repeat(32), node: toHex(HOSTER.pk), offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0 };
const ck = key(61);
const claimOf = (id, player, atMs) => {
  const payTo = '5120' + 'ee'.repeat(32);
  return { ticket: { id, hoster: toHex(HOSTER.pk), round: 'cd'.repeat(32), player: toHex(ck.pk), amountMsat: 1_000_000n, issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3, claimKey: toHex(key(player).pk) },   // ruling 16257: the player key claims
    payTo, atMs, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), ck.sk)) };
};
test('F1 in-order: a claim key paid in batch 1 is not paid again by a second ticket claimed later with an earlier atMs', () => {
  const x = claimOf('tX', 31, T0 + 100);
  const first = slashPayoutDue({ slash: SLASH, claims: [x], escrowMsat: 5_000_000n, nowMs: T0 + 200, verify });
  assert.deepEqual(first.due.map((d) => d.ticket), ['tX']);
  // tX is paid on chain; then a claim on another ticket of the same claim key arrives, its atMs (unsigned, server.js takeSlashClaim) set to T0 + 1
  const y = claimOf('tY', 32, T0 + 1);
  const second = slashPayoutDue({ slash: SLASH, claims: [x, y], escrowMsat: 4_000_000n, paid: ['tX'], nowMs: T0 + 300, verify });
  assert.deepEqual(second.due.map((d) => d.ticket), [], 'one claim per claim key: tY must not be paid after tX was');
});

// ---- F2: the tier limit is never applied on the seat's real claim path: the ticket the server builds carries no issue time ----
test('F2 a ticket signed after the offence stands as server.js servedFileTicket shapes it (no issuedMs, no signedMs)', () => {
  const offenceMs = T0 - 10 * 24 * 3600e3;   // the offence time is the slashed node's own signed time
  // the shape server.js:8577 returns: id, hoster, round, player, amountMsat, expiryMs, claimKey - nothing about when the seats signed it
  const t = { id: 't-after', hoster: toHex(HOSTER.pk), round: 'cd'.repeat(32), player: toHex(key(33).pk), amountMsat: 1_000_000n, expiryMs: T0 - 3600e3, claimKey: toHex(ck.pk) };
  const payTo = '5120' + 'ee'.repeat(32);
  const st = slashClaimStands({ claim: { ticket: t, payTo, atMs: T0 + 1, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), ck.sk)) },
    slash: { ...SLASH, offenceMs }, verify });
  // the ticket was signed 9 days after the offence (its round opened then); the claim path cannot tell, so it stands
  assert.equal(st.ok, false, 'only a ticket live at the offence counts (#5226 tier limit) - but nothing on the claim path says when it was signed');
});

// ---- F3: the per-(hoster, round) cap counts an entered player's ticket and the entry both ----
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
test('F3 an honest player is refused "host full" while the round still has free entries (entries held and their tickets counted twice)', () => {
  const r = new Round(openStore(':memory:'), () => NOW);
  Object.defineProperty(r, 'pubkey', { value: SEATS[2].pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract), cap = pocketCapMsat(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: 10_000_000_000n }] };
  const ask = (n) => {
    const p = { sk: new Uint8Array(32).fill(0).map((_, i) => (i === 0 ? 7 : i === 1 ? (n >> 8) + 1 : i === 2 ? (n & 255) + 1 : 3)) }; p.pk = schnorr.getPublicKey(p.sk);
    const t = { hoster: HOSTER.pk, round: rid, player: p.pk, claimKey: p.pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };
    return pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), p.sk)) }, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, SEATS[2].sk) });
  };
  for (let n = 0; n < 128; n++) assert.equal(ask(n).status, 200, `ticket ${n}`);
  // the 128 players entered with their pockets: the round (one lock set, 256 entries) holds 128 entries and has 128 free
  r.entriesOf = () => Array.from({ length: 128 }, () => ({}));
  assert.equal(r.pocketRoomOf(rid), 128);
  const got = ask(200);
  assert.equal(got.status, 200, `the 129th player is refused with 128 free entries: ${got.body.why}`);
});

// ---- F4: two census keys gossip one made-up ticket and every seat calls an honest hoster full ----
test('F4 a gossiped ticket of no real round, any amount, blocks an honest hoster at every seat', () => {
  const r = new Round(openStore(':memory:'), () => NOW);
  Object.defineProperty(r, 'pubkey', { value: SEATS[2].pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract), cap = pocketCapMsat(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const E1 = key(201), E2 = key(202);   // two bonded census nodes, on no committee with the hoster
  const census = new Set([HOSTER, E1, E2, ...SEATS].map((k) => toHex(k.pk)));
  const fake = { hoster: HOSTER.pk, round: new Uint8Array(32).fill(9), player: key(203).pk, claimKey: key(203).pk, amountMsat: 1n << 60n, expiryMs: BigInt(NOW + 6 * 24 * 3600e3), issuedMs: BigInt(NOW) };
  // refused at the door: no round contract travels with it, so no round, no committee seat, no amount ceiling (kanban #5247)
  for (const e of [E1, E2]) assert.equal(pocketTicketHeard({ ticket: pocketTicketToJson(fake), seat: toHex(e.pk), sig: toHex(schnorr.sign(pocketTicketId(fake), e.sk)) },
    { round: r, isCensusKey: (h) => census.has(h), verify }).status, 409);
  // and with this round's contract it is still refused: E1 and E2 sit on no seat of it, and its amount is not the round's
  for (const e of [E1, E2]) assert.equal(pocketTicketHeard({ ticket: pocketTicketToJson({ ...fake, round: rid }), seat: toHex(e.pk), sig: toHex(schnorr.sign(pocketTicketId({ ...fake, round: rid }), e.sk)), contract: toHex(bytes) },
    { round: r, isCensusKey: (h) => census.has(h), verify }).status, 409);
  const p = key(150);
  const t = { hoster: HOSTER.pk, round: rid, player: p.pk, claimKey: key(151).pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };
  const got = pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), p.sk)) },
    { round: r, censusFor: () => ({ ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: 5_000n }] }), sign: (d) => schnorr.sign(d, SEATS[2].sk) });
  assert.equal(got.status, 200, `an honest player at an honest hoster: ${got.body.why}`);
});

// ---- F5: the door's rate limit per address is bypassed by IPv6 addresses of one /64, and its map is not bounded ----
test('F5 one caller with a /64 is held to the per-address limit', () => {
  const rl = pocketTicketRateLimit('1', { now: () => NOW });
  assert.equal(rl.allow('2001:db8:1:2::1'), true);
  assert.equal(rl.allow('2001:db8:1:2::1'), false);
  assert.equal(rl.allow('2001:db8:1:2::2'), false, 'the next address of the same /64 is the same caller');
});
test('F5 30,000 fresh addresses in one minute cost linear work (the 10,000 bound holds)', () => {
  // judged by the processor time of the loop, which nothing else on this thread runs in, and by the least of three (kanban #7739)
  let least = Infinity;
  for (let k = 0; k < 3; k++) {
    const rl = pocketTicketRateLimit('60', { now: () => NOW });
    const from = process.threadCpuUsage();
    // each in a /64 of its own: the addresses of one /64 are one caller
    for (let i = 0; i < 30000; i++) rl.allow(`2001:db8:${i.toString(16)}:1::1`);
    const used = process.threadCpuUsage(from);
    least = Math.min(least, Math.round((used.user + used.system) / 1000));
    assert.equal(rl.size, POCKET_RATE_CALLERS_MAX, 'the map keeps the newest callers and no more');
  }
  console.log(`F5 measured: 30,000 asks used ${least} ms of processor time`);
  assert.ok(least < 500, `30,000 asks used ${least} ms of processor time: every ask past 10,000 walks the whole map, which never shrinks while its entries are fresh`);
});
