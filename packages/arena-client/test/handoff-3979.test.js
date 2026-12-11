// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOSTER RANK, PROBES AND FAILOVER (kanban #3979, #3925 step 5, spec §25B.5): the page asks each rank's /identity and signed /hosting/ready
// within 2 s and takes the first that stands; it asks no origin twice at once, a failed origin not again for a while, and none more than a few
// times a minute (no storm, #3912-#3915); it keeps the handoff in the tab before navigating, and a hosted client whose hoster is gone goes to the
// next rank's /play with the same handoff after 3 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import {
  handoffHosters, handoffPickHoster, handoffProveAt, handoffReadyAt, handoffForgetAsks, handoffMake, handoffDecode, handoffPendingKeep, handoffPendingOf,
  handoffPendingDone, handoffMovedLine, handoffFailover, handoffHosterFetch, HANDOFF_PROBE_MS, HANDOFF_HOSTER_GONE_MS, HANDOFF_ASKS_PER_MIN, HANDOFF_PENDING_KEY,
} from '../src/handoff.js';
import { forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { signHostingReady } from '../../arena-protocol/src/hosting.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32), GAME = 'ef'.repeat(32), CLIENT = '12'.repeat(32);
const keys = Array.from({ length: 7 }, (_, i) => { const sk = new Uint8Array(32).fill(i + 1); return { sk, pk: toHex(schnorr.getPublicKey(sk)) }; });
const skOf = new Map(keys.map((k) => [k.pk, k.sk]));
const committee = keys.map((k, i) => ({ node: k.pk, endpoint: `https://node${i}.example` }));
const verify = (sig, m, k) => schnorr.verify(sig, m, k);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A FAKE NET of seven seats: each answers /identity (bound) and /hosting/ready signed by its own key, unless `how[origin]` says otherwise
function net(how = {}) {
  const asked = [];
  const nodeAt = new Map(committee.map((c) => [new URL(c.endpoint).origin, c.node]));
  const fetcher = async (url, o = {}) => {
    const u = new URL(url); asked.push(`${u.origin}${u.pathname}`);
    const node = nodeAt.get(u.origin), sk = skOf.get(node), w = how[u.origin] || {};
    if (w.hang) return new Promise((_, no) => { const t = setTimeout(() => no(new Error('hung')), 30000); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }); });
    if (w.down) throw new TypeError('fetch failed');
    if (u.pathname === '/identity') {
      const nonce = new Uint8Array(Buffer.from(u.searchParams.get('nonce'), 'hex'));
      const body = { node, sig: toHex(schnorr.sign(new Uint8Array(32), sk)), at: u.host, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, u.host), sk)) };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }
    if (u.pathname === '/hosting/ready') {
      if (w.readyLateMs) await sleep(w.readyLateMs);
      const signer = w.otherKey ? keys.find((k) => k.pk !== node).sk : sk;
      let a = signHostingReady({ node: w.otherKey ? toHex(schnorr.getPublicKey(signer)) : node, round: u.searchParams.get('round'), game: GAME, client: w.client || CLIENT,
        nonce: u.searchParams.get('nonce'), time: Math.floor(Date.now() / 1000) }, (d) => schnorr.sign(d, signer));
      if (w.badSig) a = { ...a, sig: '00'.repeat(64) };
      return { ok: true, status: 200, text: async () => JSON.stringify(a) };
    }
    return { ok: true, status: 200, text: async () => 'asset' };
  };
  return { fetcher, asked };
}
const pickWith = (n, hosters, extra = {}) => handoffPickHoster({ hosters, ...extra, prove: (o) => handoffProveAt(o, { verify, fetcher: n.fetcher }),
  ready: (h) => handoffReadyAt(h.origin, { round: RID, node: h.node, clients: [CLIENT], verify, fetcher: n.fetcher }) });

