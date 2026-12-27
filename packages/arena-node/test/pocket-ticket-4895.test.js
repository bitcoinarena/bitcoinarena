// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BAD NODE NEVER TAKES MORE THAN ITS BOND (kanban #4895, spec ruling 14792): one entry's pocket holds its stake and fees only; per hoster the
// sum of open pocket tickets the round's seats sign is held to the hoster's bond; the wallet frame funds only against a threshold of the round's
// seats; the session key's scope is the player's; the balance shown is the whole one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pocketTicketAsk, pocketTicketHeard } from '../src/pocket-door.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pocketCapMsat, pocketAmountFor, pocketTicketId, pocketTicketToJson, pocketTicketStands, pocketThreshold, pocketScopeDigest, pocketScopeStands,
  wholeBalance, POCKET_HOST_FULL } from '../../arena-protocol/src/pocket.js';
import { contractFor } from './window-fixture.js';
import { joinedWithLock } from './lock-fixture.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => key(n));
const HOSTER = SEATS[0], OTHER_HOSTER = SEATS[1];
const NOW = 1_800_000_000_000;
const STAKE = 100_000n;   // 100 sat
const BOND_SATS = 5_000n;   // the hoster's bond: 5000 sat = 5,000,000 msat

const contractV = (version, extra = {}) => ({ ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://127.0.0.1:1']), protocolVersion: version, stakeMsat: STAKE,
  entryCloseMs: BigInt(NOW + 600000), ...extra });

// One seat's door over a real store: the round is held, the census bonds the hoster BOND_SATS (in two outputs) and OTHER_HOSTER as much.
function seat(seatKey, contract, { now = () => NOW, barred = () => false } = {}) {
  const r = new Round(openStore(':memory:'), now);
  Object.defineProperty(r, "pubkey", { value: seatKey.pk });
  const bytes = encodeRoundContract(contract), rid = roundId(contract);
  r.get = (id) => (toHex(id) === toHex(rid) ? { contract: bytes } : null);
  const census = { ok: true, entries: [{ pubkey: HOSTER.pk, bondSats: BOND_SATS - 1000n }, { pubkey: HOSTER.pk, bondSats: 1000n }, { pubkey: OTHER_HOSTER.pk, bondSats: BOND_SATS }] };
  // a ticket signs its issue time (spec ruling #5226 comment 15743, kanban #5247): the frame's time, here the seat's own clock
  const ask = (t0, signer = null) => { const t = t0.issuedMs === undefined ? { ...t0, issuedMs: BigInt(now()) } : t0;
    return pocketTicketAsk({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), signer || t.playerSk)) },
      { round: r, censusFor: () => census, sign: (d) => schnorr.sign(d, seatKey.sk), barred }); };
  return { r, rid, ask };
}
const ticketOf = (rid, contract, n, amountMsat, hoster = HOSTER) => {
  const p = key(100 + (n % 150)); const sk = new Uint8Array(32); sk[0] = 9; sk[1] = n & 0xff; sk[2] = n >> 8;
  return { hoster: hoster.pk, round: rid, player: schnorr.getPublicKey(sk), playerSk: sk, claimKey: p.pk, amountMsat, expiryMs: contract.entryCloseMs, _p: p };
};

test('#4895 one entry\'s pocket: the stake and that round\'s fees only, never above the player\'s own limit; a free round needs none', () => {
  const c = contractV(42);
  const cap = pocketCapMsat(c);
  assert.equal(cap, STAKE + 20000n, '100 sat stake: 2 % is under the 20 sat floor');
  assert.equal(pocketCapMsat({ ...c, stakeMsat: 10_000_000n }), 10_200_000n, '10,000 sat: 2 % on top');
  assert.deepEqual(pocketAmountFor(c, { needMsat: 101_000n }), { ok: true, amountMsat: cap }, 'the round\'s amount, whatever the page needs of it (spec ruling #5227)');
  assert.equal(pocketAmountFor(c, { needMsat: 101_000n, playerMostMsat: cap - 1n }).ok, false, 'the player\'s limit must hold the whole amount');
  assert.equal(pocketAmountFor(c, { needMsat: cap + 1n }).ok, false, 'more than stake and fees is refused');
  assert.equal(pocketAmountFor(c, { needMsat: 101_000n, playerMostMsat: 100_000n }).ok, false, 'the player\'s own setting bounds it too');
  assert.equal(pocketCapMsat({ ...c, stakeMsat: 0n }), 0n);
  assert.equal(pocketAmountFor({ ...c, stakeMsat: 0n }, { needMsat: 1n }).ok, false, 'a free round needs no pocket');
});

