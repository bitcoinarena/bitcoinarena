// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083, the critic's findings on the kept move (critic-games-1223): a paid move was given up before its table had closed (ten quiet minutes, or one seat's "void",
// with a table listed an hour ahead), the door's seconds ran out when the page's clock was corrected forward, and a seat's copy of the entry kept the move from going out.
// Seven stand-in seats as server.js answers /lock-set, /reveal, /entry and /identity; one virtual clock for the seats and every wait of the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { keptMoveReveal, keptMoveOpen, keptMoveOver, keptMoveSalt, keptMoveSeatsPast } from '../src/kept-move.js';
import { encodeLockSetCertificate, lockSetOf, lockSetId, lockSetSignatureId } from '../../arena-protocol/src/lock-set.js';
import { encodeEntryContract, entryId, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { identityAtDigest } from '../../arena-protocol/src/identity-proof.js';
import { moveCommitment } from '../src/head-to-head.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const SECRETS = [1, 2, 3, 4, 5, 6, 7].map((i) => new Uint8Array(32).fill(0x40 + i)), KEYS = SECRETS.map((s) => toHex(schnorr.getPublicKey(s)));
const NODES = KEYS.map((_, i) => `https://seat${i + 1}.test`), RID = 'ab'.repeat(32), z = new Uint8Array(32), SALT = new Uint8Array(32).fill(7);
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const res = (status, body) => new Response(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), { status });
const MINE = 'cd'.repeat(32), YOURS = 'ce'.repeat(32), START = 1_798_000_000_000;
const SESSION = '302e020100300506032b657004220420' + '5a'.repeat(32);
// a paid round whose table closes `lead` ms after the start
const roundAt = (lead) => ({ protocolVersion: 40, networkId: new Uint8Array(32).fill(0x4e), configHash: new Uint8Array(32).fill(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: new Uint8Array(32).fill(0x67), simCoreHash: new Uint8Array(32).fill(1),
    startTimeMs: BigInt(START + lead), entryCloseMs: BigInt(START + lead), objectionWindowMs: 60000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
    donationSetId: new Uint8Array(32).fill(0xd0), censusHeight: 964900, censusRoot: new Uint8Array(32).fill(2), committeeTimeMs: BigInt(START - 120000), randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n, blockTicks: 301, startDeadlineTicks: 150,
    exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: SECRETS.map((s) => schnorr.getPublicKey(s)) });

/** The seats and one virtual clock. `online(ms since the start)`, `liars` seats that say VOID before the close, `voidAll` an honest VOID after close + 5 s, `jump` the page sleeps once. */
function world({ leadMs, online = () => true, liars = [], voidAll = false, jump = null, entries = [MINE, YOURS], served = {}, doorMs = 10000, once = null, timeless = [], slowTime = [] }) {
  const w = { t: START, taken: new Map(), posts: 0 }; const close = w.close = START + leadMs;
  const set = lockSetOf({ roundId: fromHex(RID), entries });
  const cert = toHex(encodeLockSetCertificate({ set, sigs: SECRETS.slice(0, 5).map((sk) => ({ key: schnorr.getPublicKey(sk), atMs: BigInt(close + 1500), sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: BigInt(close + 1500) }), sk) }))
    .sort((a, b) => Buffer.compare(a.key, b.key)) }));
  w.fetcher = async (url, init) => {
    if (!online(w.t - START)) throw new Error('offline');
    const i = NODES.findIndex((n) => url.startsWith(`${n}/`)), u = new URL(url);
    if (u.pathname === '/identity') {
      if (timeless.includes(i)) return res(404, 'no');
      if (slowTime.includes(i)) { await w.sleep(4000); throw new Error('no answer'); }
      const nonce = u.searchParams.get('nonce'), at = u.searchParams.get('url'), time = Math.floor(w.t / 1000);
      return res(200, { node: KEYS[i], url: at, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), at, time), SECRETS[i])) });
    }
    if (u.pathname === '/lock-set') {
      if (i === 0) (w.lockAt = w.lockAt || []).push(w.t);
      if ((liars.includes(i) && w.t < close + 1500) || (voidAll && w.t >= close + 5000)) return res(200, { round: RID, required: true, views: [], signatures: [], void: true });
      if (voidAll) return res(200, { round: RID, required: true, views: [], signatures: [], void: false });
      return res(200, { round: RID, required: true, closeMs: close, views: [], signatures: [], void: false, ...(w.t >= close + 1500 ? { certificate: cert, entries } : {}) });
    }
    if (u.pathname === '/entry') { const id = u.searchParams.get('id'), e = served[i]?.[id] || served.all?.[id];
      // a liar may hand its copy to the search and nothing to a second ask (`once`: '404' | 'silent')
      if (once && served[i]?.[id] && (w.again = w.again || new Set()).has(id)) { if (once === 'silent') await w.sleep(10_000); return res(404, 'no'); }
      if (served[i]?.[id]) (w.again = w.again || new Set()).add(id);
      return e ? res(200, e) : res(404, 'no'); }
    if (u.pathname === '/reveal') { w.posts++; const d = w.t - close; if (w.firstPost === undefined) w.firstPost = d;
      if (d < 1500) return res(409, 'that round\'s lock set is not certified yet - ask again shortly');
      if (d <= 5000) return res(409, 'not yet: the table\'s set is not final (kanban #4224) - ask again shortly');
      if (d > doorMs) return res(409, 'the reveal window closed');
      const id = u.searchParams.get('entry'); if (!entries.includes(id)) return res(409, 'that entry is not in the round\'s certified lock set');
      w.taken.set(i, id); return res(201, '{}'); }
    return res(404, 'x');
  };
  const q = []; let left = jump;
  w.now = () => w.t; w.sleep = (ms) => new Promise((r) => { q.push([w.t + ms, r]); });
  w.pump = async (p, ms = Infinity) => {
    let over = false; p.then(() => { over = true; }, () => { over = true; });
    while (!over && w.t - START < ms) {
      for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
      if (over || !q.length) continue;
      q.sort((x, y) => x[0] - y[0]); const [at, r] = q.shift(); if (at > w.t) w.t = at;
      if (left && w.t - START > left.atMs) { w.t += left.ms; left = null; }
      r();
    }
    return over ? p : null;
  };
  return w;
}
const args = (w, more = {}) => ({ roundIdHex: RID, entryIdHex: MINE, move: 1, salt: SALT, nodes: NODES, committee: KEYS, verify, entryCloseMs: w.close, fetcher: w.fetcher, now: w.now, mono: w.now, sleep: w.sleep, sign: null, ...more });
const HOUR = 66 * 60000;

