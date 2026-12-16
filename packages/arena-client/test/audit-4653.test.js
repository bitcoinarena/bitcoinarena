// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4653 (audit wf20 c0-page-census-3): the page's early reseat (arena-client committee.js earlyReseatOf, kanban #4455) groups the seats' GET /reseat
// answers by reseatDigest and keeps the FIRST copy of each reseat in seat order - but the digest does not cover the reseat's `words`
// (the f+1 STALLED words reseatChecks reads H and the exclusions from). One seat ahead of the honest ones in the round's node list
// answers the honest, threshold-signed reseat with its words emptied: every honest seat's copy is dropped as "the same reseat", the
// check fails on the hostile copy, and the page keeps the stalled seating the seats left - it deals to (and names as liars against) a
// committee whose key never formed. Safe behaviour: a reseat that stands on an honest seat's answer is taken whatever another seat hands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { makeStalled, reseatTrigger, reseatDigest, reseatChecks } from '../../arena-protocol/src/early-reseat.js';
import { earlyReseatOf, forgetReseats } from '../src/committee.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const CONTRACT = { settlementSlots: 7, gameVerifySlots: 7, roundIndex: 12, seriesId: new Uint8Array(32).fill(0x5e) };
const secrets = Array.from({ length: 10 }, (_, i) => new Uint8Array(32).fill(i + 1));
const pks = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const secretOf = new Map(pks.map((k, i) => [k, secrets[i]]));

function build() {
  const S = pks.slice(0, 7).slice().sort();                 // the certified seating the page holds
  const out = S.slice(4);                                    // three members that never dealt
  const speakers = S.slice(0, 4);
  const words = speakers.map((k, i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100 + i, nodes: S, absent: out, signer: k }, (d) => schnorr.sign(d, secretOf.get(k))));
  const t = reseatTrigger(words, { anchor: ANCHOR, nodes: S, verify });
  assert.equal(t.ok, true, t.why);
  const seated = [...speakers, ...pks.slice(7)].sort();      // the draw at H: the four that dealt and three new nodes
  const r = { anchor: ANCHOR, scope: 0, base: t.base, keyEpoch: t.keyEpoch, H: t.H, blockHash: toHex(new Uint8Array(32).fill(0xbb)),
    seated: { game: seated, settlement: seated }, excluded: t.excluded, words };
  const digest = reseatDigest(r);
  const answerOf = (k) => ({ node: k, reseats: [{ ...r, sig: toHex(schnorr.sign(digest, secretOf.get(k))) }] });
  return { S, r, seated, answerOf };
}

test('fixture: the honest seats\' reseat stands and the page takes it', async () => {
  forgetReseats();
  const { S, r, seated, answerOf } = build();
  const nodes = seated.map((_, i) => `http://seat${i}`);
  const fetcher = async (url) => Response.json(answerOf(seated[Number(new URL(url).hostname.slice(4))]));
  const sigs = seated.map((k) => ({ node: k, sig: answerOf(k).reseats[0].sig }));
  assert.equal(reseatChecks(r, { anchor: ANCHOR, scope: 0, nodes: S, sigs, verify, slots: 7 }).ok, true);
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  assert.ok(taken, 'taken');
  assert.deepEqual(taken.seated.settlement, seated);
});

test('one seat that hands the honest reseat with its words emptied, ahead of the honest seats, does not stop the page taking it', async () => {
  forgetReseats();
  const { S, seated, answerOf } = build();
  const hostile = seated[0];
  const nodes = ['http://hostile', ...seated.slice(1).map((_, i) => `http://seat${i + 1}`)];
  const fetcher = async (url) => {
    const h = new URL(url).hostname;
    if (h === 'hostile') { const a = answerOf(hostile); a.reseats[0] = { ...a.reseats[0], words: [] }; return Response.json(a); }
    return Response.json(answerOf(seated[Number(h.slice(4))]));
  };
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  assert.ok(taken, 'the page dropped the honest, threshold-signed reseat and stays on the stalled seating');
  assert.deepEqual(taken.seated.settlement, seated);
});
