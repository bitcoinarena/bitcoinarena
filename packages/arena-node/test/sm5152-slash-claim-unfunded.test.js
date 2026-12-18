// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): A SLASH CLAIM STANDS FOR A POCKET TICKET THAT WAS NEVER FUNDED.
//
// A pocket ticket is signed by the round's seats on a player's word alone (POST /pocket-ticket: any key, no money moves); a claim on a
// SERVED_FOREIGN_FILE slash pays the ticket's amount less what the player's lock in that round holds. Nothing ties a claim to a pocket that
// was funded: a ticket asked and never funded (or funded and handed back) is paid in full from the slashed bond. With POCKET_HOST_FULL the
// seats let the open tickets of a hoster reach its whole bond - so a node about to serve a foreign file first fills its own bond with
// tickets of keys it holds, and after the slash claims the escrow back ('as-claimed': first come, first paid), leaving the players it robbed
// nothing. The slash takes nothing from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk } from '../src/pocket-door.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest, slashPayoutDue, servedFileClaims, SLASH_PAYOUT_RULE, SLASH_CLAIM_WINDOW_MS } from '../../arena-protocol/src/served-file.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => key(n));
const HOSTER = SEATS[0];
const NOW = 1_800_000_000_000;
const BOND_SATS = 5_000n;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };

// SPEC RULING #5226 (comment 15531; the owner: "Anteilig") narrowed the hole for 42: one claim per claim key and per round key, only tickets
// live at the offence count. SPEC RULING #5239 (comment 15561) closes the dilution that remained: one global ticket cap (a seat counts the
// tickets other census seats signed too), so the claims on a hoster's slash stay within its bond and each is paid in full at once, in claim
// order ('in-order'); only an overshoot of tickets signed in the same moment is shared pro rata at the window's end. Named residual: a node may
// fill its own capacity with tickets on keys it holds and claim that part of its bond back - it robs nobody of a share.

function scene() {
  const r = new Round(openStore(':memory:'), () => NOW);
  Object.defineProperty(r, 'pubkey', { value: SEATS[2].pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: BOND_SATS }] };
  const cap = pocketCapMsat(contract), got = [];
  // the honest player's ticket first, then the slashed node's own: a player key and a claim key each, nothing funded, no entry made
  for (let n = 0; n < 60; n++) {
    const player = key(100 + n), claim = key(170 + n);
    const t = { hoster: HOSTER.pk, round: rid, player: player.pk, claimKey: claim.pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };
    const a = pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), player.sk)) },
      { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, SEATS[2].sk) });
    if (a.status !== 200) break;
    got.push({ t, claim: player, honest: n === 0 });   // ruling 16257/16263 (#5092): the claim is signed by the ticket's player key
  }
  return { got, cap };
}
const SLASH = { id: 'cd'.repeat(32), node: toHex(HOSTER.pk), offenceMs: NOW + 1000, slashMs: NOW + 2000, confirmedMs: NOW + 3000, escrowMsat: BOND_SATS * 1000n };
const posted = (t, claim, i, extra = {}) => {
  const payTo = '5120' + toHex(new Uint8Array(32).fill(i + 1));
  return { ticket: { id: toHex(pocketTicketId(t)), hoster: toHex(t.hoster), round: toHex(t.round), player: toHex(t.player), claimKey: toHex(t.claimKey), amountMsat: t.amountMsat, expiryMs: Number(t.expiryMs), issuedMs: Number(t.issuedMs), ...extra },
    payTo, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: SLASH.id, payTo }), claim.sk)), atMs: NOW + 4000 + i };
};

test('#5239 the hoster\'s tickets stay within its bond, so every claim - the honest player\'s too - is paid in full at once, in claim order', () => {
  assert.equal(SLASH_PAYOUT_RULE, 'in-order');
  const { got } = scene();
  const claims = got.map(({ t, claim }, i) => posted(t, claim, i));
  const owed = claims.reduce((a, c) => a + BigInt(c.ticket.amountMsat), 0n);
  assert.ok(owed <= SLASH.escrowMsat, `the seat signed ${owed} msat of tickets for a ${SLASH.escrowMsat} msat bond`);
  const now = slashPayoutDue({ slash: SLASH, claims, escrowMsat: SLASH.escrowMsat, nowMs: NOW + 5000, lockedMsat: () => 0n, verify });
  assert.deepEqual(now.due.map((d) => d.ticket), claims.map((c) => c.ticket.id), 'every claim at once, in claim order');
  for (const d of now.due) assert.equal(d.msat, BigInt(claims.find((x) => x.ticket.id === d.ticket).ticket.amountMsat), 'each in full');
  assert.equal(now.proRata, false);
  assert.ok(now.due.some((d) => d.ticket === claims[0].ticket.id), 'the honest player is paid');
  const end = SLASH.confirmedMs + SLASH_CLAIM_WINDOW_MS;
  const rest = slashPayoutDue({ slash: SLASH, claims, escrowMsat: SLASH.escrowMsat - owed, paid: claims.map((c) => c.ticket.id), nowMs: end, lockedMsat: () => 0n, verify });
  assert.deepEqual(rest.due, []); assert.equal(rest.reservesMsat, SLASH.escrowMsat - owed, 'what is left goes to the reserves');
});

test('#5226 one claim per claim key and per round key on a slash; a ticket not live at the offence counts nothing', () => {
  const { got } = scene();
  const [a, b] = got;
  // the claim key is the round (player) key (ruling 16257/16263): a second ticket of the same key, signed by it, is refused on the slash
  const same = { ...posted(b.t, a.claim, 1), ticket: { ...posted(b.t, a.claim, 1).ticket, player: toHex(a.t.player) } };
  const r = servedFileClaims({ slash: SLASH, escrowMsat: SLASH.escrowMsat, verify, claims: [posted(a.t, a.claim, 0), same] });
  assert.equal(r.paid.length, 1); assert.match(r.refused[0].why, /one claim per (claim|round) key/);
  // a claim key named only in the ticket's claimKey field claims nothing
  const byField = { ...posted(b.t, a.claim, 1), ticket: { ...posted(b.t, a.claim, 1).ticket, claimKey: toHex(a.t.player) } };
  const r2 = servedFileClaims({ slash: SLASH, escrowMsat: SLASH.escrowMsat, verify, claims: [byField] });
  assert.equal(r2.paid.length, 0); assert.match(r2.refused[0].why, /not signed by that ticket/);
  const before = servedFileClaims({ slash: { ...SLASH, offenceMs: Number(contract.entryCloseMs) + 1 }, escrowMsat: SLASH.escrowMsat, verify, claims: [posted(a.t, a.claim, 0)] });
  assert.equal(before.paid.length, 0); assert.match(before.refused[0].why, /not live at the offence/);
  // the ticket's signed issue time (spec ruling #5226 comment 15743, kanban #5247)
  const after = servedFileClaims({ slash: SLASH, escrowMsat: SLASH.escrowMsat, verify, claims: [posted(a.t, a.claim, 0, { issuedMs: SLASH.offenceMs + 1 })] });
  assert.equal(after.paid.length, 0, 'a ticket issued after the offence');
});
