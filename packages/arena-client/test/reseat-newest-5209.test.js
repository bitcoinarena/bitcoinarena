// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5209 (live 2026-12-16 ~21:55Z, RPS table 9fb81bd6, measured read-only at all 14 seats): two early reseats (#4455) of the one certified
// seating stood side by side - H 166740 (two members excluded) and H 166752 (three others excluded). Eight seats answered the committee of the
// H 166752 one, six that of the H 166740 one; seats holding both seat by the NEWEST (server.js seatedOfRound -> early-reseat-seat latest()).
// The page took the LOWEST H, so the eight seats outnumbered it and every paid join was refused ("8 seats name other seats than this client
// worked out"). The page now takes the newest reseat that stands, as the seats do; a later link of a chain still needs the reseat it replaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { makeStalled, reseatTrigger, reseatDigest } from '../../arena-protocol/src/early-reseat.js';
import { earlyReseatOf, forgetReseats } from '../src/committee.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa9));
const CONTRACT = { settlementSlots: 7, gameVerifySlots: 7, roundIndex: 12, seriesId: new Uint8Array(32).fill(0x5d) };
const secrets = Array.from({ length: 13 }, (_, i) => new Uint8Array(32).fill(i + 1));
const pks = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const secretOf = new Map(pks.map((k, i) => [k, secrets[i]]));
const S = pks.slice(0, 7).slice().sort();   // the certified seating

/** A reseat of `nodes` at `scope`: `speakers` say STALLED (tips from `tip`) naming `out`; the draw seats `seated`. */
function reseat({ nodes, scope = 0, speakers, out, tip, seated }) {
  const words = speakers.map((k, i) => makeStalled({ anchor: ANCHOR, scope, keyEpoch: 1, tip: tip + i, nodes, absent: out, signer: k }, (d) => schnorr.sign(d, secretOf.get(k))));
  const t = reseatTrigger(words, { anchor: ANCHOR, nodes, verify, scope });
  assert.equal(t.ok, true, t.why);
  const s = [...seated].sort();
  const r = { anchor: ANCHOR, scope, base: t.base, keyEpoch: t.keyEpoch, H: t.H, blockHash: toHex(new Uint8Array(32).fill(0xbc)), seated: { game: s, settlement: s }, excluded: t.excluded, words };
  const d = reseatDigest(r);
  return { r, signed: (k) => ({ ...r, sig: toHex(schnorr.sign(d, secretOf.get(k))) }) };
}
const pageOf = (answers) => { const nodes = answers.map((_, i) => `http://seat${i}`);
  return { nodes, fetcher: async (url) => Response.json(answers[Number(new URL(url).hostname.slice(4))]) }; };

test('#5209 two reseats of the one seating: the page takes the newest, as the seats seat by it', async () => {
  forgetReseats();
  const X = reseat({ nodes: S, speakers: S.slice(0, 4), out: S.slice(4), tip: 100, seated: [...S.slice(0, 4), ...pks.slice(7, 10)] });
  const Y = reseat({ nodes: S, speakers: S.slice(3), out: S.slice(0, 3), tip: 160, seated: [...S.slice(3), ...pks.slice(10, 13)] });
  assert.ok(X.r.H < Y.r.H, `H ${X.r.H} < ${Y.r.H}`);
  // as live: some seats hold only X, some only Y, some both (each answers what it holds, signed by itself)
  const answers = [];
  for (const k of X.r.seated.settlement) answers.push({ node: k, reseats: [X.signed(k)] });
  for (const k of Y.r.seated.settlement) answers.push({ node: k, reseats: [Y.signed(k)] });
  for (const k of Y.r.seated.settlement.slice(0, 2)) answers.push({ node: k, reseats: [X.signed(k), Y.signed(k)].map((x) => x) });
  const { nodes, fetcher } = pageOf(answers);
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  assert.ok(taken, 'a reseat taken');
  assert.equal(taken.H, Y.r.H, `the newest reseat (H ${Y.r.H}), not the first (H ${X.r.H})`);
  assert.deepEqual(taken.seated.settlement, Y.r.seated.settlement);
});

test('#5209 a chain still goes link by link: a later reseat stands only on the reseat it replaces, and the newest link is taken', async () => {
  forgetReseats();
  const X = reseat({ nodes: S, speakers: S.slice(0, 4), out: S.slice(4), tip: 100, seated: [...S.slice(0, 4), ...pks.slice(7, 10)] });
  const xs = X.r.seated.settlement;
  const Z = reseat({ nodes: xs, scope: X.r.H, speakers: xs.slice(0, 4), out: xs.slice(4), tip: 300, seated: [...xs.slice(0, 4), ...pks.slice(10, 13)] });
  const answers = [...xs.map((k) => ({ node: k, reseats: [X.signed(k)] })), ...Z.r.seated.settlement.map((k) => ({ node: k, reseats: [Z.signed(k)] }))];
  let { nodes, fetcher } = pageOf(answers);
  let taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  assert.equal(taken && taken.H, Z.r.H, 'the chain\'s newest link');
  // without its first link the later one stands on nothing this page holds: no reseat taken
  forgetReseats();
  ({ nodes, fetcher } = pageOf(Z.r.seated.settlement.map((k) => ({ node: k, reseats: [Z.signed(k)] }))));
  taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes, fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  assert.equal(taken, null);
});
