// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY THAT MAY BE IN KEEPS ITS RECORD (kanban #7964): the page's own ARENA_HOSTED_GO, keep, guard of the next tap and resume (index.html) over
// seven stand-in seats. The harness is the one of home-seat-refuses-7028.test.js, with a later start (170 s) and the page's real ARENA_HOSTER_KEEP.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { Client } from '../src/client.js';
import { keyOnFreeSlot } from '../src/join.js';
import * as elsewhere from '../src/entry-elsewhere.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { handoffStartByMs } from '../src/handoff.js';
import { bindLockEntry, entryHeldAt, keptLockUse, lockRecordOf, markCollectRefused, nameLockEntry } from '../src/page-lock.js';
import { framedRefused } from '../src/pocket-lobby.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { encodeRoundContract, encodeEntryContract, decodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { dayClockRefusal } from '../src/day-entry.js';
import { pageCurve } from '../src/page-curve.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} .. ${to}`); return PAGE.slice(a, b); };
const HOSTED_GO = between('const dayBoardsKept = new Map();', '// LOOKING (kanban #3978');   // with the lock's own waits (kanban #6734)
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
  simCoreHash: b32(3), startTimeMs: BigInt(stamp + 170000), entryCloseMs: BigInt(stamp + 200000), objectionWindowMs: 600000n, custody: 'FEDERATION',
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
    stoodAt: urls.map(() => null), taken: new Set(), seen: new Set(), t0: 0 };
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
      w.seen.add(id);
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
  toHex, fromHex, entryId, keptLockUse, dayClockRefusal,
  // a day game (t.day): its board read and its plan stand in; `fresh`: how often the join tick was taken from the round's clock
  dayGameOf: () => t.day || null, readDayBoards: async () => ({ boards: [], answered: [], ms: 0 }), dayBoardStale: (why) => /STALE/.test(String(why)), DAY_BOARD_KEPT_MS: 60000, dayBoardsAhead: async () => ({ boards: [], answered: [], ms: 0 }), dayEntryOf: () => ({ ok: true, attempt: 0, joinTick: 0 }),
  freshJoinTick: () => { t.fresh = (t.fresh || 0) + 1; if (t.fresh === 2 && t.onFresh) t.onFresh(); return 100 + t.fresh; }, roundEndMs: (c) => Number(c.entryCloseMs), handoffStartByMs, encodeEntryContract,
  // a shared world: the key is drawn again while the seats list its place as taken
  keyOnFreeSlot: async ({ makeKey }) => { let k = await makeKey(); while (t.taken.has(toHex(k.raw))) k = await makeKey(); return k; },
  Client: { at: async (discovery, opts) => {
    if (t.lastClient !== undefined && t.lastClient-- <= 0) throw new Error('no client this time');
    const client = new Client({ base: discovery.nodes[0], core: opts.core, sign: t.noSign ? async () => { throw Object.assign(new Error('the signature was refused'), { stop: true }); } : opts.sign, verify: pageCurve.verify });
    client.deliverTo(discovery.nodes);
    if (opts.signPlayer) client.signPlayer = opts.signPlayer;   // as Client.at does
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
    ARENA_ROW_NODES: () => w.nodes, ARENA_HOSTED_COMMITTEE: t.committee || (async () => []), ARENA_GAMES_FULL: [{ id: toHex(GAME), manifest: { clients: ['ab'.repeat(32)] } }],
    ARENA_HOSTED_SESSION_KEY: (_r, _i, draw) => keyOf(t, draw), ARENA_BROWSER_STORE: () => t.vault, ARENA_LOCK_ENTRY: (r, state, o) => { t.known.push(state); if (t.lockEntry) t.lockEntry(r, state, o); }, ARENA_HOSTER_KEEP: t.keep, ARENA_HOSTER_GO_ON: t.goOn && (() => t.goOn()), ARENA_HANDOFF: async (o) => { t.handedOff.push(o); return { ok: true }; } };
  Object.assign(window, t.page);
  const lib = { ...libOf(t, window), ...t.lib };
  const useOf = new Function('ARENACLIENT', 'window', 'named', `${KEPT_USE}; return keptUseOf;`)(lib, window, { round: w.contract, roundIdHex: w.rhex });
  const named = lockRecordOf(t.vault, t.who).record;
  if (!fresh) assert.equal(useOf({ state: named.state, committedTo: named.committedTo, entry: named.entry }).use, 'reuse', 'the tab takes its own lock and entry again');
  new Function('window', 'ARENACLIENT', 'location', 'sessionStorage', 'console', HOSTED_GO)(window, lib, { hostname: 'arena.example' }, t.session, { log: () => {} });
  w.t0 = Date.now();
  // the day board read ahead, as the idle lobby does: the first entry is planned from it
  if (t.ahead) { window.ARENA_DAY_BOARD_AHEAD(w.rhex, w.contract, w.nodes, null); await sleep(0); }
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

// ---- the cases
import { tileWords } from '../src/handoff.js';
import { submitPick } from '../src/market.js';
const K = 10, realNow = Date.now.bind(Date), realLater = globalThis.setTimeout, zero = realNow();   // the clock runs 10 times as fast (as late-lock-6902)
Date.now = () => Math.round(zero + (realNow() - zero) * K); globalThis.setTimeout = (f, ms = 0, ...a) => realLater(f, ms / K, ...a);
const KEEP = between('const walletTag = () =>', 'let waiting = null, waitSaid = null;');
const GUARD = between("if (window.ARENA_HOSTER_WAITS && window.ARENA_HOSTER_WAITS()) {\n            const why = 'your last entry", "// THE LOBBY'S OWN ROW");
/** The page's real keep and the real guard of the next tap. */
function lobby(t) {
  const win = {};
  new Function('window', 'tab', 'store', 'C', 'HOSTER_WAIT', 'HOSTER_OPEN', 'gameOfHandoff', 'ownWait', KEEP)(win, () => t.session, () => t.vault, { handoffRecordOf: () => null, loadsFirst: () => true }, 'wait', 'open', () => ({}), () => {});
  t.lobbyWin = win; t.kept = 0; t.keep = (x) => { if (x) t.kept++; win.ARENA_HOSTER_KEEP(x); };
  // null: the tap passes the guard and goes on to stake in the next round
  return () => new Function('window', 'answer', 'id', `${GUARD}; return null;`)(win, (ok, why) => why, 'ee'.repeat(32));
}
async function run(how, line) {
  const w = world(how), t = tab(w), tap = lobby(t), r = {}, seats = w.fetch;
  let dead = false;
  w.fetch = async (u, o = {}) => { const entry = new URL(u).pathname.endsWith('/entry') && o.method === 'POST';
    if (dead && !entry) throw new TypeError('Failed to fetch'); if (entry && line) dead = true; return seats(u, o); };
  const going = play(t).then(() => { r.why = null; }, (e) => { r.why = e.message; r.nowhere = e.nowhere; });
  realLater(() => { r.during = tap(); }, 700);
  await going; r.after = tap(); r.at = Math.round((Date.now() - w.t0) / 1000); r.leftS = Math.round((handoffStartByMs(w.contract, 0) - Date.now()) / 1000);
  r.holds = w.held.filter((m) => m.size).length; r.state = t.known.at(-1); r.kept = t.kept;
  r.tile = tileWords({ tapped: w.rhex, join: { round: w.rhex, state: 'refused', why: r.why, free: false, locked: true, entry: r.state, entryCloseMs: Date.now() } }).words;
  console.log('# MEASURED ' + JSON.stringify(r)); return r;
}
test('control: every seat refuses - no seat has it, the kept entry goes and the next tap is free', async () => {
  const r = await run(Array(7).fill('refuses')); assert.equal(r.kept, 1); assert.equal(r.holds, 0); assert.equal(r.state, 'no'); assert.equal(r.after, null);
});
for (const [name, how, line] of [['the line dies as the entry goes out', Array(7).fill('deaf'), true], ['the first seat refuses, six take it and their answers are lost', ['refuses', ...Array(6).fill('deaf')], false]])
  test(`#7964 ${name}: while the entry may be in, the next tap stakes nothing`, async () => {
    const r = await run(how, line); assert.ok(r.holds >= 5); assert.ok(r.leftS > 0, 'its start is still ahead'); assert.ok(r.why, 'the join failed'); assert.equal(r.state, 'maybe');
    assert.match(String(r.during), /Nothing was staked again/, 'the guard stands while the join runs');
    assert.match(String(r.after), /Nothing was staked again/, 'the next tap passes the guard: a second stake, in another round');
  });

// ---- the resume: the page's own goOn and ARENA_ENTRY_AGAIN, started by the failed join itself
const ON = between('const mineOr = async (draw)', "\n      };\n      if (document.readyState === 'loading')");
const AGAIN = between('window.ARENA_ENTRY_AGAIN = async', '\n    };\n') + '\n    };';
/** The page as it stands when the join fails: its start has run without a kept entry. */
function resume(t, tapOf) {
  const win = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HANDOFF: async (o) => { t.handedOff.push(o); return { ok: true }; }, ARENA_GAMES_FULL: [], ARENA_HOSTED_COMMITTEE: async () => [],
    ARENA_HOSTED_SESSION_KEY: (_r, _i, draw) => keyOf(t, draw), ARENA_BROWSER_STORE: () => t.vault, ARENA_ENTRY_PROOF: async () => '',
    ARENA_LOCK_ENTRY: (r, state, o) => { t.known.push(state); if (t.lockEntry) t.lockEntry(r, state, o); },
    ARENA_KEPT_LOCK: () => ({ kept: { state: 'accepted', lock: { outpoint: { txid: LOCK_TXID, outIdx: 0n }, fields: FIELDS } }, claimFor: () => new Uint8Array(64), committed: () => {} }) };
  const lib = { toHex, fromHex, entryId, decodeEntryContract, nameLockEntry, entryHeldAt, submitPick, handoffStartByMs };
  t.said = []; const t0 = Date.now(), say = (m) => t.said.push(Math.round((Date.now() - t0) / 1000) + 's ' + m);
  new Function('window', 'ARENACLIENT', 'vault', 'console', AGAIN)(win, lib, () => t.vault, { log: say });
  const C = { sharesNeededFor: () => 5, fetchRound: async () => ({ contract: t.w.contract }) };
  t.cards = [];
  const keepWait = (o) => { if (o) t.session.setItem('wait', JSON.stringify(o)); else t.session.removeItem('wait'); };
  new Function('window', 'tab', 'HOSTER_WAIT', 'C', 'AGAIN_LAST_MS', 'rid', 'cid', 'wait', 'ownWait', 'keepWait', 'waitCard', 'endWait', 'freeWait', 'moveOn', 'card', 'close', 'roundCrumbs', 'handKept', 'console', ON)(
    win, () => t.session, 'wait', C, 20000, 'back', null, null, async () => true, keepWait, () => {}, () => {}, () => {}, () => {}, (title, lines) => { t.cards.push([title, ...lines].join(' ')); }, () => {}, () => null, () => Promise.resolve(), { log: say, error: (m) => { say(m); t.cards.push(String(m)); } });
  t.goOn = win.ARENA_HOSTER_GO_ON; t.win = win;
}
/** A join whose answers are lost; `later` is what the seats do once it has failed. */
async function lost(later) {
  const w = world(Array(7).fill('deaf')), t = tab(w), tap = lobby(t), seats = w.fetch;
  let dead = false;   // the line dies as the entry goes out, as in the cases above: a line dead before that lets nothing out
  w.fetch = async (u, o = {}) => { const entry = new URL(u).pathname.endsWith('/entry') && o.method === 'POST';
    if (dead && !entry) throw new TypeError('Failed to fetch'); if (entry) dead = true; return seats(u, o); };
  resume(t);
  const going = assert.rejects(play(t));
  await going;
  assert.ok(w.posts.length, 'the entry went out');
  w.fetch = seats; later(w, seats, t);
  for (let i = 0; i < 2000 && !t.handedOff.length && !t.cards.length; i++) await sleep(50);
  console.log('# RESUME ' + JSON.stringify({ said: t.said, cards: t.cards, handed: t.handedOff.length, wait: !!t.session.getItem('wait'), posts: w.posts.length }));
  return { w, t, tap };
}
test('#7964 the seats answer again after the failed join: the same entry, one lock, the game opened without a reload', async () => {
  const { w, t } = await lost((x) => { x.how.fill(undefined); });
  assert.deepEqual(t.cards, []); assert.equal(t.handedOff.length, 1, 'the game is opened');
  const [id, ...more] = idsAt(w); assert.deepEqual(more, [], 'one entry'); assert.equal(t.handedOff[0].entryIdHex, id);
  assert.equal(lockRecordOf(t.vault, t.who).record.entry, id);
});
test('#7964 the seats refuse it on the resume: the record goes and the next tap is free', async () => {
  const { t, tap } = await lost((x) => { x.how.fill('refuses'); for (const m of x.held) m.clear(); });
  assert.match(String(t.cards[0]), /^You are not in this round The round had not confirmed your entry/);
  assert.equal(t.handedOff.length, 0); assert.equal(tap(), null);
});
test('#7964 the signature is refused before the post: nothing went out, the record goes', async () => {
  const w = world(), t = tab(w), tap = lobby(t); t.noSign = true;
  await assert.rejects(play(t), /signature was refused/);
  assert.equal(t.kept, 1); assert.equal(w.posts.length, 0); assert.equal(tap(), null);
});

