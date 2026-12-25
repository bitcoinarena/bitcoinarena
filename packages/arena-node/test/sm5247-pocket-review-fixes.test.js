// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FIXES OF THE PROTOCOL 42 POCKET REVIEW (kanban #5247; findings on #5226 and #5227), and the rulings they build:
// - spec ruling #5226 comment 15743: the ticket signs its ISSUE TIME (each seat refuses one more than 2 minutes off its clock); a claim counts only
//   if issue <= T < expiry, T the node's signed offence time clamped to the median time of the SLASH marker's block;
// - spec ruling #5227 comment 15744: the per-(hoster, round) cap is the round's WHOLE entry capacity x the pocket amount;
// - one claim order at every seat (ticket id breaks a tie), heard rows checked against their round and pruned, the probe sees every hoster.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk, pocketTicketHeard } from '../src/pocket-door.js';
import { pocketProbePass } from '../src/pocket-probe.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson, POCKET_ISSUE_SKEW_MS } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest, slashClaimStands, slashPayoutDue, slashOffenceT } from '../../arena-protocol/src/served-file.js';
import { LOCK_SET_MAX_ENTRIES } from '../../arena-protocol/src/lock-set.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1_800_000_000_000;
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const HOSTER = key(90);
const DAY = 24 * 3600e3;

// ---- ruling 15743: the claim rule on the issue time and the clamped offence time ----
const T0 = 1_900_000_000_000;
const ck = key(61);
const claimOn = (slash, ticket) => {
  const payTo = '5120' + 'ee'.repeat(32);
  return { ticket: { hoster: toHex(HOSTER.pk), round: 'cd'.repeat(32), player: toHex(ck.pk), amountMsat: 1_000_000n, claimKey: toHex(ck.pk), id: 'tA', ...ticket },   // ruling 16257: the player key claims
    payTo, atMs: T0 + 10, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: slash.id, payTo }), ck.sk)) };
};
const SLASH = { id: 'ab'.repeat(32), node: toHex(HOSTER.pk), offenceMs: T0 - 3600e3, markerMs: T0 - 600e3, slashMs: T0, confirmedMs: T0 };

test('#5247 15743: a node that dates its offence 30 days back - every ticket issued after that time is refused', () => {
  const slash = { ...SLASH, offenceMs: T0 - 30 * DAY };
  const after = slashClaimStands({ claim: claimOn(slash, { issuedMs: T0 - 29 * DAY, expiryMs: T0 + 3600e3 }), slash, verify });
  assert.equal(after.ok, false, 'issued after T');
  const before = slashClaimStands({ claim: claimOn(slash, { issuedMs: T0 - 31 * DAY, expiryMs: T0 - 29 * DAY }), slash, verify });
  assert.equal(before.ok, true, `issued before T and running at T: ${before.why}`);
});

test('#5247 15743: a ticket issued before T and unexpired at T is paid; one expired at T or with no issue time is not', () => {
  const ok = slashClaimStands({ claim: claimOn(SLASH, { issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3 }), slash: SLASH, verify });
  assert.equal(ok.ok, true, ok.why);
  const due = slashPayoutDue({ slash: SLASH, claims: [claimOn(SLASH, { issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3 })], escrowMsat: 5_000_000n, nowMs: T0 + 100, verify });
  assert.deepEqual(due.due.map((d) => d.ticket), ['tA']);
  assert.equal(slashClaimStands({ claim: claimOn(SLASH, { issuedMs: T0 - 7200e3, expiryMs: SLASH.offenceMs }), slash: SLASH, verify }).ok, false, 'expiry == T: not running after T');
  assert.equal(slashClaimStands({ claim: claimOn(SLASH, { expiryMs: T0 + 3600e3 }), slash: SLASH, verify }).ok, false, 'no issue time');
});

