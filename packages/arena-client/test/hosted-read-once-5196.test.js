// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5196 (measured 2026-12-16, #5187): a hosted client spent 2-6 s after its load reading what the lobby that framed it already held -
// GET /games of every committee seat, then (only after that) GET /round seat by seat, GET /series-template seat by seat and GET /bond - and
// asked a committee endpoint at a tailnet name, which Chrome holds behind its local-network prompt. The lobby now may hand the round over
// (arena-hosted-round from window.parent at the handoff's back origin); every handed part is checked here by the rules a seat's answer is
// checked by, and a part that fails is read from the seats as before. A public client never asks a private address: it goes to the public
// route the lobby handed for it, or it is left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { handoffPrivateHost, handoffPublicSeats, handoffRoundMessage, handoffRoundOf, handoffRoutedUrl, HANDOFF_ROUND_MSG } from '../src/handoff.js';
import { joinFromHanded, forgetRounds } from '../src/join.js';
import { handedGame } from '../src/games.js';
import { encodeManifest, decodeManifest, gameIdOf, manifestBodyId, devKeySetId, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
// a developer key set of two keys, each signature checked by a stand-in verify (the sig names key and digest)
const DEV = { threshold: 2, keys: [b32(0x5a), b32(0x5b)] };
const fakeSig = (key, digest) => { const s = new Uint8Array(64); s.set(key, 0); s.set(digest, 32); return s; };
const verify = (sig, msg, key) => toHex(sig.subarray(0, 32)) === toHex(key) && toHex(sig.subarray(32)) === toHex(msg);
const body = (extra = {}) => ({ gameName: 'rock-paper-scissors', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: b32(7), configs: [b32(8)] }], runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4,
  minScore: 1, clients: [], gameDonationSetId: b32(9), requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: devKeySetId(DEV), devKeySet: DEV, ...extra });
const signed = (b, digest = manifestBodyId(b)) => ({ ...b, signatures: DEV.keys.map((k, index) => ({ index, signature: fakeSig(k, digest) })) });
const MANIFEST = encodeManifest(signed(body()));
const GAME = toHex(gameIdOf(decodeManifest(MANIFEST)));
const PERIOD = 8000n;
const G = 1788201000000n - (1788201000000n % PERIOD);
const SEAT1 = b32(0x11), SEAT2 = b32(0x22), SEAT3 = b32(0x33);
const TEMPLATE = {
  networkId: b32(0x4e), configHash: new Uint8Array(32), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3, gameId: b32(0x71), simCoreHash: b32(0x5c),
  startTimeMs: G, entryCloseMs: G, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: G - 3600000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [SEAT1, SEAT2, SEAT3], protocolVersion: 3, seriesGrid: true, seriesPeriodMs: PERIOD, seriesCount: 10800,
};
const ROUND = seriesRound(TEMPLATE, 2539);
const ID = toHex(roundId(ROUND));
const advertFor = (nodePubkey) => ({
  nodePubkey, operatorId: 'somebody', protocolVersions: [1], hostedGames: [b32(0x71)], roles: ['game', 'verify'],
  endpoint: 'wss://seat.example', region: 'eu-west', capacityClass: 2, softwareHash: b32(3), settlementCapabilities: 0,
  lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(4),
  guardianOf: [], timestamp: 1788700000000n,
});
const bondOf = (key) => ({ hex: toHex(bondTransaction(advertFor(key), { signature: schnorr.sign(advertId(advertFor(key)), schnorr.utils.randomSecretKey()) })), merkle: [], pos: 0 });
const NODES = ['https://s1.example', 'https://s2.example', 'https://s3.example'];
const SEARCH = '?round=' + ID + '&node=' + NODES.map(encodeURIComponent).join(',') + '&bond=' + encodeURIComponent(NODES[0]);
const counting = () => {
  const asked = [];
  const f = async (url) => {
    const u = new URL(url); asked.push(u.pathname);
    if (u.pathname === '/round') return new Response(encodeRoundContract(ROUND));
    if (u.pathname === '/series-template') return new Response(seriesLineOf(TEMPLATE));
    if (u.pathname === '/bond') return new Response(JSON.stringify(bondOf(u.host === 's2.example' ? SEAT2 : u.host === 's3.example' ? SEAT3 : SEAT1)));
    return new Response('no', { status: 404 });
  };
  return { asked, f };
};
const handed = (over = {}) => handoffRoundMessage({ round: ID, contract: encodeRoundContract(ROUND), series: seriesLineOf(TEMPLATE),
  bonds: [{ where: 'https://s2.example/bond', body: bondOf(SEAT2) }, { where: 'https://s3.example/bond', body: bondOf(SEAT3) }],
  manifest: MANIFEST, ...over });

