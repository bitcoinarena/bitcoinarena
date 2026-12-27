// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6928 (measured 2026-12-23 on the live seats): one seat that did not answer GET /reseat held every draw for 6.0 s, the read waited for all of them. It ends
// now once the seats not heard are too few to sign a reseat - and only then: as long as they could, or when any seat handed one, every seat is waited for as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { makeStalled, reseatTrigger, reseatDigest } from '../../arena-protocol/src/early-reseat.js';
import { earlyReseatOf, forgetReseats } from '../src/committee.js';

const verify = (s, m, k) => schnorr.verify(s, m, k);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const CONTRACT = { settlementSlots: 7, gameVerifySlots: 7, roundIndex: 12, seriesId: new Uint8Array(32).fill(0x5e) };
const secrets = Array.from({ length: 14 }, (_, i) => new Uint8Array(32).fill(i + 1)), pks = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const S = pks.slice(0, 7).slice().sort(), secretOf = new Map(pks.map((k, i) => [k, secrets[i]]));
const words = S.slice(0, 4).map((k, i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100 + i, nodes: S, absent: S.slice(4), signer: k }, (d) => schnorr.sign(d, secretOf.get(k))));
const t = reseatTrigger(words, { anchor: ANCHOR, nodes: S, verify }), seated = [...S.slice(0, 4), ...pks.slice(7, 10)].sort();
const R = { anchor: ANCHOR, scope: 0, base: t.base, keyEpoch: t.keyEpoch, H: t.H, blockHash: toHex(new Uint8Array(32).fill(0xbb)), seated: { game: seated, settlement: seated }, excluded: t.excluded, words };
const others = pks.filter((k) => !seated.includes(k)), ORDER = [...others, ...seated];   // the seven that hold it are asked last
const NONE = (k) => ({ node: k, reseats: [] }), HELD = (k) => ({ node: k, reseats: [{ ...R, sig: toHex(schnorr.sign(reseatDigest(R), secretOf.get(k))) }] });
/** `at(i)`: when seat i answers (null: never, until the page breaks it off), `say(i)` what. */
const run = async (at, say, nodes = ORDER) => {
  forgetReseats(); const t0 = Date.now();
  const fetcher = (url, { signal }) => new Promise((ok, no) => { const i = Number(new URL(url).hostname.slice(4)); signal.addEventListener('abort', () => no(signal.reason)); if (at(i) !== null) setTimeout(() => ok(Response.json(say(i))), at(i)); });
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes: nodes.map((_, i) => `http://seat${i}`), fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  return { taken, ms: Date.now() - t0 };
};
test('one dead seat, no reseat anywhere: the read ends with the others', async () => {
  const r = await run((i) => (i === 3 ? null : 20), (i) => NONE(ORDER[i])); assert.equal(r.taken, null); assert.ok(r.ms < 1500, `${r.ms} ms`);
});
test('four dead seats could not sign one (five must): it ends; five could: all are waited for', { timeout: 20000 }, async () => {
  const four = await run((i) => (i < 4 ? null : 20), (i) => NONE(ORDER[i])); assert.ok(four.ms < 1500, `${four.ms} ms`);
  const five = await run((i) => (i < 5 ? null : 20), (i) => NONE(ORDER[i])); assert.equal(five.taken, null); assert.ok(five.ms > 5000, `${five.ms} ms`);
});
test('the seats that hold the reseat are the slow ones: it is taken all the same', async () => {
  // the seven others say "none" at once; the holders come one after another, up to 2.4 s later
  const r = await run((i) => (i < 7 ? 10 : 300 * (i + 1 - 7) + 300), (i) => (i < 7 ? NONE(ORDER[i]) : HELD(ORDER[i]))); assert.ok(r.taken); assert.deepEqual(r.taken.seated.settlement, seated);
});
test('one holder is quick, enough others are slow: every signature is waited for', async () => {
  const r = await run((i) => (i <= 10 ? 10 : 1500), (i) => (i < 7 ? NONE(ORDER[i]) : HELD(ORDER[i]))); assert.ok(r.taken, 'four quick holders, the fifth late');
});
test('a small network, fewer seats than a reseat needs: nothing is waited for that could not sign', async () => {
  const r = await run((i) => (i === 0 ? null : 10), (i) => NONE(ORDER[i]), ORDER.slice(0, 3)); assert.equal(r.taken, null); assert.ok(r.ms < 1500, `${r.ms} ms`);
});
test('an answer read for one count of signatures is not handed to a round that needs another; slots no round has wait for all and do not throw', { timeout: 20000 }, async () => {
  forgetReseats(); let asked = 0;
  const fetcher = (url, { signal }) => new Promise((ok, no) => { asked++; const i = Number(new URL(url).hostname.slice(4)); signal.addEventListener('abort', () => no(signal.reason)); if (i !== 3) setTimeout(() => ok(Response.json(NONE(ORDER[i]))), 10); });
  const of = (slots) => earlyReseatOf({ anchorHex: ANCHOR, contract: { ...CONTRACT, settlementSlots: slots }, nodes: ORDER.map((_, i) => `http://seat${i}`), fetcher, verify, base: S.map(fromHex), drawn: S.map(fromHex) });
  await of(7); assert.equal(asked, 14); await of(7); assert.equal(asked, 14, 'kept'); await of(3); assert.equal(asked, 28, 'asked anew');
  const t0 = Date.now(); assert.equal(await of(5), null); assert.ok(Date.now() - t0 > 5000);
});
