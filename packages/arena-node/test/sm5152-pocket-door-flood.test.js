// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): THE POCKET DOOR'S PER-HOSTER SUM CAN BE FILLED BY ONE KEY THAT FUNDS NOTHING.
//
// POST /pocket-ticket is open to any caller: the only check of who asks is a BIP-340 signature by the ticket's own `player` key over the
// ticket id - a key the caller makes. Since 42 every ticket id counts on its own (another claim key or amount is another ticket), and the
// open tickets of a hoster count against its bond in every round until each one's entry close. So one caller, with one player key and one
// fresh claim key per ask, fills any bonded node's bond from one round with a far entry close - every honest player who then wants to enter
// through that node is told "this host is full, choose another" until that entry closes. Nothing is funded, nothing is staked.
// The ticket's hoster is not even checked to be a node of the round: a round's seats count tickets against any node of the census.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk } from '../src/pocket-door.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => key(n));
const HOSTER = SEATS[0];
const STRANGER = key(90);   // a bonded node of the census that does not sit on this round
const NOW = 1_800_000_000_000;
const STAKE = 100_000n;
const BOND_SATS = 5_000n;
const contract42 = () => ({ ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: STAKE,
  entryCloseMs: BigInt(NOW + 600000) });

function seat(seatKey, contract) {
  const r = new Round(openStore(':memory:'), () => NOW);
  Object.defineProperty(r, 'pubkey', { value: seatKey.pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: BOND_SATS }, { pubkey: STRANGER.pk, bondSats: BOND_SATS }, { pubkey: SEATS[1].pk, bondSats: BOND_SATS }] };
  // a ticket signs its issue time (spec ruling #5226 comment 15743, kanban #5247): here the seat's own clock
  const ask = (t0, sk) => { const t = t0.issuedMs === undefined ? { ...t0, issuedMs: BigInt(NOW) } : t0;
    return pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), sk)) },
      { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, seatKey.sk) }); };
  return { r, rid, ask };
}

test('#5152 one player key with a fresh claim key per ask cannot fill a hoster\'s bond: an honest player of the round still gets a ticket', () => {
  const c = contract42(), s = seat(SEATS[2], c), cap = pocketCapMsat(c);
  const attacker = key(66);
  let granted = 0;
  for (let n = 0; n < 100; n++) {
    const t = { hoster: HOSTER.pk, round: s.rid, player: attacker.pk, claimKey: key(100 + n).pk, amountMsat: cap, expiryMs: c.entryCloseMs };
    if (s.ask(t, attacker.sk).status === 200) granted++;
  }
  const honest = key(67);
  const got = s.ask({ hoster: HOSTER.pk, round: s.rid, player: honest.pk, claimKey: key(250).pk, amountMsat: cap, expiryMs: c.entryCloseMs }, honest.sk);
  assert.equal(got.status, 200, `one key took ${granted} tickets (${BigInt(granted) * cap} msat of a ${BOND_SATS * 1000n} msat bond) for one entry; the honest player is refused: ${got.body.why}`);
});

test('#5152 owner decision 2026-12-17 (#5227 point 1, for good: "Er muss nur eine Bond haben."): a bonded node outside the round\'s committee hosts a pocket entry; a node without a bond does not', () => {
  const c = contract42(), s = seat(SEATS[2], c), p = key(68), cap = pocketCapMsat(c);
  const got = s.ask({ hoster: STRANGER.pk, round: s.rid, player: p.pk, claimKey: key(251).pk, amountMsat: cap, expiryMs: c.entryCloseMs }, p.sk);
  assert.equal(got.status, 200, `a bonded node off the committee: ${got.body.why}`);
  const q = key(73), nobody = key(74);
  const out = s.ask({ hoster: nobody.pk, round: s.rid, player: q.pk, claimKey: key(249).pk, amountMsat: cap, expiryMs: c.entryCloseMs }, q.sk);
  assert.equal(out.status, 409); assert.equal(out.body.why, POCKET_HOSTER_NO_BOND);
});

