// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6149: a holder counts a ticket and a statement under every seating the draw bears, whoever handed a certificate and in what order
// (ticket-seats.js; model spec/tla/slash-locked). Real certificates of a table of seven, nine drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createTicketSeats } from '../src/ticket-seats.js';
import { contractFor } from './window-fixture.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { seriesTemplate, seriesRound, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeSeatingCertificate, seatingId, signSeatingBound, signSeen } from '../../arena-protocol/src/seating.js';
import { pocketTicketId, pocketLockedDigest } from '../../arena-protocol/src/pocket.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => { const sk = taggedHash('ARENA/test/TicketSeats', new TextEncoder().encode(String(n))), pub = schnorr.getPublicKey(sk); return { sk, pub, hex: toHex(pub) }; };
const DRAWN = Array.from({ length: 9 }, (_, i) => key(`drawn-${i}`)), HOSTER = key('hoster'), PLAYER = key('player');
const RPS_TABLE = fromHex('a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea');
const pick = (...at) => at.map((i) => DRAWN[i]);
// drawn 0..6 sat first; a check-in seated 7 in the place of 6, a later one 8 in the place of 5
const FIRST = pick(0, 1, 2, 3, 4, 5, 6), LATER = pick(0, 1, 2, 3, 4, 5, 7), LAST = pick(0, 1, 2, 3, 4, 7, 8);
const template = seriesTemplate({ ...contractFor(FIRST.map((k) => k.pub), 600000n, ['http://127.0.0.1:1']), gameId: RPS_TABLE, protocolVersion: 42 }, seriesIndexAt(NETWORK_ID_REGTEST, Date.now()) + 3);
const contract = seriesRound(template, 20), rid = roundId(contract);
const about = { networkId: contract.networkId, round: toHex(rid), player: PLAYER.hex, hoster: HOSTER.hex };
const ticket = { hoster: HOSTER.pub, round: rid, player: PLAYER.pub, claimKey: PLAYER.pub, amountMsat: 20_000_000n, expiryMs: 2_000_000n, issuedMs: 1_000_000n };

const certOf = (seats, index) => {
  const s = { roundId: roundId(seriesRound(template, index)), role: 'settlement', seated: seats.map((k) => k.pub) }, seating = seatingId(s), present = seats.map((k) => k.pub).sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const by = [...seats].sort((a, b) => (a.hex < b.hex ? -1 : 1)), signed = (k) => (d) => schnorr.sign(d, k.sk);
  return { index, cert: toHex(encodeSeatingCertificate({ ...s, signatures: seats.map((k) => ({ nodePubkey: k.pub, signature: signSeatingBound(s, signed(k)) })),
    seen: [{ present, leftOut: [], signatures: by.map((k) => ({ nodePubkey: k.pub, signature: signSeen({ ...s, seating, present, leftOut: [] }, signed(k)) })) }] })) };
};
const first = certOf(FIRST, 0), later = certOf(LATER, 10), last = certOf(LAST, 19);
const ticketBy = (seats) => seats.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(pocketTicketId(ticket), k.sk)) }));
const statedBy = (seats, amountMsat = '5000000') => ({ amountMsat, sigs: seats.map((k) => ({ seat: k.hex, sig: toHex(schnorr.sign(pocketLockedDigest({ ...about, amountMsat }), k.sk)) })) });

/** A holder without the round: `hands` seat hex -> the certificate it hands over (null: none). `asked` the seats it asked. */
function holder(hands = new Map(), over = {}) {
  const asked = [];
  let ms = 0;
  const seats = createTicketSeats({ committeeFor: () => ({ ok: true, drawn: DRAWN.map((k) => ({ pubkey: k.pub })) }), templateOf: () => template,
    ask: async (base) => { asked.push(base); return hands.get(base) ?? null; }, verify: (sig, m, k) => schnorr.verify(sig, m, k), now: () => ms, ...over });
  const judge = async (o, how) => {
    const got = await seats.stands(contract, rid, { ticket, about, bases: () => new Map(DRAWN.map((k) => [k.hex, k.hex])), ...o }, how);
    return got && { ...got, ticketUnder: got.bears.seating?.index ?? null, saysUnder: got.says ? got.says.seating?.index ?? null : undefined };
  };
  return { judge, asked, wait: (by) => { ms += by; } };
}

