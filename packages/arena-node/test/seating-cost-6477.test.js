// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE RULE OF TWO COMPLETE SEATINGS MAY COST (kanban #6477): a stranger's largest POST /seating is one decode of it before a signature is checked, a
// member's padded lists never make a certificate larger than a page reads (#6617), an honest one of any size is kept, and "not yet" is asked again.
// Counted in list keys and bytes, never by the clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Reader } from '../../arena-protocol/src/encode.js';
import { decodeSeatingCertificate, encodeJustification, encodeSeatingCertificate, seatingId, seatingStanding, signSeatingBound, signSeen, verifySeating } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { seatingAgent, SEATING_CERT_MOST, SEATING_CERT_READ_MOST } from '../src/seating-agent.js';
import { ROLE, hex, nodes, seats } from './seating-seen-fixture.js';

const ALL = nodes.map((_, i) => i), rank = new Map(hex.map((k, i) => [k, i]));
const S = '0123456', S2 = '012456', E = '0124578', L = '0123568';   // S2: S less seat 3; E and L share 0, 1, 2, 5 and 8, L the later in the draw's order
const signer = (i) => (m) => schnorr.sign(m, nodes[i].secret, new Uint8Array(32));
const keysOf = (list) => [...list].map((i) => nodes[Number(i)].pubkey);
const sorted = (keys) => [...keys].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
const made = (n, tag = 1) => Array.from({ length: n }, (_, i) => { const k = new Uint8Array(32); k[0] = tag; new DataView(k.buffer).setUint32(1, i); return k; });
const seenBy = (rid, list, i, present, leftOut) => signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated: keysOf(list) }), present, leftOut }, signer(i));
/** The step of seat `i` from `from` past `silent`, its SEEN with `leftOut`. */
const stepOf = (rid, i, from, silent, leftOut = []) => { const present = sorted(keysOf(from)); return { silent: true, of: keysOf(from), member: nodes[silent].pubkey, present, leftOut, signature: seenBy(rid, from, i, present, leftOut) }; };
/** The complete certificate of `list`; `steps`: seat -> its justification; `padded`: seat -> made-up keys it lists as present in its own SEEN. */
function certOf(rid, list, steps = {}, padded = {}) {
  const seating = { roundId: rid, role: ROLE, seated: keysOf(list) }, ids = [...list].map(Number), clean = ids.filter((i) => !padded[i]);
  const group = (who, present) => ({ present, leftOut: [], signatures: who.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: seenBy(rid, list, i, present, []) })) });
  return encodeSeatingCertificate({ ...seating,
    signatures: ids.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeatingBound(seating, signer(i), steps[i] ? encodeJustification(steps[i]) : null) })),
    seen: [group(clean, sorted(seating.seated)), ...Object.entries(padded).map(([i, keys]) => group([Number(i)], sorted([...seating.seated, ...keys])))],
    justifications: Object.entries(steps).map(([i, justification]) => ({ nodePubkey: nodes[i].pubkey, justification })) });
}
const steps = (rid, who, from, silent, leftOut = []) => Object.fromEntries(who.map((i) => [i, stepOf(rid, i, from, silent, leftOut)]));
const post = (net, i, cert, opts) => net.agents.get(i).keepCert(net.rid, ROLE, cert, opts);
const one = (options = {}) => { const net = seats({ down: ALL, ...options }); net.boot(0); return net; };
/** Every certificate seat `i` holds, the one it answers first. */
const heldBy = (net, i) => ['seat_certs', 'seat_copies'].flatMap((t) => net.dbs.get(i).prepare(`SELECT cert FROM ${t}`).all().map((r) => new Uint8Array(r.cert)));
/** Seat `i` holds member `k`'s signature over `list`, bound to `step`, as it gathers one itself: in no certificate. */
function gathered(net, i, k, list, step) {
  const seating = { roundId: net.rid, role: ROLE, seated: keysOf(list) }, why = encodeJustification(step);
  net.dbs.get(i).prepare('INSERT INTO seat_sigs (round_id, role, seating, node, signature, justification, seated) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(net.rid, ROLE, toHex(seatingId(seating)), hex[k], signSeatingBound(seating, signer(k), why), why, JSON.stringify(seating.seated.map(toHex)));
}
/** Seat `seat` cannot draw the round while `on`. */
function blindable(seat) {
  const eyes = { on: false, agentOf: (i) => (i !== seat ? seatingAgent : (o) => seatingAgent({ ...o, roster: { ...o.roster, committeeFor: (...a) => (eyes.on ? { ok: false, why: 'no chain view' } : o.roster.committeeFor(...a)) } })) };
  return eyes;
}
const steppers = (certs, list) => [...new Set(certs.map(decodeSeatingCertificate).filter((c) => toHex(seatingId(c)) === list).flatMap((c) => (c.justifications || []).map((x) => hex.indexOf(toHex(x.nodePubkey)))))].sort();
function readable(net, i) {
  for (const c of heldBy(net, i)) {
    const v = verifySeating(c, net.check);
    assert.equal(v.ok, true, v.why);
    assert.ok(c.length <= SEATING_CERT_READ_MOST, `${c.length} bytes`);
  }
}
/** The list keys decoded while `run` runs. */
function keysRead(run) {
  const { bytes32 } = Reader.prototype;
  let n = 0;
  Reader.prototype.bytes32 = function counted() { n++; return bytes32.call(this); };
  try { return [run(), n]; } finally { Reader.prototype.bytes32 = bytes32; }
}

test('#6477: a post of the largest size is decoded once before its budget, and nothing of it is checked', () => {
  let checks = 0;
  const net = one({ onVerify: () => { checks++; } }), STRANGER = { from: '203.0.113.1' };
  post(net, 0, certOf(net.rid, L)); post(net, 0, certOf(net.rid, E));
  const [, around] = keysRead(() => heldBy(net, 0).forEach(decodeSeatingCertificate));
  const c = decodeSeatingCertificate(certOf(net.rid, E, steps(net.rid, [1], L, 3))), forged = { ...c.justifications[0].justification, signature: new Uint8Array(64).fill(1) };
  const claim = (n, more = {}) => encodeSeatingCertificate({ ...c, justifications: [{ ...c.justifications[0], justification: { ...forged, signature: new Uint8Array(64).fill(n) } }], ...more });
  // thousands of signatures of one key, and a step from a seating of thousands
  const repeated = Array.from({ length: 5000 }, () => c.signatures[1]);
  const wide = claim(1, { signatures: [...c.signatures, ...repeated], justifications: [{ ...c.justifications[0], justification: { ...forged, of: made(16000) } }] });
  // a step between the two held, and a SEEN of thousands
  const long = claim(2, { seen: [{ ...c.seen[0], present: made(30000) }] });
  for (const cert of [wide, long]) assert.ok(cert.length > 0.9 * SEATING_CERT_MOST && cert.length <= SEATING_CERT_MOST, `${cert.length} bytes`);
  const before = checks, once = (cert) => { const [k, n] = keysRead(() => post(net, 0, cert, STRANGER)); assert.ok(n <= cert.length / 32 + 2 * around, `${n} keys read of ${cert.length} bytes`); return k; };
  assert.equal(once(wide).superseded, true, 'answered as a copy that says nothing new');
  assert.match(once(long).why, /#6617/);
  assert.equal(checks, before);
  for (let n = 10; n < 70; n++) assert.equal(post(net, 0, claim(n), STRANGER).status, undefined);
  const spent = checks;
  assert.deepEqual([once(claim(3, { seen: [{ ...c.seen[0], present: made(30000, 2) }] })).status, checks], [429, spent]);
});

test('#6477: a member\'s SEEN padded to the limit does not stay the one a seat answers, and no certificate passes the limit', () => {
  const { rid } = one(), room = Math.floor((SEATING_CERT_READ_MOST - certOf(rid, E, {}, { 0: made(1) }).length) / 32);
  const padded = certOf(rid, E, {}, { 0: made(room) });
  assert.ok(padded.length <= SEATING_CERT_READ_MOST && padded.length > SEATING_CERT_READ_MOST - 64, `${padded.length} bytes`);
  const stepped = certOf(rid, E, steps(rid, [0], L, 3)), others = certOf(rid, E, steps(rid, [1, 2], L, 3)), clean = certOf(rid, E);
  for (const certs of [[padded, stepped, others, certOf(rid, L)], [stepped, certOf(rid, L), padded, others], [certOf(rid, L), padded, others, stepped]]) {
    const net = one();
    for (const c of certs) { post(net, 0, c); readable(net, 0); }
    assert.deepEqual([net.certOf(0), steppers(heldBy(net, 0), toHex(seatingId(decodeSeatingCertificate(clean))))], [E, [0, 1, 2]]);
  }
  const net = one();
  post(net, 0, padded); post(net, 0, clean);
  assert.equal(net.agents.get(0).certOf(rid, ROLE), toHex(clean), 'the clean copy takes its place');
  post(net, 0, padded);
  assert.equal(net.agents.get(0).certOf(rid, ROLE), toHex(clean), 'and it does not come back');
});

test('#6477: two members with steps too large for one certificate - every step is held, each certificate is one a page reads, and seats and page name one seating', () => {
  const { rid } = one(), id = toHex(seatingId(decodeSeatingCertificate(certOf(rid, E))));
  const large = [0, 1].map((i) => certOf(rid, E, steps(rid, [i], L, 3, made(2100, i + 1)))), honest = certOf(rid, E, steps(rid, [2, 5, 8], L, 3)), l = certOf(rid, L);
  assert.ok(large[0].length + large[1].length > SEATING_CERT_READ_MOST + certOf(rid, E).length, 'the two do not fit into one');
  for (const certs of [[l, ...large, honest], [l, honest, large[1], large[0]]]) {
    const net = one();
    for (const c of certs) { post(net, 0, c); readable(net, 0); }
    assert.deepEqual([net.certOf(0), steppers(heldBy(net, 0), id)], [E, [0, 1, 2, 5, 8]]);
    const page = seatingStanding(rank, [l, fromHex(net.agents.get(0).certOf(rid, ROLE))].map(decodeSeatingCertificate));
    assert.equal(toHex(seatingId(page)), id);
  }
});

test('#6477: nine honest seats of a census of 1,000 left out put the steps together in a certificate larger than a page reads: none is lost', async () => {
  const absent = made(1000), net = seats({ censusOf: () => ({ absent: absent.map(toHex), stalled: [] }) });
  const parts = [[0, 1], [2, 4], [5, 6]].map((who) => certOf(net.rid, S2, steps(net.rid, who, S, 3, absent)));
  for (const i of ALL) { post(net, i, certOf(net.rid, S)); post(net, i, parts[i % 3]); }
  await net.run(60000);
  assert.equal(net.one, S2, net.trail());
  for (const i of ALL) {
    const cert = fromHex(net.agents.get(i).certOf(net.rid, ROLE));
    assert.deepEqual([net.stands(i), decodeSeatingCertificate(cert).justifications.length, cert.length > SEATING_CERT_READ_MOST], [true, 6, true], `seat ${i}: ${cert.length} bytes`);
  }
});

test('#6477: a seat that cannot draw the round while the steps are handed on takes them as soon as it can', async () => {
  const BLIND = 8, blind = blindable(BLIND), net = seats({ agentOf: blind.agentOf });
  for (const i of ALL) post(net, i, certOf(net.rid, L));
  await net.run(130000);   // past the start, all nine confirmed L and none reads it again
  assert.equal(net.one, L, net.trail());
  blind.on = true;
  assert.equal(post(net, BLIND, certOf(net.rid, E)).status, 425);
  post(net, 0, certOf(net.rid, E, steps(net.rid, [0, 1, 2], L, 3)));
  await net.run(500000);   // the others hand it the steps for the sixth time at some 450 s, and for the seventh at some 770 s
  assert.deepEqual(ALL.map(net.certOf), ALL.map((i) => (i === BLIND ? L : E)));
  blind.on = false;
  await net.run(520000);
  assert.equal(net.certOf(BLIND), E, net.trail());
});

// Ten minutes after the start a seat reads only the rounds it did not confirm, and entry is closed: it moves only for an entry made under the later seating (kanban #5211)
for (const [what, listed] of [['and one restarted since it confirmed, long after the start, with nobody to hand it the steps, once the others list an entry', ['5a'.repeat(32)]], ['that one keeps what it confirmed when nobody entered', []]]) test(`#6477: ${what}`, async () => {
  const BLIND = 8, blind = blindable(BLIND), net = seats({ listed, agentOf: blind.agentOf, cut: (from, to) => blind.alone && to === BLIND });
  for (const i of ALL) post(net, i, certOf(net.rid, L));
  await net.run(130000);
  assert.equal(net.one, L, net.trail());
  const later = certOf(net.rid, E, steps(net.rid, [0, 1, 2], L, 3));
  net.at = 710000;   // entry closes at 720000
  for (const i of ALL) if (i !== BLIND) post(net, i, later);
  net.at = 730000;
  net.boot(BLIND);
  blind.alone = blind.on = true;
  assert.equal(post(net, BLIND, later).status, 425);
  assert.deepEqual(ALL.map(net.certOf), ALL.map((i) => (i === BLIND ? L : E)));
  blind.on = false;
  await net.run(740000);
  assert.equal(net.certOf(BLIND), listed.length ? E : L, net.trail());
});

test('#6477: a seat that has no room for what it is handed for over a minute is handed it again, and no more once it took it', async () => {
  const FULL = 8;
  let full = false, refused = 0;
  const agentOf = (i) => (o) => {
    const a = seatingAgent(o), { keepCert } = a;
    if (i === FULL) a.keepCert = (...args) => { if (!full) return keepCert(...args); refused++; return { ok: false, status: 429, why: 'over its budget' }; };
    return a;
  };
  const net = seats({ agentOf });
  for (const i of ALL) post(net, i, certOf(net.rid, L));
  await net.run(130000);
  assert.equal(net.one, L, net.trail());
  full = true;
  post(net, 0, certOf(net.rid, E, steps(net.rid, [0, 1, 2], L, 3)));
  await net.run(220000);
  assert.deepEqual(ALL.map(net.certOf), ALL.map((i) => (i === FULL ? L : E)));
  assert.ok(refused > 8 && refused <= 8 * 8, `${refused} posts from eight seats`);
  full = false;
  await net.run(320000);
  assert.equal(net.certOf(FULL), E, net.trail());
  full = true; refused = 0;
  await net.run(500000);
  assert.equal(refused, 0, 'and no more once it holds it');
});

test('#6477: a signature held loose, or a copy, that the draw of now does not allow goes into no certificate', () => {
  const net = one(), of = '1023456';   // seat 1 before seat 0: the order of a draw taken back
  post(net, 0, certOf(net.rid, E));
  gathered(net, 0, 0, E, stepOf(net.rid, 0, of, 3));
  net.dbs.get(0).prepare('INSERT INTO seat_copies (round_id, role, cert) VALUES (?, ?, ?)').run(net.rid, ROLE, certOf(net.rid, E, { 1: stepOf(net.rid, 1, of, 3) }));
  post(net, 0, certOf(net.rid, E, steps(net.rid, [2], L, 3)));
  readable(net, 0);
  assert.deepEqual(steppers(heldBy(net, 0), toHex(seatingId(decodeSeatingCertificate(certOf(net.rid, E))))), [2]);
});

test('#6477: two seats that hold the same certificates name one seating, though member 0 gave one of them a signature that fits into none', () => {
  const { rid } = one(), id = toHex(seatingId(decodeSeatingCertificate(certOf(rid, E)))), two = steps(rid, [1, 2], L, 3), three = steps(rid, [0, 1, 2], L, 3);
  // how many made-up keys member 0 can list in its SEEN of the certificate with these steps, and a page still reads it
  const room = (why) => Math.floor((SEATING_CERT_READ_MOST - certOf(rid, E, why, { 0: made(1) }).length) / 32);
  const step = stepOf(rid, 0, L, 3), before = stepOf(rid, 0, S, 4);
  const longer = { ...step, prior: { signature: signSeatingBound({ roundId: rid, role: ROLE, seated: keysOf(L) }, signer(0), encodeJustification(before)), justification: before } };   // from S to L, then to E
  const seatsWith = (certs, loose) => {
    const net = one(); net.boot(1);
    gathered(net, 0, 0, E, loose);
    for (const i of [0, 1]) for (const c of [...certs, certOf(rid, L)]) { post(net, i, c); readable(net, i); }
    return { net, said: () => [0, 1].map((i) => [net.certOf(i), steppers(heldBy(net, i), id)]) };
  };
  const only = seatsWith([certOf(rid, E, two, { 0: made(room(two)) })], step);
  assert.deepEqual(only.said(), [[L, [1, 2]], [L, [1, 2]]], 'its step is in no certificate: two of the five they share');
  const covered = seatsWith([certOf(rid, E, two, { 0: made(room(three) - 1) }), certOf(rid, E, three, { 0: made(room(three)) })], longer);
  assert.deepEqual(covered.said(), [[E, [0, 1, 2]], [E, [0, 1, 2]]], 'its step in a certificate counts, whatever else it signed');
  const { net, said } = seatsWith([certOf(rid, E, two)], step);
  assert.deepEqual(said(), [[E, [0, 1, 2]], [L, [1, 2]]], 'one that fits goes into the certificate');
  for (const c of heldBy(net, 0)) post(net, 1, c);
  assert.deepEqual(said(), [[E, [0, 1, 2]], [E, [0, 1, 2]]], 'and is handed on with it');
});
