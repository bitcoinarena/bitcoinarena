// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ORDER THE WHOLE WAY, IN SEVERAL TABS OF ONE BROWSER (kanban #7814): from the window's yes over the lobby and the join to the seats, all of it the page's own, with the real lock step and the
// real post. The federation and the seats remember what they were given. Every case here cost a second stake, a lost cancel or a wait of minutes on the page without the kept press.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { generateKeyPairSync } from 'node:crypto';
import * as F from './entry-before-lock-fixture.mjs';
import { join, slice, PAGE, RID, TEXT } from './page-join-fixture.mjs';
import { pageFunction } from './page-script.js';
import { CLAIM } from '../../arena-node/test/lock-fixture.js';
import * as K from '../src/kept-press.js';
import * as S from '../src/stakes.js';
import * as L from '../src/page-lock.js';
import * as M from '../src/market.js';
import { askedEntryVerdict } from '../src/handoff.js';
import { playerFor, tabSeed } from '../src/join.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeHandout } from '../../arena-protocol/src/handout.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const SEATS = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://s${i}.example`), SPEED = 60, sleep = (ms) => new Promise((go) => setTimeout(go, ms)), never = () => new Promise(() => {});
const OWN = (() => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { pub: new Uint8Array(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')), pkcs8Hex: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex') }; })();
const at = (s) => { const i = TEXT.indexOf(s); assert.ok(i > 0, s); return i; };
const PAGE_PART = TEXT.slice(at('    // THE 90 S RUN FROM THE JOIN'), at('    function openMoney(')) + '\n' + slice('      window.ARENA_LOBBY_ACT = {', "          return answer(true, 'started');\n        },") + "          return answer(true, 'started');\n        },\n      };";
// the page's keeper of the tab's phrase and of the browser's lock on it
const Keeper = pageFunction(PAGE, [], slice('    function arenaSeedKeeper(', '\n    try {\n      window.ARENA_SEED_KEEPER'), '; return arenaSeedKeeper;')();
// the browser's lock manager: a tab that is closed lets go of what it holds
const TAB = new AsyncLocalStorage();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: async (name, o, fn) => { if (typeof o === 'function') { fn = o; o = {}; } const me = TAB.getStore(), { locks } = me.world;
  while (locks.has(name) && !locks.get(name).closed) { if (o.ifAvailable) return fn(null); await sleep(5); }
  locks.set(name, me); try { return await fn({ name }); } finally { if (locks.get(name) === me) locks.delete(name); } } } } });

// the lock's own steps, which the join's fixture has stubs for
const { savedLock, savedLockRaw, stakeInDoubt, reconcileKeptLock, releaseUntakenEntry, markLockCommitted } = L, REAL = { savedLock, savedLockRaw, stakeInDoubt, reconcileKeptLock, releaseUntakenEntry, markLockCommitted };

// the hand-over keeps a timer until the round closes, also for an order taken back, and the file would not end: here it lasts 10 minutes of a tab's clock
const HAND = { handForMs: 600000 / SPEED, handUntilMs: 0 };
let tx = 0; const tabs = [], broke = []; test.after(() => { for (const w of tabs) w.close(); });
test.afterEach(() => assert.deepEqual(broke.splice(0).map((e) => String(e.stack)), [], 'a join broke off'));
/** One browser (`disk`), its federation (`fed`) and the round's seats (`held`: the entries they have; `owns`: the entry each lock stakes). */
const browser = () => ({ disk: new Map([['arena.wallet.frame', 'https://frame.example'], ['arena.wallet.login', 'login']]), locks: new Map(), pockets: new Set(), players: new Map(), fed: new Map(), tags: new Map(), byRefund: new Map(), owns: new Map(), held: new Map(), cancels: [], cancelStatus: 202 });
const kept = (b) => [...b.disk].filter(([k]) => /^arena\.lock\.(saved|intent)/.test(k)).map(([k, v]) => [k, JSON.parse(v)]);
// told as in with three of seven (orderPlacedSeats); it trades once five hold its lock
const trades = (b) => [...b.held].filter(([, h]) => h.locked.size >= 5 && !h.cancelled).length;
const settled = async (b) => { await sleep(150); return trades(b); };
const until = async (yes, ms = 4000) => { const end = Date.now() + ms; while (!yes() && Date.now() < end) await sleep(10); assert.ok(yes(), 'never got there: ' + yes); };

