// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SPEC RULING #5239 (2026-12-17, the owner: "Restrisiken minimieren schon jetzt"), for protocol 42:
//   B  ONE GLOBAL CAP: a seat counts every pocket ticket it learns of for a hoster - its own signed ones and the ones other census seats gossip -
//      and signs a new one only while the hoster's known unexpired tickets plus this one stay within the bond. Without it each committee held a
//      hoster to its bond on its own, and the tickets of many committees together reached several bonds (the cross-committee dilution).
//   R2 a seat that signed an open ticket for a hoster probes that hoster until its last ticket expires, at most once per hoster per pass.
//   R3 claims are paid in order at once while the escrow covers them (batches every 6 blocks); only an overshoot is paid pro rata at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk, pocketTicketHeard } from '../src/pocket-door.js';
import { pocketProbePass } from '../src/pocket-probe.js';
import { payoutLegOpens } from '../src/served-file-payout-run.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson, POCKET_HEARD_SEATS } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest, slashPayoutDue, SLASH_PAYOUT_RULE, SLASH_CLAIM_WINDOW_MS, SLASH_PAYOUT_BATCH_BLOCKS } from '../../arena-protocol/src/served-file.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const verify = (s, m, k) => schnorr.verify(s, m, k);
const NOW = 1_800_000_000_000;
const STAKE = 100_000n;
const HOSTER = key(90);                                      // a bonded node on neither committee (the owner: it only needs a bond)
const C1 = [1, 2, 3, 4, 5, 6, 7].map((n) => key(n));         // round 1's committee
const C2 = [11, 12, 13, 14, 15, 16, 17].map((n) => key(n));  // round 2's committee: no seat in common
const CENSUS = new Set([HOSTER, ...C1, ...C2].map((k) => toHex(k.pk)));
const CONTRACTS = new Map();   // round hex -> contract hex: the gossip carries its round's contract (kanban #5247)
const contractOf = (seats, closeMs, salt) => { const c = { ...contractFor(seats.map((s) => s.pk), 600000n + BigInt(salt), ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: STAKE, entryCloseMs: BigInt(closeMs) };
  CONTRACTS.set(toHex(roundId(c)), toHex(encodeRoundContract(c))); return c; };

function seat(seatKey, contracts, { bondSats, clock = { now: NOW } }) {
  const r = new Round(openStore(':memory:'), () => clock.now);
  Object.defineProperty(r, 'pubkey', { value: seatKey.pk });
  const rows = new Map(contracts.map((c) => [toHex(roundId(c)), { contract: encodeRoundContract(c) }]));
  r.get = (id) => rows.get(toHex(id)) || null;
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats }] };
  const ask = (t, sk) => pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), sk)) },
    { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, seatKey.sk) });
  const hear = (msg) => pocketTicketHeard(msg, { round: r, isCensusKey: (hex) => CENSUS.has(hex), verify });
  return { r, ask, hear, clock };
}
// a ticket signs its issue time (spec ruling #5226 comment 15743, kanban #5247)
const ticketFor = (c, n) => ({ hoster: HOSTER.pk, round: roundId(c), player: key(100 + n).pk, claimKey: key(170 + n).pk, amountMsat: pocketCapMsat(c), expiryMs: c.entryCloseMs, issuedMs: BigInt(NOW) });
const gossipOf = (t, by) => ({ ticket: pocketTicketToJson(t), seat: toHex(by.pk), sig: toHex(schnorr.sign(pocketTicketId(t), by.sk)), contract: CONTRACTS.get(toHex(t.round)) });