// ---- the words while it runs: the page's own `says` and its own call of tileWords
const SAYS = between('const says = (said, price = false) => {', 'const paint = () => {');
const TILE = between('const last = window.ARENA_COMMITTEE_LAST;', 'return;\n        }\n        if (key !== shown)');
/** One paint of the tile, after the join of round `round` failed with its entry kept: { words, busy } and what the loading screen is told. */
const failedJoin = (round) => ({ round, state: 'refused', why: 'Failed to fetch', free: false, locked: true, entry: 'maybe', entryCloseMs: Date.now() });
function painted(win, round, keep = false) {
  if (!keep) win.ARENA_JOIN = failedJoin(round);
  let tile, screen;
  new Function('window', 'ARENACLIENT', 'tapped', 'market', 'wait', 'ids', 'notes', 'autoDone', 'kinds', 'askedAt', 'table', 'saidWhenRead', 'tileState', 'game', 'loading', 'agreed', 'onTile', 'earlier', `${SAYS}${TILE}`)(
    win, { tileWords, toHex }, round, false, null, new Set(), new Map(), true, [], Date.now(), null, (x) => x, (_g, said) => { tile = said; }, {}, { tell: (said, o) => { screen = { ...said, out: o.out }; } }, 0, () => null, '');   // '': no earlier stake is to be said first (kanban #8107)
  return { tile, screen };
}
const CHECKING = 'We are checking your entry. Keep this tab open.';
for (const [name, then] of [['the seats take it', undefined], ['the seats refuse it', 'refuses']])
  test(`#7964 while the resume runs and ${name}, the tile and the loading screen say the entry is checked`, async () => {
    const during = [];
    const { w, t } = await lost((x, seats, tab_) => { x.how.fill(then); if (then) for (const m of x.held) m.clear();
      x.fetch = (u, o) => { during.push(painted(tab_.win, x.rhex)); return seats(u, o); }; });
    assert.ok(during.length, 'the resume asked the seats');
    for (const p of during) {
      assert.equal(p.tile.words, CHECKING); assert.equal(p.tile.busy, true);
      assert.equal(p.screen.words, CHECKING); assert.equal(p.screen.out, true, 'the screen offers no "You join and pay" and no way back that drops the tap');
    }
    for (let i = 0; i < 200 && t.win.ARENA_HOSTER_CHECKING; i++) await sleep(50);
    // taken: handed over, so the join is 'hosted' and the old words never come back; refused: the words of the failed join again
    if (!then) { assert.equal(t.win.ARENA_JOIN.state, 'hosted'); assert.equal(t.win.ARENA_JOIN.round, w.rhex);
      assert.doesNotMatch(String(painted(t.win, w.rhex, true).tile.words), /next round/); return; }
    const after = painted(t.win, w.rhex);
    assert.match(after.tile.words, /Tap to play the next round\.$/, 'the check is over: the words of the failed join again');
    assert.equal(after.screen.out, false);
  });


