// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6128, the owner 2026-12-22: a loading screen of its own, with a progress bar and MB/s. Nothing is loaded before the tap; after it, while
// Next Block's files come, a layer over the lobby says how far and how fast, and the game starts by itself when they are there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as H from '../src/handoff.js';
import { loadGame, loadRound, loadsFirst, loadWords, loadNumbers, loadCame, loadScreen, LOAD_SIZE_MS } from '../src/game-prefetch.js';

const hex = (c) => c.repeat(64), G = hex('1'), RPS = hex('2'), R = hex('a'), SEAT = 'https://s';
const asset = (c) => `/asset/${hex(c)}`;
const HTML = `<script src="${asset('a')}"></script><script>const C={"build":{"loader":"${asset('c')}","framework":"${asset('d')}","code":"${asset('e')}","data":"${asset('f')}"}}</script>`;
const MB = 1e6;
/** The files' sizes: the big load is c, d, e, f; the seat's scripts after it are a and d. 24.0 MB in all. */
const SIZES = { a: 0.1 * MB, c: 0.1 * MB, d: 0.4 * MB, e: 10 * MB, f: 13 * MB };
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((ok) => setImmediate(ok)); };

/** A seat whose files come when the test says so. `head`: 'ok' | 'fail' | 'hang'. */
function seat({ head = 'ok', cached = false } = {}) {
  const s = { asked: [], open: new Map(), aborted: 0 };
  s.fetcher = async (url, i) => {
    s.asked.push(`${i.method || 'GET'} ${url.includes('/hosting/') ? 'list' : url.slice(-1)}`);
    if (url.includes('/hosting/client')) return new Response(HTML);
    const n = SIZES[url.slice(-1)];
    if (i.method === 'HEAD') {
      if (head === 'fail') throw new TypeError('Failed to fetch');
      if (head === 'hang') return new Promise((ok, no) => i.signal.addEventListener('abort', () => { s.aborted += 1; no(new Error('aborted')); }));
      return new Response(null, { headers: { 'content-length': String(n) } });
    }
    if (cached) return new Response(new Uint8Array(n), { headers: { 'content-length': String(n) } });
    return new Response(new ReadableStream({ start(c) { s.open.set(url, { c, left: n }); } }), { headers: { 'content-length': String(n) } });
  };
  /** Sends `bytes` of the files being read, in their order. */
  s.send = async (bytes) => {
    for (let left = bytes; left > 0;) {
      await flush();
      const [url, f] = [...s.open][0] || []; if (!f) return;
      const k = Math.min(left, f.left); f.c.enqueue(new Uint8Array(k)); f.left -= k; left -= k;
      if (!f.left) { f.c.close(); s.open.delete(url); }
    }
    await flush();
  };
  return s;
}

// ---- the screen, over the page's own lobby

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, a); return PAGE.slice(i, PAGE.indexOf(b, i)); };