// THE RULING (spec #5227): hoster on the committee, one ticket per (round, round key) at the round's fixed amount, a cap per (hoster, round),
// a rate limit per caller address (a seat setting)
import { pocketTicketDecision, POCKET_HOSTER_NO_BOND } from '../../arena-protocol/src/pocket.js';
import { pocketTicketRateLimit } from '../src/pocket-door.js';

test('#5227 the same round key asks again: the same ticket id; another claim key or another amount for that round key is refused', () => {
  const c = contract42(), s = seat(SEATS[2], c), cap = pocketCapMsat(c), p = key(69);
  const t = { hoster: HOSTER.pk, round: s.rid, player: p.pk, claimKey: key(252).pk, amountMsat: cap, expiryMs: c.entryCloseMs };
  const a = s.ask(t, p.sk), b = s.ask(t, p.sk);
  assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(a.body.id, b.body.id, 'a retry is the same ticket');
  assert.equal(s.ask({ ...t, claimKey: key(253).pk }, p.sk).status, 409, 'a second ticket for one round key');
  const q = key(70);
  const less = s.ask({ ...t, player: q.pk, amountMsat: cap - 1n }, q.sk);
  assert.equal(less.status, 409); assert.match(less.body.why, /stake and fees/);
});

test('#5227 the cap per (hoster, round): open tickets of the round stay within its whole capacity x the amount (spec comment 15744); other rounds do not count', () => {
  const c = contract42(), cap = pocketCapMsat(c), rid = roundId(c), ridHex = toHex(rid);
  const mk = (n) => ({ hoster: HOSTER.pk, round: rid, player: key(120 + n).pk, claimKey: key(180 + n).pk, amountMsat: cap, expiryMs: c.entryCloseMs });
  const open = [{ id: 'aa'.repeat(32), amountMsat: cap, round: ridHex }, { id: 'bb'.repeat(32), amountMsat: cap, round: 'cc'.repeat(32) }];
  const d = (capacityEntries) => pocketTicketDecision({ ticket: { ...mk(1), issuedMs: BigInt(NOW) }, contract: c, hosterBondMsat: 100n * cap, open, nowMs: NOW, capacityEntries });
  assert.equal(d(2).ok, true, 'two places: one open of this round + this one');
  const full = d(1);
  assert.equal(full.ok, false); assert.equal(full.full, true, 'one place, one already open: full for this round');
  assert.equal(d(0).ok, false, 'a round with no place takes no ticket');
});

test('#5227 an honest player refused by a full host gets a ticket through another bonded node', () => {
  const c = contract42(), s = seat(SEATS[2], c), cap = pocketCapMsat(c);
  for (let n = 0; n < 60; n++) { const a = key(10 + n); s.ask({ hoster: HOSTER.pk, round: s.rid, player: a.pk, claimKey: key(80 + n).pk, amountMsat: cap, expiryMs: c.entryCloseMs }, a.sk); }
  const h = key(72);
  const t = { hoster: HOSTER.pk, round: s.rid, player: h.pk, claimKey: key(254).pk, amountMsat: cap, expiryMs: c.entryCloseMs };
  const there = s.ask(t, h.sk);
  assert.equal(there.status, 409, 'the flooded host is full (its bond)');
  const other = s.ask({ ...t, hoster: SEATS[1].pk }, h.sk);
  assert.equal(other.status, 200, `another bonded node hosts the honest entry: ${other.body.why}`);
});

test('#5227 the rate limit per caller address: a seat setting, loopback not limited, 0 = off', () => {
  let t = 0; const rl = pocketTicketRateLimit('3', { now: () => t });
  assert.deepEqual([rl.allow('203.0.113.5'), rl.allow('203.0.113.5'), rl.allow('203.0.113.5'), rl.allow('203.0.113.5')], [true, true, true, false]);
  assert.equal(rl.allow('198.51.100.7'), true, 'another address has its own budget');
  assert.equal(rl.allow('127.0.0.1'), true);
  t = 61_000; assert.equal(rl.allow('203.0.113.5'), true, 'a minute later');
  assert.equal(pocketTicketRateLimit('0').allow('203.0.113.5'), true);
  assert.equal(pocketTicketRateLimit(undefined).perMinute, 60);
});
