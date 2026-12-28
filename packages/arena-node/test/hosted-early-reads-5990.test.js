// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990: a hosted game's start asks at once what it knows the address of - the game list, the round, the seats' bonds - instead of one after another. The shared
// script (hosted.js) with the client library the built client loads, over stand-in seats that answer each request after 300 ms; one seat that says nothing.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { seriesId, seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { dayContract } from '../../arena-protocol/test/day-round-3990.test.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { encodeManifest, manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { scriptsOf } from '../../../tools/hosted-games/client.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname, SLOW = 300;
// Rock Paper Scissors and Orange Pill Run each went out with their own library and shared part: every case below runs for both, with what client.mjs pins
let HOSTED, LIB_AT;
const req = createRequire(import.meta.url), library = () => { delete req.cache[req.resolve(LIB_AT)]; return req(LIB_AT); };   // each page reads anew
const b32 = (n) => new Uint8Array(32).fill(n), KEYS = [1, 2, 3, 4, 5, 6, 7].map((n) => b32(0x10 + n));
// the game the handoff names: a signed manifest of the network's own form, as each seat lists it on GET /games
const DEV = b32(0x3d), MANIFEST = (() => { const body = oprBody(ed25519.getPublicKey(DEV)); return { ...body, signature: ed25519.sign(manifestBodyId(body), DEV) }; })();
const GAME = toHex(gameIdOf(MANIFEST)), LISTED = { id: GAME, title: 'a game', manifest: toHex(encodeManifest(MANIFEST)) };
// a lying seat: the game's id on another manifest's bytes
const OTHER = (() => { const body = { ...oprBody(ed25519.getPublicKey(DEV)), gameName: 'not-that-game' }; return toHex(encodeManifest({ ...body, signature: ed25519.sign(manifestBodyId(body), DEV) })); })();
const contract = dayContract({ protocolVersion: 42, nodes: KEYS });
/** What seat n answers on /bond: its own advertisement in a transaction, as the library looks for it (a committee member's). */
const BONDS = KEYS.map((key) => {
  const a = { nodePubkey: key, operatorId: 'x', protocolVersions: [42], hostedGames: [b32(9)], roles: ['game', 'verify'], endpoint: 'wss://seat.example', region: 'eu-west', capacityClass: 2, softwareHash: b32(3),
    settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: b32(0), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(4), guardianOf: [], timestamp: 1788700000000n };
  return JSON.stringify({ hex: toHex(bondTransaction(a, { signature: schnorr.sign(advertId(a), schnorr.utils.randomSecretKey()) })), merkle: [], pos: 0 });
});
const TEMPLATE = { ...contract, seriesGrid: true, seriesPeriodMs: 86_400_000n, seriesCount: 1 };   // the same day as a grid round: the live games' rounds are of a series
const OF_SERIES = { ...seriesRound(TEMPLATE, 0), seriesId: seriesId(TEMPLATE), roundIndex: 0 };

/** One load of the page: -> { ms, error, asked } once the round and its game are read (or refused). */
async function start({ silent = null, served = true, round = true, series = false, paths = false, gamesAfter = {}, lying = [] } = {}) {
  const LIB = library(), asked = [], t0 = Date.now(), held = series ? OF_SERIES : contract, RID = toHex(roundId(held));
  const h = { v: 1, round: RID, game: GAME, hoster: '01'.repeat(32), rank: 1, back: 'https://lobby.example/', session: '00', committee: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ node: `0${n}`.repeat(32), endpoint: paths ? `wss://shared.example/n${n}/` : `wss://n${n}.example` })) };
  const seat = (url, init) => new Promise((ok, no) => {
    const u = new URL(url); asked.push(u.href);
    if (init && init.signal) init.signal.addEventListener('abort', () => no(init.signal.reason || new Error('aborted')), { once: true });
    if (u.hostname === silent) return;
    // seats behind one host are told apart by the path alone (kanban #6119): the bare host answers nothing
    const at = paths ? /^\/n([1-7])(\/.*)?$/.exec(u.pathname) : null, nth = paths ? (at ? Number(at[1]) : 0) : Number(u.hostname.slice(1, 2)), path = paths ? (at ? at[2] || '/' : null) : u.pathname;
    const answer = path === '/round' && round ? new Response(encodeRoundContract(held)) : path === '/series-template' && series ? new Response(seriesLineOf(TEMPLATE))
      : path === '/games' ? new Response(JSON.stringify({ node: `0${nth}`.repeat(32), games: !served ? [] : lying.includes(nth) ? [{ ...LISTED, manifest: OTHER }] : [LISTED] })) : path === '/bond' && nth ? new Response(BONDS[nth - 1]) : new Response('no', { status: 404 });
    setTimeout(() => ok(answer), path === '/games' && gamesAfter[nth] !== undefined ? gamesAfter[nth] : SLOW);
  });
  const W = { addEventListener() {}, removeEventListener() {}, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, fetch: seat, ARENA_CURVE: { verify: () => true },
    ARENACLIENT: { ...LIB, handoffDecode: () => ({ ok: true, handoff: h }),
      fetchGames: (o) => LIB.fetchGames({ ...o, fetcher: seat }) } };   // the library's own read and waits
  W.window = W; W.parent = W;
  const was = globalThis.fetch; globalThis.fetch = seat;   // what the library reads by when the page hands it nothing
  try {
    runInNewContext(HOSTED, { window: W, document: {}, location: { pathname: '/play/' + RID, hash: '', assign() {} }, history: { replaceState() {} }, console: { log() {} }, setInterval: () => 0, clearInterval, setTimeout: (f, ms) => { const w = setTimeout(f, ms); if (w.unref && ms >= 1000) w.unref(); return w; }, clearTimeout,
      // the page asks every seat its time (hosted.js clockOfSeats); its Date is this load's own, so the clock it sets stays in the load
      performance, AbortSignal, encodeURIComponent, crypto: { getRandomValues: (a) => a, subtle: { importKey: async () => ({}), exportKey: async () => ({ x: Buffer.alloc(32).toString('base64url') }) } }, atob: (s) => Buffer.from(s, 'base64').toString('latin1'),
      URL, Date: class extends Date {}, Math, Promise, JSON, Object, Error, Number, String, Map, Uint8Array });
    const A = W.ARENA_HOSTED;
    let error = null; try { await A.ready; } catch (e) { error = e.message; }
    return { ms: Date.now() - t0, error, asked, game: A.game };
  } finally { globalThis.fetch = was; }
}