test('#5239 B: a ticket one committee signed is counted by a seat of another committee - the hoster\'s tickets across committees stay within one bond', () => {
  const c1 = contractOf(C1, NOW + 600000, 1), c2 = contractOf(C2, NOW + 900000, 2), cap = pocketCapMsat(c1);
  const bondSats = cap / 1000n + 1n;   // the bond holds one entry's pocket, not two
  const a = seat(C1[2], [c1], { bondSats }), b = seat(C2[2], [c2], { bondSats });
  const t1 = ticketFor(c1, 1);
  const got = a.ask(t1, key(101).sk);
  assert.equal(got.status, 200, got.body.why);
  assert.ok(got.gossip, 'a fresh signing names what it gossips');
  assert.equal(a.ask(t1, key(101).sk).gossip, null, 'a retry of the same ticket is gossiped once, not again');
  // the seats of round 1 that signed it tell every census seat; a seat of round 2 hears them
  for (const s of C1.slice(1, 1 + POCKET_HEARD_SEATS)) assert.equal(b.hear(gossipOf(t1, s)).status, 200);
  const open = b.r.openPocketTickets(HOSTER.pk, NOW);
  assert.deepEqual(open.map((o) => o.id), [toHex(pocketTicketId(t1))], 'a gossiped ticket is counted at a seat that did not sign it');
  const t2 = ticketFor(c2, 2);
  const out = b.ask(t2, key(102).sk);
  assert.equal(out.status, 409, 'the second committee would take the hoster past its one bond');
  assert.match(out.body.why, /this host is full/);
  // the first ticket expires at its round's entry close: the hoster's bond is free again everywhere
  b.clock.now = Number(c1.entryCloseMs) + 1;
  assert.equal(b.ask({ ...t2, issuedMs: BigInt(b.clock.now) }, key(102).sk).status, 200, 'an expired ticket counts no more');
});

test('#5239 B: one seat alone cannot fill a host by gossip; a hoster\'s own signature, a stranger, a forged signature and a far expiry are refused', () => {
  const c1 = contractOf(C1, NOW + 600000, 1), c2 = contractOf(C2, NOW + 900000, 2), cap = pocketCapMsat(c1);
  const b = seat(C2[2], [c2], { bondSats: cap / 1000n + 1n });
  const t1 = ticketFor(c1, 3);
  assert.equal(b.hear(gossipOf(t1, C1[1])).status, 200);
  assert.equal(b.hear(gossipOf(t1, C1[1])).status, 200, 'the same seat again is the same word');
  assert.equal(b.r.openPocketTickets(HOSTER.pk, NOW).length, 0, `one seat's word is not enough: ${POCKET_HEARD_SEATS} census seats are`);
  assert.equal(b.ask(ticketFor(c2, 4), key(104).sk).status, 200, 'the host is not full on one seat\'s word');
  assert.equal(b.hear(gossipOf(t1, HOSTER)).status, 409, 'the hoster\'s own signature counts for nothing');
  assert.equal(b.hear(gossipOf(t1, key(200))).status, 409, 'a key outside the census');
  const forged = { ...gossipOf(t1, C1[3]), sig: gossipOf(t1, C1[4]).sig };
  assert.equal(forged.seat === gossipOf(t1, C1[4]).seat, false);
  assert.equal(b.hear(forged).status, 409, 'a signature that is not the named seat\'s');
  const far = { ...t1, expiryMs: BigInt(NOW + 30 * 24 * 3600 * 1000) };
  assert.equal(b.hear(gossipOf(far, C1[1])).status, 409, 'a ticket runs to its round\'s entry close, never weeks');
  const gone = { ...t1, expiryMs: BigInt(NOW - 1) };
  assert.equal(b.hear(gossipOf(gone, C1[1])).status, 409, 'an expired ticket is not kept');
  assert.equal(b.hear({ ticket: { nope: 1 } }).status, 400);
});

