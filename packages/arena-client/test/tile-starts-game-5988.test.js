// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5988, the owner 2026-12-22: "Keine zwischen lobby fuer keine Spiele, ever. Nach Klick des Icons startet direkt das Spiel." The tile starts the game;
// loading, waiting, a refusal and "no round open" are said on the tile, no page of their own is drawn. The page's own functions over a small document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as H from '../src/handoff.js';
import { tileReadGap } from '../src/game-scripts.js';
import { lobbyRowNotOffered } from '../src/lobby.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, a); return PAGE.slice(i, PAGE.indexOf(b, i)); };
const R = 'aa'.repeat(32), G = '11'.repeat(32), RPS = '22'.repeat(32), U8 = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

/** Elements as far as the tiles need them. */
function el(tag = 'div') {
  const e = { tag, children: [], attrs: {}, dataset: {}, style: {}, on: {}, parent: null, hidden: false, _t: '',
    classes: new Set(), classList: { add: (c) => e.classes.add(c), remove: (c) => e.classes.delete(c), contains: (c) => e.classes.has(c), toggle: (c, on) => { const v = on === undefined ? !e.classes.has(c) : on; v ? e.classes.add(c) : e.classes.delete(c); } },
    set className(v) { e.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => e.classes.add(c)); }, get className() { return [...e.classes].join(' '); },
    get textContent() { return e._t + e.children.map((c) => c.textContent).join(''); }, set textContent(v) { e._t = String(v); e.children = []; },
    get firstChild() { return e.children[0]; }, get lastChild() { return e.children.at(-1); }, setAttribute: (k, v) => { e.attrs[k] = String(v); }, removeAttribute: (k) => { delete e.attrs[k]; }, getAttribute: (k) => e.attrs[k] ?? null,
    appendChild: (x) => e.append(x), append: (...xs) => { for (const x of xs) { x.parent = e; e.children.push(x); } }, remove: () => { e.parent.children = e.parent.children.filter((x) => x !== e); },
    all: () => e.children.flatMap((c) => [c, ...c.all()]), querySelector: (q) => e.querySelectorAll(q)[0] || null,
    querySelectorAll: (q) => e.all().filter((x) => q.split(' ').at(-1).split('.').every((p, i) => (i === 0 ? !p || x.tag === p : x.classes.has(p)))),
    closest: () => (e.classes.has('tile') ? e : null), addEventListener: (k, f) => { (e.on[k] ||= []).push(f); } };
  return e;
}
/** The games screen with two tiles and the page's own lobby behind the first. */
function screen({ rows = () => [], ready = () => ({ go: true, why: '' }), entersInGame = false, price = '100', resultType = 1, older = null, store = {}, games: listed = null, C: more = {}, wallet = null, gone = false, pageTap = false } = {}) {
  const games = el(), list = el(); games.append(el('h2'), list); list.className = 'list'; const why = el(); why.className = 'why'; games.append(why);
  const tile = (id) => { const t = el('button'); t.className = 'tile game'; t.dataset.game = id; list.append(t); return t; }; const mine = tile(G), other = tile(RPS); if (price) mine.dataset.stake = price;
  const w = { now: 1800000000000, joined: [], ticks: [], drawn: 0, reloads: 0, store: { ...store } };
  const document = { getElementById: (id) => (id === 'arena-games' ? games : null), createElement: el, querySelectorAll: () => [mine, other].filter((t) => list.children.includes(t)), body: el() };
  const C = { ...H, toHex: (u) => Buffer.from(u).toString('hex'), handoffEntersInGame: () => entersInGame, loadsFirst: null, roundTakesStake: null, hostedEntryLead: null, hostedPick: (rs) => rs[0] || null, handoffReturned: () => false, ...more };
  // the list of rounds has been read (kanban #6259: only then does a tile say that no round is open)
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HOSTED_QUIET: G, ARENA_GAME_FAMILY: older ? [older] : [], ARENA_LOBBY_ANSWERED_AT: 1, ARENA_LOBBY_ROWS: [], ARENA_JOIN: null, ARENA_HOSTED_READY: (f, r) => ready(f, r), ARENA_PAID_PICK: (id) => ({ id, why: '' }),
    ARENA_LOBBY_ACT: { join: (id) => { w.joined.push(id); window.ARENA_JOIN = { round: id, state: 'joining', stage: '' }; } }, ArenaText: { say: (e, t) => { if (e) e.textContent = t; } }, addEventListener() {} };
  const box = { window, document, ARENACLIENT: C, rowHosted: () => true, console: { log() {}, warn() {}, error() {} }, Date: { now: () => w.now }, setInterval: (f) => { w.ticks.push(f); return 1; }, clearInterval() {}, setTimeout: (f) => f(), URLSearchParams, Promise, Uint8Array, Set, Map, JSON, Math, Number, String, Object, Array, BigInt, AbortController, Event: class {},
    location: { search: '?game=x', pathname: '/site/', origin: 'https://s', hash: '', reload: () => { w.reloads += 1; } }, history: { replaceState() {}, state: null }, sessionStorage: { getItem: (k) => w.store[k] ?? null, setItem: (k, v) => { w.store[k] = v; }, removeItem: (k) => { delete w.store[k]; } } };
  if (listed) window.ARENA_GAMES_FULL = listed;
  if (wallet) window.ARENA_WALLET_BALANCE = wallet;   // read before the page takes a table
  box.globalThis = box; vm.createContext(box);
  vm.runInContext(cut('    function tileOf(game) {', '    function hostedGameLobby(game) {') + cut('    function hostedGameLobby(game) {', '    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;') + '\nthis.go = hostedGameLobby; this.tilePrices = tilePrices; this.tileQuotes = tileQuotes; this.tileRounds = tileRounds; this.askPrices = typeof askPrices === \'function\' ? askPrices : null; this.whenDrawn = typeof whenDrawn === \'function\' ? whenDrawn : null;', box);
  const game = { id: G, name: 'nextblock', title: 'Tick Tock, Next Block', versions: older ? [G, older] : [G], manifest: { requiredProtocolVersion: 40, resultType } };
  const set = () => { window.ARENA_LOBBY_ROWS = rows(w); }; set(); if (gone) list.children = []; if (pageTap) window.ARENA_PAGE_TAP = true; box.go(game);
  return { w, window, mine, other, games, list, box, game, tick: (s = 1) => { for (let i = 0; i < s; i++) { w.now += 1000; set(); w.ticks.forEach((f) => f()); } }, tap: (t) => (games.on.click || []).forEach((f) => f({ target: t })) };
}
const row = (id = R, left = 90000) => (w) => [{ id, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: w.now + left, startTimeMs: w.now + left + 5000, contract: { gameId: U8(G), protocolVersion: 42 }, raw: {} }];
const noPage = (s) => { assert.equal(s.games.classes.has('show') && s.list.all().some((x) => x.classes.has('arena-hosted-card')), false, 'no page of its own'); assert.ok(s.list.children.includes(s.mine) && s.list.children.includes(s.other), 'the tiles are still there'); };

