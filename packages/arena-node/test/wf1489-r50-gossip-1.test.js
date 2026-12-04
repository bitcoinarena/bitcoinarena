// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r50 gossip-1: ONE COMMITTEE SEAT SERVES, OFF ITS OWN GET /dkg, A DEAL IN ANOTHER MEMBER'S NAME.
//
// The #3852 fix stops a stranger's POST /dkg: a contribution is kept only when "fetched from a committee peer's own GET /dkg".
// But pull() takes whatever any peer's GET /dkg serves, whatever dealer it names - it never checks that the dealer IS the peer it
// asked. One seated member M serves a polynomial of its own "from" honest H1 to some members and "from" H2 to others; the first one
// per dealer is kept (INSERT OR IGNORE). Safe behaviour: a peer's GET /dkg answer is kept only as that peer's own deal; the six honest
// members hold each other's real deals and form the key among themselves (Q = 6 >= t = 5) whatever M does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { epochId, dealContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const sortKeys = (ks) => [...ks].sort((a, b) => (toHex(a) < toHex(b) ? -1 : toHex(a) > toHex(b) ? 1 : 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVIL = 'http://evil-seat.invalid';

test('wf1489 r50 gossip-1: a member\'s GET /dkg answer in another member\'s name is not kept, and cannot stall the key', async () => {
  const honest = [];
  for (let i = 0; i < 6; i++)
    honest.push(await serve(openStore(':memory:'), { port: 0, funded: () => true, poolCurve: curve,
      dkgQualified: true, dkgTiming: { deadlineMs: 1500, windowMs: 3000 } }));
  try {
    const evilPub = schnorr.getPublicKey(rand(32));
    const order = sortKeys([...honest.map((n) => n.round.pubkey), evilPub]);
    const epoch = epochId(order);
    const forge = async (from) => {
      const e = rand(32);
      const d = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: epoch, from,
        ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
      assert.equal(d.ok, true, d.why);
      return encodeContribution(d.contribution);
    };
    const [h1, h2] = [honest[0], honest[1]];
    const forgedH1 = await forge(h1.round.pubkey);
    const forgedH2 = await forge(h2.round.pubkey);
    // M's door: GET /dkg serves members 3,4 a deal "from" H1, members 5,6 one "from" H2, H1 one "from" H2 and H2 one "from" H1
    const servedTo = [forgedH2, forgedH1, forgedH1, forgedH1, forgedH2, forgedH2];
    for (const [i, node] of honest.entries()) {
      node.dkg.fetcher = async (url, opts) => {
        if (!String(url).startsWith(EVIL)) return fetch(url, opts);
        const u = new URL(url);
        if ((opts.method || 'GET') === 'GET' && u.pathname === '/dkg') return new Response(servedTo[i], { status: 200 });
        return new Response('no', { status: 404 });
      };
      node.dkg.peers = [EVIL, ...honest.filter((o) => o !== node).map((o) => `http://127.0.0.1:${o.port}`)];
      // kanban #4088: the seat names each committee endpoint's member from the census (server makeClaimKey -> dkg.namePeers)
      node.dkg.namePeers([{ url: EVIL, key: evilPub }, ...honest.filter((o) => o !== node).map((o) => ({ url: `http://127.0.0.1:${o.port}`, key: o.round.pubkey }))]);
    }
    for (const node of honest) await node.dkg.run(order);
    for (const node of honest) await node.dkg.run(order);

    // what each honest member keeps in H1's and H2's names
    const realOf = new Map([h1, h2].map((h) => [toHex(h.round.pubkey), toHex(h.round.epoch(epoch).mine)]));
    let forgedKept = 0;
    for (const node of honest)
      for (const r of node.round.contributionsOf(epoch))
        if (realOf.has(toHex(r.dealer)) && realOf.get(toHex(r.dealer)) !== toHex(r.bytes)) forgedKept++;

    await sleep(1600);
    let done = [];
    for (let pass = 0; pass < 14 && !(done.length && done.every((d) => d.ok)); pass++) {
      done = [];
      for (const node of honest) done.push(await node.dkg.run(order));
      await sleep(600);
    }
    const formed = done.filter((d) => d.ok).length;
    console.log(`  FACTS: honest members holding a deal M forged in H1's/H2's name: ${forgedKept}; honest members holding a share: ${formed} of 6`);
    for (const d of done.filter((x) => !x.ok).slice(0, 2)) console.log('  refused:', d.why);
    assert.equal(forgedKept, 0, 'a seat kept a deal another seat served in an honest member\'s name');
    assert.equal(formed, 6, 'the six honest members did not form the claim key');
  } finally { await Promise.all(honest.map((n) => n.close())); }
});