test('#5247 15743: an offence time later than the SLASH marker block\'s median time is clamped to it', () => {
  const late = { ...SLASH, offenceMs: T0 + 3600e3, markerMs: T0 - 600e3 };
  assert.equal(slashOffenceT(late), T0 - 600e3);
  // issued between the marker's median time and the node's (forward-dated) offence time: not live at T
  assert.equal(slashClaimStands({ claim: claimOn(late, { issuedMs: T0 - 300e3, expiryMs: T0 + 7200e3 }), slash: late, verify }).ok, false);
  assert.equal(slashClaimStands({ claim: claimOn(late, { issuedMs: T0 - 900e3, expiryMs: T0 + 7200e3 }), slash: late, verify }).ok, true);
  assert.equal(slashOffenceT({ offenceMs: 5, markerMs: null }), 5, 'a marker not read yet: the signed time');
});

// ---- the door: issue time, whole capacity, held ticket ----
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
function seatRig() {
  const r = new Round(openStore(':memory:'), () => NOW);
  Object.defineProperty(r, 'pubkey', { value: SEATS[2].pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract), cap = pocketCapMsat(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: 10_000_000_000n }] };
  const player = (n) => { const sk = new Uint8Array(32).fill(0).map((_, i) => (i === 0 ? 9 : i === 1 ? (n >> 8) + 1 : i === 2 ? (n & 255) + 1 : 5)); return { sk, pk: schnorr.getPublicKey(sk) }; };
  const ask = (p, more = {}) => {
    const t = { hoster: HOSTER.pk, round: rid, player: p.pk, claimKey: p.pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW), ...more };
    return pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), p.sk)) }, { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, SEATS[2].sk) });
  };
  return { r, rid, bytes, cap, ask, player };
}

test('#5247 15743: a ticket whose issue time is 3 minutes off the seat\'s clock is not signed; 1 minute off is', () => {
  const g = seatRig();
  const off = g.ask(g.player(1), { issuedMs: BigInt(NOW - 3 * 60000) });
  assert.equal(off.status, 409); assert.match(off.body.why, /issue time/);
  assert.equal(g.ask(g.player(2), { issuedMs: BigInt(NOW + 3 * 60000) }).status, 409, 'ahead too');
  assert.equal(g.ask(g.player(3), { issuedMs: BigInt(NOW - 60000) }).status, 200);
  assert.equal(POCKET_ISSUE_SKEW_MS, 120000);
});

test('#5247 a round key\'s second ticket (another issue time) is refused with the ticket the seat holds, and that one is signed again', () => {
  const g = seatRig(), p = g.player(7);
  const first = g.ask(p);
  assert.equal(first.status, 200);
  const again = g.ask(p, { issuedMs: BigInt(NOW + 1000) });
  assert.equal(again.status, 409);
  assert.ok(again.body.held, 'the held ticket comes with the refusal');
  assert.equal(again.body.held.issuedMs, String(NOW));
  const retry = g.ask(p, { issuedMs: BigInt(again.body.held.issuedMs) });
  assert.equal(retry.status, 200); assert.equal(retry.body.id, first.body.id);
});

test('#5247 15744: the cap per (hoster, round) is the whole capacity - the 257th ticket in a 256-place round is refused, entries held or not', () => {
  const g = seatRig();
  g.r.entriesOf = () => Array.from({ length: 128 }, () => ({}));   // 128 entered: the whole capacity still bounds, not the 128 free
  for (let n = 0; n < LOCK_SET_MAX_ENTRIES; n++) assert.equal(g.ask(g.player(n)).status, 200, `ticket ${n}`);
  const over = g.ask(g.player(LOCK_SET_MAX_ENTRIES));
  assert.equal(over.status, 409); assert.equal(over.body.full, true);
});

// ---- one claim order at every seat ----
test('#5247 claims with the same time are ordered by ticket id at every seat, whatever order they arrived in', () => {
  const k1 = key(71), k2 = key(72);
  const c = (id, k, player) => { const payTo = '5120' + 'ee'.repeat(32); return { ticket: { id, hoster: toHex(HOSTER.pk), round: 'cd'.repeat(32), player: toHex(k.pk), amountMsat: 3_000_000n, issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3, claimKey: toHex(key(player).pk) },   // ruling 16257: the player key claims
    payTo, atMs: T0 + 5, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), k.sk)) }; };
  const a = c('t1', k1, 41), b = c('t2', k2, 42);
  const one = slashPayoutDue({ slash: SLASH, claims: [a, b], escrowMsat: 4_000_000n, nowMs: T0 + 100, verify });
  const two = slashPayoutDue({ slash: SLASH, claims: [b, a], escrowMsat: 4_000_000n, nowMs: T0 + 100, verify });
  assert.deepEqual(one.due.map((d) => d.ticket), ['t1']);
  assert.deepEqual(two.due.map((d) => d.ticket), ['t1'], 'the same claim is paid first at a seat that heard them the other way round');
});

