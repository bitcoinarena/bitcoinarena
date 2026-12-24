// kanban #7026: a copy of a round's certificate with a broken SEEN, justification or presig was refused under the key the honest one shares
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A member's signatures are read off GET /seating-batch before the certificate is out, so a stranger posts such a copy to every seat first
// (POST /seating needs no bond). The refusal was remembered by the seated's signatures alone (#3254): the seat then refused the honest
// certificate, a peer's and the one it built itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatingAgent } from '../src/seating-agent.js';
import { decodeSeatingCertificate, encodeSeatingCertificate } from '../../arena-protocol/src/seating.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { ROLE, hex, seats } from './seating-seen-fixture.js';

// seat 0 holds one template-3 bond, and seat 6 signs its first seating to nobody: the others take the silent step past it
const bond = { txid: 'aa'.repeat(32), vout: 0, digest: new Uint8Array(32).fill(7) };
let holdsRead = true;
const holdsOf = () => (holdsRead ? { ok: true, plan: new Map([[hex[0], [bond]]]) } : { ok: false, why: 'the census is not read' });
let checks = 0;
const round = (over = () => ({})) => seats({ dishonest: { 6: () => ({ sig: null, relay: [] }) }, agentOf: () => (o) => seatingAgent({ ...o, holdsOf, ...over(o) }), onVerify: () => { checks++; } });
/** As server.js POST /seating hands a body on. */
const post = (net, i, bytes) => { const d = decodeSeatingCertificate(bytes); return net.agents.get(i).keepCert(d.roundId, d.role, encodeSeatingCertificate(d)); };

const reference = round();
await reference.run();
const honest = fromHex(reference.agents.get(0).certOf(reference.rid, ROLE));

const spoiled = (change) => { const d = decodeSeatingCertificate(honest); change(d); return encodeSeatingCertificate(d); };
/** `bytes` with one more (key, signature) pair of a node it does not seat. */
const padded = (bytes, n) => { const d = decodeSeatingCertificate(bytes); return encodeSeatingCertificate({ ...d, signatures: [...d.signatures, { nodePubkey: new Uint8Array(32).fill(n + 1), signature: new Uint8Array(64).fill(n) }] }); };
/** A certificate of another seating, its signatures not good for it. */
const otherSeating = (n) => spoiled((d) => { d.seated = d.seated.slice(0, 6); d.signatures = d.signatures.filter((x) => d.seated.some((k) => toHex(k) === toHex(x.nodePubkey))); d.seen[0].signatures[0].signature = new Uint8Array(64).fill(n); });
const flip = (bytes) => { const b = Uint8Array.from(bytes); b[0] ^= 1; return b; };
const COPIES = {
  SEEN: spoiled((d) => { d.seen[0].signatures[0].signature = flip(d.seen[0].signatures[0].signature); }),
  justification: spoiled((d) => { d.justifications[0].justification.signature = flip(d.justifications[0].justification.signature); }),
  presig: spoiled((d) => { d.presigs[0].signature = flip(d.presigs[0].signature); }),
};

for (const [part, copy] of Object.entries(COPIES)) {
  test(`#7026: after a copy with a broken ${part}, the honest certificate of a peer stands`, () => {
    const net = round();
    for (const i of net.honest) {
      assert.equal(post(net, i, copy).ok, false, `seat ${i} refuses the broken copy`);
      const before = checks;
      assert.equal(post(net, i, copy).ok, false);
      assert.equal(post(net, i, padded(copy, i)).ok, false);
      assert.equal(checks, before, `seat ${i} checks that copy once, whatever other signatures are on it (#3254)`);
      assert.deepEqual(post(net, i, honest), { ok: true, kept: true }, `seat ${i} takes the honest one`);
    }
  });

  test(`#7026: after a copy with a broken ${part}, every seat builds and keeps its own`, async () => {
    const net = round();
    for (const i of net.honest) assert.equal(post(net, i, copy).ok, false);
    await net.run();
    for (const i of net.honest) assert.equal(net.certOf(i), reference.certOf(0), `seat ${i}\n${net.trail()}`);
  });
}

