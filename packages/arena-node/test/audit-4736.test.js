// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4736 (audit wf20 d1-update-h2h-1): the #4381 update made every seat refuse an UNSIGNED reveal of a version-40 round (server.js POST
// /reveal: 403). The hosted Rock Paper Scissors client - served at /play only for rounds of version 40 or later - reveals through its FROZEN
// client library (client.mjs LIBS, lib/arena-client.js 74049eb0), which has no revealSignerOfPkcs8 and whose revealMove ignores `sign`: every
// hosted reveal went out as a bare { move, salt }, every seat refused it, and the honest player's entry FORFEITed.
// SAFE BEHAVIOUR: the reveal the hosted RPS client sends - the frozen library's revealMove through the fetcher rps.js hands it (rps.js
// signedRevealFetcher) - carries a session-key proof that the seats' rule (entry-proof.js revealProofHolds) accepts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { generateKeyPairSync, randomBytes, webcrypto } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { GAMES, LIBS } from '../../../tools/hosted-games/client.mjs';
import { requiresRevealProof, revealProofHolds } from '../../arena-protocol/src/entry-proof.js';

const ROOT = new URL('../../../', import.meta.url).pathname;

function frozenLibOf(game) {
  const libs = GAMES[game].libs || LIBS;
  const path = libs.find((l) => l[0] === 'client')[1];
  const ctx = { module: { exports: {} }, TextEncoder, TextDecoder, URL, crypto: webcrypto, AbortController, AbortSignal, setTimeout, clearTimeout,
    console, Uint8Array, fetch: async () => { throw new Error('no network in this test'); } };
  ctx.globalThis = ctx; ctx.window = ctx; ctx.self = ctx;
  runInNewContext(readFileSync(join(ROOT, path), 'utf8'), ctx);
  return { path, C: ctx.module.exports };
}
function rpsParts() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  return W.ARENA_RPS;
}
const hex = (b) => Buffer.from(b).toString('hex');

test('#4736: the hosted RPS client\'s reveal of a version-40 round (frozen library) carries the session-key proof every seat requires', async () => {
  const { path, C } = frozenLibOf('rock-paper-scissors');
  const R = rpsParts();
  assert.equal(typeof R.signedRevealFetcher, 'function', 'rps.js has signedRevealFetcher');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pkcs8Hex = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
  const sessionPubkey = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  const roundId = new Uint8Array(randomBytes(32)), entryId = new Uint8Array(randomBytes(32)), salt = new Uint8Array(randomBytes(32));
  const move = 1;
  const sent = [];
  const inner = async (url, o) => { sent.push({ url, method: o && o.method, body: o && o.body }); return { status: 201, body: null }; };
  // exactly what rps.js hands revealWhenCertified, which hands its fetcher on to revealMove
  const fetcher = R.signedRevealFetcher({ subtle: webcrypto.subtle, pkcs8Hex, roundHex: hex(roundId), fetcher: inner });
  const sign = C.revealSignerOfPkcs8 ? C.revealSignerOfPkcs8(pkcs8Hex) : null;
  const seats = await C.revealMove({ entryIdHex: hex(entryId), move, salt, nodes: ['http://seat.test', 'http://seat2.test'], fetcher, roundIdHex: hex(roundId), sign });
  assert.deepEqual(Array.from(seats, (x) => x.status), [201, 201]);
  assert.equal(sent.length, 2);
  const contract = { protocolVersion: 40 };
  assert.equal(requiresRevealProof(contract), true);
  for (const s of sent) {
    const body = JSON.parse(s.body);
    assert.equal(body.move, move); assert.equal(body.salt, hex(salt));
    const proof = /^[0-9a-f]{128}$/i.test(String(body.proof)) ? new Uint8Array(Buffer.from(body.proof, 'hex')) : null;
    const holds = revealProofHolds({ roundId, entryId, move: body.move, salt: new Uint8Array(Buffer.from(body.salt, 'hex')), sessionPubkey, proof,
      verify: (sg, m, k) => ed25519.verify(sg, m, k) });
    assert.equal(holds, true, `the hosted RPS reveal (library ${path}) carries no valid session-key proof (body keys: ${Object.keys(body).join(',')})`);
  }
  // a proof made for another round does not hold (the fetcher signs the round it was made for)
  const body = JSON.parse(sent[0].body);
  assert.equal(revealProofHolds({ roundId: new Uint8Array(32), entryId, move, salt, sessionPubkey, proof: new Uint8Array(Buffer.from(body.proof, 'hex')),
    verify: (sg, m, k) => ed25519.verify(sg, m, k) }), false);
  // any other request goes on untouched
  sent.length = 0;
  await fetcher('http://seat.test/reveals?round=' + hex(roundId), { method: 'GET' });
  assert.deepEqual(sent, [{ url: 'http://seat.test/reveals?round=' + hex(roundId), method: 'GET', body: undefined }]);
});

test('#4736: rps.js hands revealWhenCertified the signing fetcher', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8');
  const call = src.slice(src.indexOf('C.revealWhenCertified('), src.indexOf('onWait:', src.indexOf('C.revealWhenCertified(')));
  assert.match(call, /fetcher:\s*R\.signedRevealFetcher\(\{[^}]*pkcs8Hex:\s*h\.session[^}]*roundHex:\s*h\.round/);
});
