// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY PAID FROM A POCKET IS SIGNED BY ITS PLAYER (kanban #6149, spec rulings 19753 and 19760): a seat that knows the player's ticket takes no entry of
// that round key without the key's own signature over the entry id, and never gives both a ticket and a lock that is not signed for.
// Model: spec/tla/slash-locked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore, OPEN } from '../src/store.js';
import { Round, ENTRY_PROOF } from '../src/round.js';
import { pocketTicketAsk, pocketTicketHeard } from '../src/pocket-door.js';
import { encodeRoundContract, encodeEntryContract, roundId, entryId } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, pocketEntryDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { pocketCapMsat, pocketTicketId, pocketTicketToJson } from '../../arena-protocol/src/pocket.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from './window-fixture.js';

const key = (n) => { const sk = taggedHash('ARENA/test/PocketEntry', new TextEncoder().encode(String(n))), pub = schnorr.getPublicKey(sk); return { sk, pub, hex: toHex(pub) }; };
const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1_800_000_000_000, SEATS = Array.from({ length: 7 }, (_, i) => key(`seat-${i}`)), HOSTER = key('hoster'), PLAYER = key('player'), STRANGER = key('stranger');
const SESSION = b32(7);
const contractV = (over = {}) => ({ ...contractFor(SEATS.map((s) => s.pub), 600000n, ['http://127.0.0.1:1']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(NOW + 600000), ...over });

/** Seat `n` of the round over a store of its own, and what a player and a stranger can hand it. */
function seat(n = 0, c = contractV()) {
  const round = new Round(openStore(':memory:'), () => NOW), bytes = encodeRoundContract(c), rid = roundId(c), me = SEATS[n];
  Object.defineProperty(round, 'pubkey', { value: me.pub });
  round.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)').run(rid, bytes, OPEN, NOW);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pub, bondSats: 5000n }] };
  const ticket = { hoster: HOSTER.pub, round: rid, player: PLAYER.pub, claimKey: key('claim').pub, amountMsat: pocketCapMsat(c), expiryMs: c.entryCloseMs, issuedMs: BigInt(NOW) };
  const playerSig = toHex(schnorr.sign(pocketTicketId(ticket), PLAYER.sk));
  const ask = () => pocketTicketAsk({ ticket: pocketTicketToJson(ticket), playerSig }, { round, censusFor: () => census, sign: (d) => schnorr.sign(d, me.sk) });
  /** Seat `from` tells this one of the ticket; `sig` the player's own signature that comes with it, if any. */
  const hear = (from, sig) => pocketTicketHeard({ ticket: pocketTicketToJson(ticket), seat: SEATS[from].hex, sig: toHex(schnorr.sign(pocketTicketId(ticket), SEATS[from].sk)), contract: toHex(bytes), ...(sig && { playerSig: sig }) },
    { round, isCensusKey: (k) => SEATS.some((s) => s.hex === k) });
  /** What another seat's ticket door gossips, at this seat's door. */
  const told = (gossip) => pocketTicketHeard(gossip, { round, isCensusKey: (k) => SEATS.some((s) => s.hex === k) });
  const entry = (tag = 1, player = PLAYER) => ({ roundId: rid, playerPubkey: player.pub, sessionPubkey: ed25519.getPublicKey(SESSION), stakeMsat: c.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, stakeCommitment: b32(5), vssSharesRef: b32(6),
    worldSecret: b32(tag), stakePoint: Uint8Array.from([2, ...key('point').pub]), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(tag), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), federationId: c.federationId });
  /** The entry handed in with its session proof and, `by` given, that key's signature behind it. */
  const hand = (e, by = null, digest = pocketEntryDigest) => {
    const id = entryId(e), proof = Uint8Array.from([...ed25519.sign(entryProofDigest(id), SESSION), ...(by ? schnorr.sign(digest(id), by.sk) : [])]);
    try { round.importEntry(encodeEntryContract(e), toHex(id), { proof }); return 'taken'; } catch (x) { return x.code === ENTRY_PROOF ? x.message : `another refusal: ${x.message}`; }
  };
  const lock = (e) => round.putStakeLock({ entryId: entryId(e), roundId: rid, outpoint: e.stakeLockOutpoint, fields: { amountMsat: '100000' }, contractId: toHex(b32(9)), atMs: NOW });
  return { round, rid, contract: c, ask, hear, told, playerSig, entry, hand, lock };
}