test('#5988 the tap joins the round and draws nothing but the tile\'s own bar', () => {
  const s = screen({ rows: row() }); s.tick(2);
  assert.deepEqual(s.w.joined, [R]); noPage(s); assert.ok(s.mine.classes.has('arena-tile-busy')); assert.match(s.mine.textContent, /Checking|Entering/);
});
test('#5988 what it waits for is said on the tile, and it starts by itself', () => {
  let go = false; const s = screen({ rows: row(), ready: () => ({ go, why: 'Loading the game (file 2 of 3, 8.7 MB). You join and pay when it is ready.' }) }); s.tick(3);
  assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent, /Loading the game \(file 2 of 3/); noPage(s); go = true; s.tick(2); assert.deepEqual(s.w.joined, [R]);
});
test('#5988 no round open: said on the tile, the next one is joined by itself', () => {
  let open = false; const s = screen({ rows: (w) => (open ? row()(w) : []) }); s.tick(30); assert.match(s.mine.textContent, /No round is open right now/); noPage(s); open = true; s.tick(2); assert.deepEqual(s.w.joined, [R]);
});
test('#5988 a refusal is said on the tile, and a tap tries again', () => {
  const s = screen({ rows: row() }); s.tick(1); s.window.ARENA_JOIN = { round: R, state: 'refused', why: 'the round is full' }; s.tick(1);
  assert.match(s.mine.textContent, /Could not start: the round is full\. Tap to try again/); assert.equal(s.mine.classes.has('arena-tile-busy'), false); noPage(s);
  s.tap(s.mine); assert.deepEqual(s.w.joined, [R, R]); s.tick(1); assert.ok(s.mine.classes.has('arena-tile-busy'));
});
test('#5988 another tile tapped while this one waits: that game; never while a round is being entered', () => {
  const s = screen({ rows: row(), ready: () => ({ go: false, why: 'Loading' }) }); s.tick(1); s.tap(s.other); assert.equal(s.w.store['arena.tile.next'], RPS); assert.equal(s.w.reloads, 1);
  const e = screen({ rows: row() }); e.tick(1); e.tap(e.other); assert.equal(e.w.reloads, 0, 'a stake may be on its way');
});
test('#5988 the stake stands on the tile before the tap; a market shows none', () => {
  const s = screen({ rows: row(), price: null }); s.window.ARENA_HOSTED_QUIET = null; s.box.tilePrices([s.game, { id: RPS, versions: [RPS], manifest: { resultType: 2 } }]); assert.match(s.mine.textContent, /100 sat/); assert.doesNotMatch(s.other.textContent, /sat/);
  assert.equal(H.tileTapFree({ resultType: 1 }), false, 'a link never pays Next Block\'s stake by itself'); assert.equal(H.tileTapFree({ resultType: 3 }), true); assert.equal(H.tileTapFree({ resultType: 2 }), true);
});
test('#5988 every 2.0 game goes this way, only a confirmation\'s own window does not', () => {
  const q = cut('const quietDay = ', ';'); assert.match(q, /requiredProtocolVersion \|\| 0\) >= 40/); assert.doesNotMatch(q, /dayGameOf|resultType|handoffReturned/);
});
test('#5988 the round a tap would take is drawn before the tap, once, one per game, and not in a hidden tab', () => {
  const s = screen({ rows: row() }), warmed = []; s.window.ARENA_WARM_ROUND = (id) => warmed.push(id); s.window.ARENA_JOIN = null; s.window.ARENA_LOBBY_ROWS = row()(s.w);
  s.box.document.hidden = true; s.box.tilePrices([s.game]); assert.deepEqual(warmed, []); s.box.document.hidden = false;
  s.box.tilePrices([s.game]); s.box.tilePrices([s.game]); assert.deepEqual(warmed, [R]);
});
test('#5990 beside an entry that waits for its node the tiles draw, open and read nothing; they go on when it is there', async () => {
  const s = screen({ rows: row() }), asked = [], w = s.window; let waits = true; w.ARENA_HOSTER_WAITS = () => waits; w.ARENA_JOIN = null; w.ARENA_LOBBY_ROWS = row()(s.w); w.ARENA_WARM_ROUND = () => asked.push('draw'); w.ARENA_DAY_AHEAD = () => asked.push('day');
  s.box.ARENACLIENT.dayGameOf = () => true; w.ARENA_CURVE = { verify: () => true }; s.box.ARENACLIENT.fetchLobby = async () => { asked.push('rounds'); return { rows: [] }; }; s.box.AbortSignal = { timeout: () => null }; s.box.fetch = async () => { asked.push('prices'); throw new Error('x'); }; delete s.mine.dataset.stake;
  const tiles = [{ ...s.game, nodes: ['https://a'] }], all = async () => { s.box.tilePrices(tiles); await s.box.tileQuotes(tiles); w.ARENA_LOBBY_ROWS = null; await s.box.tileRounds(tiles); w.ARENA_LOBBY_ROWS = row()(s.w); };
  await all(); assert.deepEqual(asked, []); waits = false; await all(); assert.deepEqual([...new Set(asked)].sort(), ['day', 'draw', 'prices', 'rounds']);
});
test('#5988 no stake at a price that did not stand on the tile: it is said, and the next tap is the yes', () => {
  for (const price of [null, '50']) {
    const s = screen({ rows: row(), price }); s.tick(5); assert.deepEqual(s.w.joined, [], String(price)); noPage(s);
    assert.match(s.mine.textContent, /A round costs 100 sat\. Tap to play\./); assert.equal(s.mine.dataset.stake, '100');
    s.tap(s.mine); s.tick(2); assert.deepEqual(s.w.joined, [R], 'the second tap saw the price');
  }
});
test('#5988 the seats\' short list names the stake at once; it never replaces a checked price', async () => {
  const s = screen({ price: null }), asked = []; 
  s.box.AbortSignal = { timeout: () => null }; s.box.fetch = async (u) => { asked.push(u); return { ok: true, json: async () => ({ rounds: [{ free: true, stakeMsat: '0', game: { id: G } }, { free: false, stakeMsat: '100000', game: { id: G } }, { free: false, stakeMsat: 'x', game: { id: RPS } }] }) }; };
  const tiles = [{ ...s.game, nodes: ['https://a/', 'https://b'] }, { id: RPS, manifest: { resultType: 3 } }]; await s.box.tileQuotes(tiles);
  assert.equal(s.mine.dataset.stake, '100'); assert.match(s.mine.textContent, /100 sat/); assert.equal(s.other.dataset.stake, undefined); assert.equal(asked[0], 'https://a/rounds?next=1&compact=1');
  s.mine.dataset.stake = '70'; await s.box.tileQuotes(tiles); assert.equal(s.mine.dataset.stake, '70');
});
test('#6050 only an older version\'s round open, no census checked: no stake; its census is checked, and once it lists the version the round is joined', async () => {
  const OLD = '44'.repeat(32); let listed = false; const s = screen({ rows: (w) => [{ ...row()(w)[0], contract: { gameId: U8(OLD), protocolVersion: 42, censusRoot: new Uint8Array(32) } }], older: OLD, C: {
    roundTakesStake: () => true, seatedCensusFor: () => (listed ? [] : null), olderTakesStake: (c, e) => !!e, clientCommittee: async (id) => { await new Promise((r) => setImmediate(r)); listed = id === R; } } });
  assert.deepEqual(s.w.joined, []); s.tick(3); assert.deepEqual(s.w.joined, [], 'nothing staked while it is checked'); for (let i = 0; i < 100 && !listed; i++) await new Promise((r) => setTimeout(r, 20)); assert.equal(listed, true, 'its census was asked for'); s.tick(3); assert.deepEqual(s.w.joined, [R]);
});

