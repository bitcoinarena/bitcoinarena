// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HOME SEAT THAT DOES NOT TAKE THE ENTRY AFTER THE LOCK COSTS THE PLAYER NOTHING (kanban #7028). The page's own ARENA_HOSTED_GO and kept-entry
// read (index.html) over seven seats that prove their keys; one or two of them, the home seat first, answer everything but the entry.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { keyOnFreeSlot } from '../src/join.js';
import * as elsewhere from '../src/entry-elsewhere.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { handoffStartByMs } from '../src/handoff.js';
import { bindLockEntry, keptLockUse, lockRecordOf } from '../src/page-lock.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { encodeRoundContract, encodeEntryContract, decodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageCurve } from '../src/page-curve.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} .. ${to}`); return PAGE.slice(a, b); };
const HOSTED_GO = between('const LOCK_OPEN_LAST_MS = ', '// LOOKING (kanban #3978');   // with the lock's own waits (kanban #6734)
const KEPT_USE = between('const keptSentEntry = (roundIdHex)', '// handout run while the player pays');

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRETS = [1, 2, 3, 4, 5, 6, 7].map(b32);
const KEYS = SECRETS.map((s) => schnorr.getPublicKey(s));
const GAME = b32(0x6a);
const HEAD_MS = 3000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CLOSED = (at) => `that round's entry closed at ${at} and it is ${at + 7}: an entry new to this seat is not taken`;
const FULL = 'that round already seats game "x"\'s 2 players';

const contractOf = (stamp) => ({
  protocolVersion: 40, networkId: b32(1), configHash: b32(2), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: GAME,
  simCoreHash: b32(3), startTimeMs: BigInt(stamp + 60500), entryCloseMs: BigInt(stamp + 200000), objectionWindowMs: 600000n, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: b32(4), stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: b32(5), censusHeight: 900000, censusRoot: b32(6), committeeTimeMs: BigInt(stamp), randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 1000000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30,
  timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: KEYS,
});

const sameUrl = (u) => u.replace(/\/+$/, '');
let lobbies = 0;

/**
 * Seven seats, asked in this order, the first the home seat. `how[i]`: undefined takes it; { slow: ms }; 'refuses'; { refuses: words, status, holds };
 * 'silent'; 'keeps' (answers 201 and holds nothing); 'junk' (answers 201 with another id); { late: ms, then, second }: `then` after a while, at
 * its second path `second` at once. `mirrors` are listed nodes that sit in no committee; `mirrorsSay` is what they answer to an entry ('took': a
 * 201); `twice` lists a seat under two paths, the second before it; `hides`: seats that prove their key at the second path only; `relays`: ms after
 * which a seat that takes the entry has handed it to the others; `readMs`: how long GET /entry takes; `stalls`: a seat that never answers it; `proofs`: 'none' answers /identity 503, 'silent' never answers it; `socketMs`: how long the first
 * seat's play socket takes to open, `laterSocketMs` the others'.
 */
