// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEEN THAT LISTS KEYS OF NO NODE (kanban #6617): a seated member signed a SEEN with 4,096 made-up keys in each list, every seat kept it and put it in
// the certificate, and GET /seating answered more than the 256 KiB a page reads. Such a SEEN is not kept, and a certificate of that size that carries
// one is not taken. Nine drawn, seven seats; seat 3 is the dishonest one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { seats, nodes, certificateOf, hex, ROLE } from './seating-seen-fixture.js';
import { seatingAgent, SEATING_CERT_READ_MOST } from '../src/seating-agent.js';
import { SEATING_ANSWER_MAX } from '../../arena-client/src/committee.js';
import { decodeSeatingCertificate, encodeSeatingCertificate, seatingId, signSeen } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const X = 3, OBSERVER = 8, FIRST = '0123456', PAST_X = '0124567';
const made = (n, tag = 1) => Array.from({ length: n }, (_, i) => `${tag.toString(16).padStart(2, '0')}${i.toString(16).padStart(6, '0')}`.padEnd(64, '0'));
const sorted = (keys) => [...new Set(keys)].sort();
const answerOf = (certHex) => JSON.stringify({ cert: certHex, index: Number.MAX_SAFE_INTEGER }).length;

test('#6617 the largest certificate taken without its lists read is one a page reads', () => {
  assert.ok(answerOf('0'.repeat(2 * SEATING_CERT_READ_MOST)) <= SEATING_ANSWER_MAX);
});

// what seat 3 puts in its own signed SEEN: [present, leftOut]
const lists = {
  '4,096 made-up keys in each list': [sorted([...hex, ...made(4096 - 9)]), made(4096, 2)],
  'one made-up key among those present': [sorted([...hex, ...made(1)]), []],
  'one made-up key called left out': [sorted(hex), made(1)],
};
for (const [name, [present, leftOut]] of Object.entries(lists)) {
  test(`#6617 a member signs a SEEN with ${name}: not kept, the seats certify past it and a page reads the answer`, async () => {
    let net = null, said = null;
    net = seats({ dishonest: { [X]: (e) => ({ sig: e.sig && (said ??= net.reseen(X, e.sig, { present, leftOut })) }) } });
    await net.run();
    assert.ok(said, 'it was handed');
    assert.equal(net.one, PAST_X, net.trail());
    for (const i of net.honest) assert.ok(answerOf(net.agents.get(i).certOf(net.rid, ROLE)) <= SEATING_ANSWER_MAX, `seat ${i}`);
  });
}

// the certificate of the first seating with seat 3's SEEN signed over other lists, as seat 3 can build it from the signatures the others hand out
function withSeenOf(cert, rid, members) {
  const c = decodeSeatingCertificate(cert), seated = c.seated;
  const mine = new Set(members.map(([i]) => hex[i]));
  const groups = c.seen.map((g) => ({ ...g, signatures: g.signatures.filter((x) => !mine.has(toHex(x.nodePubkey))) })).filter((g) => g.signatures.length);
  for (const [i, present, leftOut] of members) {
    const l = { present: present.map(fromHex), leftOut: leftOut.map(fromHex) };
    groups.push({ ...l, signatures: [{ nodePubkey: nodes[i].pubkey,
      signature: signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated }), ...l }, (m) => schnorr.sign(m, nodes[i].secret, new Uint8Array(32))) }] });
  }
  return encodeSeatingCertificate({ ...c, seen: groups });
}
async function certified(options = {}) {
  const net = seats({ down: [OBSERVER], ...options });
  await net.run(10000);
  assert.equal(net.one, FIRST, net.trail());
  const clean = certificateOf(net, [0, 1, 2, 3, 4, 5, 6]);
  net.boot(OBSERVER);
  return { net, clean, at: net.agents.get(OBSERVER) };
}