for (const [name, o] of [
  ['no network for 11 minutes, back 50 minutes before the close', { online: (s) => s < 60000 || s > 12 * 60000 }],
  ['the phone sleeps 11 minutes and has no network for 2 s after it', { jump: { atMs: 62000, ms: 660000 }, online: (s) => s < 60000 || s > 724000 }],
  ['one seat of seven says VOID all along', { liars: [2] }],
  ['three seats of seven say VOID before the close', { liars: [1, 2, 3] }],
]) {
  test(`#6083 a table 66 minutes ahead, ${name}: the move still goes out`, { timeout: 60_000 }, async () => {
    const w = world({ leadMs: HOUR, ...o }), rv = await w.pump(keptMoveReveal(args(w)));
    assert.ok(!rv.void, `${rv.why} at ${(w.t - w.close) / 1000} s against the close`);
    assert.ok(w.taken.size >= 4, `${w.taken.size} seats hold the move`);
  });
}

for (const [name, from, to] of [['for 10 s', 30 * 60000, 30 * 60000 + 10_000], ['from half an hour before the close on', 36 * 60000, Infinity]]) {
  test(`#6083 three seats of seven say VOID with the table 66 minutes ahead, the seats' time is not read ${name} after they said "not yet": the move still goes out`, { timeout: 60_000 }, async () => {
    const w = world({ leadMs: HOUR, liars: [1, 2, 3] }), real = w.fetcher; let missed = 0;
    w.fetcher = async (url, init) => { if (url.includes('/identity') && w.t - START >= from && w.t - START < to) { missed++; throw new Error('no answer'); } return real(url, init); };
    const rv = await w.pump(keptMoveReveal(args(w)));
    assert.ok(missed >= 7, `${missed} asks for the time were missed`);
    assert.ok(!rv.void, `${rv.why} at ${(w.t - w.close) / 1000} s against the close`);
    assert.ok(w.taken.size >= 4, `${w.taken.size} seats hold the move`);
  });
}