// ---- the check is tried again (F2), its words do not fall back (F4), a failed committee draw keeps the entry (F3)
/** A lost join whose check is not started by itself; `check(real, args, n)` stands for the n-th check of the entry. */
async function unchecked(check) {
  const w = world(Array(7).fill('deaf')), t = tab(w), tap = lobby(t), seats = w.fetch;
  let dead = false;
  w.fetch = async (u, o = {}) => { const entry = new URL(u).pathname.endsWith('/entry') && o.method === 'POST';
    if (dead && !entry) throw new TypeError('Failed to fetch'); if (entry) dead = true; return seats(u, o); };
  await assert.rejects(play(t));
  resume(t);
  w.fetch = seats; w.how.fill(undefined);
  const real = t.win.ARENA_ENTRY_AGAIN, c = { n: 0, running: 0, most: 0, checking: [] };
  t.win.ARENA_ENTRY_AGAIN = async (...args) => { c.most = Math.max(c.most, ++c.running); c.checking.push(t.win.ARENA_HOSTER_CHECKING);
    try { return await check(() => real(...args), ++c.n); } finally { c.running--; } };
  return { w, t, tap, c };
}
const until = async (done, ms = 30000) => { for (let i = 0; i < ms / 50 && !done(); i++) await sleep(50); };
const held = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };

test('#7964 the check ends by an error twice, then the seats answer: tried again by itself, the game opens without a tap', async () => {
  const { w, t, c } = await unchecked((real, n) => { if (n < 3) throw new TypeError('Failed to fetch'); return real(); });
  t.goOn();
  await until(() => c.n === 1); await sleep(500);
  assert.equal(t.win.ARENA_HOSTER_CHECKING, w.rhex, 'between two tries the page still says it checks');
  await until(() => t.handedOff.length); await sleep(30000);
  assert.equal(c.n, 3); assert.equal(c.most, 1); assert.equal(t.handedOff.length, 1);
  assert.equal(idsAt(w).size, 1, 'one entry'); assert.equal(t.win.ARENA_HOSTER_CHECKING, null);
});

test('#7964 asked again while a check runs: exactly one more run after it, never two at once', async () => {
  const gate = [held(), held()];
  const { t, c } = await unchecked(async (real, n) => { if (n <= 2) await gate[n - 1].p; if (n === 1) throw new TypeError('Failed to fetch'); return real(); });
  t.goOn(); await until(() => c.n === 1);
  t.goOn(); t.goOn(); t.goOn(); await sleep(500); assert.equal(c.n, 1);
  gate[0].go(); await sleep(1000); assert.equal(c.n, 2, 'the remembered one, at once');
  gate[1].go(); await until(() => t.handedOff.length); await sleep(30000);
  assert.equal(c.n, 2); assert.equal(c.most, 1); assert.equal(t.handedOff.length, 1);
});