test('#4895 two hundred players at one node: the seats\' tickets stop at the hoster\'s bond, the next is told "this host is full, choose another"', () => {
  const c = contractV(42), s = seat(SEATS[2], c), rid = s.rid;
  const amount = pocketCapMsat(c);   // 120,000 msat each
  const fits = Number((BOND_SATS * 1000n) / amount);   // 41 of them under a 5,000,000 msat bond
  let granted = 0, full = 0, firstFull = null;
  for (let n = 0; n < 200; n++) {
    const got = s.ask(ticketOf(rid, c, n, amount));
    if (got.status === 200) granted++;
    else { full++; if (firstFull === null) firstFull = got; }
  }
  assert.equal(granted, fits, `${fits} pockets of ${amount} msat fit a bond of ${BOND_SATS} sat`);
  assert.equal(full, 200 - fits);
  assert.equal(firstFull.status, 409); assert.equal(firstFull.body.full, true);
  assert.ok(firstFull.body.why.startsWith(POCKET_HOST_FULL), firstFull.body.why);
  const open = s.r.openPocketTickets(HOSTER.pk, NOW).reduce((a, x) => a + x.amountMsat, 0n);
  assert.ok(open <= BOND_SATS * 1000n, `the sum held (${open}) is at most the bond`);
  // another hoster of the committee is not full (a new round key: one ticket per round key, spec ruling #5227)
  assert.equal(s.ask(ticketOf(rid, c, 207, amount, OTHER_HOSTER)).status, 200);
  // THE SAME TICKET ASKED AGAIN (a retry, a reload, a second tab): signed again, counted once - granted although the host is full
  const again = s.ask(ticketOf(rid, c, 0, amount));
  assert.equal(again.status, 200, again.body.why);
  assert.equal(s.r.openPocketTickets(HOSTER.pk, NOW).length, fits, 'one row for it');
  // spec ruling #5227 point 2: the amount is the round's and one ticket per (round, round key) - another amount is refused, nothing replaced
  const other = s.ask(ticketOf(rid, c, 0, amount - 1000n));
  assert.equal(other.status, 409, 'a second ticket of the same player and round is not a replacement');
  assert.match(other.body.why, /stake and fees/);
  // and once the round's entry has closed the tickets expire: the hoster has room again (a later round)
  const later = contractV(42, { entryCloseMs: BigInt(NOW + 1_200_000), startTimeMs: c.startTimeMs + 1n });
  const s2 = seat(SEATS[2], later, { now: () => NOW + 700000 });
  s2.r.db = s.r.db;   // the same seat's store
  assert.equal(s2.ask(ticketOf(s2.rid, later, 300, amount)).status, 200, 'expired tickets count nothing');
});

test('#4895 the seat refuses: a round before protocol 42, a round it does not sit on, a closed entry, a ticket over stake and fees, another expiry, no player signature', () => {
  const c = contractV(42);
  assert.equal(seat(SEATS[2], contractV(41)).ask(ticketOf(roundId(contractV(41)), c, 1, pocketCapMsat(c))).status, 409);
  const outsider = seat(key(77), c);
  assert.match(outsider.ask(ticketOf(outsider.rid, c, 1, pocketCapMsat(c))).body.why, /does not sit on that round/);
  const closed = seat(SEATS[2], c, { now: () => NOW + 600000 });
  assert.match(closed.ask(ticketOf(closed.rid, c, 1, pocketCapMsat(c))).body.why, /entry is closed/);
  const s = seat(SEATS[2], c);
  assert.match(s.ask(ticketOf(s.rid, c, 1, pocketCapMsat(c) + 1n)).body.why, /stake and fees/);
  assert.match(s.ask({ ...ticketOf(s.rid, c, 1, pocketCapMsat(c)), expiryMs: c.entryCloseMs + 1n }).body.why, /entry close/);
  assert.equal(s.ask(ticketOf(s.rid, c, 1, pocketCapMsat(c)), key(55).sk).status, 400, 'signed by someone else than the player');
  assert.equal(seat(SEATS[2], { ...c, stakeMsat: 0n }).ask(ticketOf(roundId({ ...c, stakeMsat: 0n }), c, 1, 1n)).status, 409, 'a free round');
  // spec 14838 point 4: a hoster this seat holds a slashable SERVED_FOREIGN_FILE proof against gets no ticket
  const barredSeat = seat(SEATS[2], c, { barred: (h) => h === toHex(HOSTER.pk) });
  const b = barredSeat.ask(ticketOf(barredSeat.rid, c, 1, pocketCapMsat(c)));
  assert.equal(b.status, 409); assert.match(b.body.why, /barred by a SERVED_FOREIGN_FILE proof/);
  assert.equal(barredSeat.ask(ticketOf(barredSeat.rid, c, 1, pocketCapMsat(c), OTHER_HOSTER)).status, 200, 'another hoster is not barred');
  // a ticket without a claim key does not read
  const noClaim = { ...pocketTicketToJson(ticketOf(s.rid, c, 1, pocketCapMsat(c))) }; delete noClaim.claimKey;
  assert.equal(pocketTicketAsk({ ticket: noClaim, playerSig: '00'.repeat(64) }, { round: s.r, censusFor: () => null, sign: () => null }).status, 400);
});