// ---- what the critic of page n9o found (2026-12-22), each red on that page
const cutOf = (P, a, b) => { const i = P.indexOf(a); assert.ok(i > 0, a); return P.slice(i, P.indexOf(b, i)); };
/** The page's own play frame, run over the same window: a message of the game ends it. */
function frame(s, P = PAGE) {
  const w = s.window, got = { returned: [] }; w.addEventListener = (k, f) => { if (k === 'message') got.onMsg = f; }; w.removeEventListener = () => {};
  const doc = { getElementById: () => null, createElement: () => { const f = el('iframe'); f.contentWindow = {}; return f; }, body: el(), documentElement: el() };
  const C = { frameSizeOf: () => null, frameUpOf: () => null, frameSaysUp: () => false, frameWatch: () => ({ end() {}, said() {}, loaded() {} }), frameBackOf: () => ({ search: '?returned=' + R }) };
  const f = new Function('window', 'document', 'C', 'close', 'confirmPage', 'returned', 'location', 'history', 'frameScrollsOf', 'gameOfHandoff', cutOf(P, '      const playFrame = (url, hoster, h, at', '      const frameOn = async') + '\nreturn playFrame;');
  f(w, doc, C, () => {}, () => {}, async (r) => { got.returned.push(r); }, { origin: 'https://s', pathname: '/site/' }, { replaceState() {} }, () => false, () => null)('https://n/play', 'https://n', { round: R, game: G });
  return got;
}
const back = (s) => { Object.assign(s.window.ARENA_JOIN, { state: 'hosted', stage: 'hosted by node aabbccdd' }); frame(s).onMsg({}); s.tick(3); };
test('back from a Rock Paper Scissors round the tile is quiet, another game starts, and the next round of the same one too, never the round just played', () => {
  const s = screen({ rows: row(R, 600000), entersInGame: true, resultType: 3 }); s.tick(1); back(s);
  assert.equal(s.mine.classes.has('arena-tile-busy'), false); assert.doesNotMatch(s.mine.textContent, /Opening|Entering/); s.tap(s.other); assert.equal(s.w.reloads, 1); assert.deepEqual(s.w.joined, [R]);
  let id = R; const t = screen({ rows: (w) => row(id, 600000)(w), entersInGame: true, resultType: 3 }); t.tick(1); back(t); t.tap(t.mine); t.tick(2); assert.deepEqual(t.w.joined, [R], 'the round just played is not joined again');
  id = R2; t.tick(2); assert.deepEqual(t.w.joined, [R, R2]);
});
test('back from a market the same window can be entered again', () => {
  const s = screen({ rows: row(R, 600000), entersInGame: true, resultType: 2 }); s.tick(1); back(s); s.tap(s.mine); s.tick(2); assert.deepEqual(s.w.joined, [R, R]);
});
test('C2 an hour after the tap no stake goes out by itself', () => {
  let open = false; const s = screen({ rows: (w) => (open ? row()(w) : []) }); s.tick(3600); open = true; s.tick(2);
  assert.deepEqual(s.w.joined, [], 'nobody is there: ' + s.mine.textContent);
});
test('three minutes without a round: it is said, and a tap waits again', () => {
  let open = false; const s = screen({ rows: (w) => (open ? row()(w) : []) }); s.tick(200); assert.match(s.mine.textContent, /No round opened\. Tap to try again/); assert.equal(s.mine.classes.has('arena-tile-busy'), false);
  s.tap(s.mine); s.tick(60); open = true; s.tick(2); assert.deepEqual(s.w.joined, [R]);
});
test('a game ready long after the tap is staked only when the page is looked at', () => {
  let go = false; const s = screen({ rows: row(), ready: () => ({ go, why: 'Loading the game' }) }); s.tick(170); s.box.document.hidden = true; s.tick(400); go = true; s.tick(200); assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent, /starts when you look/);
  s.box.document.hidden = false; s.tick(2); assert.deepEqual(s.w.joined, [R]);
});
const R2 = 'bb'.repeat(32);
test('C4a the page moved on to the next round and that one refused: said on the tile', () => {
  const s = screen({ rows: row() }); s.tick(1); s.window.ARENA_JOIN = { round: R2, state: 'refused', why: 'the round is full' }; s.tick(200);   // moveOnIfMissed: ARENA_LOBBY_ACT.join(after.id)
  assert.equal(s.mine.classes.has('arena-tile-busy'), false, s.mine.textContent);
});
test('C4b the page moved on to the next round and stakes in it: another tile does not reload the page', () => {
  const s = screen({ rows: row() }); s.tick(1); s.window.ARENA_JOIN = { round: R2, state: 'joining', stage: '', locking: true }; s.tick(1); s.tap(s.other);
  assert.equal(s.w.reloads, 0, 'a stake is on its way');
});
test('C7 a lower stake among rows the tile never joins: the player can still say yes', () => {
  const low = (w) => ({ id: R2, joinable: true, free: false, stakeMsat: '50000', entryCloseMs: w.now + 90000, contract: { gameId: U8(G), protocolVersion: 42, low: true }, raw: {} });
  const s = screen({ rows: (w) => [...row()(w), low(w)], price: '50', C: { roundTakesStake: (c) => !c.low, seatedCensusFor: () => null, olderTakesStake: null } });
  for (let i = 0; i < 5; i++) { s.tick(1); s.box.tilePrices([s.game]); s.tap(s.mine); } s.tick(1); assert.deepEqual(s.w.joined.slice(0, 1), [R], s.mine.textContent);
});
test('in the login page\'s own frame another tile does not reload the lobby away', () => {
  const s = screen({ rows: () => [] }); s.window.ARENA_FRAME = {}; s.tick(2); s.tap(s.other); assert.equal(s.w.reloads, 0); assert.match(s.other.textContent, /Tap Arena at the top/);
});
test('the price seen on a tile tapped while another game waited counts after the reload', () => {
  const s = screen({ rows: () => [] }); s.other.dataset.stake = '100'; s.tick(2); s.tap(s.other); assert.equal(s.w.reloads, 1); assert.equal(s.w.store['arena.tile.agreed'], `${RPS}:100`);
  const t = screen({ rows: row(), price: null, store: { 'arena.tile.agreed': `${G}:100`, 'arena.tile.at': '1800000000000' } }); t.tick(2); assert.deepEqual(t.w.joined, [R]);
});
test('the rounds are read while the games are looked at, checked, and drawn from; not once a game has its own list', async () => {
  const s = screen({ price: null }), asked = [], warmed = []; s.window.ARENA_LOBBY_ROWS = undefined; s.window.ARENA_CURVE = { verify: () => true }; s.window.ARENA_WARM_ROUND = (id, c, n) => warmed.push([id, n]);
  s.box.ARENACLIENT.fetchLobby = async (o) => { asked.push(o.nodes); assert.equal(typeof o.verify, 'function'); return { rows: row()(s.w) }; }; s.window.ARENA_HOSTED_QUIET = null;
  const g = { ...s.game, nodes: ['https://a', 'https://b'] }; await s.box.tileRounds([g]); assert.equal(JSON.stringify(asked), '[["https://a","https://b"]]'); assert.equal(JSON.stringify(warmed), JSON.stringify([[R, ['https://a', 'https://b']]])); assert.equal(s.mine.dataset.stake, '100');
  s.window.ARENA_LOBBY_ROWS = []; await s.box.tileRounds([g]); assert.equal(asked.length, 1);
});