test('#5196 the private hosts are the page guard\'s (#5121)', () => {
  for (const h of ['node.example-net.ts.net', 'printer.local', 'localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.10', '100.64.0.1', '100.127.9.9', '169.254.1.1', '::1', '[::1]', 'fd12::1', 'fe80::1'])
    assert.equal(handoffPrivateHost(h), true, h);
  for (const h of ['seat6.testnet.example.org', '172.32.0.1', '100.63.0.1', '100.128.0.1', '8.8.8.8', '2001:db8::1'])
    assert.equal(handoffPrivateHost(h), false, h);
});

test('#5196 a public client asks no private seat: moved to the route the lobby handed, else left out', () => {
  const committee = [{ node: 'a'.repeat(64), endpoint: 'wss://s1.example' }, { node: 'b'.repeat(64), endpoint: 'https://node.example-net.ts.net/seat2' },
    { node: 'c'.repeat(64), endpoint: 'http://100.80.1.2:9000' }, { node: 'd'.repeat(64), endpoint: 'https://s4.example' }];
  const routes = { 'https://node.example-net.ts.net/seat2': 'https://s2.example/seat2' };
  const got = handoffPublicSeats(committee, { pageHost: 'hoster.example', routes });
  assert.deepEqual(got.seats, ['https://s1.example', 'https://s2.example/seat2', 'https://s4.example']);
  assert.equal(got.moved, 1);
  assert.deepEqual(got.skipped, ['100.80.1.2']);
  // a route to another private host is no route
  assert.deepEqual(handoffPublicSeats(committee, { pageHost: 'hoster.example', routes: { 'https://node.example-net.ts.net/seat2': 'http://10.0.0.2/seat2' } }).seats, ['https://s1.example', 'https://s4.example']);
  // a client served from a private host itself (a devnet) asks what it was handed
  assert.equal(handoffPublicSeats(committee, { pageHost: '127.0.0.1' }).seats.length, 4);
  assert.equal(handoffRoutedUrl('https://node.example-net.ts.net/seat2/book?x=1', routes), 'https://s2.example/seat2/book?x=1');
  assert.equal(handoffRoutedUrl('wss://node.example-net.ts.net/seat2/ws', routes), 'wss://s2.example/seat2/ws');
  assert.equal(handoffRoutedUrl('https://node.example-net.ts.net/seat22/x', routes), null, 'a path is matched by segment');
});

test('#5196 the hand-over is taken only from the framing lobby at the back origin, for this round, bounded', () => {
  const parent = {}, origin = 'https://login.example';
  const data = handed();
  assert.equal(data.type, HANDOFF_ROUND_MSG);
  const ev = (o) => ({ source: parent, origin, data, ...o });
  assert.ok(handoffRoundOf(ev(), { parent, origin, round: ID }));
  assert.equal(handoffRoundOf(ev({ source: {} }), { parent, origin, round: ID }), null, 'another window');
  assert.equal(handoffRoundOf(ev({ origin: 'https://evil.example' }), { parent, origin, round: ID }), null, 'another origin');
  assert.equal(handoffRoundOf(ev(), { parent, origin, round: 'f'.repeat(64) }), null, 'another round');
  assert.equal(handoffRoundOf(ev({ data: { ...data, contract: 'ab'.repeat(70000) } }), { parent, origin, round: ID }), null, 'over the bound');
  assert.equal(handoffRoundOf(ev({ data: { ...data, bonds: new Array(40).fill(data.bonds[0]) } }), { parent, origin, round: ID }).bonds.length, 7, 'at most seven bonds kept');
});

test('#5196 a handed round, its series line and bonds are taken with no seat asked - red before: every load read /round, /series-template, /bond', async () => {
  forgetRounds();
  const { asked, f } = counting();
  const got = await joinFromHanded(SEARCH, handed(), { fetcher: f });
  assert.equal(got.roundIdHex, ID);
  assert.equal(toHex(roundId(got.round)), ID);
  assert.equal(got.from, 'handed');
  assert.equal(got.chain.bonds.length, 2);
  assert.deepEqual(asked, [], 'nothing asked: ' + asked.join(' '));
});