// kanban #7399: the range of a ticket's expiry and amount, at the signing door, the gossip door and in the reads of what is kept
test('#7399 no ticket with an expiry or amount past 2^53 - 1 is signed or kept, and a kept one is passed over, left in the store and said once', (t) => {
  const most = BigInt(Number.MAX_SAFE_INTEGER);
  for (const c of [contractV(42, { entryCloseMs: 9_100_000_000_000_000n }), contractV(42, { stakeMsat: 10n ** 18n })]) {
    const s = seat(SEATS[2], c), got = s.ask(ticketOf(s.rid, c, 1, pocketCapMsat(c)));
    assert.equal(got.status, 409, JSON.stringify(got.body));
    assert.match(got.body.why, /at most 9007199254740991/);
    assert.equal(s.r.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets').get().n, 0, 'nothing kept');
  }
  // the same from another census seat's gossip: the amount is the gossiped contract's
  const rich = contractV(42, { stakeMsat: 10n ** 18n }), r = seat(SEATS[2], rich);
  const heard = ticketOf(r.rid, rich, 2, pocketCapMsat(rich)), full = { ...heard, issuedMs: BigInt(NOW) };
  const said = pocketTicketHeard({ ticket: pocketTicketToJson(full), seat: toHex(SEATS[3].pk), sig: toHex(schnorr.sign(pocketTicketId(full), SEATS[3].sk)),
    contract: toHex(encodeRoundContract(rich)) }, { round: r.r, isCensusKey: () => true, verify });
  assert.equal(said.status, 409, JSON.stringify(said.body));
  assert.equal(r.r.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_heard').get().n, 0, 'not kept');

  // a row of each table as an earlier node kept them, on disk before the seat reads, and an honest ticket beside them
  const warned = t.mock.method(console, 'warn', () => {});
  const c = contractV(42), s = seat(SEATS[2], c), honest = ticketOf(s.rid, c, 1, pocketCapMsat(c)), old = ticketOf(s.rid, c, 3, pocketCapMsat(c));
  const far = Number(most) + 1000;
  s.r.db.prepare('INSERT INTO pocket_tickets (hoster, round_id, player, claim_key, id, amount_msat, expiry_ms, signed_ms, issued_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(HOSTER.pk, s.rid, old.player, old.claimKey, new Uint8Array(32).fill(0xee), '120000', far, NOW, NOW);
  s.r.db.prepare('INSERT INTO pocket_tickets_heard (hoster, id, round_id, player, amount_msat, expiry_ms, seats, heard_ms, first_seat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(HOSTER.pk, new Uint8Array(32).fill(0xed), s.rid, old.player, '9100000000000000', NOW + 600000, '["a","b"]', NOW, 'a');
  assert.equal(s.ask(honest).status, 200);
  assert.equal(s.r.openPocketTickets(HOSTER.pk, NOW).length, 1, 'the honest ticket counts');
  assert.equal(s.r.ownOpenPocketTickets(NOW).length, 1, 'and is told again');
  assert.deepEqual(s.r.ownOpenPocketHosters(NOW).map((x) => x.expiryMs), [NOW + 600000]);
  assert.equal(s.r.pocketTicketsByClaim(old.claimKey).length, 0);
  assert.equal(s.r.pocketTicketsOfRoundPlayer(s.rid, old.player).length, 0);
  assert.equal(s.ask(ticketOf(s.rid, c, 4, pocketCapMsat(c))).status, 200, 'the hoster still takes tickets');
  assert.equal(s.r.db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets').get().n, 3, 'the old row stays');
  assert.equal(warned.mock.calls.filter((x) => /2 kept ticket row/.test(x.arguments[0])).length, 1, 'said once');
});

test('#4895 protocol 42 only (owner 2026-12-16: with #5109): 40 and 41 rounds get no ticket (today\'s behaviour), 42 does', () => {
  for (const v of [40, 41]) {
    const c = contractV(v), s = seat(SEATS[2], c);
    const got = s.ask(ticketOf(s.rid, c, 1, pocketCapMsat(c)));
    assert.equal(got.status, 409, `protocol ${v}`); assert.equal(got.body.belowVersion, true); assert.match(got.body.why, /rule of protocol 42/);
    assert.equal(s.r.openPocketTickets(HOSTER.pk, NOW).length, 0, 'nothing kept');
  }
  const c = contractV(42), s = seat(SEATS[2], c);
  assert.equal(s.ask(ticketOf(s.rid, c, 1, pocketCapMsat(c))).status, 200);
});

test('#4895 the wallet frame funds only against a threshold of the round\'s seats; the hoster\'s own and a stranger\'s signature count for nothing', () => {
  const c = contractV(42), need = pocketThreshold(c);
  assert.equal(need, 5, '5 of 7');
  const t = { ...ticketOf(roundId(c), c, 1, pocketCapMsat(c)), issuedMs: BigInt(NOW) }, id = pocketTicketId(t);
  const sig = (k) => ({ seat: toHex(k.pk), sig: toHex(schnorr.sign(id, k.sk)) });
  const seats = c.nodes;
  // the four other seats and the hoster: four count
  let st = pocketTicketStands(t, [HOSTER, SEATS[1], SEATS[2], SEATS[3], SEATS[4]].map(sig), { seats, need, verify });
  assert.equal(st.ok, false); assert.equal(st.seats.length, 4);
  // a stranger and a copied signature add nothing
  st = pocketTicketStands(t, [SEATS[1], SEATS[2], SEATS[3], SEATS[4], SEATS[4], key(88)].map(sig), { seats, need, verify });
  assert.equal(st.ok, false, st.why);
  // a signature over another ticket (another amount) does not stand for this one
  const other = pocketTicketId({ ...t, amountMsat: 1n });
  st = pocketTicketStands(t, [...[SEATS[1], SEATS[2], SEATS[3], SEATS[4]].map(sig), { seat: toHex(SEATS[5].pk), sig: toHex(schnorr.sign(other, SEATS[5].sk)) }], { seats, need, verify });
  assert.equal(st.ok, false);
  st = pocketTicketStands(t, [SEATS[1], SEATS[2], SEATS[3], SEATS[4], SEATS[5]].map(sig), { seats, need, verify });
  assert.equal(st.ok, true, st.why);
  // the seats' own answers stand: each seat's door signs the same id
  const answers = [SEATS[1], SEATS[2], SEATS[3], SEATS[4], SEATS[5]].map((k) => seat(k, c).ask(t).body);
  assert.ok(answers.every((a) => a.ok && a.id === toHex(id)));
  assert.equal(pocketTicketStands(t, answers, { seats, need, verify }).ok, true);
});

test('#4895 the session key\'s scope is the player\'s: another signer or an expired scope does not stand', () => {
  const player = key(40), session = key(41).pk, ticketId = new Uint8Array(32).fill(3);
  const scope = { session, ticketId, mostMsat: 120_000n, expiryMs: BigInt(NOW + 1000) };
  const signed = { ...scope, sig: toHex(schnorr.sign(pocketScopeDigest(scope), player.sk)) };
  assert.equal(pocketScopeStands(signed, { player: player.pk, verify, nowMs: NOW }).ok, true);
  assert.equal(pocketScopeStands(signed, { player: key(42).pk, verify, nowMs: NOW }).ok, false);
  assert.equal(pocketScopeStands({ ...signed, mostMsat: 999_999n }, { player: player.pk, verify, nowMs: NOW }).ok, false, 'a raised amount is not signed');
  assert.equal(pocketScopeStands(signed, { player: player.pk, verify, nowMs: NOW + 1000 }).ok, false, 'expired');
});

test('#4895 the balance the player sees is the whole: main wallet and open pockets, what is in play on its own line', () => {
  const b = wholeBalance({ mainMsat: 2_900_000n, pockets: [{ round: 'aa', amountMsat: 120_000n, state: 'funded' }, { round: 'bb', amountMsat: 50_000n, state: 'returned' }] });
  assert.equal(b.totalMsat, 3_020_000n); assert.equal(b.pocketMsat, 120_000n); assert.equal(b.line, '120 sat in play this round');
  assert.equal(wholeBalance({ mainMsat: 1000n }).line, null);
});

test('#4895 a real seat answers POST /pocket-ticket (a round before 42 is refused by name)', async () => {
  const s = await joinedWithLock({});
  try {
    const p = key(60);
    const t = { hoster: s.c.nodes[1], round: s.rid, player: p.pk, claimKey: key(61).pk, amountMsat: 1000n, expiryMs: s.c.entryCloseMs, issuedMs: BigInt(Date.now()) };
    const res = await fetch(`http://127.0.0.1:${s.d.port}/pocket-ticket`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: pocketTicketToJson(t), playerSig: toHex(schnorr.sign(pocketTicketId(t), p.sk)) }) });
    const body = await res.json();
    if (Number(s.c.protocolVersion) >= 42) assert.notEqual(res.status, 404, body.why);
    else { assert.equal(res.status, 409); assert.match(body.why, /rule of protocol 42/); }
    assert.equal(res.headers.get('access-control-allow-origin'), '*', 'a login page on any origin can ask');
  } finally { await s.close(); }
});