// ---- the critic's second round, on the fixes above: each red on 854a648d0c
/** The page's own ARENA_LOBBY_ACT.join up to where a round is entered in the page itself: 'look' = the game is opened, 'STAKED' = it goes on to stake here. */
function realJoin(s, P = PAGE) {
  const from = P.indexOf('        join(id, { holdUntilMs = 0, next = false, link = false, leave = false'), to = P.indexOf('          const back = from ?? location.search;', from), did = [];
  assert.ok(from > 0 && to > from);
  // the page's market part (legacy/games/btc-updown/market-page.js:12), as built
  const pf = 'function pickFor(roundIdHex) { const c = window.ARENA_PICK_CHOSEN; return c && c.round === roundIdHex ? c : null; }';
  const C = { ...H, toHex: (u) => Buffer.from(u).toString('hex'), lobbyStakeSats: () => 100, lobbyJoinSearch: () => '?round=' };
  s.window.ARENA_GAMES_FULL = [{ id: G, manifest: { resultType: 2 } }]; s.window.ARENA_HOSTED_LOOK = async () => { did.push('look'); return { ok: true, hoster: { node: 'aabbccdd00' } }; };
  const act = new Function('window', 'ARENACLIENT', 'rowSearch', 'search', 'ORDER_CUTOFF_MS', 'notJoinableWhy', 'location', 'Date', 'console', 'did', pf + '\nreturn {' + P.slice(from, to) + " did.push('STAKED ' + JSON.stringify(window.ARENA_PICK_CHOSEN)); window.ARENA_JOIN = { round: id, state: 'joining', stage: '' }; return true; } };")(
    s.window, C, new Map(), '', 3000, () => 'not open', { search: '' }, { now: () => s.w.now }, { log() {}, warn() {} }, did);
  return { act, did };
}
/** The page's own confirmation act for an order. */
function acts(s, P = PAGE) {
  const w = s.window, a = P.indexOf('    const pressesOpen = '), b = P.indexOf('    window.ARENA_ORDER_ACTS = ', a);
  const o = P.indexOf('      order: (req, rec) => {'), oe = P.indexOf('      // kanban #5121b, #5126: a cancel or a sell', o);
  return new Function('window', 'ARENACLIENT', 'confirmLobbyFor', 'console', 'CONFIRM_NO_ROW_MS', 'CONFIRM_NO_ROW_STEP_MS', P.slice(a, b) + '\nreturn { ' + P.slice(o, oe) + ' };')(w, { confirmOrderMost: () => 100 }, async () => {}, { log() {}, warn() {} }, 20000, 1000);
}
test('D1 Up or Down: an order that was refused is not placed by the next tap on the tile', async () => {
  const s = screen({ rows: row(R, 600000), entersInGame: true, resultType: 2 }); s.tick(1); const w = s.window; w.ARENA_LOBBY_ROWS = row()(s.w); w.ARENA_LOBBY_ROWS[0].entryCloseMs = Date.now() + 600000; w.sessionStorage = { getItem: () => null, setItem() {} };
  // the framed game asks for an order, the player confirms it, the join refuses it
  const stub = w.ARENA_LOBBY_ACT; w.ARENA_LOBBY_ACT = { join: (id, { press }) => { press.refused = 'your wallet does not hold enough'; w.ARENA_JOIN = { round: R, state: 'refused', why: press.refused }; return true; } };
  const out = await acts(s).order({ round: R, side: 1, price: 50, size: 2, expiry: Date.now() + 60000, costSats: 100 }, { game: G }); assert.equal(out.ok, false);
  w.ARENA_LOBBY_ACT = stub; frame(s).onMsg({}); s.tick(2);
  const { act, did } = realJoin(s); w.ARENA_LOBBY_ACT = act; s.tap(s.mine); await new Promise((r) => setImmediate(r));
  assert.deepEqual(did, ['look'], 'the tile opens the market, it places nothing');
});
test('D2 back at the page after a while (a phone sleeps, no timer ran): the wallet and the lead are asked before the stake', () => {
  let late = 90000, asked = 0; const s = screen({ rows: (w) => row(R, late)(w), ready: () => { asked += 1; return { go: false, why: 'Your wallet is still opening' }; } });
  s.tick(170); s.box.document.hidden = true; s.tick(60); assert.deepEqual(s.w.joined, []); s.w.now += 600000; s.box.document.hidden = false; s.tick(1);
  assert.deepEqual(s.w.joined, [], 'staked with a wallet that is not ready');
});
test('D3 a tap handed over by a reload that ended a day later stakes nothing', () => {
  const s = screen({ rows: row(), price: null }); s.tick(2); assert.deepEqual(s.w.joined, []);
  const a = screen({ rows: row(), ready: () => ({ go: false, why: 'Loading' }) }); a.other.dataset.stake = '100'; a.tick(1); a.tap(a.other);
  assert.ok(Object.keys(a.w.store).some((k) => /at$/i.test(k)) || Object.values(a.w.store).some((v) => String(v).includes(String(a.w.now))), 'when he tapped is not kept: ' + JSON.stringify(a.w.store));
});
test('D4 the rounds are not read twice at once on a slow line', async () => {
  const s = screen({ rows: () => [] }); s.window.ARENA_LOBBY_ROWS = undefined; s.window.ARENA_CURVE = { verify: () => true }; let open = 0, most = 0;
  s.box.ARENACLIENT.fetchLobby = async () => { open += 1; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 50)); open -= 1; return { rows: [] }; };
  const tiles = [{ ...s.game, nodes: ['https://a'] }]; await Promise.all([s.box.tileRounds(tiles), s.box.tileRounds(tiles)]); assert.equal(most, 1);
});
test('D5 back from the second game while the first one\'s join came in: the tiles are free', () => {
  let id = R; const s = screen({ rows: (w) => row(id, 600000)(w), entersInGame: true, resultType: 3 }); s.tick(1); back(s); id = R2; s.tap(s.mine); s.tick(1); assert.deepEqual(s.w.joined, [R, R2]);
  const f = frame(s); s.window.ARENA_JOIN = { round: R, state: 'hosted', stage: 'entered at its node' }; s.tick(2);   // the first round's stake, retried after its sats merged in
  s.window.ARENA_HOSTED_LEFT(R2); s.tick(3); s.tap(s.other); assert.equal(s.w.reloads, 1, s.mine.textContent);
});
test('a tap that stakes is never forced past what it waits for', () => {
  const s = screen({ rows: row(), ready: () => ({ go: false, why: 'Your wallet is still opening' }) }); s.tick(900); assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent, /wallet is still opening\. Tap to try again/); assert.equal(s.mine.classes.has('arena-tile-busy'), false);
});
test('a tap handed over by a reload counts for three minutes', () => {
  const at = (ms) => ({ 'arena.tile.agreed': `${G}:100`, 'arena.tile.at': String(1800000000000 - ms) });
  const a = screen({ rows: row(), price: null, store: at(5000) }); a.tick(2); assert.deepEqual(a.w.joined, [R]); const b = screen({ rows: row(), price: null, store: at(86400000) }); b.tick(2); assert.deepEqual(b.w.joined, []);
});

