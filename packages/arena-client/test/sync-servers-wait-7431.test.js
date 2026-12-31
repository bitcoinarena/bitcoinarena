// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7431 (live 12-24: a new player was told "Not enough backup nodes are online right now" 2 s after his click, with every seat listing the sync
// servers): with fewer than two servers the login page asks every seat it knows again, with the bar running, before it says no. Who counts is unchanged:
// two seats name it alike, and the checked census has it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../src/sync-crypto.js';
import * as W from '../src/sync-wallet.js';
import * as V from '../src/verify-page.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const SRC = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const HTML = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
const SERVERS = [1, 2, 3].map((i) => {
  const sk = new Uint8Array(32).fill(i + 2), node = schnorr.getPublicKey(sk), oprfPub = S.oprfKeyPair({ seed: new Uint8Array(32).fill(i + 40) }).publicKey;
  return { node: toHex(node), oprfPub: toHex(oprfPub), announce: toHex(S.encodeSyncAnnounce({ node, oprfPub, atMs: 1788200000000n }, sk)),
    endpoint: `https://s${i}.example`, operatorId: `op${i}`, bondSats: '100000' };
});
const A = 'https://a.example', B = 'https://b.example', C = 'https://c.example';

// the seats asked are nodes of the checked census too
const withSeats = (keys) => new Set([...keys, ...[A, B, C].map(key)]);
const ALL = () => withSeats(SERVERS.map((s) => s.node));
const key = (e) => `0${e.charCodeAt(8).toString(16)}`.repeat(32).slice(0, 64);   // a node key per seat name

/** The page's own `servers` with the real list reading; `seats`: root -> () => ({ rows, after }). `known`: verified seats beside the picked one. */
function page({ seats, known = [], kept = [], later = [], census = ALL(), last = null, testPage = true, waitMs = 1500 }) {
  const at = SRC.indexOf('  const mayHoldShares = '), end = SRC.indexOf('  // ONE THING AT A TIME', at);
  assert.ok(at > 0 && end > at);
  const asked = [], bar = new Set(), seen = [];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), root = `${u.protocol}//${u.host}`; asked.push(root);
    const s = seats[root] ? seats[root]() : null;
    if (!s) return new Response('', { status: 404 });
    if (s.after) await new Promise((r, no) => { const t = setTimeout(r, s.after); if (init.signal) init.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('timed out')); }); });   // the page's own time limit ends it
    return new Response(JSON.stringify({ servers: s.rows }), { status: 200 });
  };
  const verifiedAt = new Map(known.map((e) => [key(e), e]));
  const ctx = vm.createContext({ W: { syncServersFrom: (o) => { seen.push({ at: Date.now(), seats: [...o.seats] }); return W.syncServersFrom({ ...o, fetcher }); }, atVerifiedAddress: W.atVerifiedAddress },
    picked: { endpoint: A, node: key(A) }, verifiedAt, store: { get: (k) => (k === 'n' && kept.length ? JSON.stringify(kept) : k === 'c' && last ? JSON.stringify(last) : null) }, NODES_KEY: 'n', CENSUS_KEY: 'c', CENSUS_KEPT_MS: 60000, localOk: false, TESTNET_DEV: { network: 'tn' }, unusableHere: () => false,
    nodeFacts: async () => null, knownNodeKeys: () => new Set(), NO_CENSUS_WORDS: V.NO_CENSUS_WORDS, testnetPage: testPage,
    location: { search: '' }, URLSearchParams, URL, Set, Map, Promise, Date, Math, JSON, String, setTimeout, console: { log() {} },
    $: () => ({ className: '', classList: { add: (c) => bar.add(c), remove: (c) => bar.delete(c) } }),
    SYNC_FIND_MS: 200, SYNC_SEATS_ASKED: 8, SYNC_SEATS_QUORUM: 3, SYNC_PRE_MS: 0, SYNC_WAIT_MS: waitMs, SYNC_AGAIN_MS: 100 });
  vm.runInContext(`let censusKeys = null, listNetwork = null;\nconst onTestnet = () => listNetwork === TESTNET_DEV.network;\n${SRC.slice(at, end)}\nthis.servers = servers; this.census = (k) => { censusKeys = k; if (k) listNetwork = 'tn'; }; this.onTest = onTestnet;`, ctx);
  ctx.census(census);
  for (const l of later) setTimeout(() => { if (l.seat) verifiedAt.set(key(l.seat), l.seat); if (l.census) ctx.census(l.census); }, l.at);
  return { ctx, asked, bar, seen };
}
const all = () => ({ rows: SERVERS });
const names = (got) => [...got].map((s) => s.node).sort();
const every = SERVERS.map((s) => s.node).sort();

test('#7431 a second seat that answers late is waited for, not told as no backup nodes', async () => {
  const p = page({ known: [B], seats: { [A]: all, [B]: () => ({ rows: SERVERS, after: 400 }) } });
  assert.deepEqual(names(await p.ctx.servers()), every);
  assert.equal(p.bar.size, 0, 'the running bar stops with the wait');
});

test('#7431 a census check and a node list not through at a fast first click: asked again when they are', async () => {
  const p = page({ seats: { [A]: all, [B]: all }, census: null, later: [{ at: 300, seat: B, census: ALL() }] });
  assert.deepEqual(names(await p.ctx.servers()), every);
});

test('#7431 one seat with an empty list: a third one known a little later makes two that agree', async () => {
  const p = page({ known: [B], seats: { [A]: () => ({ rows: [] }), [B]: all, [C]: all }, later: [{ at: 300, seat: C }] });
  assert.deepEqual(names(await p.ctx.servers()), every);
});

