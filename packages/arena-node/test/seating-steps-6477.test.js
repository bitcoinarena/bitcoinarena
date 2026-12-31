// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH OF TWO COMPLETE SEATINGS STANDS (kanban #6477, ruled 2026-12-23): the one that more than half of the members both seat stepped to, counted over
// every signature a seat holds, whichever certificate brought it; else the draw's order (#738); else, and for a part of the other, the lower list hash.
// Seats hand each other the signatures one of them lacks, and seats that hold the same ones name the same seating.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { decodeSeatingCertificate, encodeJustification, encodeSeatingCertificate, seatingBefore, seatingId, seatingStanding, signSeatingBound, signSeen, verifySeating } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { seatingAgent } from '../src/seating-agent.js';
import { ROLE, hex, nodes, seats } from './seating-seen-fixture.js';

const ALL = nodes.map((_, i) => i), rank = new Map(hex.map((k, i) => [k, i]));
const signer = (i) => (m) => schnorr.sign(m, nodes[i].secret, new Uint8Array(32));
const keysOf = (list) => [...list].map((i) => nodes[Number(i)].pubkey);
const sorted = (keys) => [...keys].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
const seatingOf = (rid, list) => ({ roundId: rid, role: ROLE, seated: keysOf(list) });
const seenOf = (rid, list, i, leftOut = []) => { const present = sorted(keysOf(list)); return { present, leftOut, signature: signSeen({ roundId: rid, role: ROLE, seating: seatingId(seatingOf(rid, list)), present, leftOut }, signer(i)) }; };
/** The complete certificate of `list` (seat numbers) in which each of `steppers` signed bound to its own step from `from`, past `silent`; `leftOut`: what the step lists as left out. */
function certOf(rid, list, steppers = [], from = null, silent = null, leftOut = []) {
  const seating = seatingOf(rid, list), present = sorted(seating.seated);
  const why = new Map(steppers.map((i) => [i, { silent: true, of: keysOf(from), member: nodes[silent].pubkey, ...seenOf(rid, from, i, leftOut) }]));
  return encodeSeatingCertificate({ ...seating,
    signatures: [...list].map(Number).map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeatingBound(seating, signer(i), why.has(i) ? encodeJustification(why.get(i)) : null) })),
    seen: [{ present, leftOut: [], signatures: [...list].map(Number).map((i) => ({ nodePubkey: nodes[i].pubkey, signature: seenOf(rid, list, i).signature })) }],
    justifications: [...why].map(([i, justification]) => ({ nodePubkey: nodes[i].pubkey, justification })) });
}
const lower = (rid, a, b) => (toHex(seatingId(seatingOf(rid, a))) < toHex(seatingId(seatingOf(rid, b))) ? a : b);
const rowsOf = (net, i) => net.dbs.get(i).prepare('SELECT COUNT(*) AS n FROM seat_copies').get().n;
const post = (net, i, cert, opts) => net.agents.get(i).keepCert(net.rid, ROLE, cert, opts);
/** Seats that hold nothing yet, none of them running. */
const idle = () => { const net = seats({ down: ALL }); for (const i of ALL) net.boot(i); return net; };
/** Each certificate of `certs` handed to seat 0 in this order and to seat 1 in the other. */
const bothOrders = (net, certs) => { for (const c of certs) post(net, 0, c); for (const c of [...certs].reverse()) post(net, 1, c); return [net.certOf(0), net.certOf(1)]; };

// S and S less seat 3; E comes before L in the draw's order and neither is a part of the other: they share 0, 1, 2, 5 and 8
const S = '0123456', S2 = '012456', E = '0124578', L = '0123568';

test('#6477: the fixture - the two seatings are ordered, L the later one, and every certificate here stands', () => {
  const net = idle(), h = (list) => keysOf(list).map(toHex);
  assert.deepEqual([seatingBefore(rank, h(E), h(L)), seatingBefore(rank, h(L), h(E))], [true, false]);
  for (const c of [certOf(net.rid, S), certOf(net.rid, S2, [0, 1, 2, 4, 5, 6], S, 3), certOf(net.rid, E, [0, 1, 2, 5], L, 3), certOf(net.rid, L, [0, 1, 2, 5], E, 4)]) {
    const v = verifySeating(c, net.check);
    assert.equal(v.ok, true, v.why);
  }
});