test('#6083 a table the seats call VOID after its close: said, and nothing is sent', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 30_000, voidAll: true }), rv = await w.pump(keptMoveReveal(args(w)));
  assert.equal(rv.void, true);
  assert.ok(w.t >= w.close + 5000, `${w.t - w.close}`);
  assert.equal(w.posts, 0);
});

test('#6083 no seat has a word for the set for over ten minutes after the close: VOID, but never before', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2 * 60000, online: () => true });
  const real = w.fetcher; w.fetcher = async (url, init) => (url.includes('/lock-set') ? res(503, 'busy') : real(url, init));
  const rv = await w.pump(keptMoveReveal(args(w)));
  assert.equal(rv.void, true);
  assert.ok(w.t - START >= 600_000 && w.t >= w.close + 5000, `${(w.t - START) / 1000} s`);
});

test('#6083 an entry no search finds for 12 minutes, the table an hour ahead: the lobby does not give it up', { timeout: 60_000 }, async () => {
  const session = SESSION, round = roundAt(HOUR);
  const rid = toHex(roundId(round)), bytes = encodeRoundContract(round), w = world({ leadMs: HOUR }), real = w.fetcher;
  w.fetcher = async (url, init) => (url.includes('/round?') ? res(200, bytes) : url.includes('/lock-set') ? res(200, { required: true, views: [], signatures: [], void: false }) : real(url, init));
  const handoff = { round: rid, session, entry: null, committee: KEYS.map((node, i) => ({ node, endpoint: NODES[i] })) };
  const got = await w.pump(keptMoveOpen({ handoff, verify, nodes: NODES, fetcher: (u, i) => w.fetcher(u, i), now: w.now, mono: w.now, sleep: w.sleep }), 12 * 60000);
  assert.equal(got, null, `given up after ${(w.t - START) / 1000} s: ${got && got.why}`);
});

for (const once of [null, '404', 'silent']) test(`#6083 a seat serves a copy of the entry under another player key${once ? `, and then answers ${once} for it` : ''}: the entry the certified set names gets the move`, { timeout: 60_000 }, async () => {
  const session = '302e020100300506032b657004220420' + '5a'.repeat(32);
  const k = await crypto.subtle.importKey('pkcs8', fromHex(session), { name: 'Ed25519' }, true, ['sign']), j = await crypto.subtle.exportKey('jwk', k);
  const pub = new Uint8Array(Buffer.from(j.x, 'base64url')), commit = moveCommitment({ roundId: fromHex(RID), sessionPubkey: pub, move: 2, salt: keptMoveSalt(session, RID) });
  const base = { roundId: fromHex(RID), playerPubkey: new Uint8Array(32).fill(9), sessionPubkey: pub, stakeCommitment: z, stakeMsat: 100000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: z, vssSharesRef: z, stakePoint: new Uint8Array(33).fill(2), feePreimage: z,
    stakeLockOutpoint: { txid: z, outIdx: 0n }, feeLockOutpoint: { txid: z, outIdx: 0n }, claimKeyAttestationRef: z, commit };
  const mine = encodeEntryContract(base), copy = encodeEntryContract({ ...base, playerPubkey: new Uint8Array(32).fill(8) }), idM = toHex(entryId(base)), idC = toHex(entryId({ ...base, playerPubkey: new Uint8Array(32).fill(8) }));
  const w = world({ leadMs: 2000, entries: [idM], served: { 3: { [idC]: copy }, all: { [idM]: mine } }, once });
  await w.fetcher(`${NODES[3]}/entry?id=${idC}`);   // the search's own read of the copy, as keptMoveFind made it
  const rv = await w.pump(keptMoveReveal(args(w, { entryIdHex: idC, move: 2, salt: keptMoveSalt(session, RID) })));
  assert.ok(!rv.notCertified, rv.why);
  assert.equal(rv.entry, idM);
  assert.ok(w.taken.size >= 4 && [...w.taken.values()].every((id) => id === idM), `${w.taken.size}`);
});