test('#7964 a tap with the kept record and nothing running starts a check, and stakes nothing', async () => {
  const { w, t, tap, c } = await unchecked((real) => real());
  Object.assign(t.lobbyWin, { ARENA_HOSTER_GO_ON: t.goOn, ARENA_HOSTER_REOPEN_NOW: () => {} });
  const posted = () => idsAt(w).size;
  t.lobbyWin.ARENA_JOIN = { state: 'joining' };
  assert.match(String(tap()), /Nothing was staked again/); await sleep(500); assert.equal(c.n, 0, 'beside a running join no check');
  t.lobbyWin.ARENA_JOIN = failedJoin(w.rhex);
  assert.match(String(tap()), /Nothing was staked again/);
  await until(() => t.handedOff.length);
  assert.equal(c.n, 1); assert.equal(t.handedOff.length, 1); assert.equal(posted(), 1, 'no second entry');
});

test('#7964 the join is hosted before the check hands the entry over, and CHECKING goes only after that', async () => {
  const { w, t } = await unchecked((real) => real());
  t.win.ARENA_JOIN = failedJoin(w.rhex);
  let at = null;
  t.win.ARENA_HANDOFF = async (o) => { at = { state: t.win.ARENA_JOIN.state, round: t.win.ARENA_JOIN.round, checking: t.win.ARENA_HOSTER_CHECKING, why: t.win.ARENA_JOIN.why }; t.handedOff.push(o); return { ok: true, hoster: { node: toHex(KEYS[0]) } }; };
  t.goOn(); await until(() => t.handedOff.length); await sleep(500);
  assert.deepEqual(at, { state: 'hosted', round: w.rhex, checking: w.rhex, why: undefined });
  assert.equal(t.win.ARENA_JOIN.state, 'hosted'); assert.equal(t.win.ARENA_HOSTER_CHECKING, null);
});

test('#7964 the committee draw fails after a paid entry is in: the record stays, the entry goes on, one stake', async () => {
  const w = world(), t = tab(w), tap = lobby(t);
  resume(t);
  let drawn = 0;
  t.committee = async () => { drawn++; throw new Error('the committee could not be drawn'); };
  await assert.rejects(play(t), /committee could not be drawn/);
  assert.ok(drawn); assert.ok(t.session.getItem('wait'), 'the record of the staked entry is kept');
  assert.match(String(tap()), /Nothing was staked again/);
  await until(() => t.handedOff.length);
  assert.equal(t.handedOff.length, 1); const [id, ...more] = idsAt(w); assert.deepEqual(more, []); assert.equal(t.handedOff[0].entryIdHex, id);
});

