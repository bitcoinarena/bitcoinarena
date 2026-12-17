// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5233: one early-reseat pass of one table as measured on 2026-12-17 - 3 STALLED words per seat answer, each carrying a settlement certificate
// of 7 seated members, pulled from 13 seats (39 words, the same 3 over and over) - taken with the plain verifier (before) and the kept one (after).
// Random keys, no live data. Usage: node tools/bench-early-reseat-5233.mjs [passes]
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { keptVerifierOf } from '../src/verified.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { makeStalled } from '../../arena-protocol/src/early-reseat.js';
import { encodeSeatingCertificate, signSeating } from '../../arena-protocol/src/seating.js';

const PASSES = Number(process.argv[2] || 20);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const secrets = Array.from({ length: 12 }, (_, i) => taggedHash('BENCH/5233', Uint8Array.of(i)));
const pks = secrets.map((s) => schnorr.getPublicKey(s));
const seated = pks.slice(0, 7), nodes = seated.map(toHex).sort();
const s = { roundId: fromHex(ANCHOR), role: 'settlement', seated };
const cert = toHex(encodeSeatingCertificate({ ...s, signatures: seated.map((k, i) => ({ nodePubkey: k, signature: signSeating(s, (d) => schnorr.sign(d, secrets[i])) })) }));
const three = [0, 1, 2].map((i) => ({ ...makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100, nodes, absent: [], signer: toHex(pks[i]) }, (d) => schnorr.sign(d, secrets[i])), cert, certIndex: 0 }));
const pulled = Array.from({ length: 13 }, () => three.map((w) => JSON.parse(JSON.stringify(w)))).flat();   // each seat's answer parsed afresh
const ctx = { anchorHex: ANCHOR, seriesId: null, roundIndex: 0, ownNodes: pks.slice(5, 12).map(toHex), drawn: pks.slice(0, 9), slots: 7 };
const seat = (verify) => createEarlyReseat({ db: openStore(':memory:'), me: pks[11], sign: (d) => schnorr.sign(d, secrets[11]), verify, fetcher: async () => new Response('', { status: 404 }), log: () => {} });
const plain = (sg, m, k) => schnorr.verify(sg, m, k);
const run = (verify) => { const a = seat(verify); a.takeWords(pulled, ctx); const t = process.hrtime.bigint(); let n = 0; for (let i = 0; i < PASSES; i++) n += a.takeWords(pulled, ctx); return { ms: Number(process.hrtime.bigint() - t) / 1e6 / PASSES, held: a.wordsOf(ANCHOR).length, n }; };
const before = run(plain), after = run(keptVerifierOf(plain, 16384));
if (before.held !== after.held || before.n !== after.n) throw new Error('the two take different words');
console.log(JSON.stringify({ words: pulled.length, held: after.held, beforeMsPerPass: +before.ms.toFixed(2), afterMsPerPass: +after.ms.toFixed(3), speedup: +(before.ms / after.ms).toFixed(0) }));