/** The round as its seats list it, its locks lasting as long as its game's terms ask. */
function roundFor(way, closeMs, sats) {
  const { game, more } = F.WAYS[way], round = { ...F.roundOf(game, more), stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], censusConfirmations: 1, committeeTimeMs: BigInt(closeMs - 3600000), entryCloseMs: BigInt(closeMs) };
  return way === 'pick' ? { ...round, orderStakeMsat: BigInt(sats * 1000), stakeExpiryBlocks: marketExpiryBlocks(round, { resolveAfterCloseMs: 0n, deadlineAfterResolveMs: 600000n }).blocks } : round;
}

/**
 * One tab, its clock running 60 times as fast. `session`: its own storage, which a reload keeps. `submits` false: the wallet hands the stake on and the page is gone before the answer.
 * `pocket`: the tab runs on a pocket's phrase of its own, as the login page hands it over, and the wallet's frame signs an entry only for the pocket that locked its stake. `signs` false: the page is gone before it does.
 * `post`: 'refused' (the round is full) or 'lost' (the seats take it all, and no answer comes back). `frame`: the seed of the wallet's frame.
 */
function open(world, { frame = null, session = new Map([['arena.player.seed', toHex(F.seed)]]), submits = true, post = 'in', postMs = 100, lockMs = 100, acceptMs = 20, askMs = 0, way = 'pick', pocket = false, signs = true, player = 'me', locks = true } = {}) {
  const t0 = Date.now(), timers = new Set(), w = { world, busy: false, hides: [], closed: false, ends: [], posted: 0, reloads: 0, notices: [], sats: 100, session, picks: JSON.parse(session.get('picks') || '[]') };
  const view = (m) => ({ get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { if (!w.closed) m.set(k, String(v)); }, removeItem: (k) => { if (!w.closed) m.delete(k); } }), disk = view(world.disk);
  const clock = class extends Date { static now() { return t0 + (Date.now() - t0) * SPEED; } }, timed = (set) => (f, ms) => { const t = set(f, ms / SPEED); timers.add(t); return t; };
  class Wallet {
    static async join() { return new Wallet(); } static lockAllowanceMsat(m) { return String(2000n + BigInt(m) * 3000n / 1000000n); }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); } async balanceMsat() { return '100000000'; } async receiveEcash() { return '{}'; }
    async lockSubmitTagged(...a) { return this.lockSubmit(...a); }
    async lockSubmit(point, stakeMsat, hash, feeMsat, claim, refund, delta, ...rest) {
      const txid = (++tx).toString(16).padStart(2, '0').repeat(32), exp = 1000 + Number(delta), outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: 's' + tx, computed_expiration: exp, amount_msat: Number(stakeMsat) }];
      if (hash) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: 'f' + tx, computed_expiration: exp, amount_msat: Number(feeMsat) });
      const said = { operation: 'op' + tx, txid, block_count_at_lock: 1000, expiry_delta: Number(delta), with_fee: !!hash, claim_pk: String(claim), outputs };
      await sleep(lockMs); if (w.closed) return never(); world.fed.set(txid, outputs); world.byRefund.set(String(refund), (world.byRefund.get(String(refund)) || []).concat(said));
      for (const t of rest) if (typeof t === 'string' && t.startsWith('arena.lock.')) world.tags.set(t, said); return submits ? JSON.stringify(said) : never();
    }
    async lockAccepted(s) { const x = JSON.parse(s), one = (o) => ({ txid: x.txid, ...o, stored_contract_id: o.computed_contract_id, ids_match: true, stored_expiration: o.computed_expiration }); await sleep(acceptMs + askMs); return JSON.stringify({ stake: one(x.outputs[0]), fee: x.with_fee ? one(x.outputs[1]) : null, donations: [] }); }
    async lockStatus(txid, i) { await sleep(askMs); const o = (world.fed.get(txid) || [])[Number(i)]; return JSON.stringify({ block_count: 1000, stored: o ? { contract_id: o.computed_contract_id, blocks_left: 100 } : null }); }
    async locksByRefundKey(pk) { return JSON.stringify(world.byRefund.get(String(pk)) || []); }
    async lockKeptUnder(tag) { return JSON.stringify(world.tags.get(tag) || null); }
  }
  // the seats: an entry is taken, and a lock stakes the entry that named it first
  const seat = async (u, eid, out) => { await sleep(postMs); if (w.closed) return never(); const { pathname, origin } = new URL(u), h = world.held.get(eid) || { cancelled: false, locked: new Set() };
    if (pathname === '/entry') { if (post === 'refused') return new Response('the round is full', { status: 409 }); world.held.set(eid, h); return new Response('{}', { status: 201 }); }
    if (pathname !== '/lock' && pathname !== '/fee-lock') return new Response('{}', { status: 200 });
    if (!world.owns.has(out)) world.owns.set(out, eid); if (world.owns.get(out) !== eid) return new Response('that lock stakes another entry: one lock is one entry', { status: 409 });
    if (pathname === '/lock') { world.held.set(eid, h); h.locked.add(origin); } if (post === 'lost') throw new Error('The operation was aborted due to timeout'); return new Response('{}', { status: 201 }); };
  const mine = () => session.get('arena.player.seed').slice(0, 16), listed = (h) => JSON.parse(world.disk.get('arena.seeds') || '[]').find((x) => x.hex.startsWith(h.slice(0, 16)));
  const framed = pocket ? { ARENA_POCKET: { framedKeys: async () => true, key: async (_, order) => ({ ok: true, order, player: toHex(playerFor({ ...roundFor(way, 0, 100), id: F.fill(7) }, { seed: frame, curve: F.curve, order }).pubkey) }), fund: async () => ({ ok: true, amountMsat: 1n }), spent: async () => ({}),
    owns: (h) => !!listed(h) && world.players.get(listed(h).hex) === player } } : {};
  const pocketProof = async (r, o, e, proof) => { if (!signs) return never(); if (pocket && !world.pockets.has(mine())) throw new Error('the ask is not from that pocket\'s session key'); return proof; };
  const page = { window: w, nodes: SEATS, params: { ...(pocket ? { pocketProof } : {}), prepRound: () => ({ signer: Promise.resolve({ signerNodes: SEATS.map((_, i) => F.curve.pointX(F.fill(0x21 + i))), agreed: 7 }) }), readPicks: () => w.picks, rememberPick: (p) => w.rememberPick(p) }, stubs: ({ moved, locked, sent }) => ({ ...REAL, ...(pocket ? { tabSeed } : {}), saveCollect: () => true, playerWallet: async () => new Wallet(), pickRecord: M.pickRecord, askedEntryVerdict, orderPlacedSeats: M.orderPlacedSeats,
    lockStake: async (x) => { moved.push('LOCK'); world.pockets.add(mine()); locked.push(x.round); return L.lockStake(x); },
    findLock: async () => Object.assign([...world.held].filter(([, h]) => h.locked.size).map(([e]) => ({ entryId: e })), { asked: 7, answered: 7 }), entryHeldAt: async ({ entryId: e }) => ({ entryId: e, asked: 7, answered: 7, heldBy: world.held.has(e) ? SEATS : [] }),
    stakeFor: async (r, x) => ({ ...F.stake, preimage: F.fill(3), body: encodeHandout({ roundId: F.fill(7), playerPubkey: x.playerPubkey, ephemeralPubkey: F.fill(5), needed: 5, commitments: [F.stake.stakePoint], shares: [] }) }),
    submitPick: (x) => { sent.push(x.entry); w.posted++; const eid = toHex(entryId(x.entry)), out = toHex(x.stakeLock.outpoint.txid); return M.submitPick({ ...x, stakeLock: { ...x.stakeLock, ...HAND }, fetcher: (u) => seat(u, eid, out) }); } }) };
  const rows = [{ id: RID, join: 'round=' + RID, joinable: true, free: false, stakeSats: 1000, entryCloseMs: clock.now() + 3600000, raw: {} }], nothing = () => {}, hosters = SEATS.map((origin) => ({ origin }));
  Object.assign(w, { window: w, console: { log() {}, warn() {}, error() {} }, sessionStorage: view(session), Date: clock, setTimeout: timed(setTimeout), setInterval: timed(setInterval), clearTimeout, clearInterval, Set, Map, URL, AbortSignal, AbortController, DOMException, crypto: globalThis.crypto, Uint8Array,
    ARENA_BROWSER_STORE: () => disk, readPicks: () => w.picks, rememberPick: (p) => { w.picks = w.picks.filter((x) => x.entryIdHex !== p.entryIdHex).concat(p); }, confirmLobbyFor: async () => {}, ARENA_LOBBY_ROWS: rows, ARENA_LOBBY: rows, ARENA_ORDER_SESSION_KEY: async () => OWN, confirmRoundStakeSats: () => 1000,
    ARENA_BUSY: () => w.busy || w.ARENA_ORDER_BUSY_UNTIL > Date.now(),   // the page's own has more reasons
     sayJoining: nothing, rowSearch: new Map(), search: '', notJoinableWhy: () => 'that round is no longer open', unanswered: [], named: { nodes: SEATS }, readMarketOutcomes: async () => {}, ORDER_CUTOFF_MS: 3000, withGame: (s) => '?' + s, history: { replaceState: nothing }, location: { pathname: '/', search: '?game=x' }, pickFor: (id) => { const x = w.ARENA_PICK_CHOSEN; return x && x.round === id ? x : null; },
    ARENACLIENT: { ...K, ...S, ...L, ...M, askedEntryVerdict, lobbyStakeSats: () => 1000, lobbyJoinSearch: () => 'round=' + RID, confirmOrderMost: () => 51, toHex, fromHex, tabSeed, handoffRecordOf: () => ({ hosters }), ownEntrySeated: async ({ entryIds }) => { const e = entryIds.find((x) => world.held.get(x)?.locked.size >= 5); return e ? { entry: e } : null; } },
    joinTheRoundIfOneWasNamed: async ({ lobby = false } = {}) => { try { const own = lobby ? null : w.ARENA_JOIN.press, keep = {}; for (const k of ['ARENA_JOIN', 'ARENA_LOBBY_ROWS', 'ARENA_PICK_CHOSEN', 'sessionStorage', 'ARENA_ORDER_SESSION_KEY']) keep[k] = w[k];
      const got = await join(way, { disk, own, lobby, frameSeed: frame, page, takeUp: L.takeUpStake, closeMs: rows[0].entryCloseMs, more: { ...keep, noticed: (words, act) => { w.notices.push(words); w.act = act && { run: () => TAB.run(w, () => act.run()) }; return (w.box = { isConnected: true }); }, ...(lobby ? { ARENA_JOIN: null } : {}), ...framed, ARENA_WALLET_BALANCE: { parts: [], merging: 0 }, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: Wallet }) }, claimKey: { ...F.claimKey, claimPk: CLAIM },
        round: roundFor(way, rows[0].entryCloseMs, w.sats) });
      w.ends.push(got); if (got.threw) throw got.threw; return got.done; } catch (e) { broke.push(e); throw e; } },
    fetch: async (u) => { if (w.closed) return never(); const x = new URL(u);
      if (x.pathname === '/cancel') { const entry = x.searchParams.get('entry'), h = world.held.get(entry); world.cancels.push(entry); if (world.cancelStatus === 202 && h) h.cancelled = true; return { status: world.cancelStatus, ok: world.cancelStatus < 300, text: async () => '' }; }
      return { ok: true, status: 200, json: async () => ({ positions: [...world.held].filter(([, h]) => h.locked.has(x.origin)).map(([entry, h]) => ({ entry, shares: [0, 0], cancelled: h.cancelled })) }), text: async () => '' }; } });
  TAB.run(w, () => { vm.createContext(w); vm.runInContext(PAGE_PART, w); });
  if (pocket) { world.players.set(session.get('arena.player.seed'), player); TAB.run(w, () => { w.ARENA_SEED_KEEPER = Keeper({ L: disk, T: view(session), now: () => clock.now(), every: timed(setInterval), on: (n, f) => { if (n === 'pagehide') w.hides.push(f); }, random: () => 'tab' + Math.random(), locks: locks ? navigator.locks : null, reload: () => { w.reloads++; } }); }); }
  // the page opened again in the same tab; its lobby, where the page goes on with a kept stake by itself (`leftMs`: until the round's close)
  w.again = () => { w.close(); return open(world, { frame, session, way, pocket, player, post, postMs, locks }); };
  w.closesIn = (ms) => { rows[0].entryCloseMs = Date.now() + ms; rows[0].contract = roundFor(way, rows[0].entryCloseMs, w.sats); };
  w.lobby = ({ leftMs = 0 } = {}) => TAB.run(w, () => { w.closesIn(leftMs || 3600000); return w.joinTheRoundIfOneWasNamed({ lobby: true }); });
  const said = (f) => TAB.run(w, async () => { const t = Date.now(), r = await f(); return { ok: r.ok, why: r.why, entry: r.ok ? String(r.result.entry) : null, s: Math.round((Date.now() - t) * SPEED / 1000) }; });
  w.order = (sats = 100) => { w.sats = sats; return said(() => w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: RID, side: 1, price: 60000, size: 100, costSats: sats, expiry: 0 }, { round: RID, game: 'g', hosters })); };
  w.stake = (commit) => said(() => w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: RID, session: '51'.repeat(32), commit: commit.repeat(32), stake: 1000 }, { round: RID, game: 'g', hosters: [] }));
  w.close = () => { if (!w.closed) for (const f of w.hides) f(); w.closed = true; for (const t of timers) clearTimeout(t); for (const [k, m] of world.locks) if (m === w) world.locks.delete(k); session.set('picks', JSON.stringify(w.picks)); };
  tabs.push(w); return w;
}

