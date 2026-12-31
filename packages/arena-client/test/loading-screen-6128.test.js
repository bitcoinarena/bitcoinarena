// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6128, the owner 2026-12-22: a loading screen of its own, with a progress bar and MB/s. Nothing is loaded before the tap; after it, while
// Next Block's files come, a layer over the lobby says how far and how fast, and the game starts by itself when they are there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { STAKE_FIND_MS, refusalParts, stakesOf, stakeWords } from '../src/stakes.js';
import * as H from '../src/handoff.js';
import * as L from '../src/lobby.js';
import { loadGame, loadRound, loadsFirst, loadWords, loadNumbers, loadCame, loadScreen, loadStartWords, LOAD_SIZE_MS } from '../src/game-prefetch.js';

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

// ---- the numbers

const rows = (...of) => of.map(([path, size, got = 0, done = false]) => ({ path, size, got, done }));
const state = (r, after = [], more = {}) => ({ big: null, load: { rows: r, after, asking: false, ...more } });

test('#6128 percent, MB of MB and the speed as the mean of the last 5 s', () => {
  const st = state(rows(['x', 10 * MB, 10 * MB, true], ['y', 30 * MB, 2 * MB]));
  const samples = [[0, 0], [1000, 9 * MB], [2000, 9 * MB], [6000, 12 * MB]];   // the last 5 s: from 1000 ms on, 3 MB
  const n = loadNumbers(st, samples);
  assert.equal(n.percent, 30); assert.equal(n.doneMB, 12); assert.equal(n.totalMB, 40);
  assert.equal(n.mbPerS, 0.6); assert.equal(n.secondsLeft, Math.ceil(28 / 0.6));
});
test('#6128 no byte for 5 s: speed 0 and no time left', () => {
  const n = loadNumbers(state(rows(['x', 10 * MB, 4 * MB])), [[0, 4 * MB], [1000, 4 * MB], [7000, 4 * MB]]);
  assert.equal(n.mbPerS, 0); assert.equal(n.secondsLeft, null); assert.equal(n.percent, 40);
  assert.equal(loadNumbers(state([]), []).mbPerS, 0); assert.equal(loadNumbers(null).percent, 0); assert.equal(loadNumbers({ big: null, load: null }).totalMB, null);
});
test('#6128 no total while a size is missing; the bar stands while the sizes are asked, then goes by the files', () => {
  const r = rows(['x', 2 * MB, 2 * MB, true], ['y', 0, 1 * MB], ['z', 2 * MB, 0]);
  const asking = loadNumbers(state(r, [], { asking: true }), [[0, 0], [1000, 3 * MB]]);
  assert.equal(asking.percent, 0); assert.equal(asking.totalMB, null); assert.equal(asking.doneMB, 3); assert.equal(asking.secondsLeft, null); assert.equal(asking.mbPerS, 3);
  const given = loadNumbers(state(r), []);
  assert.equal(given.totalMB, null); assert.ok(Math.abs(given.percent - 100 / 3) < 1e-9, 'the unsized file weighs as much as the others');
});
test('#6128 a packed answer reads longer than its size: never more than the whole of a file, and the bar never goes back', () => {
  const st = state(rows(['x', 1 * MB, 3 * MB], ['y', 1 * MB]));
  const n = loadNumbers(st, []); assert.equal(n.percent, 50); assert.equal(n.doneMB, 1);
  assert.equal(loadNumbers(st, [], 70).percent, 70, 'what was shown before stays');
  assert.equal(loadNumbers(state(rows(['x', 1 * MB, 1 * MB, true])), [], 0).percent, 100);
});
test('#6128 both loads of a round are one bar: the seat\'s scripts are its last part', () => {
  const after = [{ path: 'a', size: 2 * MB }], big = { rows: rows(['x', 8 * MB, 8 * MB, true]), after, asking: false, came: 8 * MB };
  const first = loadNumbers({ big: null, load: big }); assert.equal(first.percent, 80); assert.equal(first.totalMB, 10);
  // the second load before its own sizes came: the size the first one asked stands
  const scripts = { rows: rows(['a', 0, 1 * MB]), after: [], asking: true, came: 1 * MB };
  const second = loadNumbers({ big, load: scripts }, [], first.percent);
  assert.equal(second.percent, 90); assert.equal(second.totalMB, 10); assert.equal(second.doneMB, 9); assert.equal(loadCame({ big, load: scripts }), 9 * MB); assert.equal(loadCame({ big, load: big }), 8 * MB);
});

// ---- the sizes beside the download

for (const head of ['fail', 'hang']) {
  test(`#6128 a HEAD that ${head === 'fail' ? 'fails' : 'hangs'} delays and breaks nothing`, async () => {
    const s = seat({ head }), loads = new Map();
    const l = loadGame({ right: null, seat: SEAT, gameId: G, loads, fetcher: s.fetcher, sizeMs: 50, known: new Map() });
    await flush(); assert.ok(s.asked.includes('GET c'), 'the first file is asked for at once');
    assert.ok(s.asked.indexOf('GET c') < s.asked.findIndex((x) => x.startsWith('HEAD')), 'and before any size');
    await s.send(23.5 * MB); await l.promise;
    assert.equal(l.ready, true); assert.equal(l.bytes, 23.5 * MB); assert.equal(l.tries, 0);
    await new Promise((ok) => setTimeout(ok, 80));
    assert.equal(l.asking, false); if (head === 'hang') assert.equal(s.aborted, 4, 'each size is given up after its limit');
    assert.equal(LOAD_SIZE_MS, 4000);
  });
}
test('#6128 the sizes of all files, the scripts after them too, are known before the first file is there', async () => {
  const s = seat(), l = loadGame({ right: null, seat: SEAT, gameId: G, loads: new Map(), fetcher: s.fetcher, known: new Map() });
  await flush();
  assert.deepEqual(s.asked.filter((x) => x.startsWith('HEAD')).sort(), ['HEAD a', 'HEAD d', 'HEAD e', 'HEAD f'], 'the one that is being read names its own');
  assert.equal(loadNumbers({ big: null, load: l }).totalMB, 24); assert.equal(l.came, 0);
  await s.send(23.5 * MB); await l.promise; assert.equal(l.came, 23.5 * MB);
});
test('#6128 a packed answer and a file cut on its way: what is shown never passes the size and never falls', async () => {
  let cut = true; const seen = [];
  const fetcher = async (url, i) => {
    if (url.includes('/hosting/client')) return new Response(HTML);
    if (i.method === 'HEAD') return new Response(null, { headers: { 'content-length': '4' } });
    const first = cut && url.endsWith(hex('c'));
    if (!first) return new Response(new Uint8Array(9), { headers: { 'content-length': '4' } });   // unpacked: longer than the size
    cut = false; return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); }, pull(c) { c.error(new TypeError('network')); } }), { headers: { 'content-length': '4' } });
  };
  const l = loadGame({ right: null, seat: SEAT, gameId: G, loads: new Map(), fetcher, retryMs: 20, known: new Map() });
  for (let i = 0; i < 20 && !l.ready; i++) { seen.push(l.rows[0] ? l.rows[0].got : 0); await new Promise((ok) => setTimeout(ok, 3)); }
  await l.promise;
  assert.equal(l.tries, 1); assert.ok(seen.includes(3), 'seen while cut: ' + seen.join()); assert.ok(seen.every((x, i) => x <= 4 && (!i || x >= seen[i - 1])), seen.join());
  assert.deepEqual(l.rows.map((r) => r.got), [4, 4, 4, 4]);
});
test('#6128 a round\'s two loads count into one bar that only goes on', async () => {
  const s = seat(), st = loadRound({ right: null, roundId: 'r', gameId: G, here: SEAT, hosters: async () => [{ origin: SEAT }], fetcher: s.fetcher, rounds: new Map(), loads: new Map(), known: new Map() });
  let shown = 0; const seen = [];
  for (let i = 0; i < 50 && !st.ready; i++) {
    await s.send(0.5 * MB);
    const n = loadNumbers(st, [], shown); assert.ok(n.percent >= shown); shown = n.percent;
    seen.push(Math.floor(n.percent)); if (st.big && !st.ready) assert.equal(n.totalMB, 24);
  }
  assert.equal(st.ready, true); assert.equal(st.big.ready, true); assert.equal(loadNumbers({ big: st.big, load: null }).totalMB, 24);
  assert.ok(seen.some((p) => p >= 90 && p < 100), 'the big files are not yet the whole: ' + seen.join()); assert.equal(seen.at(-1), 100);
});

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
function lobby({ kept = {}, open = true, price = '100', version = 15, gameName = 'nextblock', server = seat(), loads = new Map(), round = null, listed = null, client = {}, win = {}, by = null } = {}) {
  const games = el(), list = el(); games.append(el('h2'), list); list.className = 'list'; const why = el(); why.className = 'why'; games.append(why);
  const tile = (id) => { const t = el('button'); t.className = 'tile game'; t.dataset.game = id; list.append(t); return t; }; const mine = tile(G), other = tile(RPS); if (price) mine.dataset.stake = price;
  const logo = el(); logo.className = 'logo'; const pic = el('img'); pic.src = 'https://s/icon.png'; logo.append(pic); mine.append(logo);
  const w = { now: 1800000000000, joined: [], ticks: [], screen: new Set(), reloads: 0 };
  const document = { getElementById: (id) => (id === 'arena-games' ? games : null), createElement: el, querySelectorAll: () => [mine, other], body: el() };
  const rounds = new Map(), known = new Map();
  const C = { ...H, toHex: (u) => Buffer.from(u).toString('hex'), handoffEntersInGame: () => false, roundTakesStake: null, hostedEntryLead: null, hostedPick: (rs) => rs[0] || null, handoffReturned: () => false,
    loadsFirst, loadWords, takesAstc: () => false,
    loadRound: round || ((o) => loadRound({ right: null, ...o, fetcher: server.fetcher, rounds, loads, known })),
    loadScreen: (o) => loadScreen({ ...o, doc: document, now: () => w.now, every: (f) => { w.screen.add(f); return f; }, stop: (f) => w.screen.delete(f) }), ...client };
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HOSTED_QUIET: G, ARENA_GAME_FAMILY: [], ARENA_LOBBY_ROWS: [], ARENA_JOIN: null, ARENA_HOSTED_READY: () => ({ go: true, why: '' }), ARENA_PAID_PICK: (id) => ({ id, why: '' }),
    ARENA_GAMES_FULL: [{ id: G, manifest: { gameName, version } }], ARENA_HOSTED_COMMITTEE: async () => [], ARENA_HOSTERS_OF: async () => [{ origin: SEAT }],
    ARENA_LOBBY_ACT: { join: (id) => { w.joined.push(id); window.ARENA_JOIN = { round: id, state: 'joining', stage: '' }; } }, ArenaText: { say: (e, t) => { if (e) e.textContent = t; } }, addEventListener: (k, f) => { if (k === 'pageshow') w.shown = f; }, ...win };
  const box = { window, document, ARENACLIENT: C, rowHosted: () => true, console: { log() {}, warn() {}, error: (m) => { throw new Error(m); } }, Date: { now: () => w.now }, setInterval: (f) => { w.ticks.push(f); return 1; }, clearInterval() {}, setTimeout: (f) => f(), URLSearchParams, Promise, Uint8Array, Set, Map, JSON, Math, Number, String, Object, Array, BigInt, Event: class {},
    location: { search: '?game=x', pathname: '/site/', origin: SEAT, hash: '', reload: () => { w.reloads += 1; } }, history: { replaceState() {}, state: null }, sessionStorage: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} } };
  box.globalThis = box; vm.createContext(box);
  vm.runInContext(cut('    function tileOf(game) {', '    function hostedGameLobby(game) {') + cut('    function hostedGameLobby(game) {', '    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;') + '\nthis.go = hostedGameLobby;', box);
  const set = () => { if (!open) return; if (listed) { window.ARENA_LOBBY_ROWS = listed(); return; } window.ARENA_LOBBY_ROWS = [{ id: R, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: w.now + 90000, startTimeMs: w.now + 95000, contract: { gameId: Uint8Array.from(Buffer.from(G, 'hex')), protocolVersion: 42 }, raw: {} }]; };
  set(); const go = () => box.go({ id: G, name: gameName, title: 'Tick Tock, Next Block', versions: [G], manifest: { gameName, version, requiredProtocolVersion: 40, resultType: 1 } }); if (by) by(box, go); else go();
  const layer = () => document.body.children.find((x) => x.classes.has('arena-load')) || null;
  const one = (cls) => layer().all().find((x) => x.classes.has(cls));
  /** `ms` of the page's time: the screen's timer every 200 ms, the lobby's paint every second. */
  const run = async (ms) => { for (let i = 0; i < ms; i += 200) { await flush(); w.now += 200; set(); for (const f of [...w.screen]) f(); if ((w.now / 200) % 5 === 0) w.ticks.forEach((f) => f()); await flush(); } };
  return { w, window, mine, other, games, document, server, layer, one, run, tap: (t) => (games.on.click || []).forEach((f) => f({ target: t })),
    text: () => (layer() ? layer().textContent : ''), back: () => one('arena-load-back').onclick() };
}

