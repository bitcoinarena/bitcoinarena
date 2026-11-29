// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE NODE, ONE ORIGIN AND THE ADDRESS ANNOUNCEMENTS THE PAGE READS (kanban #3977, #3925 step 3, spec §25B.2, §25A.3) on real seats:
// (1) a node whose public address is a path under a shared host refuses /play and /hosting/ready for a round it sits on (409, by name) and an
// address of its own serves both; (2) four nodes announce to a census seat, and what a page does - read GET /address-announcements, check each
// signature, take the newest per node over the advert (endpointOf), keep the origins of their own (hostingOrigins) - names the announced
// tunnel as the hoster's address and refuses the path and the shared origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { checkAddressAnnouncement, newerAnnouncement, endpointOf } from '../../arena-protocol/src/address-announcement.js';
import { provenHostingOrigins } from '../../arena-protocol/src/hosting-origin.js';
import { identityProofDigest } from '../../arena-client/src/seat-identity.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function seatAt(publicEndpoint) {
  const dir = mkdtempSync(join(tmpdir(), 'origin-3977-'));
  const client = Buffer.from('<!doctype html><title>hosted 3977</title><script>1</script>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'origin-3977', core, clients: [fromHex(sha(client))], revealWindowMs: 3600000n });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor,
    randomnessFor: slot.randomnessFor, ...(publicEndpoint ? { publicEndpoint } : {}) });
  const other = new Uint8Array(32).fill(0x46), otherPk = schnorr.getPublicKey(other);
  const drafted = { ...contractFor([d.round.pubkey, otherPk], 1000n, [`http://127.0.0.1:${d.port}`]), gameId: g.gameId, protocolVersion: 40,
    simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
  const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'],
    hostedGames: [g.gameId], protocolVersions: Array.from({ length: 40 }, (_, i) => i + 1), signers: [d.round.identity.secret, other] }).censusRoot };
  const rid = roundId(c);
  d.round.open(c);
  return { d, rid, base: `http://127.0.0.1:${d.port}` };
}