for (const [mode, frame] of [['off', null], ['on', F.fill(6)]]) {
  const T = (name, f) => test(`${name} (the wallet's frame ${mode})`, { timeout: 60000 }, f);
  T('control: one order goes in with one stake', async () => { const b = browser(), a = await open(b, { frame }).order(); assert.deepEqual([a.ok, b.fed.size, await settled(b)], [true, 1, 1]); });
  T('a tab reloaded while its stake went out, the same order again: it goes in with that stake', async () => {
    const b = browser(), one = open(b, { frame, submits: false }); one.order(); await until(() => b.fed.size === 1); await sleep(50); one.close();
    const a = await open(b, { frame, session: one.session }).order(); assert.deepEqual([b.fed.size, await settled(b)], [1, 1], a.why);
  });
  // that page made its keys itself, and its record names no wallet: with the frame on nobody can say whose it is
  T('the same where the page before this one had written "failed" over the stake that went out: it goes in, or the player reads first that a new one is a second stake', async () => {
    const b = browser(), one = open(b, { submits: false }); one.order(); await until(() => b.fed.size === 1); await sleep(50); one.close();
    const [[k, { press, owner, pressedMs, closeMs, ...rest }]] = kept(b); b.disk.set(k, JSON.stringify({ ...rest, v: 3, txid: null, failed: 'Failed to fetch' }));
    const a = await open(b, { frame, session: one.session }).order(); assert.equal(b.fed.size, 1); if (frame) assert.match(a.why, /second stake/); else assert.deepEqual([a.ok, await settled(b)], [true, 1], a.why);
  });
  T('another tab\'s entry is on its way: the same order here sends no second one', async () => {
    const b = browser(), p = open(b, { frame, postMs: 1500 }), a = p.order(); await until(() => p.posted > 0); const here = await open(b, { frame }).order(), there = await a; await sleep(300);
    assert.deepEqual([b.fed.size, await settled(b), b.held.size], [1, 1, 1]); assert.equal(there.ok, true, there.why);
  });
  T('another tab\'s order is taken while this tab\'s wallet is asked: the player hears it at once', async () => {
    const b = browser(), a = open(b, { frame, postMs: 200, acceptMs: 700 }).order(); await until(() => kept(b).some(([, r]) => r.state === 'submitted')); const here = await open(b, { frame, askMs: 1500 }).order(), there = await a;
    assert.deepEqual([there.ok, b.fed.size, await settled(b)], [true, 1, 1], there.why); assert.doesNotMatch(String(here.why), /in 180 s/);
  });
  T('said to be not placed, the tab closed and another opened: its cancel goes on, and nothing of it trades', async () => {
    const b = browser(); b.cancelStatus = 503; const one = open(b, { frame, post: 'lost' }), a = await one.order(); await until(() => b.cancels.length > 0); one.close(); b.cancelStatus = 202; b.cancels.length = 0; assert.equal(a.ok, false);
    const two = open(b, { frame }); await until(() => b.cancels.length > 0, 3000).catch(() => {}); await sleep(300); assert.deepEqual([b.cancels.length > 0, trades(b)], [true, 0]);
    const next = await two.order(); assert.equal(next.ok, true, next.why); assert.equal(await settled(b), 1);
  });
  T('another choice pressed beside a running join that is then refused: it is answered at once', async () => {
    const b = browser(), one = open(b, { frame, way: 'asked', postMs: 1000, post: 'refused' }), a = one.stake('ab'); await until(() => one.posted > 0); const other = await one.stake('cd'), first = await a;
    assert.deepEqual([first.ok, other.ok, b.fed.size], [false, false, 1]); assert.ok(other.s < 20, `${other.s} s: ${other.why}`);
  });
  T('an order in, the page opened again: the next one takes the next number and a stake of its own', async () => {
    const b = browser(), one = open(b, { frame }), a = await one.order(); await settled(b); one.close(); const next = await open(b, { frame }).order(200); assert.deepEqual([a.ok, next.ok, b.fed.size, await settled(b)], [true, true, 2, 2], next.why); assert.notEqual(a.entry, next.entry);
  });
}