test('#5239 R2: a seat probes every hoster it holds an open ticket for, once per hoster per pass, until its last ticket expires', async () => {
  const c1 = contractOf(C1, NOW + 600000, 1), c3 = contractOf(C1, NOW + 1_200_000, 3), cap = pocketCapMsat(c1);
  const a = seat(C1[2], [c1, c3], { bondSats: cap / 1000n * 10n });
  const other = key(91);
  assert.equal(a.ask(ticketFor(c1, 5), key(105).sk).status, 200);
  assert.equal(a.ask(ticketFor(c3, 6), key(106).sk).status, 200);
  const probed = [];
  const probe = async (hoster, round) => { probed.push([hoster, round]); return true; };
  let pass = await pocketProbePass({ round: a.r, nowMs: a.clock.now, self: toHex(C1[2].pk), probe });
  assert.equal(probed.length, 1, 'two open tickets of one hoster: one probe a pass');
  assert.equal(probed[0][0], toHex(HOSTER.pk));
  assert.equal(probed[0][1], toHex(roundId(c3)), 'the round whose ticket runs longest');
  assert.equal(pass.hosters, 1);
  // a second hoster: each once
  const t = { ...ticketFor(c1, 7), hoster: other.pk };
  a.r.takePocketTicket({ hoster: other.pk, roundId: t.round, player: t.player, claimKey: t.claimKey, id: pocketTicketId(t), amountMsat: t.amountMsat, expiryMs: t.expiryMs, issuedMs: t.issuedMs }, () => ({ ok: true }));   // a 42 row names its issue time (kanban #5247: a 0 row is not probed)
  probed.length = 0;
  pass = await pocketProbePass({ round: a.r, nowMs: a.clock.now, self: toHex(C1[2].pk), probe });
  assert.deepEqual(probed.map((p) => p[0]).sort(), [toHex(HOSTER.pk), toHex(other.pk)].sort());
  // the seat itself is never its own probe's target
  probed.length = 0;
  await pocketProbePass({ round: a.r, nowMs: a.clock.now, self: toHex(HOSTER.pk), probe });
  assert.deepEqual(probed.map((p) => p[0]), [toHex(other.pk)]);
  // after the last ticket's expiry: no probe
  probed.length = 0;
  await pocketProbePass({ round: a.r, nowMs: Number(c3.entryCloseMs), self: toHex(C1[2].pk), probe });
  assert.equal(probed.length, 0, 'no open ticket, no probe');
  // a bounded pass: at most `most` hosters
  probed.length = 0;
  await pocketProbePass({ round: a.r, nowMs: a.clock.now, self: toHex(C1[2].pk), probe, most: 1 });
  assert.equal(probed.length, 1);
});

const T0 = 1_900_000_000_000;
const SLASH = { id: 'ab'.repeat(32), node: toHex(HOSTER.pk), offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0 };
const claim = (i, amount, atMs) => {
  const k = key(60 + i), payTo = '5120' + toHex(new Uint8Array(32).fill(i));
  return { ticket: { id: `t${i}`, hoster: toHex(HOSTER.pk), round: 'cd'.repeat(32), player: toHex(k.pk), amountMsat: amount, issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3, claimKey: toHex(k.pk) },   // ruling 16257: the player key is the claim key
    payTo, atMs, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), k.sk)) };
};

test('#5239 R3: claims are paid in claim order at once while the escrow covers them; a claim past it waits for the window\'s end', () => {
  assert.equal(SLASH_PAYOUT_RULE, 'in-order', 'spec ruling #5239 R3: immediate payout in order');
  const claims = [claim(2, 3_000_000n, T0 + 20), claim(1, 2_000_000n, T0 + 10), claim(3, 4_000_000n, T0 + 30)];
  const now = slashPayoutDue({ slash: SLASH, claims, escrowMsat: 6_000_000n, nowMs: T0 + 60000, verify });
  assert.deepEqual(now.due.map((d) => [d.ticket, d.msat]), [['t1', 2_000_000n], ['t2', 3_000_000n]], 'in claim order, each in full');
  assert.equal(now.reservesMsat, null); assert.equal(now.proRata, false);
  // the next batch: t1 and t2 were paid, 1 000 000 msat left - t3 does not fit, it waits
  const next = slashPayoutDue({ slash: SLASH, claims, escrowMsat: 1_000_000n, paid: ['t1', 't2'], nowMs: T0 + 120000, verify });
  assert.deepEqual(next.due, [], 'never a part payment before the end: the overshoot is shared at the window\'s end');
  // a claim that comes in later and fits is not paid ahead of an earlier one that waits (in order)
  const late = [...claims, claim(4, 500_000n, T0 + 40)];
  assert.deepEqual(slashPayoutDue({ slash: SLASH, claims: late, escrowMsat: 1_000_000n, paid: ['t1', 't2'], nowMs: T0 + 120000, verify }).due, []);
  // all covered: everything at once, nothing waits for the end
  const all = slashPayoutDue({ slash: SLASH, claims, escrowMsat: 10_000_000n, nowMs: T0 + 60000, verify });
  assert.deepEqual(all.due.map((d) => d.msat), [2_000_000n, 3_000_000n, 4_000_000n]);
  assert.equal(all.reservesMsat, null, 'the reserves wait for the window\'s end');
});

