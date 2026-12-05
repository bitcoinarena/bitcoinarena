// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit h2h round 2 (find only): the page takes the FIRST lock-set certificate that stands as the round's set. One seat that signed both sides
// of an honest view split builds a second certificate that leaves the honest player out, serves it only to that player's page (never to a seat,
// so no seat holds slash evidence), and the page answers "your entry is not in the round's certified lock set" and never reveals. Every seat
// certified the set WITH the player, seats the player, and signs the entry FORFEIT: the colluding opponent wins the player's stake.
//
// 9 drawn for 7 (threshold 5). Honest seats s0-s3 saw the honest player Q's stake before the close, honest s4-s7 did not (a lock that landed
// near the close; a seat signs only entries of its own view, lockSetToSign). s0-s3 sign {P, Q}; s4-s7 sign {P}; the dishonest seat s8 signs {P, Q} (certificate X, at every seat) and also {P} - the
// certificate Y = s4-s7 + s8 - which it serves to Q's page alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { revealWhenCertified } from '../src/head-to-head.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockSetOf, lockSetId, lockSetSignatureId, encodeLockSetCertificate } from '../../arena-protocol/src/lock-set.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secrets = Array.from({ length: 9 }, (_, i) => b32(0x51 + i));
const committee = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const CLOSE = Date.now() - 200;
const ROUND = b32(0x61), P = b32(0x62), Q = b32(0x63);
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const certOf = (entries, signers) => {
  const set = lockSetOf({ roundId: ROUND, entries });
  const sigs = signers.map((i) => ({ key: schnorr.getPublicKey(secrets[i]), atMs: BigInt(CLOSE + 900), sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: BigInt(CLOSE + 900) }), secrets[i]) }))
    .sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1));
  return toHex(encodeLockSetCertificate({ set, sigs }));
};
const X = certOf([P, Q], [0, 1, 2, 3, 8]);   // the round's certificate at every seat
const Y = certOf([P], [4, 5, 6, 7, 8]);      // the dishonest seat's second one, shown to Q's page only
const nodes = Array.from({ length: 9 }, (_, i) => `http://s${i}`);

test('one seat\'s second certificate (leaving the player out) does not stop the page from revealing into the set every seat certified', async () => {
  const posted = [];
  const fetcher = async (u, o = {}) => {
    const node = u.slice(0, u.indexOf('/', 7));
    if ((o.method || 'GET') === 'POST') { posted.push(node); return { ok: true, status: 201, body: null, text: async () => '' }; }
    if (node === 'http://s8') return { ok: true, status: 200, body: null, text: async () => JSON.stringify({ required: true, certificate: Y, entries: [toHex(P)] }) };
    await new Promise((ok) => setTimeout(ok, 40));   // an honest seat answers a moment later than the box next to the page
    return { ok: true, status: 200, body: null, text: async () => JSON.stringify({ required: true, certificate: X, entries: [toHex(P), toHex(Q)].sort() }) };
  };
  const got = await revealWhenCertified({ roundIdHex: toHex(ROUND), entryIdHex: toHex(Q), move: 1, salt: b32(9), nodes, committee, verify,
    entryCloseMs: CLOSE, fetcher, sleep: async () => {} });
  assert.ok(posted.length > 0, `the move is posted to the seats that seat the player (page answered: ${JSON.stringify({ notCertified: got.notCertified, why: got.why })})`);
});
