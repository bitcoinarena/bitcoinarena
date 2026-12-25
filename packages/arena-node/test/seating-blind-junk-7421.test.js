// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A JUNK POST AT A SEAT THAT CANNOT DRAW THE ROUND NOW (kanban #7421): it took back that the round's certificate was confirmed, so the seat read the drawn
// seats once more. Its signatures are checked first, which needs no draw: one that does not stand is refused and counts against its caller (#7026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingAgent } from '../src/seating-agent.js';
import { decodeSeatingCertificate, encodeJustification, encodeSeatingCertificate, seatingId, signSeatingBound, signSeen } from '../../arena-protocol/src/seating.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ROLE, nodes, seats } from './seating-seen-fixture.js';

const BLIND = 8, L = '0123568', E = '0124578', STRANGER = '203.0.113.1';
const signer = (i) => (m) => schnorr.sign(m, nodes[i].secret, new Uint8Array(32));
const keysOf = (list) => [...list].map((i) => nodes[Number(i)].pubkey);
const sorted = (keys) => [...keys].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
const seenBy = (rid, list, i) => signSeen({ roundId: rid, role: ROLE, seating: seatingId({ roundId: rid, role: ROLE, seated: keysOf(list) }), present: sorted(keysOf(list)), leftOut: [] }, signer(i));
/** The complete certificate of `list`; the seats `who` stepped to it from `from` past `silent`. */
function certOf(rid, list, { who = [], from, silent } = {}) {
  const seating = { roundId: rid, role: ROLE, seated: keysOf(list) }, ids = [...list].map(Number);
  const step = (i) => ({ silent: true, of: keysOf(from), member: nodes[silent].pubkey, present: sorted(keysOf(from)), leftOut: [], signature: seenBy(rid, from, i) });
  return encodeSeatingCertificate({ ...seating, signatures: ids.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: signSeatingBound(seating, signer(i), who.includes(i) ? encodeJustification(step(i)) : null) })),
    seen: [{ present: sorted(seating.seated), leftOut: [], signatures: ids.map((i) => ({ nodePubkey: nodes[i].pubkey, signature: seenBy(rid, list, i) })) }],
    justifications: who.map((i) => ({ nodePubkey: nodes[i].pubkey, justification: step(i) })) });
}
/** Nine seats that all hold and confirmed L, long after the round's start; seat BLIND restarted since, and cannot draw. */
async function confirmedThenBlind() {
  const eyes = { blind: false }, count = { reads: 0, checks: 0 };
  const agentOf = (i) => (o) => seatingAgent(i !== BLIND ? o : { ...o,
    roster: { ...o.roster, committeeFor: (...a) => (eyes.blind ? { ok: false, why: 'no chain view' } : o.roster.committeeFor(...a)) },
    fetcher: (url, init) => { if (new URL(url).pathname === '/seating-batch') count.reads++; return o.fetcher(url, init); } });
  const net = seats({ agentOf, onVerify: (seat) => { if (seat === BLIND) count.checks++; } });
  const post = (i, cert, from) => net.agents.get(i).keepCert(net.rid, ROLE, cert, from ? { from } : {});
  for (let i = 0; i < 9; i++) post(i, certOf(net.rid, L));
  await net.run(130000);
  assert.equal(net.one, L, net.trail());
  net.at = 730000;   // out of the tick's index, 10 minutes after the start
  net.boot(BLIND);
  eyes.blind = true; count.reads = count.checks = 0;
  return { net, post, eyes, count };
}
const confirmed = (net) => net.dbs.get(BLIND).prepare('SELECT confirmed FROM seat_certs WHERE role = ?').get(ROLE).confirmed;
/** A certificate with junk in its signatures, another one for each `n`. */
const junk = (cert, n) => { const c = decodeSeatingCertificate(cert); return encodeSeatingCertificate({ ...c, signatures: c.signatures.map((x) => ({ ...x, signature: new Uint8Array(64).fill(n) })) }); };

test('#7421: junk posted to a seat that cannot draw now leaves its round confirmed, and it reads nobody for it', async (t) => {
  const { net, post, eyes, count } = await confirmedThenBlind();
  const said = post(BLIND, junk(certOf(net.rid, E), 1), STRANGER);
  eyes.blind = false;
  await net.run(760000);
  t.diagnostic(`${count.reads} reads of the drawn seats, ${count.checks} signature check(s)`);
  assert.equal(said.ok, false);
  assert.equal(count.reads, 0);
  assert.equal(confirmed(net), 1);
  assert.equal(count.checks, 1);
});

test('#7421: such posts count against their caller: 60 a minute are checked, and another caller is still heard', async () => {
  const { net, post, count } = await confirmedThenBlind();
  for (let n = 1; n <= 60; n++) assert.notEqual(post(BLIND, junk(certOf(net.rid, E), n), STRANGER).status, 429, `${n}`);
  assert.equal(post(BLIND, junk(certOf(net.rid, E), 61), STRANGER).status, 429);
  assert.equal(count.checks, 60);
  assert.equal(post(BLIND, certOf(net.rid, E), '203.0.113.2').status, 425);
});

test('#7421: a certificate that says it is signed by thousands costs no check', async () => {
  const { net, post, count } = await confirmedThenBlind();
  const c = decodeSeatingCertificate(certOf(net.rid, E)), many = Array.from({ length: 2000 }, (_, i) => { const k = new Uint8Array(32).fill(7); new DataView(k.buffer).setUint32(0, i); return k; });
  assert.equal(post(BLIND, encodeSeatingCertificate({ ...c, seated: many, signatures: many.map((k) => ({ nodePubkey: k, signature: new Uint8Array(64).fill(1) })) }), STRANGER).ok, false);
  assert.equal(count.checks, 0);
  assert.equal(confirmed(net), 1);
});

test('#7421: a certificate its members signed is read for as before, with and without a step, and counts against nobody', async () => {
  for (const step of [{}, { who: [0, 1, 2], from: L, silent: 3 }]) {
    const { net, post, eyes } = await confirmedThenBlind(), cert = certOf(net.rid, E, step), HONEST = '203.0.113.3';
    for (let i = 0; i < BLIND; i++) post(i, cert);
    for (let n = 0; n < 70; n++) assert.equal(post(BLIND, cert, HONEST).status, 425, `${n}`);
    assert.equal(confirmed(net), 0);
    eyes.blind = false;
    await net.run(760000);
    assert.equal(net.certOf(BLIND), net.certOf(0), net.trail());
  }
});
