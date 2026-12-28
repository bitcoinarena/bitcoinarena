// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4736 (audit wf20 d1-update-h2h-1): the #4381 update made every seat refuse an UNSIGNED reveal of a version-40 round (server.js POST
// /reveal: 403). The hosted Rock Paper Scissors client - served at /play only for rounds of version 40 or later - reveals through its FROZEN
// client library (client.mjs LIBS, lib/arena-client.js 74049eb0), which has no revealSignerOfPkcs8 and whose revealMove ignores `sign`: every
// hosted reveal went out as a bare { move, salt }, every seat refused it, and the honest player's entry FORFEITed.
// SAFE BEHAVIOUR: every reveal the hosted RPS client sends - by the calls rps.js makes into its frozen library (kanban #6083: keptMoveReveal for a paid
// move, revealWhenCertified for a free one), through the fetcher rps.js hands them (rps.js signedRevealFetcher) - carries a session-key proof that the
// seats' rule (entry-proof.js revealProofHolds) accepts, and so does a bare reveal that only that fetcher signs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createPrivateKey, createPublicKey, webcrypto } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { GAMES, LIBS } from '../../../tools/hosted-games/client.mjs';
import { requiresRevealProof, revealProofHolds } from '../../arena-protocol/src/entry-proof.js';
import { rpsTable } from '../../arena-client/test/rps-table-6083.js';

const ROOT = new URL('../../../', import.meta.url).pathname;

function frozenLibOf(game) {
  const libs = GAMES[game].libs || LIBS;
  const path = libs.find((l) => l[0] === 'client')[1];
  const ctx = { module: { exports: {} }, TextEncoder, TextDecoder, URL, crypto: webcrypto, AbortController, AbortSignal, setTimeout, clearTimeout,
    console, Uint8Array, performance, fetch: async () => { throw new Error('no network in this test'); } };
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

// the session key of the stand-in table, as the handoff carries it
const PKCS8 = '302e020100300506032b657004220420' + '5a'.repeat(32);
const sessionPubkey = new Uint8Array(createPublicKey(createPrivateKey({ key: Buffer.from(PKCS8, 'hex'), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).subarray(-32));

for (const paid of [true, false]) {
  test(`#4736: the hosted RPS client's reveal of a ${paid ? 'paid' : 'free'} version-40 round (frozen library) carries the session-key proof every seat requires`, async () => {
    const { path, C } = frozenLibOf('rock-paper-scissors');
    const R = rpsParts();
    assert.equal(typeof R.signedRevealFetcher, 'function', 'rps.js has signedRevealFetcher');
    // six seconds past the close: inside the window in which a seat takes a reveal
    const t = await rpsTable({ closeInMs: -6000, required: paid });
    const roundId = new Uint8Array(Buffer.from(t.handoff.round, 'hex')), entryId = new Uint8Array(Buffer.from(t.mine, 'hex'));
    const sent = [];
    const inner = async (url, o) => { if (String(url).includes('/reveal?')) sent.push({ url, method: o && o.method, body: o && o.body }); return t.fetch(url, o); };
    // exactly what rps.js hands keptMoveReveal (paid) and revealWhenCertified (free)
    const fetcher = R.signedRevealFetcher({ subtle: webcrypto.subtle, pkcs8Hex: PKCS8, roundHex: t.handoff.round, fetcher: inner });
    const sign = C.revealSignerOfPkcs8 ? C.revealSignerOfPkcs8(PKCS8) : null;
    const reveal = paid ? C.keptMoveReveal : C.revealWhenCertified;
    const rv = await reveal({ ...t.revealArgs(), sign, fetcher });
    for (const until = Date.now() + 2000; t.revealed.size < 7 && Date.now() < until;) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(t.revealed.size, 7, 'every seat took the move');
    const statuses = Array.from(rv.seats, (x) => x.status);
    // a paid move answers as soon as more than half hold it (the others are asked behind it), a free one when every seat has answered
    assert.ok(statuses.filter((x) => x === 201).length >= (paid ? 4 : 7) && statuses.every((x) => x === 201 || (paid && x === 0)), String(statuses));
    assert.equal(sent.length, 7);
    assert.equal(requiresRevealProof(t.round), true);
    const holds = (body, rid = roundId) => {
      const proof = /^[0-9a-f]{128}$/i.test(String(body.proof)) ? new Uint8Array(Buffer.from(body.proof, 'hex')) : null;
      return revealProofHolds({ roundId: rid, entryId, move: body.move, salt: new Uint8Array(Buffer.from(body.salt, 'hex')), sessionPubkey, proof,
        verify: (sg, m, k) => ed25519.verify(sg, m, k) });
    };
    for (const s of sent) {
      const body = JSON.parse(s.body);
      assert.equal(body.move, t.move); assert.equal(body.salt, hex(t.salt));
      assert.equal(holds(body), true, `the hosted RPS reveal (library ${path}) carries no valid session-key proof (body keys: ${Object.keys(body).join(',')})`);
    }
    // the fetcher alone: a reveal the library sent unsigned gets the proof from it
    await fetcher(sent[0].url, { method: 'POST', body: JSON.stringify({ move: t.move, salt: hex(t.salt) }) });
    const added = JSON.parse(sent.at(-1).body);
    assert.equal(holds(added), true, 'the fetcher rps.js hands on signs a bare reveal');
    // a proof made for another round does not hold (the fetcher signs the round it was made for)
    assert.equal(holds(added, new Uint8Array(32)), false);
    // any other request goes on untouched
    const others = [];
    const plain = R.signedRevealFetcher({ subtle: webcrypto.subtle, pkcs8Hex: PKCS8, roundHex: t.handoff.round, fetcher: async (url, o) => { others.push({ url, method: o && o.method, body: o && o.body }); return { status: 200 }; } });
    await plain('http://seat.test/reveals?round=' + t.handoff.round, { method: 'GET' });
    assert.deepEqual(others, [{ url: 'http://seat.test/reveals?round=' + t.handoff.round, method: 'GET', body: undefined }]);
  });
}

test('#4736: rps.js hands revealWhenCertified the signing fetcher', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/rps.js'), 'utf8');
  const call = src.slice(src.indexOf('return reveal('), src.indexOf('onWait:', src.indexOf('return reveal('))) /* kanban #6083: a paid move by keptMoveReveal, the same arguments */;
  assert.match(call, /fetcher:\s*R\.signedRevealFetcher\(\{[^}]*pkcs8Hex:\s*h\.session[^}]*roundHex:\s*h\.round/);
});