function world(how = [], { mirrors = 0, mirrorsSay = 'this node holds no such round', twice = [], hides = [], relays = 0, readMs = 0, stalls = null, proofs = 'given', socketMs = 0, laterSocketMs = 0 } = {}) {
  const n = ++lobbies, stamp = Date.now() + n;
  const contract = contractOf(stamp), rid = roundId(contract);
  const urls = SECRETS.map((_, i) => `https://seat${i}.lobby${n}.example`);
  const w = { n, contract, rid, rhex: toHex(rid), how: [...how], urls, socketMs, laterSocketMs, posts: [], identity: [], claims: [], held: urls.map(() => new Map()),
    stoodAt: urls.map(() => null), taken: new Set(), t0: 0 };
  w.nodes = [urls[0], ...twice.map((i) => `${urls[i]}/b`), ...Array.from({ length: mirrors }, (_, i) => `https://mirror${i}.lobby${n}.example`), ...urls.slice(1)];
  w.fetch = async (url, opts = {}) => {
    const u = new URL(url), i = urls.indexOf(u.origin), door = u.pathname.replace(/^\/b(?=\/)/, ''), second = door !== u.pathname;
    const answer = (status, body = '') => new Response(body, { status });
    if (i < 0 && door === '/entry' && opts.method === 'POST') {
      w.posts.push(sameUrl(u.origin));
      return mirrorsSay === 'took' ? answer(201, entryId(decodeEntryContract(new Uint8Array(opts.body)))) : answer(404, mirrorsSay);
    }
    if (i < 0) return answer(404);
    if (door === '/identity') {
      w.identity.push(u.origin);
      if (proofs === 'none' || (hides.includes(i) && !second)) return answer(503);
      if (proofs === 'silent') return new Promise((_, no) => opts.signal?.addEventListener('abort', () => no(opts.signal.reason), { once: true }));
      const nonce = fromHex(u.searchParams.get('nonce'));
      return answer(200, JSON.stringify({ node: toHex(KEYS[i]), sig: toHex(schnorr.sign(identityProofDigest(nonce), SECRETS[i])),
        at: u.host, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, u.host), SECRETS[i])) }));
    }
    if (door === '/round') return answer(201, rid);
    if (door === '/lock-claim') { w.claims.push({ seat: i, entry: u.searchParams.get('entry'), held: w.held[i].has(u.searchParams.get('entry')), ms: Date.now() - w.t0 }); return answer(201, 'taken'); }
    if (door === '/entry' && opts.method === 'POST') {
      w.posts.push(u.origin + u.pathname.slice(0, -'/entry'.length));
      const bytes = new Uint8Array(opts.body), id = toHex(entryId(decodeEntryContract(bytes)));
      let h = w.how[i];
      const gone = new Promise((_, no) => opts.signal?.addEventListener('abort', () => no(opts.signal.reason), { once: true }));
      gone.catch(() => {});
      const holdAt = (s) => { w.held[s].set(id, bytes); w.stoodAt[s] ??= Date.now() - w.t0; };
      const hold = () => { holdAt(i); if (relays) setTimeout(() => { for (const s of urls.keys()) holdAt(s); }, relays); };
      if (h?.late && second) h = h.second;
      else if (h?.late) { await Promise.race([sleep(h.late), gone]); h = h.then; }
      if (h === 'silent') return gone;
      if (h === 'refuses') return answer(400, CLOSED(stamp + i));
      if (h?.holds) hold();
      if (h?.refuses) return answer(h.status || 409, h.refuses);
      if (h === 'keeps') return answer(201, fromHex(id));
      if (h === 'junk') return answer(201, b32(9));
      if (h === 'deaf') { hold(); return gone; }   // took it, the answer never comes
      if (h?.slow) await Promise.race([sleep(h.slow), gone]);
      hold();
      return answer(201, fromHex(id));
    }
    if (door === '/entry' && i === stalls) return new Promise((_, no) => opts.signal?.addEventListener('abort', () => no(opts.signal.reason), { once: true }));
    if (door === '/entry' && readMs) await sleep(readMs);
    if (door === '/entry') { const b = w.held[i].get(u.searchParams.get('id')); return b ? answer(200, b) : answer(404, 'no such entry'); }
    return answer(201, 'taken');
  };
  return w;
}

const storageOf = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };

// one fetch for every world, by the lobby in the host: the cases wait side by side
const worlds = new Map();
const worldOf = (url) => worlds.get(/lobby(\d+)\./.exec(String(url))[1]);
globalThis.fetch = (url, opts) => worldOf(url).fetch(url, opts);

/** A play socket: it opens, and closing one still opening says error and then close, as a browser's does. */
class Socket extends EventTarget {
  static made = [];
  constructor(url) {
    super();
    this.url = url;
    this.open = false;
    this.closed = false;
    this.sent = [];
    this.opening = setTimeout(() => { this.open = true; this.dispatchEvent(new Event('open')); }, worldOf(url)[url.includes('//seat0.') ? 'socketMs' : 'laterSocketMs']);
    Socket.made.push(this);
  }
  get readyState() { return this.closed ? 3 : this.open ? 1 : 0; }
  send(m) { this.sent.push(m); }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.opening);
    setTimeout(() => { if (!this.open) this.dispatchEvent(new Event('error')); this.dispatchEvent(new Event('close')); }, 0);
  }
}
globalThis.WebSocket = Socket;
const playAt = (base) => `${base.replace(/^http/, 'ws')}/play`;

const LOCK_TXID = b32(0x27), PLAYER = b32(0x32);
const FIELDS = { paymentImage: { kind: 'point', bytes: new Uint8Array(33).fill(2) }, amountMsat: 1000000n, claimPk: new Uint8Array(33).fill(3),
  refundPk: new Uint8Array(33).fill(2), expiration: 900144 };