test('#3977 a node at a path under a shared host does not host: /play and /hosting/ready 409 by name; an address of its own serves', async () => {
  for (const [at, status] of [['wss://tn4.example.io/guardian-3', 409], ['wss://guardian-3.example.io', 200], [null, 200]]) {
    const { d, rid, base } = await seatAt(at);
    try {
      const ready = await fetch(`${base}/hosting/ready?round=${toHex(rid)}&nonce=${'07'.repeat(32)}`);
      const rb = await ready.json();
      const play = await fetch(`${base}/play/${toHex(rid)}`);
      const pb = await play.text();
      console.log(`${at || '(local, by Host)'}: ready ${ready.status}, play ${play.status}${status === 409 ? ' - ' + rb.why : ''}`);
      assert.equal(ready.status, status, JSON.stringify(rb));
      assert.equal(play.status, status, pb.slice(0, 200));
      if (status === 409) {
        assert.match(rb.why, /^this node cannot host: tn4\.example\.io\/guardian-3 is a path under a host shared with other nodes: one node, one origin/);
        assert.match(pb, /cannot host: .*one node, one origin/);
      } else {
        assert.equal(rb.round, toHex(rid));
        if (at) assert.match(play.headers.get('content-security-policy'), /script-src https:\/\/guardian-3\.example\.io\/asset\//);
      }
      // its seat is served as before
      assert.equal((await fetch(`${base}/address-announcements`)).status, 200);
    } finally { await d.close(); }
  }
});

const entry = (pub, endpoint) => ({ pubkey: pub, advert: { endpoint, timestamp: 0 } });
const seat = (census, publicEndpoint = null) => serve(openStore(':memory:'), { port: 0, ...(publicEndpoint ? { publicEndpoint } : {}), chain: 'bitcoin-regtest',
  chainTip: async () => 300, ballot: { censusEntriesAt: async () => census() } });

test('#3977 the page reads the address announcements: the announced tunnel hosts, a path and a shared origin do not', { timeout: 120000 }, async () => {
  let list = [];
  const census = () => list;
  const b = await seat(census);
  const B = `http://127.0.0.1:${b.port}`;
  const a = await seat(census, 'https://moved-a.trycloudflare.com');       // moved off its advert by an announcement
  const c = await seat(census, 'wss://shared.example/guardian-3');          // a path under a shared host
  const d = await seat(census, 'wss://shared.example');                     // two keys at one origin
  const e = await seat(census, 'https://shared.example:443/');
  const all = [a, c, d, e];
  list = [entry(b.round.pubkey, B), entry(a.round.pubkey, 'https://advertised-a.example'), entry(c.round.pubkey, 'https://advertised-c.example'),
    entry(d.round.pubkey, 'https://advertised-d.example'), entry(e.round.pubkey, 'https://advertised-e.example')];
  try {
    const want = new Set(all.map((s) => toHex(s.round.pubkey)));
    const t0 = Date.now();
    let held = [];
    while (Date.now() - t0 < 60000) {
      held = (await (await fetch(`${B}/address-announcements`)).json()).announcements || [];
      if ([...want].every((k) => held.some((x) => x.node === k))) break;
      await sleep(250);
    }
    console.log(`seat B holds ${held.length} announcement(s) after ${Date.now() - t0} ms`);
    // THE PAGE'S STEP (the page bundle's checked announcements, kanban #3968): every one checked by its node's signature, the newest per node
    const announced = new Map();
    for (const x of held) if (checkAddressAnnouncement(x, { verify: (s, m, k) => schnorr.verify(s, m, k) }).ok) announced.set(x.node, newerAnnouncement(announced.get(x.node), x));
    // a forged one (another key's signature) is not read
    const forged = { ...held[0], endpoint: 'https://evil.example' };
    assert.equal(checkAddressAnnouncement(forged, { verify: (s, m, k) => schnorr.verify(s, m, k) }).ok, false);
    assert.equal(announced.size, 4, 'all four checked');
    const rows = list.map((x) => ({ node: x.pubkey, endpoint: endpointOf(x, announced) }));
    // THE ORIGIN PROVES THE KEY (kanban #3977 ruling, comment 12074): GET /identity?nonce= at each claimed origin - here routed to the seat really
    // behind it: moved-a -> a, B -> b, shared.example -> d. e only CLAIMS shared.example (its own signed line), and takes nothing from d
    const k = (s) => toHex(s.round.pubkey);
    const behind = new Map([['https://moved-a.trycloudflare.com', [a]], [B, [b]], ['https://shared.example', [d]]]);
    const asks = new Map();
    const prove = async (origin) => {
      const seats = behind.get(origin); if (!seats) return null;
      const n = asks.get(origin) || 0; asks.set(origin, n + 1);
      const s = seats[n % seats.length], nonce = new Uint8Array(32).fill(n + 1);
      const j = await (await fetch(`http://127.0.0.1:${s.port}/identity?nonce=${toHex(nonce)}`)).json();
      return schnorr.verify(fromHex(j.sig), identityProofDigest(nonce), fromHex(j.node)) ? j.node : null;
    };
    const got = await provenHostingOrigins(rows, { prove });
    const by = Object.fromEntries(got.map((r) => [r.node, r]));
    assert.equal(by[k(a)].endpoint, 'https://moved-a.trycloudflare.com', 'the newer announcement replaces the advert');
    assert.equal(by[k(a)].origin, 'https://moved-a.trycloudflare.com');
    assert.equal(by[k(b)].origin, B, 'a seat at its advert, an origin of its own');
    assert.equal(by[k(c)].origin, null);
    assert.match(by[k(c)].why, /shared\.example\/guardian-3 is a path under a host shared with other nodes/);
    assert.equal(by[k(d)].origin, 'https://shared.example', 'the node really there hosts');
    assert.equal(by[k(e)].origin, null);
    assert.match(by[k(e)].why, /https:\/\/shared\.example does not prove this node's key/, 'a claim alone takes nothing');
    // ONE SERVER, TWO NODES BEHIND ONE NAME AND PORT: the origin proves d and e in turn - neither hosts
    behind.set('https://shared.example', [d, e]); asks.clear();
    const two = Object.fromEntries((await provenHostingOrigins(rows, { prove })).map((r) => [r.node, r]));
    for (const s of [d, e]) { assert.equal(two[k(s)].origin, null); assert.match(two[k(s)].why, /https:\/\/shared\.example proves 2 node keys/); }
    assert.equal(two[k(b)].origin, B);
    for (const r of got) console.log(`${r.node.slice(0, 8)} ${r.endpoint} -> ${r.origin || 'cannot host: ' + r.why}`);
  } finally { for (const s of [...all, b]) await s.close(); }
});