test('#5239 R3: at the window\'s end the overshoot alone is paid pro rata; what is left goes to the reserves; a paid ticket is never paid again', () => {
  const end = T0 + SLASH_CLAIM_WINDOW_MS + 1;
  const claims = [claim(1, 2_000_000n, T0 + 10), claim(2, 3_000_000n, T0 + 20), claim(3, 4_000_000n, T0 + 30), claim(4, 2_000_000n, T0 + 40)];
  // t1 and t2 were paid at once; 1 000 000 msat left for t3 (4 M) and t4 (2 M): 6 M owed -> pro rata
  const r = slashPayoutDue({ slash: SLASH, claims, escrowMsat: 1_000_000n, paid: ['t1', 't2'], nowMs: end, verify });
  assert.deepEqual(r.due.map((d) => [d.ticket, d.msat]), [['t3', 666_666n], ['t4', 333_333n]]);
  assert.equal(r.proRata, true);
  assert.equal(r.reservesMsat, 1n, 'the msat rounded down goes to the reserves');
  // no overshoot at the end: the rest is the reserves'
  const done = slashPayoutDue({ slash: SLASH, claims, escrowMsat: 3_000_000n, paid: ['t1', 't2', 't3', 't4'], nowMs: end, verify });
  assert.deepEqual(done.due, []); assert.equal(done.reservesMsat, 3_000_000n); assert.equal(done.proRata, false);
  // one claim per claim key still holds across batches: a second ticket of a paid claim key is refused, not paid
  const twin = { ...claim(1, 2_000_000n, T0 + 50), ticket: { ...claim(1, 2_000_000n, T0 + 50).ticket, id: 't1b', round: 'ce'.repeat(32) } };   // the same claim (player) key, another ticket
  const again = slashPayoutDue({ slash: SLASH, claims: [...claims, twin], escrowMsat: 9_000_000n, paid: ['t1', 't2'], nowMs: T0 + 60000, verify });
  assert.ok(!again.due.some((d) => d.ticket === 't1b'), 'one claim per claim key on a slash');
});

test('#5239 R3: a payout batch every 6 blocks - the fallback leg at its CSV, each change escrow 6 blocks after it confirmed', () => {
  assert.equal(SLASH_PAYOUT_BATCH_BLOCKS, 6);
  assert.equal(payoutLegOpens({ firstLeg: true, confHeight: 100, tip: 100 + 144 - 2, fallbackBlocks: 144 }), false);
  assert.equal(payoutLegOpens({ firstLeg: true, confHeight: 100, tip: 100 + 144 - 1, fallbackBlocks: 144 }), true);
  assert.equal(payoutLegOpens({ firstLeg: false, confHeight: 200, tip: 200 + 4, fallbackBlocks: 144 }), false, 'the next batch waits');
  assert.equal(payoutLegOpens({ firstLeg: false, confHeight: 200, tip: 200 + 5, fallbackBlocks: 144 }), true, '6 confirmations: the next batch');
});