/** One tab: its storage outlives a reload; the lock is made once and kept. */
function tab(w) {
  worlds.set(String(w.n), w);
  const t = { w, session: storageOf(), vault: storageOf(), keys: new Map(), handedOff: [], known: [], taken: new Set() };
  t.who = { roundId: w.rid, playerPubkey: PLAYER };
  t.vault.setItem(`arena.lock.saved.${w.rhex}.${toHex(PLAYER).slice(0, 16)}`, JSON.stringify({ v: 2, state: 'accepted', committedTo: null, entry: null }));
  t.entry0 = { roundId: w.rid, playerPubkey: PLAYER, sessionPubkey: new Uint8Array(32), stakeCommitment: b32(0x34), stakeMsat: 1000000n, feeMsat: 0n,
    donationMsat: 0n, joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: b32(8), stakePoint: new Uint8Array(33).fill(2), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: LOCK_TXID, outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
  // as the join keeps it (index.html, arena.entry.<round>)
  t.session.setItem('arena.entry.' + w.rhex, JSON.stringify(t.entry0, (k, v) => (v instanceof Uint8Array ? { u8: toHex(v) } : typeof v === 'bigint' ? { big: String(v) } : v)));
  return t;
}

const keyOf = async (t, draw) => {
  if (!t.keys.has(draw)) {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
    t.keys.set(draw, { priv: pair.privateKey, pub, pubHex: toHex(pub), pkcs8Hex: toHex(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))) });
  }
  return t.keys.get(draw);
};

const clients = [];
const libOf = (t, window) => ({
  toHex, fromHex, entryId, keptLockUse,
  dayGameOf: () => null, roundEndMs: (c) => Number(c.entryCloseMs), handoffStartByMs, encodeEntryContract,
  // a shared world: the key is drawn again while the seats list its place as taken
  keyOnFreeSlot: async ({ makeKey }) => { let k = await makeKey(); while (t.taken.has(toHex(k.raw))) k = await makeKey(); return k; },
  Client: { at: async (discovery, opts) => {
    const client = new Client({ base: discovery.nodes[0], core: opts.core, sign: opts.sign, verify: pageCurve.verify });
    client.deliverTo(discovery.nodes);
    client.stakeLock = { fields: FIELDS, needed: 5, claimFor: () => new Uint8Array(64), onNamed: (eid) => bindLockEntry(t.vault, { ...t.who, entryId: eid }) };
    t.client = client;
    clients.push(client);
    // as the in-page bridge does: the play socket is opened before the join
    if (t.socketFirst) { client.onDrop = () => { t.drops++; }; t.opened = client.connectFirst(); }
    return client;
  } },
});

/** PLAY, or PLAY again after a reload: the page's window is new, its storage is the tab's. */
async function play(t, { fresh = true } = {}) {
  const w = t.w;
  const window = { sessionStorage: t.session, ARENA_ROUND: w.contract, ARENA_CHAIN: { headers: [], bonds: [] }, ARENA_ENTRY: t.entry0,
    ARENA_ROW_NODES: () => w.nodes, ARENA_HOSTED_COMMITTEE: async () => [], ARENA_GAMES_FULL: [{ id: toHex(GAME), manifest: { clients: ['ab'.repeat(32)] } }],
    ARENA_HOSTED_SESSION_KEY: (_r, _i, draw) => keyOf(t, draw), ARENA_LOCK_ENTRY: (_r, state) => { t.known.push(state); }, ARENA_HANDOFF: async (o) => { t.handedOff.push(o); return { ok: true }; } };
  const lib = libOf(t, window);
  const useOf = new Function('ARENACLIENT', 'window', 'named', `const back = null; ${KEPT_USE}; return keptUseOf;`)(lib, window, { round: w.contract, roundIdHex: w.rhex });
  const named = lockRecordOf(t.vault, t.who).record;
  if (!fresh) assert.equal(useOf({ state: named.state, committedTo: named.committedTo, entry: named.entry }).use, 'reuse', 'the tab takes its own lock and entry again');
  new Function('window', 'ARENACLIENT', 'location', 'sessionStorage', 'console', HOSTED_GO)(window, lib, { hostname: 'arena.example' }, t.session, { log: () => {} });
  w.t0 = Date.now();
  return window.ARENA_HOSTED_GO(w.rhex);
}

const honest = (w) => w.urls.map((_, i) => i).filter((i) => w.how[i] === undefined || w.how[i].slow);
const idsAt = (w) => new Set(w.held.flatMap((m) => [...m.keys()]));

/** The entry stands, the same bytes, at every honest seat; the lock names it and no other. */
async function stands(t, within, seats = honest(t.w)) {
  const w = t.w;
  for (let i = 0; i < 100 && !seats.every((s) => w.held[s].size); i++) await sleep(10);
  assert.deepEqual(seats.filter((s) => !w.held[s].size), [], 'honest seats without the entry');
  const [id, ...more] = idsAt(w);
  assert.deepEqual(more, [], 'one lock is one entry');
  assert.equal(lockRecordOf(t.vault, t.who).record.entry, id);
  assert.equal(new Set(w.held.filter((m) => m.size).map((m) => toHex(m.get(id)))).size, 1, 'the same bytes at every seat');
  const first = Math.min(...seats.map((s) => w.stoodAt[s]));
  assert.ok(first < within, `stood after ${first} ms`);
  return first;
}

