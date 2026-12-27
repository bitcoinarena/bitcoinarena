// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RULING ON THE FAILOVER'S QUESTIONS (kanban #3979, card comment 12096): (1) back on the login page without ?returned, the hoster he came
// from is asked first and he goes back to it if it stands; (2) the hosted session key is made from the wallet (taggedHash
// "ARENA/v1/HostedSession", seed || round || entry index), so a tab that kept nothing rebuilds the handoff; (3) the way back names the
// hosters the game used (?returned=<round>&via=<node>,...), taken only of the committee and shown as the game's word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  handoffHosters, handoffProveAt, handoffReadyAt, handoffForgetAsks, handoffWayBack, handoffSessionSecret, handoffSessionPkcs8, HANDOFF_SESSION_TAG,
  handoffMake, handoffReturnUrl, handoffReturnedVia, handoffResultLine, handoffRemember, handoffRecordOf, handoffRecordToResume,
} from '../src/handoff.js';
import { forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { signHostingReady } from '../../arena-protocol/src/hosting.js';
import { toHex, taggedHash, fromHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32), GAME = 'ef'.repeat(32), CLIENT = '12'.repeat(32);
const keys = Array.from({ length: 7 }, (_, i) => { const sk = new Uint8Array(32).fill(i + 1); return { sk, pk: toHex(schnorr.getPublicKey(sk)) }; });
const skOf = new Map(keys.map((k) => [k.pk, k.sk]));
const committee = keys.map((k, i) => ({ node: k.pk, endpoint: `https://node${i}.example` }));
const verify = (sig, m, k) => schnorr.verify(sig, m, k);
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
function net(how = {}) {
  const asked = [];
  const nodeAt = new Map(committee.map((c) => [new URL(c.endpoint).origin, c.node]));
  const fetcher = async (url) => {
    const u = new URL(url); asked.push(`${u.origin}${u.pathname}`);
    const node = nodeAt.get(u.origin), sk = skOf.get(node), w = how[u.origin] || {};
    if (w.down) throw new TypeError('fetch failed');
    if (u.pathname === '/identity') {
      const nonce = new Uint8Array(Buffer.from(u.searchParams.get('nonce'), 'hex'));
      return { ok: true, status: 200, text: async () => JSON.stringify({ node, sig: toHex(schnorr.sign(new Uint8Array(32), sk)), at: u.host, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, u.host), sk)) }) };
    }
    const a = signHostingReady({ node, round: u.searchParams.get('round'), game: GAME, client: CLIENT, nonce: u.searchParams.get('nonce'), time: Math.floor(Date.now() / 1000) }, (d) => schnorr.sign(d, sk));
    return { ok: true, status: 200, text: async () => JSON.stringify(a) };
  };
  return { fetcher, asked };
}
const wayBack = (n, hosters, from, skip = []) => handoffWayBack({ hosters, from, skip, prove: (o) => handoffProveAt(o, { verify, fetcher: n.fetcher }),
  ready: (h) => handoffReadyAt(h.origin, { round: RID, node: h.node, clients: [CLIENT], verify, fetcher: n.fetcher }) });

test('#3979b (1) back without ?returned: his own hoster is asked first; standing, he goes back to it - not to the next rank', async () => {
  forgetProofs(); handoffForgetAsks();
  const hosters = handoffHosters({ roundId: RID, committee });
  const from = hosters[2];   // he was at rank 3 (ranks 1 and 2 had not answered)
  const n = net();
  const got = await wayBack(n, hosters, from.node, [hosters[0].node, hosters[1].node]);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.back, true);
  assert.equal(got.hoster.node, from.node);
  assert.deepEqual([...new Set(n.asked.map((x) => new URL(x).origin))], [from.origin], 'only his own hoster was asked');
});