test('#6477: six of six stepped from S to S2 - S2 stands at every seat, in either order, also when no copy carries more than two of the steps', () => {
  const net = idle();
  assert.deepEqual(bothOrders(net, [certOf(net.rid, S), certOf(net.rid, S2, [0, 1, 2, 4, 5, 6], S, 3)]), [S2, S2]);
  const parts = idle(), copies = [[0, 1], [2, 4], [5, 6]].map((who) => certOf(parts.rid, S2, who, S, 3));
  assert.deepEqual(bothOrders(parts, [certOf(parts.rid, S), ...copies]), [S2, S2]);
  for (const i of [0, 1]) assert.deepEqual([parts.stands(i), decodeSeatingCertificate(fromHex(parts.agents.get(i).certOf(parts.rid, ROLE))).justifications.length], [true, 6], 'the one it answers carries all six');
});

// S before S2 in no order at all: a seat that is handed the copies first knows the steps they carry when S comes
const orders = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map((rest) => [x, ...rest])));
for (const [to, from, silent, who] of [[S2, S, 3, [[0, 1], [2, 4], [5, 6]]], [E, L, 3, [[0], [1], [2]]]]) {
  test(`#6477: ${from} and three copies of ${to} with a part of the steps each - one certificate in all 24 orders, over a restart between any two`, () => {
    const { rid } = idle(), names = [from, ...who.map((w) => `${to} by ${w}`)], certs = [certOf(rid, from), ...who.map((w) => certOf(rid, to, w, from, silent))];
    const answers = new Map(), page = decodeSeatingCertificate(certs[0]);
    for (const order of orders([0, 1, 2, 3])) for (const restart of [0, 1, 2, 3]) {
      const net = seats({ down: ALL }), said = `${order.map((i) => names[i]).join(', ')}${restart ? `, restarted after ${restart}` : ''}`;
      net.boot(0);
      order.forEach((i, n) => { if (restart && n === restart) net.boot(0); post(net, 0, certs[i]); });
      const answer = net.agents.get(0).certOf(net.rid, ROLE), c = decodeSeatingCertificate(fromHex(answer));
      assert.deepEqual([net.certOf(0), net.stands(0), c.justifications.length, rowsOf(net, 0)], [to, true, who.flat().length, 1], said);
      assert.deepEqual(seatingStanding(rank, [page, c]).seated, c.seated, `the page, given ${from} and this answer: ${said}`);
      answers.set(answer, said);
    }
    assert.equal(answers.size, 1, `the same bytes: ${[...answers.values()].join(' | ')}`);
  });
}

test('#6477: a member that signs one seating again and again makes a seat keep three more copies of it, and the rest are not checked', () => {
  let checks = 0;
  const net = seats({ down: ALL, onVerify: () => { checks++; } });
  net.boot(0);
  post(net, 0, certOf(net.rid, E));
  ['012345', '01234', '01235', '01237'].forEach((from) => assert.deepEqual(post(net, 0, certOf(net.rid, E, [0], from, 3)), { ok: true, kept: false }));
  assert.deepEqual([net.certOf(0), net.stands(0), rowsOf(net, 0)], [E, true, 3]);
  const before = checks;
  for (const from of ['01238', '01345', '01347', '01348', '01357', '01358']) assert.deepEqual(post(net, 0, certOf(net.rid, E, [0], from, 3)), { ok: true, kept: false });
  assert.deepEqual([checks, rowsOf(net, 0)], [before, 3]);
  post(net, 0, certOf(net.rid, E, [1, 2], L, 3)); post(net, 0, certOf(net.rid, L));
  assert.equal(net.certOf(0), L, 'two of five so far');
  post(net, 0, certOf(net.rid, E, [0], L, 3));
  assert.equal(net.certOf(0), E, 'its step between the two seatings held counts all the same');
});