// WITH THE WALLET'S FRAME ON EVERY TAB HAS A POCKET OF ITS OWN (kanban #7940)
const IN_USE = /still in use/, ELSE = /locked in another tab, and this tab cannot send/, OFFER = /If that tab is closed, go on here/, hexOf = (n) => toHex(F.fill(n)), pocketTab = (b, n, o = {}) => open(b, { frame: F.fill(6), pocket: true, session: new Map([['arena.player.seed', hexOf(n)], ['arena.player.seed.from', 'pocket']]), ...o });
/** A stake is locked in a tab of its own, whose frame had not signed the entry; for the tabs opened after it, it was pressed before they loaded. */
const locked = async (b, o = {}) => { const one = pocketTab(b, 11, { signs: false, ...o }); if (o.way === 'asked') one.stake('ab'); else one.order(); await until(() => kept(b).some(([, r]) => r.state === 'accepted' && r.entry)); await sleep(50);
  const before = performance.timeOrigin - 1000; for (const [k, r] of kept(b)) b.disk.set(k, JSON.stringify({ ...r, atMs: before, pressedMs: before })); return one; };
const lockedAndGone = async (b, o) => { (await locked(b, o)).close(); };
/** A tab opened anew: its lobby tries the kept stake by itself, and the notice it shows is the player's to press. */
const lobbyOf = async (w, more) => { w.lobby(more); await until(() => w.notices.length || w.reloads); return w; };
const nothingDone = (b, w, n) => assert.deepEqual([w.reloads, w.session.get('arena.player.seed'), b.fed.size, b.held.size], [0, hexOf(n), 1, 0]);