test('a seat that signed the ticket refuses an entry without the player\'s signature, with another key\'s, or with one over other bytes', () => {
  const s = seat(), e = s.entry();
  assert.equal(s.ask().status, 200);
  assert.match(s.hand(e), /^your wallet at the login page did not sign this entry/);
  assert.match(s.hand(e, STRANGER), /does not verify/);
  assert.match(s.hand(e, PLAYER, dayEntryPlayerDigest), /does not verify/, 'a day round\'s consent, which the frame gives for any id, is none');
  assert.equal(s.round.entry(entryId(e)), null, 'nothing was kept');
  assert.equal(s.hand(e, PLAYER), 'taken');
  assert.equal(s.round.entrySignedByPlayer(entryId(e), PLAYER.pub), true);
  assert.equal(s.hand(e), 'taken', 'and the same entry again: the signature is kept with it');
});

test('a seat that heard the ticket with the player\'s own signature asks for his signature too; on a seat\'s word alone it does not', () => {
  const heard = seat(1);
  assert.equal(heard.hear(0, heard.playerSig).status, 200);
  assert.match(heard.hand(heard.entry()), /did not sign this entry/);
  assert.equal(heard.hand(heard.entry(), PLAYER), 'taken');
  for (const sig of [undefined, toHex(schnorr.sign(b32(1), PLAYER.sk)), 'zz']) {
    const s = seat(1);
    assert.equal(s.hear(0, sig).status, 200);
    assert.equal(s.hand(s.entry()), 'taken', 'a player who asked for no ticket is not shut out by one that is made up');
  }
});

test('the gossip the ticket door sends carries what a second seat needs to ask for the player\'s signature', () => {
  const heard = seat(1);
  assert.equal(heard.told(JSON.parse(JSON.stringify(seat(0).ask().gossip))).status, 200);
  assert.match(heard.hand(heard.entry()), /did not sign this entry/);
  assert.equal(heard.hand(heard.entry(), PLAYER), 'taken');
});

test('the signature that comes after the entry: a stripped copy taken first is made whole by the player\'s own', () => {
  const s = seat(), e = s.entry();
  assert.equal(s.hand(e), 'taken', 'no ticket known yet');
  assert.equal(s.round.entrySignedByPlayer(entryId(e), PLAYER.pub), false);
  assert.equal(s.hand(e, PLAYER), 'taken');
  assert.equal(s.round.entrySignedByPlayer(entryId(e), PLAYER.pub), true);
  s.hand(e);
  assert.equal(s.round.entryProof(entryId(e)).length, 128, 'and a stripped copy does not take it away again');
});

test('never a ticket and a lock he did not sign for at one seat, whichever comes first', () => {
  const first = seat(), e = first.entry();
  assert.equal(first.hand(e), 'taken');
  assert.equal(first.ask().status, 200);
  assert.match(first.round.pocketLockRefusal(entryId(e), e, first.contract), /did not sign this entry/, 'the entry came before the ticket: its lock is not taken');
  const locked = seat(), l = locked.entry();
  locked.hand(l); locked.lock(l);
  assert.deepEqual([locked.ask().status, /without your wallet's signature/.test(locked.ask().body.why)], [409, true]);
  assert.equal(locked.hand(l, PLAYER), 'taken');
  assert.equal(locked.ask().status, 200, 'signed for, the ticket is given');
});

test('without a ticket, and in a free round, an entry is taken as before', () => {
  const s = seat(), other = s.entry(3, key('no-pocket'));
  assert.equal(s.ask().status, 200);
  assert.equal(s.hand(other), 'taken', 'another player\'s ticket is not his');
  assert.equal(s.round.pocketLockRefusal(entryId(other), other, s.contract), null);
  const free = seat(0, contractV({ stakeMsat: 0n })), e = free.entry();
  assert.equal(free.hand(e), 'taken');
  assert.equal(free.hand(free.entry(2), PLAYER, dayEntryPlayerDigest), 'taken', 'a tail of another kind is not read there');
});