// ---- nothing blocks the check (F1): the page's real ARENA_HOSTER_REOPEN, start and check, over browser locks held by name
const REOPEN = between('window.ARENA_HOSTER_REOPEN = async', '// BACK WITHOUT ?returned');
/** A tab opened with nothing kept: its start looks for the entry of a closed tab. `locks`: the names held in this browser. */
function opened(t, locks) {
  const win = t.lobbyWin, doc = { hidden: false, readyState: 'complete' };
  Object.assign(win, { ARENA_HANDOFF: async (o) => { t.handedOff.push(o); return { ok: true }; }, ARENA_GAMES_FULL: [], ARENA_HOSTED_COMMITTEE: async () => [], ARENA_HOSTED_SESSION_KEY: (_r, _i, draw) => keyOf(t, draw) });
  t.again = 0; win.ARENA_ENTRY_AGAIN = async () => { t.again++; return { ok: true, locked: true }; };
  const C = { sharesNeededFor: () => 5, fetchRound: async () => ({ contract: t.w.contract }), handoffRecordOf: () => null, loadsFirst: () => true };
  const nav = { locks: { query: async () => ({ held: [...locks].map((name) => ({ name })) }) } };
  new Function('window', 'tab', 'store', 'C', 'HOSTER_WAIT', 'HOSTER_OPEN', 'gameOfHandoff', 'navigator', 'document', 'AGAIN_LAST_MS', 'rid', 'cid', 'wait', 'ownWait', 'waitKey', 'waitCard', 'endWait', 'freeWait', 'moveOn', 'card', 'close', 'roundCrumbs', 'handKept', 'console',
    `${between('const walletTag = () =>', 'window.ARENA_HOSTER_KEEP = (o)')}\n${REOPEN}\n${ON}`)(
    win, () => t.session, () => t.vault, C, 'wait', 'open', () => ({}), nav, doc, 20000, null, null, null, async () => true, (o) => `wait.${o.entryIdHex}`, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => null, () => Promise.resolve(), { log: () => {}, error: () => {} });
}
const keptRecord = (t, entryIdHex, more = {}) => ({ roundIdHex: t.w.rhex, entryIdHex, gameId: toHex(GAME), committee: [], nodes: t.w.nodes, sessionPubHex: 'aa'.repeat(32), sessionKeyPkcs8: 'bb', startByMs: handoffStartByMs(t.w.contract, 0), staked: true, ...more });
for (const [name, other] of [['this tab holds its own lock', false], ['another tab holds the entry of another wallet', true]])
  test(`#7964 a tap looks for a closed tab's entry while ${name}: the check of the kept entry runs at once`, async () => {
    const w = world(), t = tab(w); lobby(t);
    const mine = keptRecord(t, '11'.repeat(32), { posting: 'cc', locking: true, sessionPubHex: (await keyOf(t, 0)).pubHex }), open = other ? keptRecord(t, '22'.repeat(32), { wallet: 'someone-else' }) : mine;
    t.vault.setItem('open', JSON.stringify(open));
    opened(t, new Set([`wait.${open.entryIdHex}`]));   // the start looks for it, and the lock is held
    if (!other) t.session.setItem('wait', JSON.stringify(mine));
    await sleep(1500); t.session.setItem('wait', JSON.stringify(mine));
    t.lobbyWin.ARENA_HOSTER_REOPEN_NOW(); t.lobbyWin.ARENA_HOSTER_GO_ON();
    await until(() => t.again || t.handedOff.length, 5000);
    assert.ok(t.again || t.handedOff.length, 'the check waits for the lock: the start of the round passes');
  });

// ---- a paid day entry refused for the clock is not made again: its lock is named in it once (kanban #7814)
/** PLAY of a paid day entry: the first join is refused for the clock, then `second(w, seats)` is what the seats do. */
const PAST = { refuses: 'the round\'s clock is at 5: the join tick is past', status: 400 };
async function dayJoin(second, first = Array(7).fill(PAST)) {
  const w = world(first), t = tab(w), tap = lobby(t), seats = w.fetch;
  let dead = false;
  t.day = true;
  t.onFresh = () => { w.fetch = async (u, o = {}) => { const entry = new URL(u).pathname.endsWith('/entry') && o.method === 'POST';
    if (dead && !entry) throw new TypeError('Failed to fetch'); if (entry) dead = second.dies; return seats(u, o); }; w.how.fill(second.how);
    if (second.unsigned) t.client.sign = async () => { throw Object.assign(new Error('the signature was refused'), { stop: true }); }; };
  resume(t);
  return { w, t, tap, seats };
}
test('#7964 a paid day entry refused for the clock while one seat is silent: that seat may have it, so no second entry, and the record is there', async () => {
  const { w, t } = await dayJoin({ how: undefined, dies: false }, [...Array(6).fill(PAST), 'silent']);
  await assert.rejects(play(t));
  assert.equal(w.seen.size, 1, 'one entry id at the seats'); assert.equal(t.fresh, 1);
  const [id] = w.seen;
  assert.ok(t.session.getItem('wait'), 'the record of the first entry'); assert.equal(lockRecordOf(t.vault, t.who).record.entry, id);
  assert.equal(t.known.at(-1), 'maybe');
});