for (const way of ['pick', 'asked']) test(`a stake locked in a tab that is closed: "Go on here" in a new tab, and the entry goes in with that stake (${way})`, { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b, { way }); const two = await lobbyOf(pocketTab(b, 12, { way })); assert.match(two.notices[0], OFFER); nothingDone(b, two, 12);
  two.act.run(); await until(() => two.reloads); TAB.run(two, () => two.ARENA_SEED_KEEPER.beat()); await sleep(20); assert.equal(two.session.get('arena.player.seed'), hexOf(12), 'until the page goes, nothing is changed: the player may stay'); const back = two.again(); back.lobby(); await until(() => b.held.size); assert.deepEqual([b.fed.size, await settled(b), b.held.size, two.reloads, back.reloads], [1, 1, 1, 1, 0]);
});
for (const way of ['pick', 'asked']) test(`the same choice pressed again in a new tab, with no notice before it: the press is refused, and the button is offered (${way})`, { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b, { way }); const two = pocketTab(b, 12, { way }); two.closesIn(3600000); const a = await (way === 'asked' ? two.stake('ab') : two.order()); assert.equal(a.ok, false); assert.match(a.why, ELSE);
  await until(() => two.notices.length); assert.match(two.notices[0], OFFER); nothingDone(b, two, 12); two.act.run(); await until(() => two.reloads); two.again().lobby(); await until(() => b.held.size); assert.deepEqual([b.fed.size, await settled(b)], [1, 1]);
});
test('the same choice pressed again where nothing can be taken back: the press alone answers, with no notice beside it', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = pocketTab(b, 12, { locks: false }); two.closesIn(3600000); const a = await two.order(); assert.match(a.why, ELSE); await sleep(200); assert.deepEqual(two.notices, []); nothingDone(b, two, 12);
});
test('the player stops the reload: the press is over, the button is back, and leaving the page later changes nothing', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)), name = 'arena.phrase.' + hexOf(11).slice(0, 16); two.act.run(); await until(() => two.reloads); assert.equal(b.locks.get(name), two); for (const f of two.hides) f({ persisted: true }); assert.equal(two.session.get('arena.player.seed'), hexOf(12), 'a page the browser may bring back is not gone');
  await until(() => two.notices.length > 1); assert.match(two.notices[1], /was not loaded again/); assert.equal(b.locks.has(name), false, 'another tab can take it');
  two.act.run(); await until(() => two.reloads === 2); await until(() => two.notices.length > 2); two.close(); assert.deepEqual([two.session.get('arena.player.seed'), two.session.has('arena.seed.tookback')], [hexOf(12), false]);
});
test('the notice was closed, or a deposit window took its place, while the page stayed: the end of the press puts nothing over it', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)), end = two.act.run(); await until(() => two.reloads); two.box.isConnected = false; await end; assert.equal(two.notices.length, 1); assert.equal(b.locks.has('arena.phrase.' + hexOf(11).slice(0, 16)), false);
});
test('a stake of this tab\'s own is locked between the press and the end of the page: the tab keeps its pocket', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)), [[k, rec]] = kept(b); two.act.run(); await until(() => two.reloads);
  b.disk.set(k.replace(RID, 'ee'.repeat(32)), JSON.stringify({ ...rec, owner: { ...rec.owner, wallet: hexOf(12).slice(0, 16) } })); two.close(); assert.deepEqual([two.session.get('arena.player.seed'), two.session.has('arena.seed.tookback')], [hexOf(12), false]);
});
test('the tab that locked the stake is alive in the background: the press locks and signs nothing, and the player reads where to go on; once that tab is closed the button goes on', { timeout: 60000 }, async () => {
  const b = browser(), one = await locked(b), two = await lobbyOf(pocketTab(b, 12)); await two.act.run(); assert.match(two.notices[1], IN_USE); nothingDone(b, two, 12);
  one.close(); two.act.run(); await until(() => two.reloads); two.close(); assert.equal(two.session.get('arena.player.seed'), hexOf(11));
});
test('this page itself still reads the old pocket\'s wallet: nothing is taken, and the button stays for the next press', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)), name = 'arena.phrase.' + hexOf(11).slice(0, 16); b.locks.set(name, two); await two.act.run(); assert.match(two.notices[1], IN_USE); nothingDone(b, two, 12);
  b.locks.delete(name); two.act.run(); await until(() => two.reloads);
});
test('this tab has a round or a stake of its own under way: nothing is taken until that is done', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)), [[k, rec]] = kept(b), own = k.replace(RID, 'ee'.repeat(32));
  two.busy = true; await two.act.run(); assert.match(two.notices[1], /still busy/); two.busy = false;
  b.disk.set(own, JSON.stringify({ ...rec, owner: { ...rec.owner, wallet: hexOf(12).slice(0, 16) } })); await two.act.run(); assert.match(two.notices[2], /still busy/); nothingDone(b, two, 12);
  b.disk.delete(own); two.act.run(); await until(() => two.reloads);
});
test('no button for another player\'s stake, in a browser without locks, or once an entry would come too late; the notice stays as it was', { timeout: 60000 }, async () => {
  for (const [name, tab, more] of [['another player', { player: 'another' }], ['no locks', { locks: false }], ['too late', {}, { leftMs: 1200 }]]) {
    const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12, tab), more); assert.match(two.notices[0], ELSE, name); assert.equal(two.act, undefined, name); nothingDone(b, two, 12);
  }
});
test('this tab\'s own stake, refused by the seats: the notice has no button', { timeout: 60000 }, async () => {
  const b = browser(), one = await locked(b); one.close(); const back = open(b, { frame: F.fill(6), pocket: true, session: one.session, post: 'refused' }); await lobbyOf(back); assert.match(back.notices[0], /full/); assert.equal(back.act, undefined); assert.equal(back.reloads, 0);
});
test('the notice stood open until an entry would come too late: the press takes nothing', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12), { leftMs: 60000 }); assert.match(two.notices[0], OFFER); two.closesIn(1200); await two.act.run(); assert.match(two.notices[1], ELSE); nothingDone(b, two, 12);
});
test('pressed in two new tabs at once, and twice in each: one goes in with the stake, the other reads that it is in use', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const tabs2 = [await lobbyOf(pocketTab(b, 12)), await lobbyOf(pocketTab(b, 13))], late = await lobbyOf(pocketTab(b, 14)); for (const w of tabs2) { const { run } = w.act; run(); run(); }
  await until(() => tabs2.some((w) => w.reloads)); await sleep(50); const [won, lost] = tabs2[0].reloads ? tabs2 : [tabs2[1], tabs2[0]]; assert.deepEqual([won.reloads, lost.reloads], [1, 0]); assert.match(lost.notices[1], IN_USE);
  await late.act.run(); assert.match(late.notices[1], IN_USE, 'pressed while that page has not gone yet'); assert.equal(late.reloads, 0);
  won.again().lobby(); await until(() => b.held.size); assert.deepEqual([b.fed.size, await settled(b), b.held.size], [1, 1, 1]);
});
test('another tab has the pocket by the time the page is back: this one drops it, and is offered it no second time', { timeout: 60000 }, async () => {
  const b = browser(); await lockedAndGone(b); const two = await lobbyOf(pocketTab(b, 12)); two.act.run(); await until(() => two.reloads); two.close(); const three = pocketTab(b, 11);   // the closed tab, opened again by the browser
  const back = two.again(); await until(() => back.reloads); assert.equal(back.session.has('arena.player.seed'), false); assert.equal(three.reloads, 0);
  back.close(); three.close(); back.session.set('arena.player.seed', hexOf(12)); back.session.set('arena.player.seed.from', 'pocket');
  const last = await lobbyOf(back.again()); assert.match(last.notices[0], ELSE); assert.equal(last.act, undefined); nothingDone(b, last, 12);
});