test('#5196 never trust less: a handed contract of another round, a forged series line or a bond off the committee is read from the seats', async () => {
  forgetRounds();
  let c = counting();
  const other = seriesRound(TEMPLATE, 2540);
  let got = await joinFromHanded(SEARCH, handed({ contract: encodeRoundContract(other) }), { fetcher: c.f });
  assert.equal(toHex(roundId(got.round)), ID, 'the round the address names');
  assert.ok(c.asked.includes('/round'), 'the round read from the seats');
  forgetRounds();
  c = counting();
  got = await joinFromHanded(SEARCH, handed({ series: seriesLineOf({ ...TEMPLATE, seriesCount: 5 }) }), { fetcher: c.f });
  assert.ok(c.asked.includes('/series-template'), 'a line of another series is not this round\'s');
  forgetRounds();
  c = counting();
  got = await joinFromHanded(SEARCH, handed({ bonds: [{ where: 'https://s2.example/bond', body: bondOf(b32(0x99)) }] }), { fetcher: c.f });
  assert.ok(c.asked.includes('/bond'), 'a bond whose advertisement is not of the committee is no bond');
  forgetRounds();
  c = counting();
  got = await joinFromHanded(SEARCH, handed({ bonds: [{ where: 'https://elsewhere.example/bond', body: bondOf(SEAT2) }] }), { fetcher: c.f });
  assert.ok(c.asked.includes('/bond'), 'a bond handed for an address that is not a seat the address names is not taken');
  forgetRounds();
  c = counting();
  got = await joinFromHanded(SEARCH, null, { fetcher: c.f });
  assert.equal(toHex(roundId(got.round)), ID, 'nothing handed: the seats as before');
});

test('#5196 the handed game is its developer\'s signed manifest of the handoff\'s game, else none', async () => {
  const g = await handedGame({ manifestHex: toHex(MANIFEST), gameIdHex: GAME, verify });
  assert.equal(g.id, GAME);
  assert.equal(g.name, 'rock-paper-scissors');
  assert.equal(g.title, 'rock-paper-scissors', 'the signed name - an unsigned title is never taken from one party');
  assert.ok(g.manifest);
  assert.equal(await handedGame({ manifestHex: toHex(MANIFEST), gameIdHex: 'f'.repeat(64), verify }), null, 'another game');
  const forged = encodeManifest(signed(body({ version: 2 }), b32(1)));
  assert.equal(await handedGame({ manifestHex: toHex(forged), gameIdHex: toHex(gameIdOf(decodeManifest(forged))), verify }), null, 'not its developer\'s signature');
  assert.equal(await handedGame({ manifestHex: 'zz', gameIdHex: GAME, verify }), null, 'not a manifest');
});

test('#5196 the hosted client asks no private seat and its fetch/WebSocket never reach a private host from a public client', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const H = await import('../src/handoff.js');
  const src = readFileSync(new URL('../../../tools/hosted-games/hosted.js', import.meta.url), 'utf8');
  const asked = [], dialed = [];
  function WS(url) { dialed.push(String(url)); }
  WS.OPEN = 1;
  const win = { fetch: (u) => { asked.push(String(u)); return Promise.resolve({ ok: true }); }, WebSocket: WS, location: { hostname: 'hoster.example', href: 'https://hoster.example/play/x' } };
  const ctx = { window: win, URL, Promise, TypeError, Error, String, Object, Array, JSON, Math, Date, Number, encodeURIComponent, console: { log() {} } };
  vm.runInNewContext(src, ctx);
  const A = win.ARENA_HOSTED;
  const h = { round: ID, committee: [{ node: 'a'.repeat(64), endpoint: 'wss://s1.example' }, { node: 'b'.repeat(64), endpoint: 'https://node.example-net.ts.net/seat2' }, { node: 'c'.repeat(64), endpoint: 'https://s3.example' }] };
  // red before #5196: seatsOf handed the tailnet seat on as it was
  assert.deepEqual(A.seatsFor(h, H, 'hoster.example', {}).seats, ['https://s1.example', 'https://s3.example']);
  assert.deepEqual(A.seatsFor(h, {}, 'hoster.example', {}).seats, A.seatsOf(h), 'an older library: as before');
  assert.equal(A.joinSearchAt(h, ['https://s1.example', 'https://s3.example']), '?round=' + ID + '&node=https%3A%2F%2Fs1.example,https%3A%2F%2Fs3.example&bond=https%3A%2F%2Fs1.example');
  let routes = {};
  assert.equal(A.guardPrivate(win, H, () => routes), true);
  await assert.rejects(win.fetch('https://node.example-net.ts.net/seat2/games'), /private address/);
  assert.throws(() => new win.WebSocket('wss://node.example-net.ts.net/seat2/ws'), /private address/);
  routes = { 'https://node.example-net.ts.net/seat2': 'https://s2.example/seat2' };
  await win.fetch('https://node.example-net.ts.net/seat2/games');
  new win.WebSocket('wss://node.example-net.ts.net/seat2/ws');
  await win.fetch('https://s1.example/round?id=1');
  assert.deepEqual(asked, ['https://s2.example/seat2/games', 'https://s1.example/round?id=1']);
  assert.deepEqual(dialed, ['wss://s2.example/seat2/ws']);
  // a client served from a private host (a devnet) is not guarded
  const dev = { fetch: win.fetch, location: { hostname: '127.0.0.1', href: 'http://127.0.0.1/' } };
  assert.equal(A.guardPrivate(dev, H, () => ({})), false);
});