// ---- his third look
const OLD = '44'.repeat(32);
test('E1 only the older, listed version still has rounds: the tap does not wait for ever', () => {
  let open = false; const s = screen({ rows: (w) => (open ? [{ ...row(R)(w)[0], contract: { gameId: U8(OLD), protocolVersion: 42 } }] : []), older: OLD, C: { roundTakesStake: () => true, seatedCensusFor: () => [], olderTakesStake: () => true } });
  s.window.ARENA_GAMES_FULL = [{ id: G, live: { rounds: 3 }, manifest: { resultType: 1, gameName: 'x', version: 16 } }]; open = true;   // the seats counted three when the page read the games; none is left
  s.tick(900); assert.ok(s.w.joined.length === 1 || !s.mine.classes.has('arena-tile-busy'), 'after 15 minutes: ' + s.mine.textContent);
});
test('E2 the game stays on the screen an hour with nobody there: no stake', () => {
  let go = false; const s = screen({ rows: row(), ready: () => ({ go, why: 'Your sats are still arriving' }) }); s.tick(3600); go = true; s.tick(3); assert.deepEqual(s.w.joined, []);
});
test('#5990 the rounds are read on while the lobby is seen, rarer in a lobby left alone; not in a hidden tab, at once on the way back and when he moves again; until a game has its own list', async () => {
  const s = screen({ rows: () => [] }), w = s.window, on = {}; w.ARENA_LOBBY_ROWS = undefined; w.ARENA_CURVE = { verify: () => true }; s.box.ARENACLIENT.tileReadGap = tileReadGap; let n = 0; s.box.ARENACLIENT.fetchLobby = async () => { n += 1; return { rows: [] }; };
  const doc = s.box.document; doc.addEventListener = (e, f) => { on[e] = f; }; doc.removeEventListener = (e) => { delete on[e]; }; s.w.ticks.length = 0; const g = { ...s.game, nodes: ['https://a'] }; vm.runInContext('this.tileReadsGoOn = tileReadsGoOn;', s.box); s.box.tileReadsGoOn([g]);
  const pass = async (sec) => { for (let i = 0; i < sec; i += 5) { s.w.now += 5000; s.w.ticks.forEach((f) => f()); await new Promise((r) => setImmediate(r)); } };
  await pass(295); assert.equal(n, 5); await pass(605); assert.ok(n >= 9 && n <= 11, 'fifteen minutes: ' + n); const at15 = n; await pass(3600); assert.ok(n - at15 >= 11 && n - at15 <= 13, 'an hour more: ' + (n - at15));
  const hour = n; on.pointermove(); await pass(60); assert.equal(n, hour + 2, 'he is back: read now, then each minute'); doc.hidden = true; const away = n; await pass(1800); assert.equal(n, away); doc.hidden = false; on.visibilitychange(); await new Promise((r) => setImmediate(r)); assert.equal(n, away + 1, 'at once');
  g.nodes.push('https://b'); await pass(5); assert.equal(n, away + 2, 'one more seat known'); w.ARENA_LOBBY_ROWS = []; await pass(600); assert.equal(n, away + 2); assert.deepEqual(Object.keys(on), []);
});