for (const game of ['rock-paper-scissors', 'orange-pill-run']) describe(game, () => {
before(() => { const s = scriptsOf(game); HOSTED = readFileSync(ROOT + s.find((x) => x.key === 'hosted').path, 'utf8'); LIB_AT = ROOT + s.find((x) => x.key === 'client').path; });

test(`#5990 ${game}: every read answering after 300 ms: the start takes the longest chain, not their sum`, async () => {
  const r = await start();
  assert.equal(r.error, null);
  console.log(`# ready after ${r.ms} ms; asked ${r.asked.length} times`);
  assert.ok(r.ms < 2 * SLOW, `ready after ${r.ms} ms`);
  assert.equal(r.asked.filter((u) => u.includes('/round?')).length, 1, 'the round is asked once');
  assert.equal(new Set(r.asked).size, r.asked.length, `nothing is asked twice: ${r.asked.join(' ')}`);
});

test(`#5990 ${game}: a round of a series: its template is named by the round, so those two follow each other and nothing else waits for them`, async () => {
  const r = await start({ series: true });
  assert.equal(r.error, null);
  console.log(`# series round ready after ${r.ms} ms; asked ${r.asked.length} times`);
  assert.equal(r.asked.filter((u) => u.includes('/series-template?')).length, 1);
  assert.ok(r.ms < 3 * SLOW, `ready after ${r.ms} ms`);
});

test(`#5990 ${game}: the first seat says nothing: a round of a series is read within 2.5 s`, async () => {
  const r = await start({ silent: 'n1.example', series: true });
  console.log(`# first seat silent: ${r.ms} ms, ${r.error || 'ready'}`);
  assert.equal(r.error, null);
  assert.ok(r.ms < 2500, `ready after ${r.ms} ms`);
});

test(`#6119 ${game}: seats at paths of one shared host are each asked at their path`, async () => {
  const r = await start({ series: true, paths: true });
  assert.equal(r.error, null);
  assert.deepEqual(r.asked.filter((u) => !/^https:\/\/shared\.example\/n[1-7](\/|$)/.test(u)), [], 'no address without the seat\'s path');
  assert.equal(new Set(r.asked.filter((u) => u.includes('/games')).map((u) => u.split('/')[3])).size, 7, 'seven seats, not one');
});

test(`#5990 ${game}: the last seat answers late: the start does not wait for it once more than half hold the game`, async () => {
  const r = await start({ gamesAfter: { 7: 3000 } });
  console.log(`# one seat late: ready after ${r.ms} ms`);
  assert.equal(r.error, null);
  assert.equal(r.game.id, GAME);
  assert.ok(r.ms < SLOW + 200, `ready after ${r.ms} ms`);
});

test(`#5990 ${game}: lying seats count for nothing: three list the id over other bytes and answer first, the start waits for four that hold the game`, async () => {
  const r = await start({ lying: [1, 2, 3], gamesAfter: { 1: 10, 2: 10, 3: 10, 7: 1500 } });
  console.log(`# three lying seats first: ready after ${r.ms} ms, ${r.error || r.game.title}`);
  assert.equal(r.error, null);
  assert.equal(r.game.id, GAME);
  assert.ok(r.ms >= SLOW, `ready after ${r.ms} ms: the honest seats answer after ${SLOW}`);
  assert.ok(r.ms < 1400, `ready after ${r.ms} ms`);
});

test(`#5990 ${game}: too few seats hold the game for a majority: every seat is heard as before and the game is still taken`, async () => {
  const r = await start({ lying: [1, 2, 3, 4], gamesAfter: { 7: 600 } });
  assert.equal(r.error, null);
  assert.equal(r.game.id, GAME);
});

test(`#5990 ${game}: what is judged first is judged first: a game no seat serves is said, whatever the round read says`, async () => {
  for (const round of [true, false]) assert.match((await start({ served: false, round })).error, /no seat of the round serves the game/);
});
});