test('#7026: a refusal because the holds could not be read is not remembered', () => {
  const net = round();
  holdsRead = false;
  const early = post(net, 0, honest);
  holdsRead = true;
  assert.match(String(early.why), /cannot read that round's holds yet/);
  assert.deepEqual(post(net, 0, honest), { ok: true, kept: true });
});

test('#7440: while the holds cannot be read a certificate costs its sender nothing, and this seat no check', (t) => {
  const net = round(), HONEST = '203.0.113.4';
  const sent = () => { const d = decodeSeatingCertificate(honest); return net.agents.get(0).keepCert(d.roundId, d.role, honest, { from: HONEST }); };
  holdsRead = false;
  const before = checks, said = Array.from({ length: 65 }, () => sent().status);
  holdsRead = true;
  t.diagnostic(`${said.filter((s) => s === 429).length} of 65 refused as too many, ${checks - before} checks`);
  assert.deepEqual([...new Set(said)], [425]);
  assert.equal(checks, before);
  assert.deepEqual(sent(), { ok: true, kept: true });
});

test('#6337: a certificate refused on the draw of a block that was taken back stands once the seat draws again', () => {
  let oldBlock = true;
  const net = round(({ roster }) => ({ roster: { ...roster, committeeFor: (rid, role) => { const d = roster.committeeFor(rid, role); return d.ok && oldBlock ? { ok: true, drawn: d.drawn.slice(2) } : d; } } }));
  assert.match(String(post(net, 0, honest).why), /which the draw did not draw/);
  oldBlock = false;
  assert.deepEqual(post(net, 0, honest), { ok: true, kept: true });
});

test('#7026: a caller whose certificates were refused 60 times in a minute gets no more checks, and everybody else is served', async () => {
  // no certificate is handed over, so a seat that did not build one has it from the batch answers
  const net = round(({ fetcher }) => ({ fetcher: async (url, init) => { if (new URL(url).pathname === '/seating') throw new Error('timeout'); return fetcher(url, init); } }));
  const STRANGER = '203.0.113.1';
  const from = (who, i, bytes) => { const d = decodeSeatingCertificate(bytes); return net.agents.get(i).keepCert(d.roundId, d.role, encodeSeatingCertificate(d), { from: who }); };
  const tail = (n) => spoiled((d) => { const x = d.seen[0].signatures[0]; x.signature = Uint8Array.from(x.signature); x.signature.set([n & 255, (n >> 8) ^ 0x5a], 40); });
  for (const i of net.honest) {
    for (let again = 0; again < 100; again++) assert.equal(from(STRANGER, i, tail(0)).status, undefined, 'one copy, again and again, is judged once');
    for (let n = 1; n < 60; n++) assert.equal(from(STRANGER, i, tail(n)).status, undefined);
    const before = checks;
    for (let n = 60; n < 1000; n++) assert.equal(from(STRANGER, i, tail(n)).status, 429);
    assert.equal(checks, before, `seat ${i}: no signature checked past the 60th refusal`);
    assert.equal(from(STRANGER, i, tail(1)).status, undefined, 'a copy refused already is answered as before');
  }
  assert.equal(from(STRANGER, 0, honest).status, 429, 'the honest one too, from that address');
  assert.deepEqual(from('203.0.113.2', 0, honest), { ok: true, kept: true });
  assert.deepEqual(from(STRANGER, 0, padded(honest, 1)), { ok: true, kept: false }, 'the one held is answered, over the budget too');
  await net.run();
  for (const i of net.honest) assert.equal(net.certOf(i), reference.certOf(0), `seat ${i}\n${net.trail()}`);
  // a minute on, the address is judged again
  assert.equal(from(STRANGER, 0, otherSeating(1)).status, undefined);
});

test('#7026: an accepted certificate is not counted against its caller', () => {
  const net = round();
  const post = (bytes) => { const d = decodeSeatingCertificate(bytes); return net.agents.get(0).keepCert(d.roundId, d.role, encodeSeatingCertificate(d), { from: '203.0.113.3' }); };
  for (let n = 1; n < 60; n++) assert.equal(post(otherSeating(n)).status, undefined);
  assert.equal(post(honest).kept, true);
  assert.equal(post(otherSeating(60)).status, undefined, 'the 60th refusal');
  assert.equal(post(otherSeating(61)).status, 429);
});
