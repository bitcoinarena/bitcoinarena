// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A POCKET HOSTED BY A BONDED NODE OFF THE ROUND'S COMMITTEE, AND ITS SLASH (kanban #5152; owner decision 2026-12-17 on #5227 point 1: "Er braucht
// nur einen Bond, und er wird geslasht wenn er Geld klaut.").
//
// The hoster needs only a bond. When it steals pocket money it serves a page file that is not of a signed release - the SERVED_FOREIGN_FILE
// proof is the signed tuple alone, judged against the accused's bond in the census, with no round and no committee (served-file-offence-4894,
// test 1, convicts such a node). The slash spends that bond under the census key. What this file shows end to end: the round's seats sign the
// ticket of an off-committee hoster (counted against its bond), the ticket stands under the ROUND's seats (the hoster's own signature counts
// for nothing, and it has none here), and the player's claim on the slash of that hoster stands and is paid at the window's end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk } from '../src/pocket-door.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson, pocketTicketStands, pocketThreshold } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest, slashClaimStands, slashPayoutDue, SLASH_CLAIM_WINDOW_MS } from '../../arena-protocol/src/served-file.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map(key);
const LOBBY = key(40);   // the node whose page the player entered from: bonded, not on the round's committee
const NOW = 1_800_000_000_000;
const verify = (s, m, k) => schnorr.verify(s, m, k);
const contract = { ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000) };
const rid = roundId(contract), bytes = encodeRoundContract(contract);
const census = { ok: true, entries: [{ pubkey: LOBBY.pk, bondSats: 5_000n }] };

test('#5152 an off-committee bonded hoster: the round\'s seats sign its ticket, the ticket stands, and the player\'s claim on its slash is paid', () => {
  assert.equal(contract.nodes.some((k) => toHex(k) === LOBBY.hex), false, 'the hoster does not sit on the round');
  const player = key(60), claim = key(61), cap = pocketCapMsat(contract);
  const t = { hoster: LOBBY.pk, round: rid, player: player.pk, claimKey: claim.pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };   // the issue time, signed (kanban #5247)
  const sigs = [];
  for (const s of SEATS) {
    const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: s.pk });
    r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
    const got = pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), player.sk)) },
      { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, s.sk) });
    assert.equal(got.status, 200, got.body.why);
    assert.equal(r.openPocketTickets(LOBBY.pk, NOW).length, 1, 'counted against the hoster\'s bond at every seat');
    sigs.push({ seat: s.hex, sig: got.body.sig });
  }
  const st = pocketTicketStands(t, sigs, { seats: contract.nodes, need: pocketThreshold(contract), verify });
  assert.equal(st.ok, true, st.why);
  // the hoster served a foreign file and was slashed (its proof convicts it without a round: served-file-offence-4894); the player claims
  const slash = { id: 'cd'.repeat(32), node: LOBBY.hex, offenceMs: NOW + 1000, slashMs: NOW + 2000, confirmedMs: NOW + 3000, escrowMsat: 5_000_000n };
  const payTo = '5120' + 'ee'.repeat(32);
  const posted = { ticket: { id: toHex(st.id), hoster: LOBBY.hex, round: toHex(rid), player: player.hex, claimKey: claim.hex, amountMsat: cap, expiryMs: Number(t.expiryMs), issuedMs: Number(t.issuedMs) },
    payTo, sig: toHex(schnorr.sign(slashClaimDigest({ slashId: slash.id, payTo }), player.sk)), atMs: NOW + 4000 };   // signed by the ticket's player key (rulings 16257/16263 on #5092)
  const stands = slashClaimStands({ claim: posted, slash, verify });
  assert.equal(stands.ok, true, stands.why);
  const due = slashPayoutDue({ slash, claims: [posted], escrowMsat: slash.escrowMsat, nowMs: slash.confirmedMs + SLASH_CLAIM_WINDOW_MS, verify });
  assert.deepEqual(due.due.map((d) => [d.payTo, d.msat]), [[payTo, cap]], 'the player is paid the pocket from the off-committee hoster\'s bond');
  assert.equal(due.reservesMsat, slash.escrowMsat - cap);
});

test('#5152 a node with no bond hosts no pocket: there would be nothing to slash', () => {
  const nobody = key(41), player = key(62), cap = pocketCapMsat(contract);
  const t = { hoster: nobody.pk, round: rid, player: player.pk, claimKey: key(63).pk, amountMsat: cap, expiryMs: contract.entryCloseMs, issuedMs: BigInt(NOW) };
  const r = new Round(openStore(':memory:'), () => NOW); Object.defineProperty(r, 'pubkey', { value: SEATS[0].pk });
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const got = pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), player.sk)) },
    { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, SEATS[0].sk) });
  assert.equal(got.status, 409); assert.match(got.body.why, /no bond/);
});