function el(tag = 'div') {
  const e = { tag, children: [], attrs: {}, dataset: {}, style: {}, on: {}, parent: null, hidden: false, _t: '',
    classes: new Set(), classList: { add: (c) => e.classes.add(c), remove: (c) => e.classes.delete(c), contains: (c) => e.classes.has(c), toggle: (c, on) => { const v = on === undefined ? !e.classes.has(c) : on; v ? e.classes.add(c) : e.classes.delete(c); } },
    set className(v) { e.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => e.classes.add(c)); }, get className() { return [...e.classes].join(' '); },
    get textContent() { return e._t + e.children.map((c) => c.textContent).join(''); }, set textContent(v) { e._t = String(v); e.children = []; },
    get firstChild() { return e.children[0]; }, get lastChild() { return e.children.at(-1); }, setAttribute: (k, v) => { e.attrs[k] = String(v); }, removeAttribute: (k) => { delete e.attrs[k]; }, getAttribute: (k) => e.attrs[k] ?? null,
    append: (...xs) => { for (const x of xs) { x.parent = e; e.children.push(x); } }, remove: () => { e.parent.children = e.parent.children.filter((x) => x !== e); },
    all: () => e.children.flatMap((c) => [c, ...c.all()]), querySelector: (q) => e.querySelectorAll(q)[0] || null,
    querySelectorAll: (q) => e.all().filter((x) => q.split(' ').at(-1).split('.').every((p, i) => (i === 0 ? !p || x.tag === p : x.classes.has(p)))),
    closest: () => (e.classes.has('tile') ? e : null), addEventListener: (k, f) => { (e.on[k] ||= []).push(f); } };
  return e;
}
/** The games screen and the page's own lobby behind the first tile, with arena-client's own load and screen. */
function lobby({ version = 15, gameName = 'nextblock', server = seat(), loads = new Map(), round = null, pick = (rs) => rs[0] || null } = {}) {
  const games = el(), list = el(); games.append(el('h2'), list); list.className = 'list'; const why = el(); why.className = 'why'; games.append(why);
  const tile = (id) => { const t = el('button'); t.className = 'tile game'; t.dataset.game = id; list.append(t); return t; }; const mine = tile(G), other = tile(RPS); mine.dataset.stake = '100';
  const logo = el(); logo.className = 'logo'; const pic = el('img'); pic.src = 'https://s/icon.png'; logo.append(pic); mine.append(logo);
  const w = { now: 1800000000000, joined: [], ticks: [], screen: new Set(), reloads: 0 };
  const document = { getElementById: (id) => (id === 'arena-games' ? games : null), createElement: el, querySelectorAll: () => [mine, other], body: el() };
  const rounds = new Map();
  const C = { ...H, toHex: (u) => Buffer.from(u).toString('hex'), handoffEntersInGame: () => false, roundTakesStake: null, hostedEntryLead: null, hostedPick: pick, lobbyStakeSats: (r) => (r.free ? 0 : Number(r.stakeMsat) / 1000), handoffReturned: () => false,
    loadsFirst, loadWords, takesAstc: () => false,
    loadRound: round || ((o) => loadRound({ right: null, ...o, fetcher: server.fetcher, rounds, loads })),
    loadScreen: (o) => loadScreen({ ...o, doc: document, now: () => w.now, every: (f) => { w.screen.add(f); return f; }, stop: (f) => w.screen.delete(f) }) };
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HOSTED_QUIET: G, ARENA_GAME_FAMILY: [], ARENA_LOBBY_ROWS: [], ARENA_JOIN: null, ARENA_HOSTED_READY: () => ({ go: true, why: '' }), ARENA_PAID_PICK: (id) => ({ id, why: '' }),
    ARENA_GAMES_FULL: [{ id: G, manifest: { gameName, version } }], ARENA_HOSTED_COMMITTEE: async () => [], ARENA_HOSTERS_OF: async () => [{ origin: SEAT }],
    ARENA_LOBBY_ACT: { join: (id) => { w.joined.push(id); window.ARENA_JOIN = { round: id, state: 'joining', stage: '' }; } }, ArenaText: { say: (e, t) => { if (e) e.textContent = t; } }, addEventListener: (k, f) => { if (k === 'pageshow') w.shown = f; } };
  const box = { window, document, ARENACLIENT: C, rowHosted: () => true, console: { log() {}, warn() {} }, Date: { now: () => w.now }, setInterval: (f) => { w.ticks.push(f); return 1; }, clearInterval() {}, setTimeout: (f) => f(), URLSearchParams, Promise, Uint8Array, Set, Map, JSON, Math, Number, String, Object, Array, BigInt, Event: class {},
    location: { search: '?game=x', pathname: '/site/', origin: SEAT, hash: '', reload: () => { w.reloads += 1; } }, history: { replaceState() {}, state: null }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  box.globalThis = box; vm.createContext(box);
  vm.runInContext(cut('    function tileOf(game) {', '    function hostedGameLobby(game) {') + cut('    function hostedGameLobby(game) {', '    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;') + '\nthis.go = hostedGameLobby;', box);
  const set = () => { window.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: w.now + 90000, startTimeMs: w.now + 95000, contract: { gameId: Uint8Array.from(Buffer.from(G, 'hex')), protocolVersion: 42 }, raw: {} }]; };
  set(); box.go({ id: G, name: gameName, title: 'Tick Tock, Next Block', versions: [G], manifest: { gameName, version, requiredProtocolVersion: 40, resultType: 1 } });
  const layer = () => document.body.children.find((x) => x.classes.has('arena-load')) || null;
  const one = (cls) => layer().all().find((x) => x.classes.has(cls));
  /** `ms` of the page's time: the screen's timer every 200 ms, the lobby's paint every second. */
  const run = async (ms) => { for (let i = 0; i < ms; i += 200) { await flush(); w.now += 200; set(); for (const f of [...w.screen]) f(); if ((w.now / 200) % 5 === 0) w.ticks.forEach((f) => f()); await flush(); } };
  const paint = () => w.ticks.forEach((f) => f());
  return { paint, set, w, window, mine, other, games, document, server, layer, one, run, tap: (t) => (games.on.click || []).forEach((f) => f({ target: t })),
    text: () => (layer() ? layer().textContent : ''), back: () => one('arena-load-back').onclick() };
}