test('#6617 a member posts its own certificate with made-up keys: refused, and the honest one is kept after it', async () => {
  const { net, clean, at } = await certified();
  const bloated = withSeenOf(clean, net.rid, [[X, sorted([...hex, ...made(4096 - 9)]), made(4096, 2)]]);
  assert.ok(answerOf(toHex(bloated)) > SEATING_ANSWER_MAX, 'larger than a page reads');
  for (let again = 0; again < 2; again++) {
    const r = at.keepCert(net.rid, ROLE, bloated);
    assert.deepEqual([r.ok, /#6617/.test(r.why)], [false, true], r.why);
  }
  assert.deepEqual(at.keepCert(net.rid, ROLE, clean), { ok: true, kept: true });
});

test('#6617 a certificate a page reads is taken with a made-up key in it, and so is a large one most drawn seats hold', async () => {
  for (const [count, options] of [[20, {}], [4087, { supersede: true, mostHoldBytes: true }]]) {
    const { net, clean, at } = await certified();
    const other = withSeenOf(clean, net.rid, [[X, sorted([...hex, ...made(count)]), []]]);
    assert.equal(other.length > SEATING_CERT_READ_MOST, count === 4087);
    const r = at.keepCert(net.rid, ROLE, other, options);
    assert.equal(r.kept, true, r.why);
  }
});

test('#6617 an honest certificate of a census of 1,000 nodes left out is taken, larger than a page reads', async () => {
  const absent = made(1000);
  const { net, clean, at } = await certified({ censusOf: () => ({ absent, stalled: [] }) });
  const large = withSeenOf(clean, net.rid, Array.from({ length: 7 }, (_, i) => [i, sorted(hex.slice(0, 9 - (i % 3))), sorted(absent.slice(i))]));
  assert.ok(large.length > SEATING_CERT_READ_MOST, `${large.length} bytes`);
  assert.deepEqual(at.keepCert(net.rid, ROLE, large), { ok: true, kept: true });
});

test('#6617 seats that read the census apart keep each other\'s SEEN: a node one calls absent the other calls stalled, and one that came back', async () => {
  const [gone] = made(1);
  const net = seats({ censusOf: (i) => (i < 4 ? { absent: [gone], stalled: [] } : { absent: [], stalled: [gone] }) });
  await net.run(10000);
  assert.deepEqual([net.one, net.oneAt], [FIRST, 0], net.trail());
  let back = null;
  const came = seats({ censusOf: () => ({ absent: [gone], stalled: [] }),
    dishonest: { [X]: (e) => ({ sig: e.sig && (back ??= came.reseen(X, e.sig, { present: sorted([...hex, gone]), leftOut: [gone] })) }) } });
  await came.run(10000);
  assert.deepEqual([came.one, came.oneAt], [FIRST, 0], came.trail());
});

// The late seat 8 holds the first seating; the others certify the one past the silent seat 3. `liars` answer its batch with that certificate carrying
// seat 0's SEEN of 4,000 made-up keys - one dishonest member, or every seat of an older build that kept it
for (const [who, liars, takes] of [['one member answers', [0], false], ['every other seat answers', [0, 1, 2, 3, 4, 5, 6, 7], true]]) {
  test(`#6617 the confirm read and a certificate larger than a page reads: ${who} with it`, async () => {
    let lie = null;
    const net = seats({ dishonest: { [X]: () => ({ sig: null }) }, down: [OBSERVER], agentOf: () => (o) => seatingAgent({ ...o, fetcher: async (url, init) => {
      const answer = await o.fetcher(url, init), u = new URL(url);
      if (!lie || u.pathname !== '/seating-batch' || !liars.includes(Number(u.host.split('-')[1]))) return answer;
      const j = await answer.json();
      for (const r of Object.values(j.rounds)) r.cert = { [ROLE]: toHex(lie) };
      return new Response(JSON.stringify(j));
    } }) });
    await net.run(90000);
    assert.equal(net.one, PAST_X, net.trail());
    const clean = fromHex(net.agents.get(0).certOf(net.rid, ROLE)), c = decodeSeatingCertificate(clean);
    const signed = { present: sorted([...hex, ...made(4000)]).map(fromHex), leftOut: [] };
    const others = c.seen.map((g) => ({ ...g, signatures: g.signatures.filter((x) => toHex(x.nodePubkey) !== hex[0]) })).filter((g) => g.signatures.length);
    lie = encodeSeatingCertificate({ ...c, seen: [...others, { ...signed, signatures: [{ nodePubkey: nodes[0].pubkey,
      signature: signSeen({ roundId: net.rid, role: ROLE, seating: seatingId(c), ...signed }, (m) => schnorr.sign(m, nodes[0].secret, new Uint8Array(32))) }] }] });
    net.boot(OBSERVER);
    assert.equal(net.agents.get(OBSERVER).keepCert(net.rid, ROLE, certificateOf(net, [0, 1, 2, 3, 4, 5, 6])).kept, true);
    await net.run(118000);
    const held = net.agents.get(OBSERVER).certOf(net.rid, ROLE);
    assert.equal(held === toHex(lie), takes, `${answerOf(held)} bytes: ${net.logs[OBSERVER].slice(-3).join(' | ')}`);
    assert.equal(answerOf(held) > SEATING_ANSWER_MAX, takes);
  });
}