test('#7028 the home seat refuses, ignores or hides the entry, alone or with a second seat: it stands at the honest seats', { concurrency: true }, async (s) => {
  const slow = [];
  for (const [name, how, within] of [
    ['one refuses', ['refuses'], 1500],
    ['two refuse', ['refuses', 'refuses'], 1500],
    ['one takes it and tells nobody', ['keeps'], 1000],
    ['two take it and tell nobody', ['keeps', 'keeps'], 1000],
    ['one refuses, one is silent', ['refuses', 'silent'], HEAD_MS + 2500],
    ['one is silent', ['silent'], HEAD_MS + 2500],
    ['two are silent', ['silent', 'silent'], HEAD_MS + 2500],
  ]) {
    const run = s.test(name, async () => {
      const t = tab(world(how));
      await play(t);
      const ms = await stands(t, within);
      assert.equal(t.handedOff.length, 1);
      assert.equal(t.handedOff[0].entryIdHex, [...idsAt(t.w)][0]);
      // the run goes to the home seat over the socket and to the others as peers
      if (how[0] !== 'keeps') assert.ok(honest(t.w).map((i) => t.w.urls[i]).includes(t.client.base), 'the home seat from here took it');
      console.log(`  ${name}: stood after ${ms} ms`);
    });
    if (within < HEAD_MS) await run;   // the quick ones alone: beside the others a loaded machine takes them past their limit
    else slow.push(run);
  }
  await Promise.all(slow);
});

test('#7028 a liar listed twice beside nodes that sit in no committee: the refusals of one seat are one', async () => {
  const t = tab(world(['refuses', 'refuses'], { mirrors: 3, twice: [0, 1] }));
  await play(t);
  await stands(t, 2000);
});

test('#7028 a home seat that proves its key at its other address only has one voice, not two', { concurrency: true }, async (s) => {
  for (const [name, how] of [
    ['it refuses at once', ['refuses', 'refuses']],
    ['it refuses late, before the honest seats have answered', [{ late: 3500, then: 'refuses', second: 'refuses' }, 'refuses', ...Array(5).fill({ slow: 1500 })]],
  ]) {
    s.test(name, async () => {
      const t = tab(world(how, { twice: [0], hides: [0] }));
      await play(t);
      await stands(t, HEAD_MS + 2500);
      assert.equal(t.handedOff.length, 1);
      assert.ok(honest(t.w).map((i) => t.w.urls[i]).includes(t.client.base), 'the home seat from here took it');
    });
  }
});

test('#7028 a seat that answers 503 has refused nothing: with two liars it is no third voice', async () => {
  const t = tab(world(['refuses', 'refuses', { refuses: 'starting', status: 503 }]));
  await play(t);
  await stands(t, 1500);
  assert.ok(t.w.posts.includes(t.w.urls[2]), 'the restarting seat was asked');
  assert.equal(t.handedOff.length, 1);
});

test('#7028 an address of no seat takes it first: the run still goes to a proven seat that takes it later', async () => {
  const t = tab(world(['refuses', 'silent', ...Array(5).fill({ slow: 5000 })], { mirrors: 1, mirrorsSay: 'took' }));
  await play(t);
  assert.ok(honest(t.w).map((i) => t.w.urls[i]).includes(t.client.base), `the home seat from here is ${t.client.base}`);
  assert.equal(t.handedOff.length, 1);
});

test('#7028 a seat listed twice is asked again at one address only while no seat is ready', async () => {
  const w = world([], { twice: [0, 1, 2, 3, 4, 5, 6] }), posts = [];
  worlds.set(String(w.n), w);
  const votes = new elsewhere.EntryVotes(async (url, tries = 16) => { posts.push(tries); throw new Error('the node refused the entry: that round is not seated yet'); });
  await assert.rejects(votes.take({ home: w.urls[0], others: w.nodes.slice(1), keys: KEYS, verify: pageCurve.verify, bound: true, fetcher: globalThis.fetch }), /not seated yet/);
  assert.equal(posts.length, 14);
  assert.equal(posts.reduce((a, b) => a + b), 7 * 16 + 7);
});

test('#7028 a second address that says nothing holds nothing up', async () => {
  const t = tab(world([{ late: 1, then: 'refuses', second: 'silent' }], { twice: [0] }));
  await play(t);
  await stands(t, 1500);
});

// a silent seat has all the others asked at once: the nodes of no seat answer first, and say this node holds no such round
test('#7028 what nodes of no seat say is no refusal of the round: the honest seats\' answer is waited for', async () => {
  const t = tab(world(['refuses', 'silent', ...Array(5).fill({ slow: 500 })], { mirrors: 3 }));
  await play(t);
  await stands(t, HEAD_MS + 2500);
});