// ---- kanban #5986: under 2 s from the tap
test('the draw ahead takes the lead the tap takes, for every game and wallet', () => {
  const line = PAGE.split('\n').find((l) => l.includes('const leadFor = (stakeSats) =>')), s = screen({ rows: () => [] }); vm.runInContext('this.tapLead = tapLead;', s.box);
  for (const [type, inGame] of [[1, false], [3, true], [2, true], [1, true]]) for (const stake of [0, 100]) for (const bal of [null, { arriving: 0, pending: 0 }, { arriving: 5 }, { pending: 5 }]) for (const after of [false, true]) {
    s.window.ARENA_WALLET_BALANCE = bal; s.box.ARENACLIENT.handoffEntersInGame = () => inGame; s.box.ARENACLIENT.hostedEntryLead = H.hostedEntryLead;
    const lead = new Function('window', 'minLeftMs', 'headToHead', 'entersInGame', 'loadsAfter', 'ARENACLIENT', line.trim().replace(/^const leadFor = /, 'return ').replace(/;\s*$/, ''))(s.window, inGame ? 45000 : 20000, type === 3, inGame, () => after, s.box.ARENACLIENT);
    assert.equal(s.box.tapLead({ resultType: type }, stake, { loadsAfter: after }), lead(stake), JSON.stringify({ type, inGame, stake, bal, after }));
  }
});
test('Rock Paper Scissors: the rounds of a tap now and of a tap in 45 s are drawn ahead, not the one that closes too soon', () => {
  const at = [['a1', 53], ['b2', 113], ['c3', 173], ['d4', 233]], rows = (w) => at.map(([x, left]) => ({ ...row(x.repeat(32), left * 1000)(w)[0] }));
  let clock = null; const s = screen({ rows, entersInGame: true, resultType: 3, C: { hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: clock ? clock.now : 1800000000000 }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: clock ? clock.now : 1800000000000 }) } }), warmed = []; clock = s.w; s.window.ARENA_WALLET_BALANCE = { arriving: 0, pending: 0 }; s.window.ARENA_JOIN = null; s.window.ARENA_WARM_ROUND = (id) => warmed.push(id.slice(0, 2)); s.window.ARENA_LOBBY_ROWS = rows(s.w); s.box.tilePrices([s.game]);
  assert.deepEqual(warmed, ['c3']); s.w.now += 20000; s.box.tilePrices([s.game]); assert.deepEqual(warmed, ['c3', 'd4']);
});
test('#6889 "Try again" takes a round with the tile\'s lead, this one or the next; without one it says so and waits', () => {
  for (const [type, need] of [[3, 120], [2, 45]]) {   // Rock Paper Scissors, Up or Down
    let clock = null, at = [['a1', need - 10]]; const nowMs = () => (clock ? clock.now : 1800000000000), t0 = 1800000000000, rows = (w) => at.map(([x, left]) => ({ ...row(x.repeat(32), left * 1000 - (w.now - t0))(w)[0] })).filter((x) => x.entryCloseMs > w.now);
    const s = screen({ rows, entersInGame: true, resultType: type, C: { hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: nowMs() }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: nowMs() }) } }); clock = s.w; s.window.ARENA_WALLET_BALANCE = { arriving: 0, pending: 0 };
    s.window.ARENA_JOIN = { round: 'a1'.repeat(32), state: 'refused', why: 'no game node answered' }; s.w.joined.length = 0;
    assert.equal(s.window.ARENA_HOSTED_AGAIN(RPS, 100), false, 'another game\'s lobby'); assert.equal(s.window.ARENA_HOSTED_AGAIN(G, 100), true);
    s.tick(5); assert.deepEqual(s.w.joined, [], 'not the table that is about to close'); assert.match(s.mine.textContent, type === 2 ? /too soon for an order\. The next one starts by itself/ : /closes too soon for your stake - you join the next one by yourself/);
    at.push(['b2', need + 60]); s.tick(2); assert.deepEqual(s.w.joined, ['b2'.repeat(32)], 'the next one, by itself');
    s.window.ARENA_JOIN = { round: 'b2'.repeat(32), state: 'refused', why: 'no game node answered' }; s.window.ARENA_HOSTED_AGAIN(G, 100); assert.deepEqual(s.w.joined, ['b2'.repeat(32), 'b2'.repeat(32)], 'the same one while its lead is there');
    s.window.ARENA_JOIN = { round: 'b2'.repeat(32), state: 'refused', why: 'no game node answered' }; at = []; s.tick(1); s.window.ARENA_HOSTED_AGAIN(G, 100); s.tick(170); at = [['c3', 170 + 8 + need - 5]]; s.tick(30); assert.equal(s.w.joined.length, 2, 'nor at the end of the wait'); assert.match(s.mine.textContent, /Tap to try again/);
  }
});
for (const [name, type, need] of [['Rock Paper Scissors', 3, 120], ['Up or Down', 2, 45]]) {
  test(`#6889 ${name}: a tap opens no table that is about to close, also from a round list 50 s old: it says so and the next one joins by itself`, () => {
    let clock = null, seats = [['a1', need + 20]], list = seats; const t0 = 1800000000000, nowMs = () => (clock ? clock.now : t0), rows = (w) => list.map(([x, at]) => ({ ...row(x.repeat(32), at * 1000 - (w.now - t0))(w)[0] })).filter((x) => x.entryCloseMs > w.now);
    const s = screen({ rows, entersInGame: true, resultType: type, C: { hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: nowMs() }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: nowMs() }) } }); clock = s.w; s.window.ARENA_WALLET_BALANCE = { arriving: 0, pending: 0 };
    const refused = () => { s.window.ARENA_JOIN = { round: s.w.joined.at(-1), state: 'refused', why: 'no game node answered' }; }; s.tick(1); assert.deepEqual(s.w.joined, ['a1'.repeat(32)], `${name}: with its lead it is joined`); refused();
    s.tick(38); seats = [['a1', need + 20], ['b2', need + 80]]; s.tap(s.mine); s.tick(8); assert.equal(s.w.joined.length, 1, `${name}: the old list holds only a round with less than its lead left`); assert.match(s.mine.textContent, type === 2 ? /too soon for an order\. The next one starts by itself/ : /closes too soon for your stake - you join the next one by yourself/);
    list = seats; s.tick(2); assert.deepEqual(s.w.joined, ['a1'.repeat(32), 'b2'.repeat(32)], `${name}: read again, the next one by itself`); refused();
    list = [['b2', need + 80], ['c3', need + 140]]; s.tick(33); s.tap(s.mine); assert.equal(s.w.joined.at(-1), 'c3'.repeat(32), `${name}: the next one at once when the list has it`); refused();
    list = []; s.tick(1); s.tap(s.mine); for (let i = 0; i < 185; i++) { list = [['d4', (s.w.now - t0) / 1000 + need - 5]]; s.tick(1); } assert.equal(s.w.joined.length, 3, `${name}: nor at the end of the wait`); assert.match(s.mine.textContent, /Tap to try again/);
  });
}
test('#6889 what else a tap waited for is not waited for longer than before: the game opens then, in a round with its lead', () => {
  const s = screen({ rows: (w) => [...row('b2'.repeat(32), 300000)(w)], entersInGame: true, resultType: 3, ready: () => ({ go: false, why: 'Your wallet is still opening' }) }); s.tick(170); assert.deepEqual(s.w.joined, []); s.tick(15); assert.deepEqual(s.w.joined, ['b2'.repeat(32)]);
});
test('a day\'s round is opened ahead once, a paid round never', () => {
  for (const day of [true, false]) {
    const s = screen({ rows: row(), C: { dayGameOf: () => day } }), ahead = [], warmed = []; s.window.ARENA_JOIN = null; s.window.ARENA_WARM_ROUND = (id) => warmed.push(id); s.window.ARENA_DAY_AHEAD = (id) => ahead.push(id); s.window.ARENA_LOBBY_ROWS = row()(s.w);
    s.box.tilePrices([s.game]); s.box.tilePrices([s.game]); assert.deepEqual(warmed, [R]); assert.deepEqual(ahead, day ? [R] : []);
  }
});
test('#5986 each game\'s rounds are read by themselves before the tap, the game with the big files last, and a tapped game ends it', async () => {
  const s = screen({ price: null }), asked = []; s.window.ARENA_LOBBY_ROWS = undefined; s.window.ARENA_HOSTED_QUIET = null; s.window.ARENA_CURVE = { verify: () => true };
  const id = (c) => c.repeat(32), of = (x) => ({ ...row()(s.w)[0], id: x, contract: { ...row()(s.w)[0].contract, gameId: U8(x) } });
  const C = s.box.ARENACLIENT; C.dayGameOf = (m) => !!m.day; C.handoffEntersInGame = (m) => !!m.inGame;
  C.fetchLobby = async (o) => { asked.push(o.preferGames[0].slice(0, 2)); return { rows: [of(o.preferGames[0]), of(id('99'))] }; };   // a seat may list another game's round too: not taken from this read
  const tiles = [{ ...s.game, id: id('b1'), nodes: ['https://a'], manifest: {} }, { ...s.game, id: id('b2'), nodes: ['https://a'], manifest: { inGame: true } }, { ...s.game, id: id('b3'), nodes: ['https://a'], manifest: { day: true } }];
  await s.box.tileRounds(tiles); assert.equal(asked.join(), 'b2,b3,b1'); assert.equal(s.window.ARENA_TILE_ROWS.map((r) => r.id.slice(0, 2)).join(), 'b2,b3,b1');
  await s.box.tileRounds(tiles); assert.equal(s.window.ARENA_TILE_ROWS.length, 3, 'a second read replaces a game\'s rows');
  let n = 0; C.fetchLobby = async (o) => { n += 1; s.window.ARENA_LOBBY_ROWS = []; return { rows: [of(o.preferGames[0])] }; }; await s.box.tileRounds(tiles); assert.equal(n, 2, 'the two small ones were asked together, the third no more');
});
test('#6941 the lists read before a tap hold the paid rounds of a federation this page knows only, as the lobby\'s own list does', async () => {
  const s = screen({ price: null }), K = 'aa'.repeat(32), X = 'bb'.repeat(32), of = (id, fed, free, stake) => ({ ...row(id)(s.w)[0], free, stakeMsat: stake, contract: { ...row()(s.w)[0].contract, ...(fed ? { federationId: U8(fed) } : {}) } });
  s.window.ARENA_LOBBY_ROWS = undefined; s.window.ARENA_HOSTED_QUIET = null; s.window.ARENA_CURVE = { verify: () => true }; const C = s.box.ARENACLIENT; C.knownFederation = (f) => (f === K ? {} : null);
  const g = { ...s.game, nodes: ['https://a'] }, read = async (rows) => { C.fetchLobby = async () => ({ rows }); await s.box.tileRounds([g]); return (s.window.ARENA_TILE_ROWS || []).map((r) => r.id.slice(0, 2)).join(); }, id = (c) => c.repeat(32);
  assert.equal(await read([of(id('01'), X, false, '50000')]), '', 'nothing of an unknown one'); assert.ok(!s.mine.dataset.stake, 'nor its price on the tile');
  assert.equal(await read([of(id('01'), X, false, '50000'), of(id('02'), K, false, '100000'), of(id('03'), X, true, '0'), of(id('04'), '00'.repeat(32), false, '100000')]), '02,03,04'); assert.equal(s.mine.dataset.stake, '100');
  assert.equal((readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8').match(/knownFederation\(f\)/g) || []).length, 1, 'one rule for both lists');
});
test('a day game whose tile runs in the frame (Orange Pill Run v4) still joins today\'s round of version 3; a staked game does not', () => {
  const OLD = '44'.repeat(32), listed = [{ id: G, manifest: { gameName: 'orange-pill-run', version: 4 } }, { id: OLD, manifest: { gameName: 'orange-pill-run', version: 3 } }];
  const v3 = (free) => (w) => [{ ...row()(w)[0], free, stakeMsat: free ? '0' : '100000', contract: { gameId: U8(OLD), protocolVersion: 42 } }];
  const s = screen({ rows: v3(true), older: OLD, games: listed, price: null, C: { dayGameOf: () => true, tileTapFree: () => true } }); s.tick(2);
  assert.deepEqual(s.w.joined, [R], s.mine.textContent);
  const paid = screen({ rows: v3(false), older: OLD, games: listed, C: { dayGameOf: () => false } }); paid.tick(3);
  assert.deepEqual(paid.w.joined, [], 'a stake is never sent to a round that would leave the tab');
});
test('#5990 the tiles\' rounds are asked of every seat the page knows by then, each once, also one the first games answer lacked', async () => {
  const s = screen({ rows: () => [] }), asked = []; s.window.ARENA_LOBBY_ROWS = undefined; s.window.ARENA_CURVE = { verify: () => true }; s.box.ARENACLIENT.fetchLobby = async (o) => { asked.push(o.nodes.join(' ')); return { rows: [] }; };
  const g = { ...s.game, nodes: ['https://a/', 'https://b'] }; s.window.ARENA_LEDGER_LOBBY = { nodes: ['https://a', 'https://b'] }; await s.box.tileRounds([g]); s.window.ARENA_LEDGER_LOBBY.nodes.push('https://c', 'https://tail/x'); s.window.ARENA_PUBLIC_ENDPOINT = (u) => (u === 'https://tail/x' ? 'https://b' : u); await s.box.tileRounds([g]);
  assert.deepEqual(asked, ['https://a https://b', 'https://a https://b https://c']);
});

// kanban #7552 (live 2026-12-24): Up or Down lists two rounds per quarter of an hour, one played and one the backup. The backup had the lower id, so it was drawn and its node's scripts came ahead
test('#7552 the round drawn ahead is the one its seats play, not the backup beside it that closes with it', () => {
  const said = (played) => [1, 2, 3].map((k) => ({ key: 'k' + k, counts: true, played })), s = screen({ entersInGame: true, resultType: 2, C: { lobbyRowNotOffered, hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: 1800000000000 }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: 1800000000000 }) } }), warmed = [];
  const at = (x, played) => ({ ...row(x.repeat(32), 600000)(s.w)[0], said: said(played) });
  s.window.ARENA_WALLET_BALANCE = { arriving: 0, pending: 0 }; s.window.ARENA_JOIN = null; s.window.ARENA_WARM_ROUND = (id) => warmed.push(id.slice(0, 2)); s.window.ARENA_LOBBY_ROWS = null;
  s.window.ARENA_TILE_ROWS = [at('1e', false), at('84', true)]; s.box.tilePrices([s.game]); assert.deepEqual(warmed, ['84']);
});