test('#6477: a step from a seating not held that lists keys of no node of the round is not kept (#6617)', () => {
  const net = idle();
  post(net, 0, certOf(net.rid, E));
  const k = post(net, 0, certOf(net.rid, E, [0], L, 3, [new Uint8Array(32).fill(0x77)]));
  assert.deepEqual([k.ok, /#6617/.test(k.why), rowsOf(net, 0)], [false, true, 0], k.why);
});

test('#6477: the lone step of member 0 moves nobody, whichever copy a seat is handed', () => {
  for (const [list, other, silent, stands] of [[E, L, 3, () => L], [S2, S, 3, lower]]) {
    const net = idle(), plain = certOf(net.rid, list), stepped = certOf(net.rid, list, [0], other, silent), rival = certOf(net.rid, other), want = stands(net.rid, list, other);
    assert.deepEqual(bothOrders(net, [rival, plain, stepped]), [want, want]);
    post(net, 2, rival); post(net, 2, stepped); post(net, 3, rival); post(net, 3, plain); post(net, 4, stepped); post(net, 4, rival);
    assert.deepEqual([2, 3, 4].map(net.certOf), [want, want, want], `${list} and ${other}`);
    for (const i of [0, 1, 2, 3, 4]) assert.deepEqual(net.agents.get(i).equivocationOf(net.rid), [], `seat ${i} names nobody`);
  }
});

test('#6477: more than half stepped each way - the steps decide nothing and the draw\'s order does', () => {
  const net = idle();
  assert.deepEqual(bothOrders(net, [certOf(net.rid, E, [1, 2, 5, 8], L, 3), certOf(net.rid, L, [0, 1, 2, 5], E, 4)]), [L, L]);
  const oneWay = idle();   // the same four steps to E with none back
  assert.deepEqual(bothOrders(oneWay, [certOf(oneWay.rid, E, [1, 2, 5, 8], L, 3), certOf(oneWay.rid, L)]), [E, E]);
});

test('#6477: a part of the other with no step at all - the lower list hash stands', () => {
  const net = idle(), want = lower(net.rid, S, S2);
  assert.deepEqual(bothOrders(net, [certOf(net.rid, S), certOf(net.rid, S2)]), [want, want]);
});

test('#6477: a seat keeps the steps of a seating that does not stand, over a restart too', () => {
  const net = idle();
  post(net, 0, certOf(net.rid, L)); post(net, 0, certOf(net.rid, E, [0], L, 3));
  assert.deepEqual([net.certOf(0), rowsOf(net, 0)], [L, 1]);
  net.boot(0);
  assert.equal(net.certOf(0), L);
  const k = post(net, 0, certOf(net.rid, E, [1, 2], L, 3));
  assert.equal(k.replaced, true, `three of the five they share, two of them in this copy: ${JSON.stringify(k)}`);
  assert.deepEqual([net.certOf(0), rowsOf(net, 0)], [E, 1], 'and L is kept beside it');
});

/** Nine running seats, each holding what `handed(rid, seat)` says, and every POST /seating between them as `from>to`. */
function running(handed) {
  const posts = [];
  const agentOf = (from) => (o) => seatingAgent({ ...o, fetcher: (url, init) => { if (new URL(url).pathname === '/seating') posts.push(`${from}>${new URL(url).host}`); return o.fetcher(url, init); } });
  const net = seats({ agentOf });
  for (const i of ALL) for (const c of handed(net.rid, i)) assert.ok(post(net, i, c).kept, `seat ${i}`);
  return { net, posts };
}
const splits = {
  'half of the steps each': { want: () => E, handed: (rid, i) => [certOf(rid, L), certOf(rid, E, i < 4 ? [0, 1] : [2, 5], L, 3)].slice(i % 2 ? 0 : 1) },
  'one seating each, no majority of steps': { want: () => L, handed: (rid, i) => [i < 5 ? certOf(rid, E, [0], L, 3) : certOf(rid, L)] },
  'one seating each, a part of the other': { want: (rid) => lower(rid, S, S2), handed: (rid, i) => [i < 5 ? certOf(rid, S2, [0], S, 3) : certOf(rid, S)] },
};
for (const [name, { want, handed }] of Object.entries(splits)) {
  test(`#6477: nine seats handed different copies (${name}) end on one seating, stay there, and stop posting`, async () => {
    const { net, posts } = running((rid, i) => handed(rid, i).slice(0, 1));
    for (const i of ALL) for (const c of handed(net.rid, i).slice(1)) post(net, i, c);
    await net.run(60000);
    assert.equal(net.one, want(net.rid), net.trail());
    const most = Math.max(...ALL.flatMap((from) => ALL.map((to) => posts.filter((p) => p === `${from}>seat-${to}`).length)));
    console.log(`  MEASURED ${name}: ${posts.length} certificates posted by nine seats, at most ${most} from one to another, all on one seating at ${net.oneAt / 1000} s`);
    // what a seat holds changes with a seating or a member's step only: two seatings and the steps used here are at most five states, two certificates each
    assert.ok(most <= 10, `${most} from one seat to another`);
    const before = posts.length, held = ALL.map((i) => net.agents.get(i).certOf(net.rid, ROLE));
    await net.run(118000, () => assert.deepEqual(ALL.map(net.certOf), ALL.map(() => net.one), 'no seat moves again'));
    assert.deepEqual([posts.length - before, ALL.map((i) => net.agents.get(i).certOf(net.rid, ROLE))], [0, held], 'nothing is posted and nothing changes once all hold the same');
    // THE PAGE holds what the seats answer it, one certificate each, and asks the same rule
    const page = seatingStanding(rank, held.map((c) => decodeSeatingCertificate(fromHex(c))));
    assert.equal(page.seated.map((k) => hex.indexOf(toHex(k))).join(''), net.one);
  });
}

test('#6477: a seat out of reach while the steps went round is handed them when it answers again, after the start too', async () => {
  const FAR = 8;
  let cutOff = false;
  const net = seats({ cut: (from, to) => cutOff && (from === FAR || to === FAR) });
  for (const i of ALL) post(net, i, certOf(net.rid, L));
  await net.run(130000);   // the round started at 120 s: all nine confirmed L, and none reads it again
  assert.equal(net.one, L, net.trail());
  cutOff = true;
  post(net, 0, certOf(net.rid, E, [0, 1, 2], L, 3));
  await net.run(200000);
  assert.deepEqual(ALL.map(net.certOf), ALL.map((i) => (i === FAR ? L : E)));
  cutOff = false;
  await net.run(560000);
  assert.equal(net.certOf(FAR), E, net.trail());
});

test('#6477: a page that reads one more copy, from a member that withholds steps, names the seating the seats do', () => {
  const net = idle(), cert = (...a) => decodeSeatingCertificate(certOf(net.rid, ...a));
  const held = cert(E, [0, 1, 2], L, 3);
  for (const extra of [cert(E), cert(E, [0], L, 3), cert(L)]) assert.deepEqual(seatingStanding(rank, [extra, held]).seated, held.seated);
});

for (const held of [[L, E], [E]]) test(`#6477: a stranger's copies add no row and are checked within its budget (#7026) only, at a seat that holds ${held.join(' and ')}`, () => {
  let checks = 0;
  const net = seats({ down: ALL, onVerify: () => { checks++; } });
  net.boot(0);
  for (const list of held) post(net, 0, certOf(net.rid, list));
  const rows = rowsOf(net, 0), STRANGER = { from: '203.0.113.1' };
  let before = checks;
  const junk = decodeSeatingCertificate(certOf(net.rid, E));
  junk.signatures[0] = { ...junk.signatures[0], signature: new Uint8Array(64).fill(1) };
  for (let n = 0; n < 100; n++) assert.deepEqual([post(net, 0, encodeSeatingCertificate(junk), STRANGER).status, checks], [undefined, before], 'a copy that claims no new step is answered unchecked');
  const claims = (n) => { const d = decodeSeatingCertificate(certOf(net.rid, E, [1], L, 3)); const s = Uint8Array.from(d.justifications[0].justification.signature); s.set([n, 0x5a], 40); d.justifications[0].justification.signature = s; return encodeSeatingCertificate(d); };
  for (let n = 0; n < 60; n++) { const k = post(net, 0, claims(n), STRANGER); assert.deepEqual([k.ok, k.status], [false, undefined], k.why); }
  before = checks;
  for (let n = 60; n < 200; n++) assert.equal(post(net, 0, claims(n), STRANGER).status, 429);
  assert.deepEqual([checks, rowsOf(net, 0), net.certOf(0)], [before, rows, held[0]]);
});

test('#7761: a judge is told every seating with a certificate here, the replaced one too, whichever came first', () => {
  const told = (net, i) => net.agents.get(i).seatingsOf({}, net.rid, ROLE).map((seats) => seats.map((k) => hex.indexOf(toHex(k))).join('')).sort();
  const net = idle();
  assert.deepEqual(told(net, 0), []);
  bothOrders(net, [certOf(net.rid, E), certOf(net.rid, L)]);
  for (const i of [0, 1]) assert.deepEqual(told(net, i), [E, L].sort(), `seat ${i}`);
});