test('#7431 who counts is unchanged: one seat alone, or servers outside the census, are still none, and it says so after the wait', async () => {
  const alone = page({ seats: { [A]: all }, waitMs: 700 });
  const t0 = Date.now();
  assert.equal((await alone.ctx.servers()).length, 0);
  assert.ok(Date.now() - t0 >= 700, `said no after ${Date.now() - t0} ms: it did not ask again`);
  assert.ok(alone.seen.length > 2, 'asked again');
  assert.equal(alone.bar.size, 0);
  const out = page({ known: [B], seats: { [A]: all, [B]: all }, census: withSeats(['00'.repeat(32)]), waitMs: 500 });
  assert.equal((await out.ctx.servers()).length, 0);
  assert.ok(out.seen.length > 0 && out.seen.every((s) => s.seats.length === 2), 'both were asked');
});

test('the seats asked are those of the checked census', async () => {
  const p = page({ known: [B, C], seats: { [A]: () => ({ rows: [] }), [B]: all, [C]: all }, census: new Set([...every, key(B), key(C)]) });
  assert.deepEqual(names(await p.ctx.servers()), every);
  assert.ok(!p.asked.includes(A), 'the picked one is not asked');
});

test('#7431 enough at the first ask: asked once, no wait', async () => {
  const p = page({ known: [B], seats: { [A]: all, [B]: all } });
  const t0 = Date.now();
  assert.deepEqual(names(await p.ctx.servers()), every);
  assert.equal(p.seen.length, 1);
  assert.ok(p.seen[0].at - t0 < 100, 'a census kept from before: the seats are asked at once');
});

test('#7431 the seats are read under the checked census: the page\'s running check is waited for, and without one it says that, not that nodes are offline', async () => {
  const two = { [A]: all, [B]: all };
  const late = page({ known: [B], seats: two, census: null, later: [{ at: 300, census: withSeats(every.slice(0, 2)) }] });
  assert.deepEqual(names(await late.ctx.servers()), every.slice(0, 2), 'only its nodes');
  const never = page({ known: [B], seats: two, census: null, waitMs: 700 });
  const t0 = Date.now();
  await assert.rejects(() => never.ctx.servers(), { message: V.NO_CENSUS_WORDS });
  assert.ok(Date.now() - t0 >= 700);
  assert.equal(never.seen.length, 0, 'no list was read without it');
  assert.equal(never.bar.size, 0);
  assert.match(V.NO_CENSUS_WORDS, /checked against the Bitcoin chain/);
  assert.match(V.NO_CENSUS_WORDS, /try again.*12 or 24 words always works/i);
  assert.doesNotMatch(V.NO_CENSUS_WORDS, /backup nodes/);
});

test('#7431 the census of this browser\'s last visit counts at once; an old one and another network\'s do not', async () => {
  const two = { [A]: all, [B]: all }, keys = [...ALL()];
  const kept = page({ known: [B], seats: two, census: null, last: { atMs: Date.now(), network: 'tn', keys } });
  const t0 = Date.now();
  assert.deepEqual(names(await kept.ctx.servers()), every);
  assert.ok(kept.seen[0].at - t0 < 100, 'at once');
  assert.equal(kept.ctx.onTest(), true);
  for (const last of [{ atMs: Date.now() - 120000, network: 'tn', keys }, { atMs: Date.now(), network: 'main', keys }]) {
    const p = page({ known: [B], seats: two, census: null, last, waitMs: 500 });
    await assert.rejects(() => p.ctx.servers(), { message: V.NO_CENSUS_WORDS });
  }
});

test('#7431 a census kept from the test network\'s page counts only there', async () => {
  const two = { [A]: all, [B]: all };
  const p = page({ known: [B], seats: two, census: null, last: { atMs: Date.now(), network: 'tn', keys: [...ALL()] }, testPage: false, waitMs: 500 });
  await assert.rejects(() => p.ctx.servers(), { message: V.NO_CENSUS_WORDS });
  assert.equal(p.ctx.onTest(), false);
  assert.match(SRC, /const testnetPage = [^;]*;\s*let auto = testnetPage && !confirmRound;/);
});

test('#7431 a node known under two addresses is asked once', async () => {
  const A2 = 'https://a2.example';
  let n = 0;
  const p = page({ kept: [{ node: key(A), endpoint: `${A2}/` }], seats: { [A]: () => ({ rows: n++ ? SERVERS : [] }), [A2]: all }, waitMs: 700 });
  assert.equal((await p.ctx.servers()).length, 0, 'one node under two names is one seat');
  for (const s of p.seen) assert.deepEqual(s.seats, [A]);
});

test('#7431 an open wallet that refreshes its backups is not held', async () => {
  const none = page({ known: [B], seats: { [A]: all, [B]: all }, census: null });
  const t0 = Date.now();
  assert.equal((await none.ctx.servers({ wait: false })).length, 0);
  assert.ok(Date.now() - t0 < 100);
  const one = page({ seats: { [A]: all }, waitMs: 5000 });
  assert.equal((await one.ctx.servers({ wait: false })).length, 0);
  assert.equal(one.seen.length, 1, 'asked once');
  assert.match(SRC, /const write = r\.needsReshare \|\| newNwc,[^]*?if \(write && !twoOnly && fromKept\) \{[^}]*set = await servers\(\{ wait: false \}\); \}/);
});

test('#7431 the page waits up to 15 s, with a bar that moves', () => {
  assert.equal(V.SYNC_WAIT_MS, 15000);
  assert.equal(V.SYNC_AGAIN_MS, 1000);
  assert.match(HTML, /#steps-fill\.wait\{[^}]*animation:steps-wait [^}]*infinite\}/);
  assert.match(HTML, /@keyframes steps-wait\{/);
});