// kanban #7550 (live 2026-12-24 10:58Z): the one ask of three seats failed with the games list, and a tap before any price stood was no yes to anything
test('#7550 the price is asked of seven seats, again after 2 s while none stands, and no more once it does', async () => {
  const s = screen({ price: null }), asked = [], timers = []; let answers = false;
  s.box.AbortSignal = { timeout: () => null }; s.box.setTimeout = (f, ms) => timers.push([f, ms]);
  s.box.fetch = async (u) => { asked.push(u); if (!answers) throw new Error('timed out'); return { ok: true, json: async () => ({ rounds: u.startsWith('https://s7/') ? [] : [{ free: false, stakeMsat: '100000', game: { id: G } }] }) }; };
  const tiles = [{ ...s.game, nodes: Array.from({ length: 10 }, (_, i) => 'https://s' + i) }];
  await s.box.askPrices(tiles); assert.equal(asked.length, 7); assert.deepEqual([s.mine.dataset.stake, timers.length, timers[0]?.[1]], [undefined, 1, 2000]);
  answers = true; await timers[0][0](); assert.equal(asked[7], 'https://s7/rounds?next=1&compact=1', 'the next try begins at another seat'); assert.equal(s.mine.dataset.stake, '100', 'an answer without a round is not the one taken'); assert.equal(timers.length, 1, 'no further try');
});

test('#7550 the tap that opens a game before its price stands is answered at once and stakes nothing; the next tap is the yes', () => {
  for (const early of [false, true]) {   // early: the price reaches the tile before the checked rounds do
    let open = false; const s = screen({ price: null, rows: (w) => (open ? row()(w) : []) });   // the lobby is opened by the first tap: no second one is made here
    assert.match(s.mine.textContent, /Reading the price \u2026/); assert.equal(s.mine.classes.has('arena-tile-busy'), false, 'a tile that takes the next tap');
    assert.ok(s.mine.all().some((x) => x.attrs.role === 'progressbar' && !x.hidden), 'with its bar'); assert.deepEqual(s.w.joined, []);
    if (early) s.mine.dataset.stake = '100'; else open = true;
    s.tick(3); assert.match(s.mine.textContent, /A round costs 100 sat\. Tap to play\./); assert.deepEqual(s.w.joined, [], 'never at a price he did not see');
    s.tap(s.mine); open = true; s.tick(2); assert.deepEqual(s.w.joined, [R]);
  }
});

test('#7550 a free game without a price is not asked for again and again', async () => {
  const s = screen(), timers = []; let asked = 0;
  s.box.AbortSignal = { timeout: () => null }; s.box.setTimeout = (f, ms) => timers.push([f, ms]); s.other.dataset.stake = undefined;
  s.box.fetch = async () => { asked++; return { ok: true, json: async () => ({ rounds: [{ free: true, stakeMsat: '0', game: { id: RPS } }] }) }; };
  await s.box.askPrices([{ ...s.game, nodes: ['https://a'] }, { id: RPS, versions: [RPS], manifest: { resultType: 1, duty: [{ kind: 4 }] } }]); assert.deepEqual([asked, s.other.dataset.stake, timers.length], [1, undefined, 0], 'a day game, free: its tap stakes nothing');
});