test('#3979b (1) his own hoster gone: the next rank, his hoster and the ones that did not answer passed over', async () => {
  forgetProofs(); handoffForgetAsks();
  const hosters = handoffHosters({ roundId: RID, committee });
  const n = net({ [hosters[0].origin]: { down: true } });
  const got = await wayBack(n, hosters, hosters[0].node);
  assert.equal(got.ok, true, got.why);
  assert.equal(got.back, false);
  assert.equal(got.hoster.rank, 2);
  assert.match(got.passed[0].why, /sent there and it did not answer/);
  forgetProofs(); handoffForgetAsks();
  const n2 = net({ [hosters[1].origin]: { down: true } });
  const got2 = await wayBack(n2, hosters, hosters[1].node, [hosters[0].node]);
  assert.equal(got2.hoster.rank, 3, 'rank 1 (did not answer before) and rank 2 (gone now) passed over');
});

test('#3979b (1) the page: his own hoster first, through the short notice with "Stay here" either way', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /let pick = o\.moved \? await C\.handoffWayBack\(\{ \.\.\.probes, from: o\.moved\.from \}\) : await C\.handoffUntilHosted\(\{ untilMs: searchMs, gone, /);
  const moved = html.slice(html.indexOf('        if (o.moved) {'), html.indexOf('        const text = C.handoffNotice('));
  assert.match(moved, /const times = C\.handoffNoticeTimes\(\{ running: true \}\);/);
  assert.match(moved, /const said = await notice\(/);
  assert.match(moved, /if \(!said\.go\) \{ close\(\); return \{ ok: false, why: 'the player stayed on this page'/);
  assert.match(moved, /'Your round is still hosted by node '/);
});

test('#3979b (2) the session key from the wallet: taggedHash("ARENA/v1/HostedSession", seed || round || index), the same everywhere', () => {
  const seed = fromHex('5e'.repeat(32));
  assert.equal(HANDOFF_SESSION_TAG, 'ARENA/v1/HostedSession');
  const s0 = handoffSessionSecret(seed, RID, 0);
  assert.equal(toHex(s0), toHex(taggedHash('ARENA/v1/HostedSession', new Uint8Array([...seed, ...fromHex(RID), 0, 0, 0, 0]))));
  assert.equal(toHex(handoffSessionSecret('5e'.repeat(32), RID.toUpperCase(), 0)), toHex(s0), 'hex or bytes, the same key');
  assert.equal(toHex(handoffSessionSecret(seed, RID, 3)), toHex(taggedHash('ARENA/v1/HostedSession', new Uint8Array([...seed, ...fromHex(RID), 0, 0, 0, 3]))), 'a day round: its attempt index');
  assert.notEqual(toHex(handoffSessionSecret(seed, RID, 0, 1)), toHex(s0), 'a shared world\'s second draw is another key');
  assert.notEqual(toHex(handoffSessionSecret(fromHex('5f'.repeat(32)), RID, 0)), toHex(s0), 'another wallet, another key');
  const pk = handoffSessionPkcs8(s0);
  assert.equal(pk.length, 96); assert.ok(pk.startsWith('302e020100300506032b657004220420'));
  assert.equal(toHex(ed25519.getPublicKey(s0)).length, 64, 'an Ed25519 key as before');
  assert.throws(() => handoffSessionSecret(new Uint8Array(0), RID, 0), /wallet seed/);
  assert.throws(() => handoffSessionSecret(seed, 'zz', 0), /names its round/);
});

test('#3979b (2) a tab that kept nothing: the newest record sent somewhere, not returned, round not over', () => {
  const s = memStore();
  assert.equal(handoffRecordToResume(s, { nowMs: 1 }), null);
  const hosters = handoffHosters({ roundId: RID, committee }).map((x) => ({ node: x.node, endpoint: x.endpoint, origin: x.origin, rank: x.rank }));
  handoffRemember(s, { round: RID, game: GAME, entry: 'cd'.repeat(32), session: '5a'.repeat(32), hosters, sent: [{ node: hosters[0].node, origin: hosters[0].origin, rank: 1, atMs: 5 }], expires: 100, index: 0, clients: [CLIENT] });
  assert.equal(handoffRecordToResume(s, { nowMs: 50 }).round, RID);
  assert.equal(handoffRecordToResume(s, { nowMs: 101 }), null, 'round over');
  handoffRemember(s, { ...handoffRecordOf(s, RID), returned: 60 });
  assert.equal(handoffRecordToResume(s, { nowMs: 70 }), null, 'he came back');
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /window\.ARENA_HOSTED_SESSION_KEY = async function hostedSessionKey\(roundIdHex, index = 0, draw = 0\)/);
  assert.match(html, /const seed = ARENACLIENT\.tabSeed\(\{ storage: window\.sessionStorage, random: \(\) => null \}\);/, 'read, never minted');
  // since #3991 part 1 (557be1993) a day round's entry is keyed by its attempt (entryIndex; 0 for every other round)
  assert.match(html, /const k = await window\.ARENA_HOSTED_SESSION_KEY\(roundIdHex, entryIndex, draw\+\+\);/, 'GO: from the wallet');
  assert.match(html, /const k = await window\.ARENA_HOSTED_SESSION_KEY\(roundIdHex, 0, 0\);   \/\/ from the wallet/, 'LOOK: from the wallet');
  assert.match(html, /const p = C\.handoffPendingOf\(tab\(\)\) \|\| await rebuilt\(\);/);
  assert.match(html, /if \(rec && !rec\.returned && !left\) \{ try \{ C\.handoffRemember\(store\(\), \{ \.\.\.rec, returned: Date\.now\(\) \}\);/);
  assert.match(html, /if \(now && !now\.returned && \(!now\.session \|\| now\.session === session\)\) \{ try \{ C\.handoffRemember\(store\(\), \{ \.\.\.now, returned: Date\.now\(\) \}\);/, 'kanban #6083: with a move to open, once that is done');
});

test('#3979b (3) the way back names the hosters the game used; the page takes only committee keys and marks them as the game\'s word', () => {
  const h = handoffMake({ roundId: RID, entryId: 'cd'.repeat(32), gameId: GAME, clientHash: CLIENT, sessionKeyPkcs8: '30'.repeat(48), committee, name: '',
    hoster: { node: keys[1].pk, rank: 2 }, expiresMs: 4102444800000, back: 'https://arena.example/' });
  assert.equal(handoffReturnUrl(h), `https://arena.example/?returned=${RID}&via=${keys[1].pk}`, 'by default the hoster it comes back from');
  assert.equal(handoffReturnUrl(h, { via: [keys[0].pk, keys[1].pk] }), `https://arena.example/?returned=${RID}&via=${keys[0].pk},${keys[1].pk}`);
  assert.equal(handoffReturnUrl(h, { via: [] }), `https://arena.example/?returned=${RID}`);
  const stranger = toHex(schnorr.getPublicKey(new Uint8Array(32).fill(99)));
  const search = `?returned=${RID}&via=${keys[0].pk},${stranger},${keys[1].pk.toUpperCase()},${keys[0].pk},zz`;
  assert.deepEqual(handoffReturnedVia(search, committee.map((c) => c.node)), [keys[0].pk, keys[1].pk], 'committee keys only, in order, once');
  assert.deepEqual(handoffReturnedVia(`?returned=${RID}`, committee.map((c) => c.node)), []);
  const line = handoffResultLine({ signers: [keys[0].pk], hosters: [{ node: keys[0].pk, origin: 'https://node0.example' }], reported: [keys[0].pk, keys[1].pk] });
  assert.equal(line, `Signed by game nodes ${keys[0].pk.slice(0, 8)}. You played at node ${keys[0].pk.slice(0, 8)} at node0.example. The game says it also used node ${keys[0].pk.slice(0, 8)}, then ${keys[1].pk.slice(0, 8)} (its own word, not checked).`);
  assert.equal(handoffResultLine({ signers: [], hosters: [] }), 'No game node has signed this result yet.', 'nothing reported: the line as before');
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(html, /const reported = rec \? C\.handoffReturnedVia\(returnedSearch\(\), \(rec\.hosters \|\| \[\]\)\.map\(\(x\) => x\.node\)\) : \[\];/);
  // kanban #5121b (owner 2026-12-15 18:22): no result is drawn in the lobby; the via the game reports is kept with the quietly read result
  assert.match(html, /window\.ARENA_HANDOFF_RETURNED = \{ round: rid, got, sent: rec\.sent, reported, shown: false \}/);
});
