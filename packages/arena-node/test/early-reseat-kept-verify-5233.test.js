// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE EARLY RESEAT'S SIGNATURE CHECKS, KEPT (kanban #5233, CPU profile of a restarted test host seat 2026-12-17: takeWords under earlyReseatWatchTable
// was 14-15 % of the seat's busy thread - every pass pulls each table's STALLED words from every seat and checked each again, the word's signature and
// every seated member's signature on the certificate it carries). server.js now hands createEarlyReseat a keptVerifierOf verifier. Here: the words a seat
// takes are the same with the kept verifier as with the plain one - good words, a word whose certificate carries a junk signature, a word of another
// table, a word signed by a non-member - and a second pass over the same words checks no signature again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { keptVerifierOf } from '../src/verified.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';

const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const secrets = Array.from({ length: 9 }, (_, i) => taggedHash('TEST/5233', Uint8Array.of(i)));
const pks = secrets.map((s) => schnorr.getPublicKey(s));

function words() {
  // the table's certificate: the first five of the draw (score order = list order), each signs the seating
  const seated = pks.slice(0, 5);
  const s = { roundId: fromHex(ANCHOR), role: 'settlement', seated };
  const good = encodeSeatingCertificate({ ...s, signatures: seated.map((k, i) => ({ nodePubkey: k, signature: signSeating(s, (d) => schnorr.sign(d, secrets[i])) })) });
  const junk = encodeSeatingCertificate({ ...s, signatures: seated.map((k, i) => ({ nodePubkey: k, signature: i === 3 ? new Uint8Array(64).fill(7) : signSeating(s, (d) => schnorr.sign(d, secrets[i])) })) });
  const nodes = seated.map(toHex).sort();
  const word = (i, extra = {}, anchor = ANCHOR) => ({ ...makeStalled({ anchor, keyEpoch: 1, tip: 100, nodes, absent: [], signer: toHex(pks[i]) }, (d) => schnorr.sign(d, secrets[i])), cert: toHex(good), certIndex: 0, ...extra });
  return [word(0), word(1), word(2, { cert: toHex(junk) }), word(3), word(4, {}, toHex(new Uint8Array(32).fill(0xb8))),
    { ...word(1), sig: toHex(new Uint8Array(64).fill(9)) }, word(8)];
}
// this seat's own committee is another one (pks 4..8), so every word's seating must be proved by its certificate against the draw
const ctx = { anchorHex: ANCHOR, seriesId: null, roundIndex: 0, ownNodes: pks.slice(4, 9).map(toHex), drawn: pks.slice(0, 7), slots: 7 };

function seat(verify) {
  return createEarlyReseat({ db: openStore(':memory:'), me: pks[8], sign: (d) => schnorr.sign(d, secrets[8]), verify, fetcher: async () => new Response('', { status: 404 }), log: () => {} });
}

test('#5233 takeWords with the kept verifier takes exactly the words the plain verifier takes, and a second pass checks no signature again', () => {
  let plainCalls = 0, keptCalls = 0;
  const plain = (s, m, k) => { plainCalls++; try { return schnorr.verify(s, m, k); } catch { return false; } };
  const under = (s, m, k) => { keptCalls++; return schnorr.verify(s, m, k); };
  const a = seat(plain), b = seat(keptVerifierOf(under, 16384));
  const list = words();
  const na = a.takeWords(list, ctx), nb = b.takeWords(list, ctx);
  assert.equal(nb, na, 'as many words taken');
  assert.ok(na >= 3, `the good words are taken (${na})`);
  assert.deepEqual(b.wordsOf(ANCHOR), a.wordsOf(ANCHOR), 'the same words held');
  assert.ok(!a.wordsOf(ANCHOR).some((w) => w.signer === toHex(pks[2])), 'the word whose certificate carries a junk signature is not taken');
  // the next passes: the same words pulled again from every seat
  const firstKept = keptCalls, firstPlain = plainCalls;
  for (let pass = 0; pass < 3; pass++) { assert.equal(a.takeWords(list, ctx), b.takeWords(list, ctx)); }
  assert.deepEqual(b.wordsOf(ANCHOR), a.wordsOf(ANCHOR));
  assert.equal(keptCalls, firstKept, 'no signature checked again with the kept verifier');
  assert.ok(plainCalls >= firstPlain * 3, `the plain verifier checked them all again (${firstPlain} -> ${plainCalls})`);
});

test('#5233 the kept verifier answers what the plain one answers, a throw included (false)', () => {
  const v = keptVerifierOf((s, m, k) => schnorr.verify(s, m, k), 4);
  const m = new Uint8Array(32).fill(1), sig = schnorr.sign(m, secrets[0]);
  for (let i = 0; i < 3; i++) {
    assert.equal(v(sig, m, pks[0]), true);
    assert.equal(v(sig, m, pks[1]), false);
    assert.equal(v(sig.subarray(0, 63), m, pks[0]), false);
    assert.equal(v(sig, m, new Uint8Array(32)), false);
  }
});