// ---- the day board read ahead was behind: no other entry id for the same lock there either
const STALE = { refuses: 'that attempt is taken (STALE)', status: 409 };
/** A paid day entry planned from the board read ahead; `first` is what the seats say to it, then they take everything. */
async function aheadJoin(first) {
  const j = await dayJoin({ how: undefined, dies: false }, first);
  j.t.ahead = true;
  return j;
}
test('#7964 a paid day entry from a board that was behind, one seat silent: no second entry, the record is there', async () => {
  const { w, t } = await aheadJoin([...Array(6).fill(STALE), 'silent']);
  await assert.rejects(play(t));
  assert.equal(w.seen.size, 1); assert.ok(t.session.getItem('wait')); assert.equal(lockRecordOf(t.vault, t.who).record.entry, [...w.seen][0]);
});
test('#7964 a paid day entry some seats took and others call behind: no second entry, it goes on as it is', async () => {
  const { w, t } = await aheadJoin([undefined, undefined, undefined, STALE, STALE, STALE, STALE]);
  await play(t);
  await until(() => t.handedOff.length);
  assert.equal(w.seen.size, 1); assert.equal(t.handedOff.length, 1); assert.equal(t.handedOff[0].entryIdHex, [...w.seen][0]);
  assert.equal(lockRecordOf(t.vault, t.who).record.entry, [...w.seen][0]);
});

// ---- what the check says of the lock when it ends
/** The page's own words of the lock (ARENA_LOCK_MADE, ARENA_LOCK_ENTRY, ARENA_STAKE_REFUSED) over the wallet frame's record of this round, one lock made. */
function framed(t) {
  const rounds = { [`${t.w.rhex}:0`]: {} }, page = { ARENA_POCKET: {}, ARENA_POCKET_FRAMED: rounds, ARENA_POCKET_COLLECT: async () => {} };
  new Function('window', 'ARENACLIENT', 'vault', 'sessionStorage', between('window.ARENA_LOCK_MADE = ', '// NOR BEFORE A MARKET OPENS')
    + between('window.ARENA_STAKE_REFUSED = ', 'try { window.ARENA_POCKET_FRAMED = JSON.parse'))(page, { framedRefused, markCollectRefused }, () => t.vault, t.session);
  page.ARENA_LOCK_MADE(t.w.rhex, 0);
  t.lockEntry = page.ARENA_LOCK_ENTRY;
  return { record: rounds[`${t.w.rhex}:0`], state: () => page.ARENA_LOCK_STATE(t.w.rhex, 0) };
}
const count = (t, state) => t.known.filter((s) => s === state).length;
/** The lock is named in the entry of another tab of this browser. */
const otherTab = (t) => { const { key, record } = lockRecordOf(t.vault, t.who); t.vault.setItem(key, JSON.stringify({ ...record, entry: null })); bindLockEntry(t.vault, { ...t.who, entryId: b32(0xee) }); };
test('#7964 the check ends with "not in": "no" is said, the stake is asked back at once', async () => {
  let f;
  const { t } = await lost((x, _seats, t) => { f = framed(t); x.how.fill('refuses'); for (const m of x.held) m.clear(); });
  assert.match(String(t.cards[0]), /^You are not in this round/);
  assert.equal(count(t, 'no'), 1); assert.equal(f.state(), 'no'); assert.ok(f.record.returnMs > 0);
});
test('#7964 the check ends with "not in" while another tab\'s entry is named in the lock: never "no"', async () => {
  let f;
  const { t } = await lost((x, _seats, t) => { f = framed(t); otherTab(t); x.how.fill('refuses'); for (const m of x.held) m.clear(); });
  assert.equal(t.cards[0], 'You are not in this round Another entry of yours in this round uses this stake. Nothing more was paid. If that entry does not play, the stake comes back by itself.');
  assert.ok(t.said.some((m) => m.includes('one lock is one entry')), 'the raw reason is in the log');
  assert.equal(count(t, 'no'), 0); assert.equal(f.record.returnMs, undefined);
});