test('#6083 a certified set that names another player only: still "not in it", nothing sent', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2000, entries: [YOURS] }), rv = await w.pump(keptMoveReveal(args(w)));
  assert.equal(rv.notCertified, true);
  assert.equal(w.posts, 0);
});
test('#6083 the page\'s clock is corrected +60 s just after the first posts: the door\'s seconds are not shortened by it', { timeout: 20_000 }, async () => {
  const t0 = Date.now(), close = t0 - 2500; let skew = -60_000; const taken = new Set();
  const set = lockSetOf({ roundId: fromHex(RID), entries: [MINE] });
  const cert = toHex(encodeLockSetCertificate({ set, sigs: SECRETS.slice(0, 5).map((sk) => ({ key: schnorr.getPublicKey(sk), atMs: BigInt(close + 1500), sig: schnorr.sign(lockSetSignatureId({ setId: lockSetId(set), atMs: BigInt(close + 1500) }), sk) }))
    .sort((a, b) => Buffer.compare(a.key, b.key)) }));
  setTimeout(() => { skew = 0; }, 900);
  const rv = await keptMoveReveal({ roundIdHex: RID, entryIdHex: MINE, move: 1, salt: SALT, nodes: NODES, committee: KEYS, verify, entryCloseMs: close, now: () => Date.now() + skew, sign: null,
    fetcher: async (url) => { const d = Date.now() - close; if (url.includes('/lock-set')) return res(200, { required: true, certificate: cert, entries: [MINE], void: false });
      if (d <= 5000) return res(409, 'not yet: the table\'s set is not final (kanban #4224) - ask again shortly'); if (d > 10000) return res(409, 'the reveal window closed'); taken.add(url); return res(201, '{}'); } });
  assert.ok(taken.size >= 4, `${taken.size} hold it: ${rv.seats.map((x) => x.status).join(' ')}`);
});


test('#6083 only three seats of seven say a time and none has a word for the set: the wait ends, an hour past the close, not before', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2 * 60000, timeless: [3, 4, 5, 6] }), real = w.fetcher;
  w.fetcher = async (url, init) => (url.includes('/lock-set') ? res(503, 'busy') : real(url, init));
  const rv = await w.pump(keptMoveReveal(args(w)), 3 * 3_600_000);
  assert.ok(rv, `still waiting after ${(w.t - START) / 60000} min`);
  assert.equal(rv.void, true);
  assert.ok(w.t >= w.close + 3_600_000, `${(w.t - w.close) / 60000} min after the close`);
});

test('#6083 the seats\' time is asked beside the search: two seats slow to say it do not hold back a certificate by their 4 s', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 30_000, liars: [1, 2, 3], slowTime: [5, 6] }), rv = await w.pump(keptMoveReveal(args(w)));
  assert.ok(!rv.void, rv.why);
  const gaps = w.lockAt.slice(1).map((t, i) => t - w.lockAt[i]);
  assert.ok(Math.max(...gaps) <= 3500, `${Math.max(...gaps)} ms between two looks for the certificate`);
  assert.ok(w.firstPost < 3000, `first post ${w.firstPost} ms after the close (the certificate was there at 1500)`);
  assert.ok(w.taken.size >= 4, `${w.taken.size}`);
});

test('#6083 seats\' time with two lying seats and three silent: the pair far from the close is not believed, ahead or behind', async () => {
  const close = START + HOUR, answering = (skews, off) => async (url) => { const i = NODES.findIndex((n) => url.startsWith(`${n}/`)), u = new URL(url); if (skews[i] === null) return res(404, 'no');
    const nonce = u.searchParams.get('nonce'), at = u.searchParams.get('url'), time = Math.floor((close + off + skews[i]) / 1000);
    return res(200, { node: KEYS[i], url: at, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), at, time), SECRETS[i])) }); };
  const DAY = 86_400_000, ask = (skews, off) => keptMoveSeatsPast({ closeMs: close, nodes: NODES, committee: KEYS, verify, fetcher: answering(skews, off) });
  // TWO AGAINST TWO IS NOT KNOWN (ruled on kanban #6083, the critic of page n12): these two said false and true while the middle time nearer the close was taken - and that
  // rule let two liars beside two honest seats call an open table past. Three of seven decide, either way; else the move is kept
  assert.equal(await ask([DAY, DAY, 0, 0, null, null, null], -60_000), null);
  assert.equal(await ask([-DAY, -DAY, 0, 0, null, null, null], 60_000), null);
  assert.equal(await ask([DAY, DAY, 0, 0, 0, null, null], -60_000), false);
  assert.equal(await ask([-DAY, -DAY, 0, 0, 0, null, null], 60_000), true);
  assert.equal(await ask([0, 0, 0, null, null, null, null], 60_000), null);
});