// no seat proves its key: every address is asked, and none is a seat of the round but the home seat
test('#7028 no proof of any seat: the refusals of the other nodes end nothing, the honest seats\' answer is waited for', async () => {
  const t = tab(world(['refuses', ...Array(6).fill({ slow: 500 })], { mirrors: 3, proofs: 'none' }));
  await play(t);
  await stands(t, 2500);
  assert.equal(t.handedOff.length, 1);
  assert.equal(t.client.base, t.w.urls[0], 'an address that proved no seat never becomes the home seat');
});

test('#7028 an address of no proven seat is posted to once with all the others and once at its turn, whatever it answers', async () => {
  const t = tab(world(['silent'], { mirrors: 3, mirrorsSay: 'that round is not seated yet' }));
  await play(t);
  await sleep(1500);   // three of a seat's tries again
  assert.deepEqual(t.w.posts.filter((u) => u.includes('//mirror')).sort(), t.w.nodes.filter((u) => u.includes('//mirror')).flatMap((u) => [u, u]));
});

test('#7028 proofs that never come hold back nothing the home seat says', async () => {
  const t = tab(world([{ slow: 3500 }], { proofs: 'silent' }));
  await play(t);
  assert.ok(Date.now() - t.w.t0 < 4500, `the join took ${Date.now() - t.w.t0} ms`);
  assert.equal(t.handedOff.length, 1);
});

test('#7028 a 201 with another id is no answer: the other seats are asked, a slow honest home seat is still waited for', { concurrency: true }, async (s) => {
  s.test('from the home seat', async () => {
    const t = tab(world(['junk']));
    await play(t);
    await stands(t, 1500);
    assert.equal(t.handedOff.length, 1);
    assert.equal(t.client.base, t.w.urls[1]);
  });
  s.test('from a seat asked beside a slow home seat', async () => {
    const t = tab(world([{ slow: 5000 }, 'junk']));
    await play(t);
    await stands(t, HEAD_MS + 2500, honest(t.w).slice(1));
    while (!t.w.held[0].size) await sleep(200);
    assert.equal(idsAt(t.w).size, 1);
    assert.equal(t.handedOff.length, 1);
    assert.ok(honest(t.w).slice(1).map((i) => t.w.urls[i]).includes(t.client.base), 'the home seat from here took it');
  });
});

test('#7028 the play socket goes where the home seat goes', { concurrency: true }, async (s) => {
  for (const [name, how, opts] of [
    ['open, the home seat takes 5 s', [{ slow: 5000 }], {}],
    ['still opening, the home seat refuses', ['refuses'], { socketMs: 60000 }],
  ]) {
    s.test(name, async () => {
      const t = Object.assign(tab(world(how, opts)), { socketFirst: true, drops: 0 });
      await play(t);
      await t.opened;
      assert.notEqual(t.client.base, t.w.urls[0]);
      assert.equal(t.client.sock.url, playAt(t.client.base));
      const home = Socket.made.filter((x) => x.url === playAt(t.w.urls[0]));
      assert.deepEqual(home.map((x) => x.closed), [true]);
      assert.equal(t.drops, 0, 'a socket the client closed itself is no drop');
    });
  }
  s.test('opening for longer than the join waits: the watch asked for meanwhile is sent on it', async () => {
    const t = Object.assign(tab(world(['refuses'], { laterSocketMs: 5000 })), { socketFirst: true, drops: 0 });
    // the first socket is open before the entry goes out
    const at = t.w.fetch;
    t.w.fetch = async (url, opts) => { if (String(url).endsWith('/entry')) await t.opened; return at(url, opts); };
    await play(t);
    assert.equal(t.client.sock, null);
    const entry = fromHex([...idsAt(t.w)][0]);
    t.client.watch(t.w.rid, entry);
    while (!t.client.sock) await sleep(50);
    await sleep(0);
    assert.deepEqual(t.client.sock.sent.filter((m) => String(m).startsWith('watch ')), [`watch ${t.w.rhex} ${toHex(entry)}`]);
  });
});