test('#6128 the screen comes after the tap, shows how far and how fast, and the game starts by itself', async () => {
  const s = lobby(); const box = s.layer(); assert.ok(box, 'from the tap on (kanban #7557)');
  await s.run(600); assert.equal(s.layer(), box, 'the same one');
  assert.equal(box.getAttribute('role'), 'dialog'); assert.match(s.text(), /Tick Tock, Next Block/); assert.equal(box.all().find((x) => x.tag === 'img' ).src, 'https://s/icon.png');
  assert.match(s.text(), /You join and pay 100 sat when it is loaded\./);
  for (let i = 0; i < 10; i++) { await s.server.send(0.8 * MB); await s.run(1000); }
  const bar = s.one('arena-load-bar');
  assert.equal(bar.getAttribute('role'), 'progressbar'); assert.equal(bar.getAttribute('aria-valuenow'), '29'); assert.equal(bar.getAttribute('aria-valuemax'), '100'); assert.equal(bar.firstChild.style.width, '29.3%', 'a third of the files, which have 4 to 80 %');
  assert.equal(s.one('arena-load-mb').textContent, '8.0 of 24.0 MB'); assert.equal(s.one('arena-load-speed').textContent, '0.8 MB/s'); assert.equal(s.one('arena-load-left').textContent, 'about 20 s left');
  assert.equal(s.one('arena-load-said').textContent, ''); assert.equal(s.one('arena-load-said').getAttribute('role'), 'status');
  assert.deepEqual(box.all().filter((x) => x.tag === 'button').map((x) => x.textContent), ['Back to the games']);
  await s.run(6000);
  assert.equal(s.one('arena-load-speed').textContent, '0.0 MB/s'); assert.equal(s.one('arena-load-left').textContent, '');
  assert.equal(s.one('arena-load-said').textContent, 'No data is coming at the moment, still trying.');
  await s.server.send(0.4 * MB); await s.run(200); assert.equal(s.one('arena-load-said').textContent, ''); assert.deepEqual(s.w.joined, []);
  await s.server.send(16 * MB); await s.run(400);
  assert.deepEqual(s.w.joined, [R], 'the start goes on by itself'); assert.equal(s.layer(), box, 'under the same screen');
  await s.run(3000); assert.equal(s.layer(), box); assert.deepEqual(s.w.joined, [R]);
});
test('#7557 files the browser holds already: the same screen from the tap on, and the game starts', async () => {
  const s = lobby({ server: seat({ cached: true }) }), box = s.layer(); assert.ok(box);
  for (let i = 0; i < 10; i++) { await s.run(200); assert.equal(s.layer(), box); }
  assert.deepEqual(s.w.joined, [R]); assert.ok(at(s) >= 80);
});
/** Where the bar stands, in per cent. */
const at = (s) => parseFloat(s.one('arena-load-bar').firstChild.style.width);
test('#7557 one screen from the tap until the game: paying, entering and opening are said on it, the lobby is never seen and the bar never goes back', async () => {
  const s = lobby(), box = s.layer(), bars = [], look = () => { assert.equal(s.layer(), box); bars.push(at(s)); };
  for (let i = 0; i < 6; i++) { await s.server.send(5 * MB); await s.run(400); look(); }
  assert.deepEqual(s.w.joined, [R]); await s.run(1000); look(); assert.equal(s.one('arena-load-nums').hidden, true); assert.match(s.text(), /Your stake: 100 sat\./); assert.doesNotMatch(s.text(), /when it is loaded/);
  s.window.ARENA_ROUND_DRAWN = new Set([R]); await s.run(1000); look(); assert.match(s.text(), /Entering the round/);
  s.window.ARENA_JOIN.lockWait = 'Paying your stake \u2026'; await s.run(1000); look(); assert.match(s.text(), /Paying your stake/); s.window.ARENA_JOIN.lockWait = null;
  s.window.ARENA_JOIN.state = 'hosted'; s.window.ARENA_JOIN.stage = 'hosted by node a'; await s.run(1000); look(); assert.match(s.text(), /Opening the game/);
  assert.ok(bars.every((x, i) => !i || x >= bars[i - 1]), bars.join()); assert.ok(bars.at(-1) < 100); assert.equal(s.one('arena-load-back').hidden, true);
});
test('#7557 a refusal is said on the screen with the way back; Back only closes it, the tile goes on saying it, and a new tap opens the screen again', async () => {
  const s = lobby({ server: seat({ cached: true }) }); await s.run(1000); assert.deepEqual(s.w.joined, [R]);
  Object.assign(s.window.ARENA_JOIN, { state: 'refused', why: 'the round is closed for entry', locked: true, entry: 'no' }); await s.run(1000);
  assert.match(s.text(), /Your stake comes back to your wallet by itself/); assert.doesNotMatch(s.text(), /Tap to/); assert.equal(s.one('arena-load-back').hidden, false); assert.equal(s.one('arena-load-bar').hidden, true);
  s.back(); assert.equal(s.layer(), null); await s.run(3000); assert.equal(s.layer(), null, 'it does not come again by itself'); assert.match(s.mine.textContent, /comes back to your wallet by itself.*Tap to play the next round/);
  s.window.ARENA_JOIN = null; s.tap(s.mine); await s.run(1000); assert.ok(s.layer()); assert.deepEqual(s.w.joined, [R, R]);
});
test('#7557 a wait before the stake (the wallet, no round yet) stands on the screen, and Back gives the tap up', async () => {
  const s = lobby({ server: seat({ cached: true }) }); s.window.ARENA_HOSTED_READY = () => ({ go: false, why: 'Your wallet is still opening.' }); await s.run(1000);
  assert.match(s.text(), /Your wallet is still opening\./); assert.equal(s.one('arena-load-back').hidden, false); assert.match(s.text(), /You join and pay 100 sat/);
  s.back(); s.window.ARENA_HOSTED_READY = () => ({ go: true, why: '' }); await s.run(3000); assert.deepEqual(s.w.joined, []); assert.equal(s.layer(), null);
});
test('#7557 a join that says the same for 45 s: a button shows the games, says that the entry goes on, and stops nothing', async () => {
  const s = lobby({ server: seat({ cached: true }) }); await s.run(1000); assert.equal(s.one('arena-load-back').hidden, true); await s.run(40000); assert.equal(s.one('arena-load-back').hidden, true);
  await s.run(8000); assert.equal(s.one('arena-load-back').hidden, false);
  assert.equal(s.one('arena-load-back').textContent, 'Show the games', 'not the words that gave the tap up'); assert.match(s.text(), /Your entry goes on/); const j = s.window.ARENA_JOIN; s.back(); await s.run(2000);
  assert.equal(s.layer(), null); assert.equal(s.window.ARENA_JOIN, j); assert.equal(s.mine.classes.has('arena-tile-busy'), true, 'the tile goes on'); assert.deepEqual(s.w.joined, [R]);
});
test('#7557 a price the player has not seen is asked on the tile, with no screen over it', async () => {
  const s = lobby({ price: null }); await s.run(3000); assert.equal(s.layer(), null); assert.match(s.mine.textContent, /A round costs 100 sat\. Tap to play\./); assert.deepEqual(s.w.joined, []);
});
test('#7557 all files here and not ready yet (they are read once more): the screen says what is done', async () => {
  const st = { ready: false, load: { rows: [{ path: 'a', size: 5, got: 5, done: true }], came: 5 }, big: null, why: '' }, s = lobby({ round: () => st });
  await s.run(1000); assert.match(s.text(), /Checking the game\u2019s files/); assert.deepEqual(s.w.joined, []);
});
test('#7557 before the rounds are read the screen names the price the player said yes to, not another one the tile has got since', async () => {
  const s = lobby({ open: false, price: '70', kept: { 'arena.tile.agreed': `${G}:100`, 'arena.tile.at': '1800000000000' } }); await s.run(1000);
  assert.match(s.text(), /You join and pay 100 sat/); assert.deepEqual(s.w.joined, []);
});
test('#7557 the page given back out of the browser\'s memory has no screen left over it', async () => {
  const s = lobby({ server: seat({ cached: true }) }); await s.run(1000); s.window.ARENA_JOIN.state = 'hosted'; await s.run(1000); assert.ok(s.layer());
  s.w.shown({ persisted: false }); assert.ok(s.layer()); s.w.shown({ persisted: true }); assert.equal(s.layer(), null); await s.run(3000); assert.equal(s.layer(), null);
});
test('#6128 Back to the games: nothing is staked, also when the files are there a second later; a new tap starts again', async () => {
  const s = lobby(); await s.run(600); await s.server.send(5 * MB); await s.run(1000); assert.ok(s.layer());
  s.back(); assert.equal(s.layer(), null); assert.equal(s.w.screen.size, 0);
  assert.equal(s.mine.classes.has('arena-tile-busy'), false); assert.doesNotMatch(s.mine.textContent, /Loading|Finding|Checking/);
  await s.run(1000); await s.server.send(30 * MB); await s.run(5000);
  assert.deepEqual(s.w.joined, []); assert.equal(s.layer(), null); assert.doesNotMatch(s.mine.textContent, /Loading|Finding|Checking/);
  s.tap(s.mine); await s.run(600); assert.deepEqual(s.w.joined, [R], 'the files were kept: the new tap joins');
});
test('#6128 after Back a new tap on a load still running shows the screen again, and another tile still opens its game', async () => {
  const s = lobby(); await s.run(600); await s.server.send(12 * MB); await s.run(1000); s.back();
  await s.run(2000); assert.equal(s.layer(), null); s.tap(s.mine); await s.run(600);
  assert.ok(s.layer()); assert.equal(s.one('arena-load-mb').textContent, '12.0 of 24.0 MB', 'what was read stays read');
  s.back(); s.tap(s.other); assert.equal(s.w.reloads, 1); await s.server.send(30 * MB); await s.run(3000); assert.deepEqual(s.w.joined, []);
});
test('#6128 a version that fetches its files itself, and another game, never show it', async () => {
  for (const o of [{ version: 14 }, { gameName: 'rock-paper-scissors', version: 20 }]) {
    const s = lobby(o); await s.run(2000); assert.equal(s.layer(), null); assert.equal(s.w.screen.size, 0); assert.deepEqual(s.w.joined, [R]); assert.equal(s.server.asked.length, 0);
  }
});
test('#6128 files that cannot be loaded: the screen says why, and the tile after it', async () => {
  const st = { ready: false, load: null, big: null, why: '' };
  const s = lobby({ round: () => st }); await s.run(1000); assert.ok(s.layer()); assert.match(s.text(), /0\.0 MB0\.0 MB\/s/);
  st.why = 'This browser does not keep the game\'s files.'; await s.run(400);
  assert.match(s.text(), /does not keep the game's files\.Back to the games$/); s.back(); assert.equal(s.layer(), null); assert.match(s.mine.textContent, /does not keep the game's files\. Tap to try again\./); assert.equal(s.mine.classes.has('arena-tile-busy'), false);
  assert.deepEqual(s.w.joined, []); assert.equal(s.w.screen.size, 0);
});
test('#6128 the look is in the page\'s own style block, safe areas and all, and the bundle hands the screen out', () => {
  const css = cut('    #arena-load {', '\n</style>');
  for (const side of ['top', 'right', 'bottom', 'left']) assert.match(css, new RegExp(`safe-area-inset-${side}`));
  // kanban #7557, seen in a browser: the line of the MB has a display of its own, which won over a plain rule for [hidden] - "about 1 s left" stood there while the round was entered
  assert.match(css, /#arena-load \[hidden\] \{ display: none !important; \}/);
  assert.match(css, /#f7931a/); assert.doesNotMatch(css.slice(0, css.indexOf('#arena-games button.tile')), /animation/);
  assert.match(readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8'), /loadScreen: loadScreen/);
  assert.doesNotMatch(readFileSync(new URL('../src/game-prefetch.js', import.meta.url), 'utf8'), /style="|setAttribute\('style'|cssText/);
});

// ---- kanban #7557: when the player's round starts

const T = 1800000000000, A = R, B = hex('b');
/** A listed Next Block round that starts `startIn` ms after the tap; its stake goes in until 32 s after that (lobby.js). */
const nb = (id, startIn, more = {}) => ({ id, joinable: true, free: false, stakeMsat: '100000', startTimeMs: T + startIn, entryCloseMs: T + startIn + 32000,
  contract: { gameId: Uint8Array.from(Buffer.from(G, 'hex')), protocolVersion: 42 }, raw: {}, ...more });
/** The screen with rounds that stand where they are, the page's own pick and lead, and a wallet that waits for nothing. */
function timed(rounds, more = {}) {
  let s = null;   // the pick asks the page's clock, also while the page is opened
  s = lobby({ server: seat({ cached: true }), listed: () => rounds, ...more, client: { hostedEntryLead: H.hostedEntryLead, lobbyStakeSats: L.lobbyStakeSats, rowMayBeSeated: L.rowMayBeSeated, hostedPick: (rs, o) => H.hostedPick(rs, { ...o, nowMs: s ? s.w.now : T }), ...(more.client || {}) } });
  s.window.ARENA_WALLET_BALANCE = { parts: [] };
  return s;
}
const line = (x) => { const e = x.one('arena-load-when'); return !e || e.hidden ? '' : e.textContent; };

test('#7557 the words: minutes and seconds, the late round, the running one, nothing without a round', () => {
  assert.equal(loadStartWords({ leftMs: 78000 }), 'Your round starts in 1:18.');
  assert.equal(loadStartWords({ leftMs: 4001 }), 'Your round starts in 0:05.');
  assert.equal(loadStartWords({ leftMs: 78000, late: true }), 'This round is closing. Yours starts in 1:18 - you join it by yourself.');
  assert.equal(loadStartWords({ leftMs: 0 }), 'Your round is running - you join now.');
  assert.equal(loadStartWords({ leftMs: -9000, late: true }), 'Your round is running - you join now.');
  assert.equal(loadStartWords(null), ''); assert.equal(loadStartWords({ leftMs: NaN }), '');
});
test('#7557 a known round: its start counts down every second on the seats\' clock, through loading, entering and handing over', async () => {
  const s = timed([nb(A, 80000)]); await s.run(1000);
  assert.deepEqual(s.w.joined, [A]); assert.equal(line(s), 'Your round starts in 1:19.');
  await s.run(1000); assert.equal(line(s), 'Your round starts in 1:18.');
  s.window.ARENA_SEAT_AHEAD_MS = 5000; await s.run(1000); assert.equal(line(s), 'Your round starts in 1:12.', 'the seats are 5 s ahead');
  s.window.ARENA_ROUND_DRAWN = new Set([A]); await s.run(1000); assert.match(s.text(), /Entering the round/); assert.equal(line(s), 'Your round starts in 1:11.');
  assert.match(s.text(), /Your stake: 100 sat\./);
  Object.assign(s.window.ARENA_JOIN, { state: 'hosted', stage: 'hosted by node a' }); await s.run(1000); assert.match(s.text(), /Opening the game/); assert.equal(line(s), 'Your round starts in 1:10.');
  assert.deepEqual(s.w.joined, [A]);
});
test('#7557 while the files load the round of the pick is named, with the price sentence and the button as before', async () => {
  const st = { ready: false, load: { rows: [{ path: 'a', size: 5, got: 1 }], came: 1 }, big: null, why: '' };
  const s = timed([nb(A, 80000)], { round: () => st }); await s.run(1000);
  assert.deepEqual(s.w.joined, []); assert.equal(line(s), 'Your round starts in 1:19.');
  assert.match(s.text(), /You join and pay 100 sat when it is loaded\./); assert.equal(s.one('arena-load-back').textContent, 'Back to the games'); assert.equal(s.one('arena-load-back').hidden, false);
});
test('#7557 the start has passed and his join goes on: the round is running and he joins now', async () => {
  const s = timed([nb(A, 50000)]); await s.run(2000); assert.deepEqual(s.w.joined, [A]); assert.equal(line(s), 'Your round starts in 0:48.');
  await s.run(49000); assert.equal(line(s), 'Your round is running - you join now.'); assert.deepEqual(s.w.joined, [A]);
});
test('#7557 the open round closes too soon: the next one\'s start stands in the place of the old sentence, and it is joined when it can be', async () => {
  const rounds = [nb(A, 5000), nb(B, 95000, { joinable: false })];
  const s = timed(rounds); await s.run(1000);
  assert.deepEqual(s.w.joined, []); assert.equal(line(s), 'This round is closing. Yours starts in 1:34 - you join it by yourself.');
  assert.doesNotMatch(s.text(), /closes too soon for your stake/);
  await s.run(2000); assert.equal(line(s), 'This round is closing. Yours starts in 1:32 - you join it by yourself.'); assert.deepEqual(s.w.joined, []);
  rounds[1] = nb(B, 95000); await s.run(2000); assert.deepEqual(s.w.joined, [B]); assert.equal(line(s), 'Your round starts in 1:30.');
});
test('#7557 too late and no next round listed: no time is made up, the old sentence stays', async () => {
  const s = timed([nb(A, 5000)]); await s.run(3000);
  assert.equal(line(s), ''); assert.match(s.text(), /closes too soon for your stake/); assert.deepEqual(s.w.joined, []);
});
test('#7557 another round than expected: the line follows it, before the join and after it', async () => {
  const st = { ready: false, load: { rows: [{ path: 'a', size: 5, got: 1 }], came: 1 }, big: null, why: '' }, rounds = [nb(A, 80000)];
  const s = timed(rounds, { round: () => st }); await s.run(1000); assert.equal(line(s), 'Your round starts in 1:19.');
  rounds[0] = nb(B, 170000); await s.run(1000); assert.equal(line(s), 'Your round starts in 2:48.');
  st.ready = true; await s.run(2000); assert.deepEqual(s.w.joined, [B]);
  rounds.push(nb(A, 260000)); s.window.ARENA_JOIN = { round: A, state: 'joining', stage: '' }; await s.run(1000); assert.equal(line(s), 'Your round starts in 4:15.');
});
test('#7557 no round known, another wait, or a refusal: no time on the screen', async () => {
  let s = timed([]); await s.run(3000); assert.equal(line(s), '');
  s = timed([nb(A, 80000)]); s.window.ARENA_HOSTED_READY = () => ({ go: false, why: 'Your sats are still arriving - waiting for a round of this stake whose entry closes after they are in.' });
  await s.run(3000); assert.equal(line(s), ''); assert.deepEqual(s.w.joined, []);
  s = timed([nb(A, 80000)]); await s.run(1000); assert.notEqual(line(s), '');
  Object.assign(s.window.ARENA_JOIN, { state: 'refused', why: 'the round is closed for entry', locked: true, entry: 'no' }); await s.run(1000); assert.equal(line(s), '');
});

// ---- kanban #7606: a round too close to its start for a whole run is left for the next one
test('#7606 the tile\'s join: 20 s before a start it takes the next round, 40 s before it that one', async () => {
  let s = timed([nb(A, 20000), nb(B, 110000)]); await s.run(3000); assert.deepEqual(s.w.joined, [B]);
  s = timed([nb(A, 40000), nb(B, 130000)]); await s.run(3000); assert.deepEqual(s.w.joined, [A]);
});
test('#7606 only the round that starts in 20 s is listed: it is not joined, the next one is as soon as it is listed, once', async () => {
  const rounds = [nb(A, 20000)], s = timed(rounds); await s.run(3000); assert.deepEqual(s.w.joined, []);
  rounds.push(nb(B, 110000)); await s.run(3000); assert.deepEqual(s.w.joined, [B]); await s.run(3000); assert.deepEqual(s.w.joined, [B]);
});
test('#7606 a round the player picked in the list stays his, 20 s before its start too', async () => {
  const s = await picked([nb(A, 20000), nb(B, 110000)], A); await s.run(3000); assert.deepEqual(s.w.joined, [A]);
});

// ---- kanban #7779: a round picked in the list "Open rounds" goes the tile's way: its files, then its time, then its stake, and no other round beside it

const NOT_YET = () => ({ ready: false, load: { rows: [{ path: 'a', size: 5, got: 1 }], came: 1 }, big: null, why: '' });

// ---- kanban #7606 (critic): the files took longer than a tap counts (180 s), and the round listed then is too close for a whole run: the next one is joined all the same
async function longLoad(rowsAt, waitS, thenS = 60) {
  let there = false, s = null; const yes = { ready: true, why: '', load: { rows: [], came: 1 }, big: null, againMs: 0, filesFrom: SEAT, host: null }, clock = () => (s ? s.w.now : 1800000000000);
  s = lobby({ client: { hostedPick: (r, o) => H.hostedPick(r, { nowMs: clock(), ...o }), hostedEntryLead: H.hostedEntryLead, lobbyStakeSats: () => 100, loadRound: () => (there ? yes : NOT_YET()) },
    win: { ARENA_WALLET_BALANCE: { sats: 5000, parts: [] } }, listed: () => rowsAt(clock()).filter((r) => Number(r.entryCloseMs) - clock() <= 140000 && Number(r.entryCloseMs) > clock()) });
  await s.run(waitS * 1000); assert.deepEqual(s.w.joined, []); there = true; await s.run(thenS * 1000); return s;
}
const rowAt = (f, now) => (typeof f === 'function' ? f(now) : f);
test('#7606 files ready after 100 s and after 200 s, at every place between two starts: one round is joined without another tap', async () => {
  const missed = [];
  for (const w of [100, 200]) for (let o = 0; o < 90; o += 5) {
    const all = Array.from({ length: 9 }, (_, i) => nb(hex('0123456789abcdef'[i + 3]), i * 90000 - 20000 + o * 1000)), s = await longLoad((now) => all.map((f) => rowAt(f, now)), w);
    if (s.w.joined.length !== 1) missed.push(`${w} s + ${o}`);
  }
  assert.deepEqual(missed, []);
});
test('#7606 that wait has an end: no round with the time for a whole run in 120 s after a long load, and the tap is over', async () => {
  const late = (now) => [{ ...rowAt(nb(A, 20000), now), entryCloseMs: now + 55000 }];   // always one listed, always too close
  let s = await longLoad(late, 200, 100); assert.deepEqual(s.w.joined, []); assert.doesNotMatch(s.mine.textContent + s.text(), /Tap to try again/);
  s = await longLoad(late, 200, 130); assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent + s.text(), /Tap to try again/);
});
// the same with the real loader: every newly picked round says Loading for a moment, also with all files here (kanban #7606, second look)
const EVERY = (H, step = 60000) => Array.from({ length: 40 }, (_, i) => nb(hex('0123456789abcdef'[(i + 1) % 16]).slice(0, 60) + String(1000 + i), i * step - 20000));
async function realLoad({ loadS = 200, againMs, bal, horizon = 122000, step = 60000, win = {}, on = () => {} }) {
  const server = seat({ cached: true }), rounds = new Map(), loads = new Map(), known = new Map(); let there = false, s = null, asked = new Set(); const clock = () => (s ? s.w.now : T);
  s = lobby({ server, client: { hostedPick: (r, o) => H.hostedPick(r, { nowMs: clock(), ...o }), hostedEntryLead: H.hostedEntryLead, lobbyStakeSats: () => 100,
    loadRound: (o) => { if (!there) return NOT_YET(); asked.add(o.roundId); const st = loadRound({ right: null, ...o, fetcher: server.fetcher, rounds, loads, known }); return new Proxy(st, { get: (t, k) => (k === 'againMs' ? againMs : t[k]) }); } },
    win: { ARENA_WALLET_BALANCE: bal || { sats: 5000, parts: [] }, ...win }, listed: () => EVERY(H, step).filter((r) => Number(r.entryCloseMs) - clock() <= horizon && Number(r.entryCloseMs) > clock()) });
  on(s); await s.run(loadS * 1000); there = true; s.asked = asked; return s;
}
const tapOver = (s) => /Tap to try again/.test(s.mine.textContent + s.text());
test('#7606 the same set-up with quick files joins once', async () => { const s = await realLoad({ againMs: 1 }); await s.run(120000); assert.equal(s.w.joined.length, 1); });
test('#7606 no round has the lead (again 60 s, listed 122 s ahead): the tap is over 130 s after the load', async () => {
  const s = await realLoad({ againMs: 60000 }); await s.run(130000); const a = tapOver(s); assert.ok(a, 'over 130 s after the load'); await s.run(1070000); assert.ok(tapOver(s)); });
test('#7606 sats that stay under way (lead 130 s) for 20 min, then settle: no stake 20 min after the load', async () => {
  const bal = { sats: 5000, parts: [], pending: 100 }, s = await realLoad({ againMs: 40000, bal }); await s.run(1200000); const n = s.w.joined.length; bal.pending = 0; await s.run(60000); assert.equal(s.w.joined.length, 0); });
/** The page with the list open and its row of round `id` clicked: the page's own list code, its lobby behind it. */
async function picked(rounds, id, more = {}) {
  let box, go; const s = timed(rounds, { ...more, by: (b, g) => { box = b; go = g; } }), on = {}, body = { children: [], addEventListener: (k, f) => { on[k] = f; } };
  const any = () => ({ querySelector: any, addEventListener() {}, classList: { add() {}, remove() {}, contains: () => false } }), pop = { ...any(), querySelector: (q) => (q === '.body' ? body : any()) }, games = box.document.getElementById;
  const page = Date; class At extends page { constructor(...a) { super(...(a.length ? a : [s.w.now])); } static now() { return s.w.now; } }
  box.document.getElementById = (x) => (x === 'arena-pop' ? pop : games(x)); box.document.addEventListener = () => {};
  Object.assign(box, { Date: At, URL, AbortSignal, fetch: async (u) => ({ ok: true, json: async () => (String(u).includes('/rounds') ? { nowMs: s.w.now, rounds: rounds.map((x) => ({ id: x.id, game: { id: G },
    startTime: new page(x.startTimeMs).toISOString(), endTime: new page(x.startTimeMs + 90000).toISOString(), stakeMsat: x.stakeMsat, joined: 0 })) } : { nodes: [] }) }) });
  box.window.ArenaChips = { draw: (host, { blocks }) => { host.children = blocks.map((b) => ({ parentNode: host, block: b })); } };
  vm.runInContext(cut("    (function () {\n      const pop = document.getElementById('arena-pop');", '    })();') + '    })();', box);
  await s.window.ARENA_CHIP_LIST({ nodes: [SEAT], id: G, name: 'nextblock' }, 'rounds', go);
  const row = body.children.filter((x) => x.block.row).find((x) => JSON.stringify(x.block).includes(id.slice(0, 8))) || body.children.filter((x) => x.block.row)[rounds.findIndex((x) => x.id === id)];
  assert.ok(row, 'the round is a row'); on.click({ target: { closest: (q) => (q === '.row' ? row : null) } }); await flush(); return s;
}
for (const free of [false, true]) {
  const kind = free ? 'free' : 'paid', of = (id, startIn) => nb(id, startIn, free ? { free: true, stakeMsat: '0' } : {});
  test(`#7779 ${kind}: a row whose game is not loaded: no join, the loading screen; loaded, that round once and no other`, async () => {
    let st = NOT_YET(); const s = await picked([of(A, 80000), of(B, 140000)], B, { round: () => st }); await s.run(3000);
    assert.deepEqual(s.w.joined, []); assert.ok(s.layer(), 'the loading screen');
    st = { ...NOT_YET(), ready: true }; await s.run(3000); assert.deepEqual(s.w.joined, [B]);
  });
  test(`#7779 ${kind}: loaded and 60 s left: joined once; 20 s left: not joined, and it says nothing was paid`, async () => {
    let s = await picked([of(B, 30000), of(A, 80000)], B); await s.run(3000); assert.deepEqual(s.w.joined, [B]);
    s = await picked([of(B, -12000), of(A, 80000)], B); await s.run(3000); assert.deepEqual(s.w.joined, []); assert.match(s.text() + s.mine.textContent, /closes too soon to start in it\. Nothing was paid/);
  });
  test(`#7779 ${kind}: the time ran out while the game loaded: not joined, nor another round`, async () => {
    let st = NOT_YET(); const s = await picked([of(B, 30000), of(A, 140000)], B, { round: () => st }); await s.run(40000);
    st = { ...NOT_YET(), ready: true }; await s.run(3000); assert.deepEqual(s.w.joined, []); assert.match(s.text() + s.mine.textContent, /Nothing was paid/);
  });
}
test('#7782 a stake for the picked round is kept already: "Nothing was paid" is not said, neither on the tile nor before a stake', async () => {
  const kept = { ['arena.lock.saved.' + B + '.0']: '{}' }, box = { vault: () => ({ length: 1, key: () => Object.keys(kept)[0], getItem: (k) => kept[k] }) }; box.window = box;
  vm.runInNewContext(cut('    window.ARENA_ROUND_TRIED = (round) => {', '    window.ARENA_ROUND_BEGUN = (round) => {'), box);
  assert.equal(box.ARENA_PAID_WORDS(A), 'Nothing was paid'); assert.match(box.ARENA_PAID_WORDS(B), /^Nothing new was paid\. .*comes back to your wallet by itself$/);
  const s = await picked([nb(B, -12000), nb(A, 80000)], B, { win: { ARENA_PAID_WORDS: box.ARENA_PAID_WORDS } }); await s.run(3000);
  const said = s.text() + s.mine.textContent; assert.match(said, /closes too soon to start in it\. Nothing new was paid\./); assert.doesNotMatch(said, /Nothing was paid/); assert.deepEqual(s.w.joined, []);
});
// WHAT IS KNOWN OF THE PICKED ROUND'S STAKE, as the page's own functions read it from its records: `says` is to be read, `not` never beside it
const ONE = '01'.repeat(8), ofB = (kind) => `arena.lock.${kind}.${B}.${'cd'.repeat(8)}`, mine = { owner: { wallet: ONE, order: 0, framed: false }, press: { way: 'run' }, pressedMs: T - 1000 };
const STAKES = [
  ['no record', {}, { says: /Nothing was paid/, not: /Nothing new|earlier/ }],
  ['a record and nothing more known', { [ofB('saved')]: { state: 'refused' } }, { says: /Nothing new was paid\. If your earlier stake for it went out, it comes back to your wallet by itself/, not: /Nothing was paid|No other stake/ }],
  ['a stake that is locked', { [ofB('saved')]: { v: 2, state: 'accepted', outpoint: { txid: 'ef'.repeat(32), outIdx: '0' }, fields: { expiration: 1144 }, stakeMsat: '100000', ...mine } }, { says: /Your stake is locked, and your entry is going in\. No other stake was made now\./, not: /[Nn]othing|If your earlier stake/ }],
  ['a try that is closed for good', { [ofB('intent')]: { v: 4, state: 'intent', submitting: true, atMs: T - 1000, closed: 5, ...mine } }, { says: /This page got no answer about an earlier payment for this round, so it cannot tell whether your stake went out\. To be safe, it pays nothing more for this round now\. Other rounds are not affected by this/, not: /Nothing was paid|If your earlier stake/ }],
];
function wordsOf(records) {
  const keys = Object.keys(records), S = { length: keys.length, key: (i) => keys[i], getItem: (k) => (k in records ? JSON.stringify(records[k]) : null) }, box = { vault: () => S, ARENACLIENT: { stakeWords } }; box.window = box;
  box.ARENA_STAKES = (id) => stakesOf(S, id, { tab16: ONE, nowMs: T, oneEntry: true });
  vm.runInNewContext(cut('    window.ARENA_STAKE_WORDS = (roundIdHex, said) => {', '\n    };') + '\n    };' + cut('    window.ARENA_ROUND_TRIED = (round) => {', '    window.ARENA_ROUND_BEGUN = (round) => {'), box);
  return { ARENA_STAKE_WORDS: box.ARENA_STAKE_WORDS, ARENA_PAID_WORDS: box.ARENA_PAID_WORDS };
}
const reads = (said, { says, not }, name) => { assert.match(said, says, name); assert.doesNotMatch(said, not, name); };
test('#7814 a picked round that cannot be made says of its stake what is known, in one voice: on the tile, and in the answer to the game\'s own ask', async () => {
  for (const [name, records, what] of STAKES) {
    const win = wordsOf(records), s = await picked([nb(B, -12000), nb(A, 80000)], B, { win }); await s.run(3000);
    const tile = s.text() + s.mine.textContent; reads(tile, what, name + ': the tile'); assert.match(tile, /closes too soon to start in it\. .*Tap to play the next one\./, name); assert.deepEqual(s.w.joined, []);
    const box = { window: { ...win, ARENA_LOBBY_ROWS: [nb(B, -32000)], ARENA_LOADS_FIRST: () => true }, ARENACLIENT: { hostedEntryLead: H.hostedEntryLead }, confirmRoundStakeSats: () => 100, Date: { now: () => T } };
    const look = vm.runInNewContext('(req) => (' + cut('() => { const sats = confirmRoundStakeSats(req.round); if (sats === null)', '          const fit = window.ARENA_PAID_PICK') + ' return null; })()', box);
    const answer = vm.runInNewContext('async (f, req, rec, rid, C) => { ' + cut('try { const out = await f(req, rec); if (out && !out.ok', '\n') + ' }', box);
    const { ok, why } = await answer(async (req) => ({ ok: false, why: look(req) }), { round: B, stake: 100 }, {}, B, { CONFIRM_WHY_MAX: H.CONFIRM_WHY_MAX, refusalParts });
    assert.equal(ok, false); reads(why, what, name + ': the game'); assert.match(why, /^this round closes too soon to start in it\. .*; play the next one$/, name);
  }
});
test('#7779 the picked round is out of the list for one paint: it is waited for, then joined', async () => {
  let st = NOT_YET(); const rounds = [nb(A, 80000), nb(B, 140000)], s = await picked(rounds, B, { round: () => st }); await s.run(1000);
  const b = rounds.pop(); st = { ...NOT_YET(), ready: true }; await s.run(2000); assert.deepEqual(s.w.joined, []); assert.doesNotMatch(s.text() + s.mine.textContent, /Nothing was paid/);
  rounds.push(b); await s.run(2000); assert.deepEqual(s.w.joined, [B]);
});

/** The page's own gate of a join, for a round of Next Block `version`. */
function gate({ version = 15, begun = false, asked = null, game = 'nextblock', opts = {} } = {}) {
  const went = [], window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_GAMES_FULL: [{ id: G, manifest: { gameName: game, version } }], ARENA_ROUND_BEGUN: () => begun, ARENA_HOSTED_ROUND: (id) => { went.push(id); return true; } };
  const f = vm.runInNewContext(`(function (id, r, { checked, link }, answer, press, staked) {${cut('          const loadsFirst = () => {', '          { const closeAt =')} return 'joins'; })`, { window, ARENACLIENT: { loadsFirst, toHex: (u) => Buffer.from(u).toString('hex') } });
  return { did: f(A, nb(A, 60000), { checked: false, link: false, ...opts }, (ok, why) => why, { round: A, asked: asked === A }, asked === A), went };
}
test('#7779 every other caller of a join is sent to the tile; a reload with a lock or an entry out, a loaded game\'s own ask and other games go on', () => {
  assert.deepEqual(gate(), { did: 'by-its-tile', went: [A] });
  assert.deepEqual(gate({ opts: { link: true } }), { did: 'by-its-tile', went: [A] }, 'reloaded before the lock');
  assert.equal(gate({ asked: B }).did, 'by-its-tile', 'an ask for another round');
  for (const o of [{ opts: { link: true }, begun: true }, { opts: { checked: true } }, { asked: A }, { version: 14 }, { game: 'rock-paper-scissors', version: 40 }, { game: 'up-or-down', version: 40 }, { game: 'orange-pill-run', version: 40 }]) assert.deepEqual(gate(o), { did: 'joins', went: [] }, JSON.stringify(o));
});
test('#7779 what counts as out: a lock that stands, a hand-over still looked for, an entry; not a refused or returned lock, nor a hand-over nobody can find any more', () => {
  const run = (locks, entry) => { const keys = Object.keys(locks), window = { sessionStorage: { getItem: (k) => (k === entry ? '{}' : null) }, ARENA_STAKES: (id) => stakesOf({ length: keys.length, key: (i) => keys[i], getItem: (k) => JSON.stringify(locks[k]) }, id, { nowMs: T }) };
    vm.runInNewContext(cut('    window.ARENA_ROUND_BEGUN = (round) => {', '    async function heldRoundLink() {'), { window, console }); return window.ARENA_ROUND_BEGUN(A); };
  const K = '0'.repeat(16), saved = `arena.lock.saved.${A}.${K}`, intent = `arena.lock.intent.${A}.${K}`, tx = 'ab'.repeat(32), lock = (state, more) => ({ [saved]: { state, outpoint: { txid: tx }, stakeMsat: '100000', ...more } });
  for (const [name, locks, entry] of [['accepted, no entry', lock('accepted')], ['submitted', lock('submitted')], ['committed, with its entry', lock('committed', { committedTo: 'e' }), `arena.entry.${A}`], ['an older record without a state', lock(undefined)],
    ['a fresh intent', { [intent]: { state: 'intent', atMs: T - 119000 } }], ['one still looked for', { [intent]: { atMs: T - 121000 } }], ['the entry alone', {}, `arena.entry.${A}`], ['a refused lock and a fresh intent', { ...lock('refused'), [intent]: { atMs: T - 1000 } }]]) assert.equal(run(locks, entry), true, name);
  for (const [name, locks] of [['nothing', {}], ['another round', { [`arena.lock.saved.${B}.${K}`]: { state: 'accepted' } }], ['refused', lock('refused')], ['refused by the guardians, booked back', { ...lock('submitted'), [`arena.ledger.f.refused-${tx}`]: [] }],
    ['returned', { ...lock('committed'), [`arena.stakeback.${A}.02${K.slice(2)}`]: { amountMsat: '1' } }], ['an old intent', { [intent]: { atMs: T - STAKE_FIND_MS - 1 } }], ['a failed intent', { [intent]: { atMs: T - 1000, failed: 'x' } }]]) assert.equal(run(locks), false, name);
});
test('#7779 a link opened before the list of games: its game is asked for first; not known, no stake and not "not in this round"', async () => {
  const go = async (name, version, { late = 0, id = G } = {}) => { let asks = 0; const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_JOIN: null, ARENA_ROUND_BEGUN: () => false }, m = { id, manifest: { gameName: name, version } };
    const box = { window, location: { search: '' }, URLSearchParams, performance, console: { log() {}, warn() {}, error() {} }, setTimeout: (f) => f(), document: { getElementById: () => null }, ARENACLIENT: { loadsFirst, handoffHostedRound: () => true, toHex: (u) => Buffer.from(u).toString('hex'),
      fetchGames: async () => ({ games: asks++ >= late && name ? [m] : [] }), joinFromQuery: async () => ({ roundIdHex: A, nodes: [SEAT], round: { ...nb(A, 1).contract, gameId: Uint8Array.from(Buffer.from(id, 'hex')) } }) } };
    vm.runInNewContext(cut('    window.ARENA_DENIED_GAMES = new Set([', '      // A ROUND OF ANOTHER FEDERATION IS JOINED') + " return 'goes on'; } this.go = joinTheRoundIfOneWasNamed;", box); return [await box.go(), window.ARENA_JOIN_REFUSED]; };
  for (const [name, version] of [['rock-paper-scissors', 40], ['up-or-down', 40], ['orange-pill-run', 40], ['nextblock', 14]]) assert.deepEqual(await go(name, version), ['goes on', undefined], name);
  assert.deepEqual(await go('up-or-down', 40, { late: 2 }), ['goes on', undefined], 'the seats answered late');
  assert.match((await go('nextblock', 15))[1], /Nothing was paid/);
  const refused = /ARENA_DENIED_GAMES = new Set\(\['([0-9a-f]{64})'/.exec(PAGE)[1];
  assert.match((await go('rock-paper-scissors', 18, { id: refused }))[1], /could not be loaded. Nothing was paid/, 'a version this page leaves out (#5131)');
  const no = await go(null, 0); assert.equal(no[0], undefined); assert.match(no[1], new RegExp(A.slice(0, 8) + '.*Nothing was paid')); assert.doesNotMatch(no[1], /not in this round/);
});
test('#7779 "Leave now" keeps the tile\'s word that it has looked', () => {
  const said = []; const window = { ARENA_MOVE_FIRST: ({ go }) => { go(); return 'x'; }, ARENA_LOBBY_ACT: { join: (id, o) => said.push(o) } };
  vm.runInNewContext(cut('            const first = !leave && window.ARENA_MOVE_FIRST', '            if (first) {'), { window, leave: false, checked: true, c: {}, g: null, id: A, holdUntilMs: 0, next: false, link: false, press: 'the press', ARENACLIENT: { handoffHostedRound: () => true } });
  assert.equal(said[0].checked, true); assert.equal(said[0].leave, true); assert.equal(said[0].press, 'the press');
});
test('#7779 a round\'s own address: with nothing out it is not joined; with a lock out, or an older version, it goes on', async () => {
  const go = async ({ begun = false, version = 15 } = {}) => { const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_JOIN: null, ARENA_GAMES_FULL: [{ id: G, manifest: { gameName: 'nextblock', version } }], ARENA_ROUND_BEGUN: () => begun };
    const box = { window, location: { search: '' }, URLSearchParams, setTimeout, performance, console: { log() {}, error() {} }, ARENACLIENT: { loadsFirst, toHex: (u) => Buffer.from(u).toString('hex'), joinFromQuery: async () => ({ roundIdHex: A, round: nb(A, 1).contract }) } };
    vm.runInNewContext(cut('    window.ARENA_LOADS_FIRST = (round) => {', '      // A ROUND OF ANOTHER FEDERATION IS JOINED') + " return 'goes on'; } this.go = joinTheRoundIfOneWasNamed;", box); return [await box.go(), window.ARENA_JOIN_REFUSED]; };
  const no = await go(); assert.equal(no[0], undefined); assert.match(no[1], /Nothing was paid/);
  assert.equal((await go({ begun: true }))[0], 'goes on'); assert.equal((await go({ version: 14 }))[0], 'goes on');
});
test('#7779 a version played at its nodes never starts the page\'s own Unity, whether the census has named its game yet or not', () => {
  const unity = (game) => { const window = {}; vm.runInNewContext(cut('      window.ARENA_UNITY = !game', '      // THE DOWNLOAD BEGINS NOW'), { window, game }); return window.ARENA_UNITY; };
  const nb = (known, p) => ({ name: 'nextblock', known, manifest: { requiredProtocolVersion: p } });
  for (const known of [true, false, null, undefined]) for (const p of [40, 42, '40']) assert.equal(unity(nb(known, p)), false, JSON.stringify([known, p]));
  assert.equal(unity(null), true); assert.equal(unity(nb(true, 39)), true); assert.equal(unity({ name: 'nextblock', known: true }), true); assert.equal(unity({ name: 'rock-paper-scissors', known: true }), false);
});
test('#7779 a round chosen from the list before its seating is waited for, its seats are asked, and it opens; one held back for another reason is refused', async () => {
  const go = async ({ back, opensAt = Infinity, entryCloses = 150000, win = {} }) => {
    let now = T, handler = null; const w = { asked: [], opened: [], joined: [], early: [] }, set = new Set(), row = { ...heldBack(B, entryCloses).row, ...(back.row || {}) };
    const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_LOBBY_ROWS: [], ARENA_LOBBY_UNOFFERED: [{ id: B, why: back.why, row }], ARENA_LOBBY_ACT: { join: (id) => w.joined.push(id) }, ARENA_HOSTED_ROUND: (id, o) => { w.opened.push(o ? o.no : id); return true; }, ARENA_SEATED_NOW: set, ARENA_HOSTED_EARLY: (r) => { assert.equal(r, row); w.early.push(now - T); }, ...win };
    const el = { parentNode: null, closest: (q) => (q === '.row' ? el : null) }, body = { children: [el], addEventListener: (n, f) => { handler = f; } }; el.parentNode = body;
    const box = { window, body, console: { log() {}, warn(m) { throw new Error(m); } }, close() {}, Date: { now: () => now }, drawn: [{ row: { round: B, endMs: T + 200000 } }], picked: { g: { name: 'nextblock' } },
      setTimeout: (f, ms) => setImmediate(() => { now += ms; if (set.has(B)) { window.ARENA_LOBBY_ROWS = [{ id: B, joinable: true }]; window.ARENA_LOBBY_UNOFFERED = []; } f(); }),
      ARENACLIENT: { rowMayBeSeated: (r, at) => r === row && at >= T + 37000, roundSeatedNow: async (r) => { w.asked.push(now - T); return now - T >= opensAt; } } };
    vm.runInNewContext(cut("      body.addEventListener('click', (e) => {", '      window.ARENA_CHIP_LIST = async function'), box);
    handler({ target: el }); for (let i = 0; i < 2000 && !w.opened.length && window.ARENA_JOIN?.state !== 'refused'; i++) await new Promise((r) => setImmediate(r));
    return { ...w, join: window.ARENA_JOIN, at: now - T, closes: Number(row.entryCloseMs) - T };
  };
  const ok = await go({ back: { why: 'not seated' }, opensAt: 41000 });
  assert.deepEqual(ok.opened, [B], 'opened, no word of refusal'); assert.ok(ok.at >= 41000 && ok.at < 46000, String(ok.at)); assert.ok(ok.asked[0] >= 37000, 'nobody is asked before its seating'); assert.ok(ok.asked.every((x, i) => !i || x - ok.asked[i - 1] >= 2000));
  assert.equal(ok.early[0], 0, 'its files are asked for at the click, not when its seats are ready (kanban #7797)');
  assert.deepEqual((await go({ back: { why: 'not drawn' }, opensAt: 41000 })).opened, [B]);
  const no = await go({ back: { why: 'not played' } }); assert.deepEqual(no.early, [], 'nothing is loaded for a round he cannot have'); assert.match(no.opened[0], /not open to your wallet: not played/); assert.equal(no.at, 0);
  const never = await go({ back: { why: 'not seated' } }); assert.equal(never.join.state, 'refused'); assert.match(never.opened[0], /did not open this round in time. Nothing was paid/); assert.ok(never.at >= never.closes && never.at <= never.closes + 1000, 'said once its entry is closed');
  for (const [name, records, what] of STAKES) reads((await go({ back: { why: 'not seated' }, win: wordsOf(records) })).opened[0], { ...what, says: new RegExp('did not open this round in time\\. .*' + what.says.source) }, name);
});
test('#7797 the files of a picked round are loaded from its drawn seats while it is waited for; its own load takes them over, nothing is asked for twice, and nothing is joined before', async () => {
  const row = (w) => ({ id: B, joinable: true, free: false, stakeMsat: '100000', entryCloseMs: w.now + 90000, startTimeMs: w.now + 95000, contract: { gameId: Buffer.from(G, 'hex') } });
  let there = [], hosters = 0; const how = [], s = lobby({ listed: () => there, client: { lobbyStakeSats: () => 100 }, win: { ARENA_HOSTED_COMMITTEE: async (id, c, n, o) => { how.push(!!(o && o.ahead)); return []; }, ARENA_HOSTERS_OF: async () => { hosters += 1; return [{ origin: SEAT }]; } } });
  const early = s.window.ARENA_HOSTED_EARLY(row(s.w)); assert.equal(early.ready, false); await flush();
  assert.equal(s.window.ARENA_HOSTED_EARLY(row(s.w)), early, 'asked every second, loaded once');
  for (let i = 0; i < 12 && !early.ready; i++) { await s.server.send(4 * MB); await s.run(400); }
  assert.equal(early.ready, true); assert.deepEqual(s.w.joined, []); assert.deepEqual(how, [true], 'drawn, not certified');
  const asked = s.server.asked ? s.server.asked.length : null;
  there = [row(s.w)]; s.window.ARENA_LOBBY_ROWS = there; assert.equal(s.window.ARENA_HOSTED_ROUND(B), true); await s.run(1000);
  assert.deepEqual(s.w.joined, [B]); assert.deepEqual(how, [true, false], 'the join asks for the certified seats itself'); assert.equal(hosters, 2);
  assert.equal(s.server.asked ? s.server.asked.length : null, asked, 'no file came twice');
  assert.equal(lobby({ version: 14 }).window.ARENA_HOSTED_EARLY(row(s.w)), null, 'a version that is joined as before');
});
test('#7797 while a picked round is waited for its loading screen shows the files as they come, and the tile never says that he should tap again', async () => {
  const row = (w) => ({ id: B, free: false, entryCloseMs: w.now + 400000, contract: { gameId: Buffer.from(G, 'hex') } });
  const s = lobby({ listed: () => [], client: { lobbyStakeSats: () => 100 }, win: { ARENA_HOSTED_WANT: { round: B } } });
  const box = () => s.mine.all().find((x) => x.classes.has('arena-tile-steps')), words = () => box().firstChild.textContent;
  await s.run(2000); assert.equal(words(), 'Your round is not open yet - you join it as soon as it opens.'); assert.ok(!box().classes.has('bad')); assert.match(s.text(), /not open yet/);
  s.window.ARENA_HOSTED_EARLY(row(s.w)); await flush(); await s.server.send(4 * MB); await s.run(2000);
  assert.match(s.text(), /4\.0 (of [\d.]+ )?MB/); const at = Number(s.one('arena-load-bar').getAttribute('aria-valuenow')); assert.ok(at > 4 && at < 80, String(at));
  for (let i = 0; i < 12; i++) { await s.server.send(4 * MB); await s.run(1000); }
  assert.ok(Number(s.one('arena-load-bar').getAttribute('aria-valuenow')) >= 80); assert.match(s.text(), /not open yet/); assert.deepEqual(s.w.joined, []);
  s.back(); await s.run(1000); assert.equal(s.layer(), null, 'the way back gives it up'); assert.deepEqual(s.w.joined, []);
});
test('#7797 a draw that fails is asked for again after 15 s, not every second', async () => {
  const row = (w) => ({ id: B, free: false, entryCloseMs: w.now + 400000, contract: { gameId: Buffer.from(G, 'hex') } }); let asked = 0;
  const s = lobby({ client: { lobbyStakeSats: () => 100 }, win: { ARENA_HOSTED_COMMITTEE: async (id, c, n, o) => { if (o && o.ahead) asked += 1; throw new Error('no committee yet'); }, ARENA_HOSTERS_OF: async () => [{ origin: SEAT }] } });
  for (let i = 0; i < 14; i++) { s.window.ARENA_HOSTED_EARLY(row(s.w)); await flush(); await s.run(1000); } assert.equal(asked, 1);
  for (let i = 0; i < 3; i++) { s.window.ARENA_HOSTED_EARLY(row(s.w)); await flush(); await s.run(1000); } assert.equal(asked, 2);
});
test('#7779 the stake the loaded game asks for: not with too little time left', () => {
  const ask = (left, version = 15, more = {}) => { const window = { ...more, ARENA_LOBBY_ROWS: [{ ...nb(A, 0), entryCloseMs: T + left }], ARENA_WALLET_BALANCE: {}, ARENA_LOADS_FIRST: () => version >= 15 };
    return vm.runInNewContext(`(${cut('        () => { const sats = confirmRoundStakeSats(req.round); if (sats === null)', ',\n        () => (window.ARENA_STAKE_MADE')})()`, { window, req: { round: A, stake: 100 }, confirmRoundStakeSats: () => 100, Date: { now: () => T }, ARENACLIENT: { hostedEntryLead: H.hostedEntryLead } }); };
  assert.match(ask(20000), /closes too soon.*Nothing was paid/); assert.equal(ask(60000), null); assert.equal(ask(20000, 14), null);
  assert.match(ask(60000, 15, { ARENA_STAKE_LEAD: () => 61000 }), /closes too soon/, 'the tile\'s own lead'); assert.equal(ask(60000, 15, { ARENA_STAKE_LEAD: () => 59000 }), null);
});

// ---- kanban #7566: WebKit drops the stored copy of an address when a HEAD goes to it

/** A browser that keeps what it read and drops it on a HEAD, as WebKit does. */
function webkit({ headMs = 0, getMs = 1 } = {}) {
  const w = { kept: new Set(), line: [], heads: [] };
  w.fetcher = async (url, i = {}) => {
    if (url.includes('/hosting/client')) return new Response(HTML);
    const n = SIZES[url.slice(-1)] / MB * 1000;   // small bodies, the same proportions
    if (i.method === 'HEAD') {
      w.heads.push(url); await new Promise((ok, no) => { const t = setTimeout(ok, headMs); i.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }); });
      w.kept.delete(url); return new Response(null, { headers: { 'content-length': String(n) } });
    }
    if (!w.kept.has(url)) { w.line.push(url); await new Promise((ok) => setTimeout(ok, getMs)); }
    w.kept.add(url); return new Response(new Uint8Array(n), { headers: { 'content-length': String(n) } });
  };
  return w;
}
for (const headMs of [0, 5, 60]) test(`#7566 after a load every file is still kept, also when a size was slow to come (${headMs} ms)`, async () => {
  const w = webkit({ headMs, getMs: 10 }), known = new Map(), o = () => ({ gameId: G, here: SEAT, hosters: async () => [{ origin: SEAT }], fetcher: w.fetcher, rounds: new Map(), loads: new Map(), known });
  const st = loadRound({ right: null, roundId: 'r', ...o() }); await st.promise; await new Promise((ok) => setTimeout(ok, 100)); assert.equal(st.ready, true);
  assert.deepEqual([...w.kept].map((x) => x.slice(-1)).sort(), ['a', 'c', 'd', 'e', 'f'], 'dropped by a HEAD: the game\'s page would load it again after the stake');
  const lines = w.line.length, heads = w.heads.length, two = loadRound({ right: null, roundId: 'r2', ...o() }); await two.promise; await new Promise((ok) => setTimeout(ok, 80)); assert.equal(two.ready, true); assert.equal(w.kept.size, 5);
  assert.equal(w.line.length, lines, 'the next tap takes nothing over the line'); assert.equal(w.heads.length, heads, 'and asks for no size: the files\' own answers named them'); assert.ok(loadNumbers(two).totalMB > 0);
});
test('#7566 the sizes are kept in the browser: the next page asks for none', async () => {
  const mem = new Map(), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) } });
  try {
    const at = '../src/game-prefetch.js?page=', one = await import(at + 1), two = await import(at + 2), w = webkit();
    await one.loadGame({ right: null, seat: SEAT, gameId: G, loads: new Map(), fetcher: w.fetcher }).promise; const heads = w.heads.length; assert.ok(heads > 0);
    const l = two.loadGame({ right: null, seat: SEAT, gameId: G, loads: new Map(), fetcher: w.fetcher }); await l.promise; assert.equal(w.heads.slice(heads).filter((x) => !x.endsWith('a')).length, 0); assert.equal(w.kept.size, 4);
  } finally { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; }
});