// THE CRITIC OF PAGE n12 (kanban #6083): seats 1 and 2 say "close + 6 s", seats 3 and 4 the truth, three say nothing
const timeFrom = (i, url, ms) => { const u = new URL(url), nonce = u.searchParams.get('nonce'), at = u.searchParams.get('url'), time = Math.floor(ms / 1000);
  return res(200, { node: KEYS[i], url: at, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), at, time), SECRETS[i])) }); };
const seatAt = (url) => NODES.findIndex((n) => url.startsWith(`${n}/`));
const pastOf = (says, close = START) => keptMoveSeatsPast({ closeMs: close, nodes: NODES, committee: KEYS, verify, fetcher: async (url) => { const s = says[seatAt(url)]; return s === null ? res(404, 'no') : timeFrom(seatAt(url), url, close + s); } });

test('#6083 two seats say "past", two honest ones "not yet", three nothing: not known', async () => {
  assert.equal(await pastOf([6000, 6000, -60_000, -60_000, null, null, null]), null);
});

test('#6083 two liars and three silent seats cannot make an open table past, two slow clocks and three silent cannot keep a closed one open', async () => {
  assert.equal(await pastOf([86_400_000, 86_400_000, -60_000, -60_000, null, null, null]), null);
  assert.equal(await pastOf([-86_400_000, -86_400_000, 60_000, 60_000, null, null, null]), null);
});

test('#6083 all seven seats honest around the close: not yet before close + 5 s, past from then on', async () => {
  for (const [off, want] of [[-60_000, false], [0, false], [3000, false], [6000, true], [60_000, true]]) assert.equal(await pastOf(Array(7).fill(off)), want, `${off}`);
  // apart by a few seconds, around the line: three decide either way
  assert.equal(await pastOf([4000, 4000, 4000, 6000, 6000, 6000, 6000]), null);
  assert.equal(await pastOf([4000, 4000, 6000, 6000, 6000, 6000, 6000]), true);
});

test('#6083 the lobby\'s look for an open table, two seats saying "past" and three no time: the table is not given up 50 minutes early', { timeout: 60_000 }, async () => {
  const lead = 66 * 60_000, w = world({ leadMs: lead }), real = w.fetcher, round = roundAt(lead), bytes = encodeRoundContract(round);
  w.fetcher = async (url, init) => {
    if (url.includes('/identity')) { const i = seatAt(url); return i >= 4 ? res(404, 'no') : timeFrom(i, url, i < 2 ? w.close + 6000 : w.t); }
    if (url.includes('/round?')) return res(200, bytes);
    if (url.includes('/lock-set')) return res(200, { required: true, views: [], signatures: [], void: false });
    return real(url, init);
  };
  const got = await w.pump(keptMoveOpen({ handoff: { round: toHex(roundId(round)), session: SESSION, entry: null, committee: KEYS.map((node, i) => ({ node, endpoint: NODES[i] })) }, verify, nodes: NODES,
    fetcher: (u, i) => w.fetcher(u, i), now: w.now, mono: w.now, sleep: w.sleep }), 40 * 60_000);
  assert.equal(got, null, `given up after ${(w.t - START) / 1000} s: ${got && got.why}`);
});

test('#6083 seats that go on saying a certificate is needed, without one and without VOID: the player is told after a minute, and the wait ends after an hour', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2 * 60000 }), real = w.fetcher, told = [];
  w.fetcher = async (url, init) => (url.includes('/lock-set') ? res(200, { required: true, views: [], signatures: [], void: false }) : real(url, init));
  const rv = await w.pump(keptMoveReveal(args(w, { onWait: (k) => told.push([k, w.t - w.close]) })), 3 * 3_600_000);
  assert.ok(rv, `still waiting after ${(w.t - START) / 60000} min`);
  assert.equal(rv.unsure, true); assert.match(rv.why, /your move was not sent/);
  assert.ok(w.t >= w.close + 3_600_000, `${(w.t - w.close) / 60000} min after the close`);
  assert.deepEqual(told.map((x) => x[0]), ['certifying', 'late']);
  assert.ok(told[1][1] >= 60_000 && told[1][1] < 70_000, `${told[1][1]}`);
});