// ---- THE ENTRY'S OWN NUMBER: the lock made under order 1 (the wallet had paid order 0 before) is signed for and spoken of under 1
/** The page with the wallet frame's record of these orders of the round and these lock rows; what it was asked, by order. */
function pocket(t, framedOrders, locks) {
  const asked = { sign: [], unsigned: [], kept: [], state: [] };
  t.page = { ARENA_POCKET_FRAMED: Object.fromEntries(framedOrders.map((o) => [`${t.w.rhex}:${o}`, { contractHex: 'ab', order: o }])),
    ARENA_LOCKS: locks.map(([order, entry, gone = false]) => ({ round: t.w.rhex, order, entry, gone, at: Date.now() })),
    ARENA_POCKET_ENTRIES: { kept: async (_r, o) => { asked.kept.push(o); return null; }, unsigned: (_r, o) => { asked.unsigned.push(o); return true; },
      sign: async (_r, o) => { asked.sign.push(o); return ''; } } };
  t.lockEntry = (_r, state, o) => asked.state.push({ state, ...o });
  return asked;
}
const only = (list, order, what) => { assert.ok(list.length, `${what} was asked`); assert.deepEqual([...new Set(list)], [order], what); };
for (const [name, framedOrders, locks, order] of [
  ['order 0 done, order 1 holds the lock', [0, 1], [[0, 'in'], [1, 'no']], 1],
  ['the newest lock is the one of order 0, a later framed row is left over', [0, 1], [[1, 'in'], [0, 'no']], 0],
  ['a lock that was not made after all does not count', [0, 1], [[1, 'no'], [0, 'no', true]], 1],
  ['no lock row: the highest framed order', [1, 0], [], 1],
  ['order 0 alone', [0], [[0, 'no']], 0],
]) {
  test(`#7964 ${name}: the entry is signed, kept and spoken of under order ${order}`, async () => {
    const w = world(), t = tab(w), asked = pocket(t, framedOrders, locks);
    lobby(t);
    await play(t);
    only(asked.kept, order, 'kept'); only(asked.unsigned, order, 'unsigned'); only(asked.sign, order, 'sign');
    assert.deepEqual(asked.state.map((x) => x.state), ['maybe', 'in']);
    for (const x of asked.state) assert.deepEqual(Object.keys(x).includes('order') ? x.order : 'none', order || 'none', x.state);
  });
}
for (const [state, named] of [['no', false], ['maybe', true]]) {
  test(`#7964 too late for the entry under order 1: "${state}" is said of order 1`, async () => {
    const w = world(), t = tab(w), asked = pocket(t, [0, 1], [[0, 'in'], [1, 'no']]);
    t.page.ARENA_LOCK_STATE = () => 'no';
    t.lib = { hostedEntryTooLate: () => true, savedLock: () => (named ? { entry: 'ee' } : null) };
    await assert.rejects(play(t), named ? /another tab/ : /was not sent/);
    assert.deepEqual(asked.state.map((x) => [x.state, x.order]), [[state, 1]]);
  });
}

// ---- A STAKE THAT MAY BE DUE BACK: the refused guard does not send the player away by itself
const REFUSED_GUARD = between('const guardRefused = () => {', 'try {\n      if (navigator.serviceWorker');
test('#7964 a refused guard does not leave by itself while a stake of the last hour may be due back', () => {
  for (const [name, over] of [['gone', (row) => { row.gone = true; }], ['the entry stands', (row) => { row.entry = 'in'; }], ['61 minutes old', (row) => { row.at -= 61 * 60000 - 3 * 60000; }]]) {
    let now = 1_000_000_000, tick = null, said = 0; const left = [];
    const row = { round: 'aa', order: 0, at: now - 2 * 60000, gone: false, entry: 'no' };
    const page = { ARENA_QUIET: () => true, ARENA_LOCKS: [row], ARENA_RELOGIN: (why) => left.push(why) };
    new Function('window', 'sayNewVersion', 'setInterval', 'clearInterval', 'Date', `let guardWatch = null; ${REFUSED_GUARD}; guardRefused();`)(
      page, () => { said++; }, (f) => { tick = f; return 1; }, () => { tick = null; }, { now: () => now });
    for (let i = 0; i < 90; i++) { now += 2000; tick(); }
    assert.deepEqual([said, left.length], [1, 0], `${name}: the line stays, no leave after 3 quiet minutes`);
    over(row); tick();
    assert.deepEqual(left, ['a changed guard was refused'], name);
    assert.equal(tick, null);
  }
});
