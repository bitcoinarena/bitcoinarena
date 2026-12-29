// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit gossip a9-1-1: POST /dkg (server.js:14557, no auth, no rate limit) hands every body to Dkg.accept -> take(bytes, { pushed: true })
// (dkg.js:224). Every body that decodes runs acceptContribution's proof of knowledge and openMyContribution (a second proof check, the
// envelope's ECDH and the share against every commitment) on the seat's main thread - also for a dealer whose contribution this node
// already holds and for an epoch whose key is made, and (since #3852 no posted copy is stored) also for the very same bytes again. A stranger
// needs only public data (the committee keys) to deal one such contribution, and varies it for free (one byte of another member's envelope).
// Measured ~8 ms per 908-byte POST at a 5-of-7 committee: ~120 POSTs/s fill a seat's thread. Same class as #2822 (POST /lock-set).
// Safe behaviour: a pushed contribution naming a dealer already held (or bytes already refused) is answered without the EC work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { threadMs } from './thread-ms.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));

test('a re-sent forged POST /dkg contribution is not checked again on every copy (gap in #3852)', async () => {
  const n = 7, needed = 5, dkgs = [];
  const fetcher = async (url, opts = {}) => {
    const u = new URL(url); const d = dkgs[Number(u.hostname.slice(1))]; const method = opts.method || 'GET';
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') { const r = await d.accept(new Uint8Array(opts.body)); return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 }); }
    if (u.pathname === '/dkg') { const held = d.round.epoch(epoch); return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 }); }
    if (u.pathname === '/dkg-agreement') { const a = d.agreementBytes(epoch); return a.ok ? new Response(a.bytes) : new Response('none', { status: 404 }); }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < n; i++) dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  // the honest 5-of-7 committee makes its key
  let said = [];
  for (let pass = 0; pass < 3; pass++) said = await Promise.all(dkgs.map((d, i) => d.run(nodes, peersOf(i), { needed })));
  assert.ok(said.every((s) => s.ok), said.map((s) => s.why).join(' | '));
  // a stranger's forged deal "from" member 3: only public data (the committee keys, so the epoch id)
  const order = [...nodes].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const epoch = dkgs[0].epochFor(nodes).epochId;
  let secret; for (;;) { secret = rand(32); if (secret[0] < 0xf0 && secret.some((b) => b)) break; }
  const eph = rand(32);
  const forged = await dealContribution({ secret, signerNodes: order, epochId: epoch, from: nodes[3], ephemeralSecret: eph, ephemeralPubkey: curve.pointX(eph),
    coefficients: Array.from({ length: needed - 1 }, () => BigInt('0x' + Buffer.from(rand(31)).toString('hex'))), needed, curve });
  assert.equal(forged.ok, true, forged.why);
  const bytes = encodeContribution(forged.contribution);
  const first = await dkgs[0].accept(bytes);
  assert.equal(first.ok, false, 'the forged deal is refused (#3852)');
  // copies posted again and again - the same bytes, and cheap variants (one byte of ANOTHER member's sealed envelope flipped: the proof binds
  // only a0's commitment and the dealer's number, and this node's own envelope still opens) - each naming a dealer whose contribution this
  // node already holds, of an epoch whose key is made: what each POST costs the seat's thread
  const { decodeContribution } = await import('../../arena-protocol/src/dkg.js');
  const other = forged.contribution.shares.findIndex((s) => Buffer.compare(Buffer.from(s.signerNodePubkey), Buffer.from(nodes[0])) !== 0);
  const variant = (i) => { const c = decodeContribution(bytes); c.shares[other].sealed = Uint8Array.from(c.shares[other].sealed); c.shares[other].sealed[i % c.shares[other].sealed.length] ^= 1 + (i >> 6); return encodeContribution(c); };
  const copies = 60;
  const posts = [...Array.from({ length: copies / 2 }, () => bytes), ...Array.from({ length: copies / 2 }, (_, i) => variant(i))];
  const t0 = threadMs();
  for (const b of posts) { const r = await dkgs[0].accept(b); assert.equal(r.ok, false); }
  const perCopyMs = (threadMs() - t0) / copies;
  assert.ok(perCopyMs < 1, `each POST /dkg of a ${bytes.length}-byte forged contribution "from" a dealer this node already holds cost the seat ${perCopyMs.toFixed(2)} ms of EC checks `
    + `(${(copies * perCopyMs).toFixed(0)} ms for ${copies} bodies, ${copies / 2} of them identical) - nothing answers a known dealer's or a refused copy cheaply`);
});