const pressable = (s) => !!s.layer() && !s.one('arena-load-back').hidden;
test('control: the screen timer first, then nothing to press', async () => {
  const s = lobby(); await s.run(1000); assert.ok(pressable(s)); await s.server.send(30 * MB);
  s.w.now += 200; s.set(); for (const f of [...s.w.screen]) f(); assert.deepEqual(s.w.joined, [R]); assert.equal(pressable(s), false);
});
test('critic: the page paint (1 s) comes before the screen timer (0.2 s): no Back once the stake went out', async () => {
  const s = lobby(); await s.run(1000); assert.ok(pressable(s)); await s.server.send(30 * MB);
  s.w.now += 100; s.set(); s.paint(); assert.deepEqual(s.w.joined, [R]);
  assert.equal(pressable(s), false, 'staked, and the button that says nothing is staked is still on the screen');
});
test('#7557 no Back between the stake\'s start and the first word of its join, whatever the join says or does not say', async () => {
  const s = lobby(); await s.run(1000); s.window.ARENA_LOBBY_ACT.join = (id) => { s.w.joined.push(id); assert.equal(pressable(s), false, 'at the very start'); };   // a join that sets nothing yet
  await s.server.send(30 * MB); await s.run(3000); assert.deepEqual(s.w.joined, [R]); assert.ok(s.layer()); assert.equal(pressable(s), false);
});
test('critic: a tap on the tile while the stake is on its way joins no second time', async () => {
  const s = lobby(); await s.run(1000); await s.server.send(30 * MB);
  s.w.now += 100; s.set(); s.paint(); s.tap(s.mine); await s.run(200); assert.equal(s.w.joined.length, 1);
});
test('#7667 a round without the seat the files come from is left for the next one, whose start is told, and the loader hears which seats the next rounds have', async () => {
  const asked = [], files = { ready: false, out: true, words: '', load: { ready: false, count: 4, files: 1, bytes: 8e6 } }, good = { ready: true, filesFrom: SEAT, host: SEAT, againMs: 1 }, B = 'bb'.repeat(32), C = 'cc'.repeat(32), A = 'ab'.repeat(32);
  let there = false; const s = lobby({ pick: H.hostedPick, round: (o) => { asked.push([o.roundId, o.later()]); return o.roundId !== B ? files : there ? good : { ready: false, load: files.load, words: '' }; } });
  const row = (id, ms, keys, more = {}) => ({ ...s.window.ARENA_LOBBY_ROWS[0], id, joinable: true, entryCloseMs: s.w.now + ms, startTimeMs: s.w.now + ms + 5000, said: [{ counts: false, committee: { game: ['EVIL'] } }, { counts: true, committee: { game: keys } }], ...more });
  const rows = [row(A, 90000, ['A1']), row(B, 180000, ['A2', 'A3'])]; s.window.ARENA_LOBBY_UNOFFERED = [{ id: C, why: 'not seated', row: row(C, 270000, ['A3'], { joinable: false }) }];
  asked.length = 0; for (let i = 0; i < 3; i++) { s.window.ARENA_LOBBY_ROWS = rows; s.paint(); await flush(); }
  assert.deepEqual(JSON.parse(JSON.stringify(asked[0])), [A, [['a2', 'a3'], ['a3']]]); assert.deepEqual(asked.slice(1).map((x) => x[0]), [B, B]); assert.deepEqual(s.w.joined, []);
  there = true; s.window.ARENA_LOBBY_ROWS = rows; s.paint(); assert.deepEqual(s.w.joined, [B]);
});