test('#7028 honest seats refuse and at most two seats say they took it: no join is shown, their reason is', { concurrency: true }, async (s) => {
  const five = Array(5).fill('refuses');
  for (const [name, how, opts] of [
    ['one address', ['refuses', 'keeps', ...five], {}],
    ['one seat at two addresses', ['refuses', 'keeps', ...five], { twice: [1] }],
    ['one seat and an address of no seat', ['refuses', 'keeps', ...five], { mirrors: 1, mirrorsSay: 'took' }],
    ['the home seat, late, and a second seat', [{ late: 3500, then: 'keeps' }, 'keeps', ...five], {}],
  ]) {
    s.test(name, async () => {
      const t = tab(world(how, opts));
      await assert.rejects(play(t), /the node refused the entry: that round's entry closed/);
      assert.ok(t.w.posts.includes(t.w.urls[1]), 'the seat that says it took it was asked');
      assert.equal(t.handedOff.length, 0);
    });
  }
});

test('#7028 who holds it is counted by seat: three seats, however many addresses say so', async () => {
  const w = world(['refuses', ...Array(6).fill('refuses')], { twice: [0] });
  worlds.set(String(w.n), w);
  const votes = new elsewhere.EntryVotes(async () => { throw new Error('the node refused the entry: that round is full'); });
  await assert.rejects(votes.take({ home: w.urls[0], others: w.nodes.slice(1), keys: KEYS, verify: pageCurve.verify, bound: true, fetcher: globalThis.fetch }), (e) => e.agreed === true);
  for (const agreed of [true, false]) {
    const enough = votes.heldBy(agreed);
    assert.equal(enough([w.urls[0], `${w.urls[0]}/b`]), false, 'one seat at two addresses');
    assert.equal(enough([`${w.urls[0]}/b`, w.urls[1], 'https://mirror.example']), false, 'two seats and an address of no seat');
  }
  assert.equal(votes.heldBy(true)(w.urls.slice(0, 3)), true);
});

test('#7028 one seat takes it and the rest are not seated yet: the join stands', async () => {
  const t = tab(world(['refuses', undefined, ...Array(5).fill({ refuses: 'that round is not seated yet' })]));
  await play(t);
  assert.equal(t.handedOff.length, 1);
  assert.equal(t.client.base, t.w.urls[1]);
});

test('#7028 a home seat that answers in time: each seat is posted to once, nobody is asked who they are', async () => {
  const t = tab(world());
  await play(t);
  await stands(t, 1000);
  assert.deepEqual([...t.w.posts].sort(), [...t.w.urls].sort());
  assert.equal(t.w.posts[0], t.w.urls[0]);
  assert.deepEqual(t.w.identity, []);
  assert.equal(t.client.base, t.w.urls[0]);
});

// the long ones, side by side: each has its own seats and its own tab, waits most of its time and has seconds of room; the refusal that ends at once takes under 0.1 s of its 1.5 s
describe('the long waits', { concurrency: true }, () => {
  // a client offers its lock for 120 s to a listed node that never takes it: with the tests over, it waits for no next turn
  after(() => { for (const c of clients) c.sleep = () => new Promise(() => {}); });
test('#7028 a slow honest home seat: the same entry goes to the others, and none is posted to more than twice', { concurrency: true }, async (s) => {
  // 20 s is past the page's own bound for one answer (15 s): that post ends unanswered
  for (const slow of [5000, 20000]) {
    s.test(`${slow / 1000} s`, async () => {
      const t = tab(world([{ slow }]));
      await play(t);
      assert.ok(Date.now() - t.w.t0 < HEAD_MS + 2500, `the join took ${Date.now() - t.w.t0} ms`);
      await stands(t, HEAD_MS + 2500, honest(t.w).slice(1));
      if (slow < 15000) { while (!t.w.held[0].size) await sleep(200); } else await sleep(13000);
      assert.equal(idsAt(t.w).size, 1);
      assert.equal(t.handedOff.length, 1);
      assert.deepEqual([...t.w.posts].sort(), [...t.w.urls].sort());
    });
  }
});

test('#7028 a refusal the honest seats give too ends with their reason, after three seats: one that stays silent is not waited for', async () => {
  for (const [how, within] of [[Array(7).fill('refuses'), 1500], [[...Array(6).fill('refuses'), 'silent'], HEAD_MS + 1000]]) {
    const t = tab(world(how, { mirrors: 2 }));
    await assert.rejects(play(t), /the node refused the entry: that round's entry closed/);
    assert.ok(Date.now() - t.w.t0 < within, `the refusal came after ${Date.now() - t.w.t0} ms`);
    assert.equal(t.handedOff.length, 0);
  }
});

// the home seat's silence or slowness is not its refusal: what it did with the entry is waited for, whatever the others say
// an honest seat that takes the entry hands it to the others, whatever they answered the page
test('#7028 the home seat took it while others refuse: the join stands', { concurrency: true }, async (s) => {
  s.test('it answers late', async () => {
    const t = tab(world([{ slow: 5000 }, ...Array(6).fill('refuses')], { relays: 1 }));
    await play(t);
    assert.equal(t.handedOff.length, 1);
    assert.equal(t.client.base, t.w.urls[0]);
  });
  s.test('it answers late, the others hold it a second later and one never says so', async () => {
    const t = tab(world([{ slow: 5000 }, ...Array(6).fill('refuses')], { relays: 1000, stalls: 1 }));
    await play(t);
    assert.equal(t.handedOff.length, 1);
  });
  // three refuse; the home seat and two that answered 503 hold it, and every seat takes 5 s to say what it holds
  const busy = { refuses: 'busy', status: 503 }, slowReads = [{ slow: 5000 }, 'refuses', 'refuses', 'refuses', { ...busy, holds: true }, { ...busy, holds: true }, busy];
  s.test('three seats hold it and take 5 s to say so', async () => {
    const t = tab(world(slowReads, { readMs: 5000 }));
    await play(t);
    assert.equal(t.handedOff.length, 1);
  });
  s.test('two say they hold it and the third never answers: the refusal shows after one answer\'s time', async () => {
    const t = tab(world(slowReads, { readMs: 5000, stalls: 5 }));
    await assert.rejects(play(t), /the node refused the entry: that round's entry closed/);
    const ms = Date.now() - t.w.t0 - 5000;
    assert.ok(ms > 14000 && ms < 19000, `the refusal showed ${ms} ms after the home seat's yes`);
    assert.equal(t.handedOff.length, 0);
  });
  s.test('its answer is lost, one seat refuses and the rest are silent', async () => {
    const t = tab(world(['deaf', 'refuses', ...Array(5).fill('silent')], { relays: 1 }));
    await play(t);
    assert.equal(t.handedOff.length, 1);
    assert.equal(t.handedOff[0].entryIdHex, [...t.w.held[0].keys()][0]);
  });
  s.test('no seat\'s answer arrives and all hold it: none is posted to a third time', async () => {
    const t = tab(world(Array(7).fill('deaf')));
    await play(t);
    assert.equal(t.handedOff.length, 1);
    assert.deepEqual([...t.w.posts].sort(), [...t.w.urls, ...t.w.urls.slice(1)].sort());
    assert.deepEqual(t.w.claims.map((c) => c.seat).sort(), [0, 1, 2, 3, 4, 5, 6], 'and each gets the claim on its lock');
  });
});

test('#7028 the reason shown is not the one seat\'s that lies', { concurrency: true }, async (s) => {
  for (const liar of [0, 1]) {
    s.test(`the liar asked ${liar + 1}.`, async () => {
      const how = Array(7).fill('refuses');
      how[liar] = { refuses: FULL };
      await assert.rejects(play(tab(world(how))), /the node refused the entry: that round's entry closed/);
    });
  }
});

test('#7028 no seat takes it: the page says so, and after a reload the same lock sends the same entry', { concurrency: true }, async (s) => {
  for (const [name, first, why] of [
    ['every seat refuses', Array(7).fill('refuses'), /the node refused the entry/],
    ['a liar refuses and the rest are silent', ['refuses', ...Array(6).fill('silent')], /the node refused the entry/],
  ]) {
    s.test(name, async () => {
      const t = tab(world(first));
      await assert.rejects(play(t), why);
      const named = lockRecordOf(t.vault, t.who).record.entry;
      assert.ok(named);
      // the seats come back; the liar now lists the player's own place as taken and stays silent
      t.w.how = ['silent'];
      t.taken.add(t.keys.get(0).pubHex);
      await play(t, { fresh: false });
      await stands(t, HEAD_MS + 2500);
      assert.deepEqual([...idsAt(t.w)], [named], 'the entry the lock is named in, and no other');
      assert.equal(lockRecordOf(t.vault, t.who).record.entry, named);
    });
  }
});
});

describe('an entry with a stake goes to all seats at once', { concurrency: true }, () => {
  test('a slow home seat holds back neither the other seats\' copy nor the claim on its lock', async () => {
    const t = tab(world([{ slow: 2000 }]));
    await play(t);
    assert.equal(t.client.base, t.w.urls[0], 'who the home seat is stays as it was');
    const others = [1, 2, 3, 4, 5, 6];
    assert.deepEqual(others.filter((i) => !(t.w.stoodAt[i] < 1000)), [], `the seats held it after ${t.w.stoodAt.join(', ')} ms`);
    assert.deepEqual(t.w.claims.filter((c) => c.ms < 1000).map((c) => c.seat).sort(), others);
    for (let i = 0; i < 100 && t.w.claims.length < 7; i++) await sleep(10);
    assert.deepEqual(t.w.claims.map((c) => c.seat).sort(), [0, ...others], 'one claim for each seat');
    assert.ok(t.w.claims.every((c) => c.held && c.entry === [...idsAt(t.w)][0]), 'a claim never comes before its entry');
    assert.deepEqual([...t.w.posts].sort(), [...t.w.urls].sort());
    assert.deepEqual(t.known, ['maybe', 'in']);
  });
  test('a seat that is not ready at first is asked at its turn as before, with two posts in all', async () => {
    const t = tab(world([{ slow: 1000 }, { refuses: 'that round is not seated yet' }]));
    setTimeout(() => { t.w.how[1] = undefined; }, 500);
    await play(t);
    await stands(t, 1500);
    assert.equal(t.w.posts.filter((u) => u === t.w.urls[1]).length, 2);
    for (let i = 0; i < 100 && t.w.claims.length < 7; i++) await sleep(10);
    assert.deepEqual(t.w.claims.map((c) => c.seat).sort(), [0, 1, 2, 3, 4, 5, 6]);
  });
  for (const [name, one] of [['its answer lost', 'deaf'], ['its address answers 503', { refuses: 'busy', status: 503, holds: true }]]) {
    test(`seats refuse it and one took it, ${name}: that no seat has it is not said`, async () => {
      const t = tab(world(['refuses', one, ...Array(5).fill('refuses')]));
      await assert.rejects(play(t), /the node refused the entry: that round's entry closed/);
      assert.equal(t.w.held[1].size, 1);
      assert.deepEqual(t.known, ['maybe']);
    });
  }
  test('two seats that refused the first post for a passing reason are asked at their turn: the join stands', async () => {
    const passing = { refuses: 'the gateways of that federation could not be checked just now' };
    const t = tab(world([{ late: 1000, then: 'refuses' }, passing, passing]));
    setTimeout(() => { t.w.how[1] = t.w.how[2] = undefined; }, 500);
    await play(t);
    assert.equal(t.handedOff.length, 1);
    await stands(t, HEAD_MS, [1, 2, 3, 4, 5, 6]);
  });
  test('three seats refuse it and the four others have it by then: the join stands', async () => {
    const t = tab(world([{ late: 500, then: 'refuses' }, 'refuses', 'refuses']));
    await play(t);
    assert.equal(t.handedOff.length, 1);
    await stands(t, 1500, [3, 4, 5, 6]);
    assert.ok([3, 4, 5, 6].map((i) => t.w.urls[i]).includes(t.client.base));
  });
  test('a seat whose first post got no word from it may have it, though it refuses the next one: that no seat has it is not said', async () => {
    const t = tab(world([{ late: 1000, then: 'refuses' }, { refuses: 'busy', status: 503, holds: true }, ...Array(5).fill('refuses')]));
    const { fetch } = t.w, answers = [];
    t.w.fetch = async (url, opts) => { const r = await fetch(url, opts); if (opts?.method === 'POST' && String(url) === `${t.w.urls[1]}/entry`) answers.push(r.status); return r; };
    setTimeout(() => { t.w.how[1] = 'refuses'; }, 500);
    await assert.rejects(play(t), /the node refused the entry/);
    assert.deepEqual(answers, [503, 400]);
    assert.deepEqual(t.known, ['maybe']);
  });
  test('an address that gave no word is posted to again once the entry is found at a seat', async () => {
    for (const words of ['the node did not take the entry: its address answered 503', 'no answer to the entry within 15000 ms']) {
      const w = world(), posts = [], [home, other] = w.urls, to = () => posts.filter((u) => u === other).length;
      let found = false;
      const votes = new elsewhere.EntryVotes(async (url) => { posts.push(url); if (url === home || !found) throw new Error(words); });
      worlds.set(String(w.n), w);
      await assert.rejects(votes.take({ home, others: [other], keys: KEYS, verify: pageCurve.verify, bound: true, fetcher: globalThis.fetch, atOnce: true }));
      assert.equal(to(), 2, words);
      found = votes.heldBy(false)([home]);
      await votes.ask(other, 1);
      assert.equal(to(), 3, words);
    }
  });
  test('every seat refuses it: no seat has it, and that is said at once', async () => {
    const t = tab(world(Array(7).fill('refuses')));
    await assert.rejects(play(t), /the node refused the entry: that round's entry closed/);
    assert.ok(Date.now() - t.w.t0 < 1500);
    assert.deepEqual([...new Set(t.w.posts)].sort(), [...t.w.urls].sort());
    assert.deepEqual(t.known, ['maybe', 'no']);
  });
  test('a free entry goes to its home seat first, as before', async () => {
    const w = world([{ slow: 1000 }]);
    worlds.set(String(w.n), w);
    w.t0 = Date.now();
    const client = new Client({ base: w.urls[0], core: {}, sign: async () => new Uint8Array(64), verify: pageCurve.verify });
    client.deliverTo(w.nodes);
    await client.join({ ...tab(w).entry0, stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n } });
    assert.ok(Math.min(...w.stoodAt.slice(1)) >= 900, `the others held it after ${w.stoodAt.slice(1).join(', ')} ms`);
  });
});