// kanban #7557 (the owner 2026-12-24, iPad): "Tick Tock, Next Block cannot be loaded ... evaluating 't.querySelector'", and the game came all the same
test('#7557 a price for a tile that is gone throws nothing: at the start, and when the rounds come after the list was emptied', () => {
  const back = screen({ rows: row(), price: null, gone: true, store: { 'arena.tile.agreed': `${G}:100`, 'arena.tile.at': '1800000000000' } }); back.tick(2); assert.deepEqual(back.w.joined, [R], 'agreed at his tap: joined without a tile');
  let open = false; const s = screen({ price: null, rows: (w) => (open ? row()(w) : []) }); s.list.children = []; open = true; assert.doesNotThrow(() => s.tick(3)); assert.deepEqual(s.w.joined, []);
});
test('#7557 a painting of the lobby that fails does not say that the game cannot be loaded', () => {
  assert.doesNotThrow(() => { const s = screen({ rows: row(), C: { tileWords: () => { throw new Error('a word that cannot be made'); } } }); s.tick(2); assert.deepEqual(s.w.joined, [R]); });
});

test('#7557 a tap carried over a reload, the tiles drawn late: the carried price is his yes, not what the tile shows by then', () => {
  const carried = (p) => ({ 'arena.tile.agreed': `${G}:${p}`, 'arena.tile.at': '1800000000000' });
  for (const shown of ['100', '70']) {   // drawn late: the same price, or another
    const s = screen({ rows: row(), price: null, gone: true, store: carried('100') }); s.mine.dataset.stake = shown; s.list.append(s.mine); s.tick(2); assert.deepEqual(s.w.joined, [R], shown);
  }
  const other = screen({ rows: row(), price: '100', store: carried('50') }); other.tick(3); assert.deepEqual(other.w.joined, [], 'he tapped at 50: the round at 100 needs a new tap'); assert.match(other.mine.textContent, /A round costs 100 sat\. Tap to play\./);
});
test('#7557 the page\'s own tap waits until the tiles are drawn', () => {
  const s = screen(), timers = [], chosen = []; s.box.setTimeout = (f, ms) => timers.push([f, ms]); s.list.children = [];
  s.box.whenDrawn(s.game, (g) => chosen.push(g.id)); assert.deepEqual([chosen, timers[0]?.[1]], [[], 20]); timers[0][0](); assert.deepEqual(chosen, []);
  s.list.append(s.mine); timers[1][0](); assert.deepEqual(chosen, [G]); assert.equal(timers.length, 2);
  const never = screen(), t2 = []; never.box.setTimeout = (f) => t2.push(f); never.list.children = []; const got = []; never.box.whenDrawn(never.game, () => got.push(1)); for (let i = 0; i < t2.length; i++) t2[i](); assert.deepEqual([got, t2.length], [[1], 100]);
});

// a price carried over a reload is a yes to that game at that price, and only for the tap the page makes for him
test('#7557 a price carried for another game is no yes: nothing is staked, the price is said', () => {
  const s = screen({ rows: () => [] }); s.other.dataset.stake = '100'; s.tick(2); s.tap(s.other); assert.equal(s.w.reloads, 1);
  const g = screen({ rows: row(), price: null, store: { ...s.w.store } }); g.tick(3); assert.deepEqual(g.w.joined, []); assert.match(g.mine.textContent, /A round costs 100 sat\. Tap to play\./); assert.equal(g.w.store['arena.tile.agreed'], undefined, 'dropped');
});
test('#7557 the player\'s own tap on a tile drops the carried price: the tile\'s own counts', () => {
  const m = /onChoose: (\(g\) => \{ try \{ sessionStorage\.removeItem\('arena\.tile\.agreed'\)[^\n]*?g\); \}),/.exec(PAGE); assert.ok(m, 'the tile\'s own tap drops it');
  const done = [], store = { removeItem: (k) => done.push('removed ' + k) }, tiles = [{ id: G }];
  new Function('sessionStorage', 'chosen', 'tiles', 'return ' + m[1])(store, (g) => done.push('chosen ' + (g === tiles[0])), tiles)({ id: G }); assert.deepEqual(done, ['removed arena.tile.agreed', 'chosen true']);
});

// the page taps by itself after a reload: a price that has just reached the tile is one the player never saw
test('#7557 on the page\'s own tap no price on the tile is a yes, only a carried one', () => {
  const s = screen({ rows: row(), pageTap: true }); s.tick(3); assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent, /A round costs 100 sat\. Tap to play\./); s.tap(s.mine); s.tick(2); assert.deepEqual(s.w.joined, [R], 'his tap is the yes');
  const c = screen({ rows: row(), pageTap: true, store: { 'arena.tile.agreed': `${G}:100`, 'arena.tile.at': '1800000000000' } }); c.tick(2); assert.deepEqual(c.w.joined, [R]); assert.equal(c.window.ARENA_PAGE_TAP, false, 'used once');
  assert.match(PAGE, /whenDrawn\(tapFirst, \(g\) => \{ if \(!byHand\) window\.ARENA_PAGE_TAP = true; chosen\(g\); \}\)/);
});

// ---- kanban #7552: the tile gets ready the table the tap takes. Tables as [id, seconds left, how many sit]
const TABLE = 'ff'.repeat(32);
/** The page over head-to-head tables, with a wallet whose stake is ready: what the tile gets ready, or (`tap`) what the tap joins. */
function tables(at, { resultType = 3, tap = false } = {}) {
  const rows = (w) => at.map(([x, left, sits]) => { const r = row(x.repeat(32), left * 1000)(w)[0]; return { ...r, sits, contract: { ...r.contract, federationId: U8(TABLE), stakeMsat: '100000' } }; });
  let clock = null, go = false; const now = () => (clock ? clock.now : 1800000000000), warmed = [];
  const wallet = { arriving: 0, pending: 0, parts: [{ federation: TABLE, sats: 10000 }] };
  const s = screen({ rows, wallet, entersInGame: true, resultType, ready: () => ({ go, why: 'Loading' }), C: { rowSits: (r) => r.sits, hostedPick: (r, o) => H.hostedPick(r, { ...o, nowMs: now() }), hostedKinds: (r) => H.hostedKinds(r, { nowMs: now() }) } }); clock = s.w;
  s.window.ARENA_LOBBY_ROWS = rows(s.w);
  if (tap) { go = true; s.tick(2); return s.w.joined.map((id) => id.slice(0, 2)); }
  s.window.ARENA_JOIN = null; s.window.ARENA_WARM_ROUND = (id) => warmed.push(id.slice(0, 2)); s.box.tilePrices([s.game]); s.box.tilePrices([s.game]);
  return warmed;
}
test('#7552 one player waits at the second table: the tile gets ready the table the tap takes', () => {
  const at = [['a1', 53, 0], ['b2', 113, 1], ['c3', 173, 0]];
  assert.deepEqual(tables(at, { tap: true }), ['b2']);
  assert.equal(tables(at)[0], 'b2');
});
test('#7552 a full table is never got ready, not even by the pick ahead', () => {
  assert.deepEqual(tables([['a1', 133, 2], ['b2', 193, 2], ['c3', 253, 0]]), ['c3']);
  assert.deepEqual(tables([['a1', 133, 0], ['b2', 173, 2], ['c3', 263, 0]]), ['a1', 'c3']);
});
test('#7552 a market\'s pick asks for no table: the soonest rounds as before', () => {
  assert.deepEqual(tables([['a1', 53, 0], ['b2', 113, 1], ['c3', 173, 2]], { resultType: 2 }), ['a1', 'b2']);
});