test('#3979 rank 1 late, unsigned, under another key or for another client: the page takes rank 2, and a late rank 1 costs at most 2 s', async () => {
  const hosters = handoffHosters({ roundId: RID, committee });
  for (const [what, w, re] of [['late', { readyLateMs: 2600 }, /no answer within 2 s/], ['unsigned', { badSig: true }, /signature is not the node's/],
    ['another key', { otherKey: true }, /another node key than the one drawn/], ['another client', { client: '99'.repeat(32) }, /manifest does not name/],
    ['down', { down: true }, /did not prove its node key/], ['hung', { hang: true }, /did not prove its node key/]]) {
    forgetProofs(); handoffForgetAsks();
    const n = net({ [hosters[0].origin]: w });
    const t0 = Date.now();
    const got = await pickWith(n, hosters);
    const ms = Date.now() - t0;
    assert.equal(got.ok, true, `${what}: ${got.why}`);
    assert.equal(got.hoster.rank, 2, what);
    assert.equal(got.hoster.node, hosters[1].node, what);
    assert.equal(got.hoster.client, CLIENT);
    assert.match(got.passed[0].why, re, what);
    assert.ok(ms < 3000, `${what}: rank 2 within 3 s (took ${ms} ms)`);
  }
  assert.equal(HANDOFF_PROBE_MS, 2000);
});

test('#3979 no storm: one ask per origin at a time, a failed origin not asked again for a while, at most a few asks a minute', async () => {
  forgetProofs(); handoffForgetAsks();
  const hosters = handoffHosters({ roundId: RID, committee });
  const o1 = hosters[0].origin;
  const n = net({ [o1]: { readyLateMs: 300 } });
  const ask = () => handoffReadyAt(o1, { round: RID, node: hosters[0].node, clients: [CLIENT], verify, fetcher: n.fetcher });
  const both = await Promise.all([ask(), ask(), ask()]);
  assert.ok(both.every((x) => x.ok));
  assert.equal(n.asked.filter((x) => x === `${o1}/hosting/ready`).length, 1, 'three asks at once are one request');
  for (let i = 1; i < HANDOFF_ASKS_PER_MIN; i++) assert.equal((await ask()).ok, true);
  const over = await ask();
  assert.equal(over.ok, false);
  assert.match(over.why, /times this minute/);
  assert.equal(n.asked.filter((x) => x === `${o1}/hosting/ready`).length, HANDOFF_ASKS_PER_MIN);
  // a failure stands: the origin is not asked again
  handoffForgetAsks();
  const bad = net({ [o1]: { badSig: true } });
  const ask2 = () => handoffReadyAt(o1, { round: RID, node: hosters[0].node, clients: [CLIENT], verify, fetcher: bad.fetcher });
  assert.equal((await ask2()).ok, false);
  const again = await ask2();
  assert.equal(again.ok, false);
  assert.match(again.why, /not asked again yet/);
  assert.equal(bad.asked.length, 1);
});

test('#3979 the tab keeps the handoff before the navigation; back without a result the next pick passes over the hoster it was sent to', async () => {
  const mem = new Map(), tab = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const hosters = handoffHosters({ roundId: RID, committee });
  const h = handoffMake({ roundId: RID, entryId: 'cd'.repeat(32), gameId: GAME, clientHash: CLIENT, sessionKeyPkcs8: '30'.repeat(48),
    committee: hosters.map((x) => ({ node: x.node, endpoint: x.endpoint })), hoster: hosters[0], expiresMs: Date.now() + 60000, back: 'https://login.example/' });
  assert.equal(handoffPendingOf(tab), null);
  handoffPendingKeep(tab, h, { clients: [CLIENT], threshold: 5 });
  assert.ok(mem.has(HANDOFF_PENDING_KEY));
  const p = handoffPendingOf(tab);
  assert.equal(p.handoff.round, RID);
  assert.equal(p.handoff.session, '30'.repeat(48));
  assert.equal(handoffPendingOf(tab, { nowMs: Date.now() + 120000 }), null, 'a round over is not moved on');
  forgetProofs(); handoffForgetAsks();
  const n = net();
  const got = await pickWith(n, hosters, { skip: [p.handoff.hoster] });
  assert.equal(got.hoster.rank, 2);
  assert.match(got.passed[0].why, /sent there and it did not answer/);
  assert.equal(n.asked.some((x) => x.startsWith(hosters[0].origin)), false, 'the hoster that did not answer is not asked');
  assert.equal(handoffMovedLine(hosters[0].node, got.hoster.node), `The game node of your round (${hosters[0].node.slice(0, 8)}) did not answer - you continue at game node ${got.hoster.node.slice(0, 8)}.`);
  // sent on to rank 2, which does not answer either: the next way back passes over both - and only those, not every hoster of the round
  handoffPendingKeep(tab, { ...h, hoster: hosters[1].node, rank: 2 }, { clients: [CLIENT], failed: [hosters[0].node] });
  assert.deepEqual(handoffPendingOf(tab).failed, [hosters[0].node]);
  assert.equal(handoffPendingOf(tab).handoff.hoster, hosters[1].node);
  handoffPendingDone(tab, RID);
  assert.equal(handoffPendingOf(tab), null);
  assert.equal(mem.has(HANDOFF_PENDING_KEY), false);
});

test('#3979 a hosted client whose hoster does not answer in 3 s goes from that address straight to the next rank, with the same handoff', async () => {
  forgetProofs(); handoffForgetAsks();
  const hosters = handoffHosters({ roundId: RID, committee });
  const h = handoffMake({ roundId: RID, entryId: 'cd'.repeat(32), gameId: GAME, clientHash: CLIENT, sessionKeyPkcs8: '30'.repeat(48),
    committee: hosters.map((x) => ({ node: x.node, endpoint: x.endpoint })), hoster: hosters[0], expiresMs: Date.now() + 60000, back: 'https://login.example/' });
  // ranks 1 and 2 gone: rank 3 hosts
  const n = net({ [hosters[0].origin]: { hang: true }, [hosters[1].origin]: { down: true } });
  let went = null, moved = null;
  const t0 = Date.now();
  await assert.rejects(handoffHosterFetch(`/asset/${'aa'.repeat(32)}`, { handoff: h, origin: hosters[0].origin, verify, fetcher: n.fetcher, assign: (u) => { went = u; }, onMove: (m) => { moved = m; } }),
    /moved to rank 3/);
  const ms = Date.now() - t0;
  assert.ok(ms >= HANDOFF_HOSTER_GONE_MS - 50 && ms < HANDOFF_HOSTER_GONE_MS + 2500, `moved after the 3 s (${ms} ms)`);
  assert.ok(went.startsWith(`${hosters[2].origin}/play/${RID}#arena-handoff=`), went);
  const h2 = handoffDecode(new URL(went).hash).handoff;
  assert.deepEqual({ ...h2, hoster: h.hoster, rank: h.rank }, h, 'the same handoff but its hoster and rank');
  assert.equal(h2.hoster, hosters[2].node);
  assert.equal(h2.rank, 3);
  assert.match(moved.why, /no answer within 3 s/);
  assert.equal(n.asked.some((x) => /login\.example/.test(x)), false, 'never through the frontend');
  // a hoster that answers: its answer, no move
  const fine = net();
  const r = await handoffHosterFetch('/asset/x', { handoff: h, origin: hosters[0].origin, verify, fetcher: fine.fetcher, assign: () => assert.fail('no move') });
  assert.equal(await r.text(), 'asset');
  // nobody stands: no navigation at all
  forgetProofs(); handoffForgetAsks();
  const none = net(Object.fromEntries(hosters.map((x) => [x.origin, { down: true }])));
  const f = await handoffFailover({ handoff: h, verify, fetcher: none.fetcher });
  assert.equal(f.ok, false);
  assert.match(f.why, /not played through anyone else/);
});