// ---- kanban #7557: one wait

/** A round held back because its list does not name its seating yet. */
const heldBack = (id, startIn) => { const r = nb(id, startIn, { joinable: false, phase: 'open', needed: 5, signerNodesAgree: 7, seating: { state: 'pending' }, said: [] }); r.contract.startTimeMs = BigInt(T + startIn); return { id, why: 'not seated', entryCloseMs: r.entryCloseMs, startTimeMs: r.startTimeMs, row: r }; };

test('#7557 sats that are moving: the first round with the time a stake needs is joined at once, not waited for behind one that has it not', async () => {
  const s = timed([nb(A, 30000), nb(B, 120000)]); s.window.ARENA_WALLET_BALANCE = { parts: [], moving: 50 }; await s.run(1000);
  assert.deepEqual(s.w.joined, [B], '62 s left in the first one, a stake whose sats move needs 80'); assert.equal(line(s), 'Your round starts in 1:59.');
});
test('#7557 the pick and the check before the stake have one number, whatever the wallet does; the draw ahead of the tap too', async () => {
  for (const bal of [{ parts: [] }, { parts: [], moving: 5 }, { parts: [], arriving: 5 }, { parts: [], pending: 5 }]) for (const left of [66, 68, 79, 81]) {
    const s = timed([nb(A, left * 1000 - 32000)], { client: { hostedPick: (rs) => rs[0] || null } }); s.window.ARENA_WALLET_BALANCE = bal; s.w.ticks.forEach((f) => f());
    await s.run(200); const lead = Object.keys(bal).length > 1 ? 80 : 67; s.w.ticks.forEach((f) => f()); await flush(); assert.deepEqual(s.w.joined, left < lead ? [] : [A], JSON.stringify([bal, left]));
  }
});
test('#7557 the next round is seated but its list does not say so yet: its seats are asked, and it is joined as soon as they take entries', async () => {
  const rows = [nb(A, 8000)], back = heldBack(B, 98000); let yes = false; const asked = [];
  const s = timed(rows, { client: { roundSeatedNow: async (r) => { asked.push(r.id); return yes; } } });
  s.window.ARENA_LOBBY_UNOFFERED = [back];
  await s.run(3000); assert.deepEqual(s.w.joined, []); assert.ok(asked.length >= 1 && asked.every((x) => x === B)); assert.equal(line(s), 'This round is closing. Yours starts in 1:35 - you join it by yourself.', 'also the round held back is named');
  yes = true; await s.run(2400); assert.ok(s.window.ARENA_SEATED_NOW.has(B)); rows.push({ ...back.row, joinable: true }); s.window.ARENA_LOBBY_UNOFFERED = []; const n = asked.length; await s.run(1000); assert.deepEqual(s.w.joined, [B]); await s.run(4000); assert.equal(asked.length, n, 'nobody is asked any more');
});
test('#7557 seats are asked only for a round whose seating is closed, and not while a listed round will do', async () => {
  const asked = [], client = { roundSeatedNow: async (r) => { asked.push(r.id); return false; } };
  let s = timed([nb(A, 8000)], { client }); s.window.ARENA_LOBBY_UNOFFERED = [heldBack(B, 130000)]; await s.run(3000); assert.deepEqual(asked, []);
  s = timed([nb(A, 90000)], { client }); s.window.ARENA_LOBBY_UNOFFERED = [heldBack(B, 110000)]; s.window.ARENA_HOSTED_READY = () => ({ go: false, why: 'Your wallet is still opening.' }); await s.run(3000); assert.deepEqual(asked, []);
});
test('#7557 a browser that may load the game again after the stake takes a round with the time for that', async () => {
  const wait = () => ({ ready: false, load: null, big: null, why: '' });
  const ready = async (s, st, againMs) => { await s.run(1000); assert.deepEqual(s.w.joined, []); Object.assign(st, { ready: true, filesFrom: SEAT, againMs }); await s.run(3000); return s; };
  const go = async (againMs, startIn) => { const st = wait(); return ready(timed([nb(A, startIn), nb(B, 110000)], { round: () => st }), st, againMs); }, s = await go(30000, 40000);
  assert.deepEqual(s.w.joined, [B], '72 s left are enough for kept files, not for 30 s of loading again'); assert.equal(s.window.ARENA_FILES_FROM.againMs, 30000);
  assert.deepEqual((await go(300, 40000)).w.joined, [A]); assert.deepEqual((await go(null, 20000)).w.joined, [B], 'not known how long: time for a long one');
  // kanban #7606: the tile asks 67 s at least, more than 19 s of loading or an unknown time ask for; in a round picked in the list they still decide
  const own = async (againMs) => { const st = wait(); return (await ready(await picked([nb(A, 20000), nb(B, 110000)], A, { round: () => st }), st, againMs)).w.joined; };
  assert.deepEqual(await own(300), [A]); assert.deepEqual(await own(19000), []); assert.deepEqual(await own(null), [], 'not known how long: time for a long one');
});
test('#7557 he is in: the screen says so and counts on the seats\' clock, with no button however long it takes, and a second tap stakes nothing', async () => {
  const s = timed([nb(A, 110000)]); await s.run(1000); assert.deepEqual(s.w.joined, [A]);
  Object.assign(s.window.ARENA_JOIN, { state: 'hosted', stage: 'handing the round to its node', entered: { startMs: T + 110000, offMs: 4000 }, lockWait: H.HOSTED_STAY_WORDS }); await s.run(1000);
  assert.equal(line(s), 'You are in. Your round starts in 1:44.'); assert.match(s.text(), /The game opens by itself shortly before the start\./); assert.match(s.text(), /Your stake: 100 sat\./);
  for (let i = 0; i < 70; i++) { await s.run(1000); assert.equal(s.one('arena-load-back').hidden, true); assert.doesNotMatch(s.one('arena-load-said').textContent + s.one('arena-load-stake').textContent, /nothing|when it is loaded|look at the games/i); }
  s.tap(s.mine); s.tap(s.other); await s.run(2000); assert.deepEqual(s.w.joined, [A]); assert.equal(s.w.reloads, 0);
  s.window.ARENA_JOIN.lockWait = null; await s.run(34000); assert.equal(line(s), 'You are in. Your round is running.');
  Object.assign(s.window.ARENA_JOIN, { state: 'refused', locked: true, entry: 'in', why: 'no game node of your round answered before the last moment to start. If its nodes sign your run as not started, your stake is lost. If they declare it void, your stake comes back by itself' }); await s.run(1000);
  assert.match(s.text(), /your stake is lost\. If they declare it void, your stake comes back by itself/); assert.equal(line(s), ''); assert.equal(s.one('arena-load-back').hidden, false);
});
test('#7557 the next round costs something else than the tile said at the tap: he waits, and nothing is staked at that price', async () => {
  const rounds = [nb(A, 8000)], s = timed(rounds); await s.run(1000); rounds.push(nb(B, 98000, { stakeMsat: '200000' })); s.mine.dataset.stake = '200'; await s.run(5000); assert.deepEqual(s.w.joined, []);
  rounds.shift(); await s.run(5000); assert.deepEqual(s.w.joined, []); rounds.push(nb(A, 150000)); await s.run(2000); assert.deepEqual(s.w.joined, [A], 'the price he said yes to');
});
test('#7557 a line on which no round has the time for a stake: said at once on the screen, nothing is waited for or staked, the next tap says it too', async () => {
  const go = async (againMs, bal) => { const st = { ready: false, load: null, big: null, why: '' }, s = timed([nb(A, 20000), nb(B, 110000)], { round: () => st }); s.window.ARENA_WALLET_BALANCE = bal; await s.run(1000); Object.assign(st, { ready: true, filesFrom: SEAT, againMs }); await s.run(1000); return s; };
  const s = await go(80000, { parts: [] }), says = () => { assert.match(s.one('arena-load-said').textContent, /^Your line is too slow to play this game with a stake: .* Nothing was paid\.$/); assert.equal(s.one('arena-load-back').hidden, false); assert.equal(s.one('arena-load-back').textContent, 'Back to the games'); assert.equal(line(s), ''); };
  says(); await s.run(5000); says(); assert.deepEqual(s.w.joined, []); assert.equal(s.window.ARENA_HOSTED_WAITS(), false);
  s.back(); assert.equal(s.layer(), null); assert.match(s.mine.textContent, /too slow to play this game with a stake/); s.tap(s.mine); await s.run(1000); assert.deepEqual(s.w.joined, []); assert.match(s.mine.textContent, /too slow to play/);
  const k = await go(60000, { parts: [], arriving: 5 }); assert.deepEqual(k.w.joined, []); assert.match(k.text(), /Your sats are still arriving - you join as soon as they are in\./); assert.doesNotMatch(k.text(), /next one/);
  k.window.ARENA_WALLET_BALANCE = { parts: [] }; await k.run(1000); assert.deepEqual(k.w.joined, [B], '125 s are enough, and the round gives them');
});
test('#7642 a device whose clock is off: said at the tap, before a round is chosen, with nothing waited for; set right, the next tap plays', async () => {
  const why = 'Your device\u2019s clock is 40 s fast. Set it to automatic, then enter: nothing was paid', words = /Your device\u2019s clock is 40 s fast\. Set it to automatic, then enter: nothing was paid\./, on = (s) => s.mine.textContent + s.text();
  const with_ = (rounds, limit) => { const c = { off: null, asked: 0 }, s = timed(rounds, { win: { ARENA_CLOCK_ASK: () => { c.asked += 1; }, ARENA_CLOCK_LIMIT: () => limit, ARENA_CLOCK_OFF: (most) => (c.off && most < 40000 ? c.off : null) } }); return Object.assign(s, { c }); };
  // as measured: no round is listed for him, and the answer comes while the page looks for one
  const s = with_([], 10000); await s.run(2000); assert.ok(s.c.asked > 0); s.c.off = why; await s.run(1000); assert.match(on(s), words); assert.equal(s.window.ARENA_HOSTED_WAITS(), false); await s.run(3000); assert.match(on(s), words);
  s.tap(s.mine); await s.run(1000); assert.match(on(s), words); assert.deepEqual(s.w.joined, []);
  // known at the tap, with a round he could enter: none is chosen. Set right, the next tap enters it; from then on the entry's own check looks at the clock
  const t = with_([nb(A, 120000)], 10000); t.c.off = why; await t.run(1000); assert.deepEqual(t.w.joined, []); assert.match(on(t), words); t.c.off = null; t.tap(t.mine); await t.run(2000); assert.deepEqual(t.w.joined, [A]); t.c.off = why; await t.run(3000); assert.doesNotMatch(on(t), words);
});
test('#7642 a game without a limit of its own: named only when no round is to be seen 10 s after the tap, never where one can be played', async () => {
  const why = 'Your device\u2019s clock is 40 s fast. Set it to automatic, then enter: nothing was paid', win = { ARENA_CLOCK_ASK: () => {}, ARENA_CLOCK_LIMIT: () => 0, ARENA_CLOCK_OFF: (most) => (most < 40000 ? why : null) };
  const s = timed([], { win }); await s.run(8000); assert.doesNotMatch(s.mine.textContent + s.text(), /40 s fast/); await s.run(4000); assert.match(s.mine.textContent + s.text(), /40 s fast/);
  const p = timed([nb(A, 120000)], { win }); await p.run(3000); assert.deepEqual(p.w.joined, [A]);
});
test('#7642 a player whose stake is out is never told that nothing was paid, whatever his clock says', async () => {
  const why = 'Your device\u2019s clock is 40 s fast. Set it to automatic, then enter: nothing was paid'; let out = true;
  const s = timed([], { win: { ARENA_CLOCK_ASK: () => {}, ARENA_CLOCK_LIMIT: () => 10000, ARENA_CLOCK_OFF: () => why, ARENA_HOSTER_WAITS: () => out } }); await s.run(3000); s.tap(s.mine); await s.run(2000); assert.doesNotMatch(s.mine.textContent + s.text(), /nothing was paid/);
  out = false; s.tap(s.mine); await s.run(2000); assert.match(s.mine.textContent + s.text(), /40 s fast/, 'once it is settled the clock is named');
});