test('one seat that hands the first certificate neither stays nor stops the next fetch, in any order of the answers', async () => {
  const o = { sigs: ticketBy(pick(0, 1, 2, 3, 7)), stated: statedBy(pick(1, 2, 3, 4, 7)) };
  for (const liar of pick(0, 1, 7)) {
    const h = holder(new Map(DRAWN.map((k) => [k.hex, k === liar ? first : later])));
    const got = await h.judge(o);
    assert.deepEqual([got.ticketUnder, got.saysUnder, got.says.amountMsat], [10, 10, '5000000'], `${DRAWN.indexOf(liar)} hands the first one`);
    assert.deepEqual(h.asked.length, new Set(h.asked).size, 'each signer asked once');
  }
  const alone = holder(new Map(DRAWN.map((k) => [k.hex, first])));
  assert.equal(await alone.judge(o), null, 'no seat has the later one yet');
  const kept = new Map([[DRAWN[0].hex, first]]), h = holder(kept);
  assert.equal(await h.judge(o), null);
  kept.set(DRAWN[1].hex, later);
  assert.equal(await h.judge(o), null, 'a seat is asked once a minute');
  h.wait(60001);
  assert.equal((await h.judge(o)).ticketUnder, 10, 'and then again, though a certificate is held');
});

test('two holders handed different certificates count alike: the claim brings the one it stands under, for the ticket and for the statement', async () => {
  const o = { sigs: ticketBy(pick(0, 1, 2, 3, 7)), stated: statedBy(pick(0, 1, 2, 7, 8)) };
  const a = await holder(new Map(DRAWN.map((k) => [k.hex, k.hex === DRAWN[0].hex ? later : last]))).judge(o);
  assert.equal(a.saysUnder, 19);
  const deaf = holder();
  const b = await deaf.judge({ ...o, brought: [a.bears.seating, a.says.seating] });
  assert.deepEqual([b.ticketUnder, b.says], [a.ticketUnder, a.says], 'nobody handed it anything');
  assert.deepEqual(deaf.asked, []);
  assert.equal(await holder().judge(o), null, 'without the certificate it stands nowhere: the test is of what was brought');
});

test('no five signatures from two seatings make one, and a certificate the draw or a seated seat does not bear seats nobody', async () => {
  const every = new Map([[DRAWN[0].hex, first], [DRAWN[1].hex, last]]);
  assert.equal(await holder(every).judge({ sigs: ticketBy(pick(0, 1, 5, 6, 7)) }), null, 'four of the first, three of the last');
  const strangers = certOf([...pick(0, 1), ...Array.from({ length: 5 }, (_, i) => key(`stranger-${i}`))], 10);
  const unsigned = { index: 10, cert: `${later.cert.slice(0, -2)}${later.cert.endsWith('00') ? '01' : '00'}` }, ahead = certOf(LATER, 21), misnamed = { ...later, index: 11 };
  for (const [what, cert] of Object.entries({ strangers, unsigned, ahead, misnamed, junk: { index: 0, cert: 'zz' }, none: {} }))
    assert.equal(await holder(new Map(DRAWN.map((k) => [k.hex, cert]))).judge({ sigs: ticketBy(pick(0, 1, 2, 3, 7)), brought: [cert, null] }), null, what);
});

test('only drawn seats that signed are asked, never the hoster; a round this seat holds is asked about only where no certificate shows its seats', async () => {
  const h = holder(), sigs = [...ticketBy(pick(0, 1, 7)), { seat: DRAWN[2].hex, sig: '00'.repeat(64) }, ...ticketBy([key('stranger')])];
  assert.equal(await h.judge({ sigs, stated: statedBy(pick(3)) }), null);
  assert.deepEqual(h.asked.sort(), pick(0, 1, 7, 3).map((k) => k.hex).sort());
  const plain = holder();
  assert.equal((await plain.judge({ sigs: ticketBy(pick(0, 1, 2, 3, 4)), named: FIRST.map((k) => k.pub) })).ticketUnder, null, 'the draw bears it');
  assert.deepEqual(plain.asked, []);
  const row = { sigs: ticketBy(pick(0, 1, 2, 3, 7)), named: LATER.map((k) => k.pub) };
  assert.ok(await holder().judge(row), 'it stands by the round held here, though nobody has the certificate');
  assert.equal((await holder(new Map(DRAWN.map((k) => [k.hex, later]))).judge(row)).ticketUnder, 10, 'and comes with it where a seat has it');
  const reseated = holder(new Map(), { reseatsOf: () => [LATER.map((k) => k.pub)] });
  assert.ok(await reseated.judge({ sigs: ticketBy(pick(0, 1, 2, 3, 7)) }), 'a table drawn anew because its key could not form');
});