test('#6083 the seats call the table VOID and go on saying "not yet" by their time: the wait ends an hour after the first VOIDs', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2 * 60000, voidAll: true }), real = w.fetcher;
  w.fetcher = async (url, init) => {
    if (!url.includes('/identity')) return real(url, init);
    const u = new URL(url), i = NODES.findIndex((n) => url.startsWith(`${n}/`)), nonce = u.searchParams.get('nonce'), at = u.searchParams.get('url'), time = Math.floor((w.close - 60_000) / 1000);   // their clocks stand still
    return res(200, { node: KEYS[i], url: at, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), at, time), SECRETS[i])) });
  };
  const rv = await w.pump(keptMoveReveal(args(w)), 6 * 3_600_000);
  assert.ok(rv && rv.void, `still waiting after ${(w.t - START) / 60000} min`);
  assert.ok(w.t >= w.close + 3_600_000 && w.t < w.close + 2 * 3_600_000, `${(w.t - w.close) / 60000} min after the close`);
});

test('#6083 a device ten hours behind, no seat with a word or a time: the wait is not stretched by it', { timeout: 60_000 }, async () => {
  const w = world({ leadMs: 2 * 60000, timeless: [0, 1, 2, 3, 4, 5, 6] }), real = w.fetcher;
  w.fetcher = async (url, init) => (url.includes('/lock-set') ? res(503, 'busy') : real(url, init));
  const rv = await w.pump(keptMoveReveal(args(w, { now: () => w.t - 10 * 3_600_000 })), 8 * 3_600_000);
  assert.ok(rv && rv.void, `still waiting after ${(w.t - START) / 60000} min`);
  assert.ok(w.t - START <= 4 * 3_600_000 + 60_000, `${(w.t - START) / 60000} min`);
});

test('#6083 offline from the start until long after the close: the move is given up without saying VOID or that every stake comes back', { timeout: 60_000 }, async () => {
  const lead = 2 * 60000, w = world({ leadMs: lead, online: (t) => t > lead + 70 * 60000 }), rv = await w.pump(keptMoveReveal(args(w)), 3 * 3_600_000);
  assert.ok(rv, `still waiting after ${(w.t - START) / 60000} min`);
  assert.equal(rv.void, true); assert.equal(rv.unsure, true);
  assert.doesNotMatch(rv.why, /VOID|every stake comes back/);
});

test('#7816 a table is closed for good only by more than half of the seats, never by one seat\'s word', async () => {
  for (const word of [{ certificate: 'aa' }, { void: true }]) {
    for (const [seats, saying, over] of [[7, 1, false], [7, 3, false], [7, 4, true], [6, 3, false], [6, 4, true], [5, 3, true]]) {   // half of an even table is not more than half
      const fetcher = async (url) => res(200, NODES.findIndex((n) => url.startsWith(`${n}/`)) < saying ? word : { required: true });
      assert.equal(await keptMoveOver({ round: RID, nodes: NODES.slice(0, seats), fetcher }), over, `${saying} of ${seats} say ${JSON.stringify(word)}`);
    }
  }
});

test('#6105 a table with 20 s to open the move: a page whose line comes back 17 s after the close still opens it; with 10 s it has stopped asking by then', async () => {
  const away = 17_000, lead = 2000;
  const line = (w) => { const real = w.fetcher; w.fetcher = async (url, init) => (url.includes('/reveal') && w.t < w.close + away ? Promise.reject(new Error('no line')) : real(url, init)); return w; };
  const long = line(world({ leadMs: lead, doorMs: 20_010 })), rv = await long.pump(keptMoveReveal(args(long, { windowMs: 20_010 })));
  assert.ok(long.taken.size >= 4, `${long.taken.size} seats hold it: ${rv.seats.map((x) => `${x.status} ${x.why || ''}`).join(' | ')}`);
  const short = line(world({ leadMs: lead })), none = await short.pump(keptMoveReveal(args(short)));
  assert.equal(short.taken.size, 0); assert.equal(none.seats.filter((x) => x.status === 201).length, 0);
  assert.ok(short.t <= short.close + 17_000, `asked until ${short.t - short.close} ms after the close`);
});