// ---- heard rows: checked against the round, pruned when expired ----
test('#5247 a heard ticket of a real round, signed by one of its seats at its amount, is kept; expired heard rows are pruned', () => {
  const g = seatRig();
  const census = new Set([HOSTER, ...SEATS].map((k) => toHex(k.pk)));
  const p = g.player(300);
  const t = { hoster: HOSTER.pk, round: g.rid, player: p.pk, claimKey: p.pk, amountMsat: g.cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };
  const heard = pocketTicketHeard({ ticket: pocketTicketToJson(t), seat: toHex(SEATS[4].pk), sig: toHex(schnorr.sign(pocketTicketId(t), SEATS[4].sk)), contract: toHex(g.bytes) },
    { round: g.r, isCensusKey: (h) => census.has(h), verify });
  assert.equal(heard.status, 200, heard.body.why);
  const wrongAmount = { ...t, amountMsat: g.cap + 1n };
  assert.equal(pocketTicketHeard({ ticket: pocketTicketToJson(wrongAmount), seat: toHex(SEATS[4].pk), sig: toHex(schnorr.sign(pocketTicketId(wrongAmount), SEATS[4].sk)), contract: toHex(g.bytes) },
    { round: g.r, isCensusKey: (h) => census.has(h), verify }).status, 409);
  g.r.db.prepare('INSERT INTO pocket_tickets_heard (hoster, id, round_id, player, amount_msat, expiry_ms, seats, heard_ms, first_seat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(HOSTER.pk, new Uint8Array(32).fill(3), g.rid, p.pk, '1', NOW - 1, '[]', NOW - 10, 'aa');
  g.r.pocketHeardPrunedMs = 0;
  const t2 = { ...t, player: g.player(301).pk, claimKey: g.player(301).pk };
  pocketTicketHeard({ ticket: pocketTicketToJson(t2), seat: toHex(SEATS[5].pk), sig: toHex(schnorr.sign(pocketTicketId(t2), SEATS[5].sk)), contract: toHex(g.bytes) },
    { round: g.r, isCensusKey: (h) => census.has(h), verify });
  assert.equal(Number(g.r.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_heard WHERE expiry_ms <= ?').get(NOW).n), 0, 'the expired row is gone');
});

// ---- the probe sees every hoster ----
test('#5247 the probe reaches a hoster with a short ticket behind 600 longer tickets of other hosters, and the passes rotate', async () => {
  const r = new Round(openStore(':memory:'), () => NOW);
  const put = r.db.prepare('INSERT INTO pocket_tickets (hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, signed_ms, issued_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const b = (n, f) => { const x = new Uint8Array(32).fill(f); x[0] = n & 255; x[1] = n >> 8; return x; };
  for (let i = 0; i < 600; i++) put.run(b(i % 70, 7), b(i, 1), b(i, 2), b(i, 3), b(i, 4), '1', NOW + 9 * DAY, NOW, NOW);
  const shortHoster = new Uint8Array(32).fill(0xee);
  put.run(shortHoster, b(1, 5), b(1, 6), b(1, 8), b(1, 9), '1', NOW + 60000, NOW, NOW);
  assert.equal(r.ownOpenPocketHosters(NOW).length, 71);
  const looked = new Set();
  for (let pass = 0; pass < 2; pass++) await pocketProbePass({ round: r, nowMs: NOW, self: 'ff'.repeat(32), probe: async (h) => { looked.add(h); return true; }, most: 64 });
  assert.ok(looked.has(toHex(shortHoster)), 'the hoster with the shortest ticket is probed within two passes');
  assert.equal(looked.size, 71);
});
