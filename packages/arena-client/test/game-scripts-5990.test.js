// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, owner 2026-12-23: every game but Next Block is open within 2 s of the tap. Measured that day: 2.3 to 3 s of 3.8 to 5 s were the page's scripts, asked for only
// when the game's page was there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { gameScripts, sharesWithFrames, lineSpared, AHEAD_STORE } from '../src/game-scripts.js';
import { sameSite } from '../src/game-prefetch.js';

const G = '11'.repeat(32), N = '33'.repeat(32), HERE = 'https://here.net.x.org', A = 'https://a.net.x.org', B = 'https://b.net.x.org', JS = ['aa', 'bb', 'cc'].map((x) => '/asset/' + x.repeat(32));
const tick = () => new Promise((r) => setImmediate(r));
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
/** A net whose files come when the test says so. */
function net({ js = JS, size = 1000, sent = null, status = 200 } = {}) {
  const w = { asked: [], open: new Map(), aborted: [], prio: [] };
  w.fetcher = async (url, o = {}) => {
    w.asked.push(url);
    if (url.includes('/hosting/client')) return { ok: true, status: 200, text: async () => js.map((p) => `<script src="${p}" integrity="x"></script>`).join('') };
    w.prio.push(o.priority);
    await new Promise((ok, no) => { w.open.set(url, ok); if (o.signal) o.signal.addEventListener('abort', () => { w.open.delete(url); w.aborted.push(url); no(new Error('aborted')); }); });
    let read = false; return { ok: status === 200, status, headers: { get: () => (sent === null ? null : String(sent)) }, body: { getReader: () => ({ read: async () => (read ? { done: true } : ((read = true), { done: false, value: new Uint8Array(size) })) }) } };
  };
  w.come = async (url) => { const f = w.open.get(url); w.open.delete(url); if (f) f(); await settle(); };
  w.files = () => w.asked.filter((u) => u.includes('/asset/'));
  return w;
}

test('the tap asks for every script of the hosting node at once, and answers when they are read', async () => {
  const w = net(), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher }); const p = s.tap({ name: 'rock-paper-scissors', gameId: G, origin: A }); await settle();
  assert.deepEqual(w.files(), JS.map((x) => A + x)); assert.deepEqual(w.asked[0], `${HERE}/hosting/client?game=${G}`); assert.deepEqual([...new Set(w.prio)], ['high']);
  for (const x of JS) await w.come(A + x); assert.equal(await p, true);
});
test('Next Block is never loaded here, nor anything that names no game or no node', async () => {
  const w = net(), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher });
  assert.equal(await s.tap({ name: 'nextblock', gameId: N, origin: A }), false); assert.equal(await s.tap({ name: 'x', gameId: 'no', origin: A }), false); assert.equal(await s.tap({ name: 'x', gameId: G, origin: null }), false); assert.deepEqual(w.asked, []);
});
test('a second tap on the same round asks for nothing twice; a tap that goes to another node ends the first one\'s loads', async () => {
  const w = net(), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher }); s.tap({ name: 'x', gameId: G, origin: A }); await settle(); s.tap({ name: 'x', gameId: G, origin: A }); await settle(); assert.equal(w.files().length, 3);
  s.tap({ name: 'x', gameId: G, origin: B }); await settle(); assert.deepEqual(w.aborted, JS.map((x) => A + x)); assert.equal(w.files().length, 6);
});
test('a node that refuses or a seat that names no client: false, never an error', async () => {
  const w = net({ status: 503 }), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher }), p = s.tap({ name: 'x', gameId: G, origin: A }); await settle(); for (const x of JS) await w.come(A + x); assert.equal(await p, false);
  assert.equal(await gameScripts({ here: HERE, shares: () => true, fetcher: async () => ({ ok: false, status: 404 }) }).tap({ name: 'x', gameId: G, origin: A }), false);
});

test('#6885 a node on another site gets nothing: its page would not find what the lobby fetched', async () => {
  const w = net(), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher }); assert.equal(await s.tap({ name: 'x', gameId: G, origin: 'https://seat.other.org' }), false); assert.deepEqual(w.asked, []);
  for (const o of [A, 'https://net.x.org', HERE]) assert.equal(sameSite(HERE, o), true, o);
  for (const [h, o] of [[HERE, 'https://b.x.org'], ['https://a.github.io', 'https://b.github.io'], ['https://a.co.uk', 'https://b.co.uk'], [HERE, 'http://a.net.x.org'], ['http://10.0.0.1', 'http://9.0.0.1'], ['https://[::1]', 'https://[::2]'], [HERE, 'x']]) assert.equal(sameSite(h, o), false, h + ' ' + o);
  assert.equal(sameSite('http://127.0.0.1:1', 'http://127.0.0.1:2'), true);
});

// ---- loading ahead
const RPS = 'rock-paper-scissors', UD = 'btc-updown-15m', G2 = '22'.repeat(32);
/** A browser: its store, its clock, and what it has read whole stays in it. */
function browser(o = {}) {
  const w = net(o); w.t = 1800000000000; w.disk = {}; w.held = new Set(); w.line = null; const real = w.fetcher;
  w.fetcher = async (url, x = {}) => { if (!w.held.has(url)) { const r = await real(url, x); if (url.includes('/asset/')) w.held.add(url); return r; } return { ok: true, headers: { get: () => null }, body: { getReader: () => ({ read: async () => ({ done: true }) }) } }; };
  w.lobby = (more = {}) => gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher, now: () => w.t, line: () => w.line, store: () => ({ getItem: (k) => w.disk[k] ?? null, setItem: (k, v) => { w.disk[k] = v; } }), ...more });
  w.book = () => JSON.parse(w.disk[AHEAD_STORE] || '{}'); w.all = async (s, m, n = 30) => { for (let i = 0; i < n; i++) { s.ahead(m); await settle(); for (const u of [...w.open.keys()]) await w.come(u); } };
  return w;
}
const want = (name, gameId, origin, soon = true) => ({ name, gameId, origin, soon });

test('loaded ahead one after the other at low priority; at the tap everything is here and nothing comes over the line', async () => {
  const w = browser(), s = w.lobby(), m = { ready: true, wants: [want(RPS, G, A)] }; s.ahead(m); await settle(); s.ahead(m); await settle();
  assert.deepEqual(w.files(), [A + JS[0]], 'one at a time'); await w.come(A + JS[0]); assert.deepEqual(w.files(), [A + JS[0], A + JS[1]]); await w.all(s, m, 3); assert.equal(w.files().length, 3); assert.deepEqual([...new Set(w.prio)], ['low']);
  assert.equal(await s.tap({ name: RPS, gameId: G, origin: A }), true); assert.equal(w.files().length, 3);
});
test('nothing ahead while the lobby is not ready, on a line to spare, for Next Block, or for a node on another site', async () => {
  const w = browser(), s = w.lobby(); await w.all(s, { ready: false, wants: [want(RPS, G, A)] }, 3); await w.all(s, { ready: true, wants: [want('nextblock', N, A), want(RPS, G, 'https://seat.other.org'), want(RPS, G, null)] }, 3); assert.deepEqual(w.files(), []);
  for (const l of [{ saveData: true }, { type: 'cellular' }, { effectiveType: '3g' }, { effectiveType: '4g', downlink: 1.4 }]) { assert.equal(lineSpared(l), true); w.line = l; await w.all(s, { ready: true, wants: [want(RPS, G, A)] }, 2); }
  assert.deepEqual(w.files(), []); assert.equal(lineSpared(null), false); assert.equal(lineSpared({ effectiveType: '4g', downlink: 10 }), false);
});
test('no copy twice: another round at the same node, another page of this browser, nothing; a new node is one more copy', async () => {
  const w = browser(), m = (o) => ({ ready: true, wants: [want(RPS, G, o)] }); await w.all(w.lobby(), m(A)); assert.equal(w.files().length, 3); const s = w.lobby(); await w.all(s, m(A)); assert.equal(w.files().length, 3); await w.all(s, m(B)); assert.equal(w.files().length, 6); await w.all(s, m(A)); assert.equal(w.files().length, 6);
});
test('a game never tapped gets two nodes an hour, the one played last goes first and on', async () => {
  const o = (i) => `https://n${i}.net.x.org`, w = browser(), s = w.lobby(); for (let i = 0; i < 5; i++) await w.all(s, { ready: true, wants: [want(UD, G2, o(i))] }, 5); assert.equal(w.files().length, 6);
  w.t += 3601e3; await w.all(s, { ready: true, wants: [want(UD, G2, o(4))] }, 5); assert.equal(w.files().length, 9);
  const v = browser(), z = v.lobby(); await Promise.all([z.tap({ name: UD, gameId: G2, origin: o(0) }), (async () => { await settle(); for (const u of [...v.open.keys()]) await v.come(u); })()]);
  z.ahead({ ready: true, wants: [want(RPS, G, A), want(UD, G2, o(1))] }); await settle(); assert.ok(v.files().at(-1).startsWith(o(1))); for (let i = 1; i < 5; i++) await v.all(z, { ready: true, wants: [want(UD, G2, o(i))] }, 5); assert.equal(v.files().length, 15);
});
test('8 MB an hour as sent, never more: a file that does not fit is not read', async () => {
  const w = browser({ size: 9e6, sent: 3e6 }), s = w.lobby(), m = { ready: true, wants: [want(RPS, G, A), want(UD, G2, B)] }; await w.all(s, m); const spent = () => w.book().spent.reduce((a, [, n]) => a + n, 0);
  assert.equal(spent(), 6e6); const asked = w.files().length; assert.ok(asked <= 4, String(asked)); w.t += 60e3; await w.all(s, m, 5); assert.equal(w.files().length, asked, 'not asked again every second'); w.t += 3601e3; await w.all(s, m); assert.ok(w.files().length > asked);
});
test('a line measured slow is left alone for an hour', async () => {
  const w = browser({ size: 1e6 }), s = w.lobby(), m = { ready: true, wants: [want(RPS, G, A)] }; s.ahead(m); await settle(); w.t += 10000; s.ahead(m); await w.come(A + JS[0]); await w.all(s, m, 5); assert.equal(w.files().length, 1); w.t += 3601e3; await w.all(s, m, 5); assert.equal(w.files().length, 3);
});
test('the tap ends what is loaded for others and takes over what is on its way for it; nothing goes on ahead until the lobby says so again', async () => {
  const w = browser(), s = w.lobby(); s.ahead({ ready: true, wants: [want(UD, G2, B)] }); await settle(); s.tap({ name: RPS, gameId: G, origin: A }); await settle(); assert.deepEqual(w.aborted, [B + JS[0]]); assert.equal(w.files().filter((u) => u.startsWith(A)).length, 3); assert.equal(w.files().filter((u) => u.startsWith(B)).length, 1);
  const v = browser(), z = v.lobby(); z.ahead({ ready: true, wants: [want(RPS, G, A)] }); await settle(); z.tap({ name: RPS, gameId: G, origin: A }); await settle(); z.ahead({ ready: false, wants: [] }); assert.deepEqual(v.aborted, []); assert.deepEqual(v.files().sort(), JS.map((x) => A + x).sort(), 'the running one is not asked twice');
  const n = browser(), y = n.lobby(); y.ahead({ ready: true, wants: [want(RPS, G, A)] }); await settle(); y.tap({ name: 'nextblock', gameId: N, origin: B }); assert.equal(n.aborted.length, 1);
});
test('the lobby is left or a game starts: the load ahead ends at once', async () => {
  const w = browser(), s = w.lobby(); s.ahead({ ready: true, wants: [want(RPS, G, A)] }); await settle(); s.ahead({ ready: false, wants: [want(RPS, G, A)] }); await settle(); assert.equal(w.aborted.length, 1); assert.equal(w.files().length, 1);
  const v = browser(), z = v.lobby(); z.ahead({ ready: true, wants: [want(RPS, G, A)] }); await settle(); v.t += 6000; await v.come(A + JS[0]); assert.equal(v.files().length, 1, 'a lobby that says nothing more is no idle lobby');
});
test('the round passes while its files come: the next file is the next round\'s; a node that dies is left, the other game goes on', async () => {
  const w = browser(), s = w.lobby(); s.ahead({ ready: true, wants: [want(RPS, G, A)] }); await settle(); s.ahead({ ready: true, wants: [want(RPS, G, B)] }); await w.come(A + JS[0]); assert.deepEqual(w.files(), [A + JS[0], B + JS[0]]);
  const v = browser(), real = v.fetcher; v.fetcher = async (u, o) => { if (u.startsWith(A)) { v.asked.push(u); throw new Error('down'); } return real(u, o); }; const z = v.lobby(); await v.all(z, { ready: true, wants: [want(RPS, G, A), want(UD, G2, B)] });
  assert.equal(v.files().filter((u) => u.startsWith(A)).length, 1, 'not asked again every second'); assert.equal(v.files().filter((u) => u.startsWith(B)).length, 3);
});
test('a node that goes silent holds nothing up, and a browser without storage still loads each file once', async () => {
  const w = browser(), s = w.lobby({ stallMs: 20 }); s.ahead({ ready: true, wants: [want(RPS, G, A), want(UD, G2, B)] }); await new Promise((r) => setTimeout(r, 60)); assert.ok(w.aborted.includes(A + JS[0])); assert.ok(w.files().some((u) => u.startsWith(B)));
  const v = browser(), z = v.lobby({ store: () => { throw new Error('no storage'); } }); await v.all(z, { ready: true, wants: [want(RPS, G, A)] }); assert.equal(v.files().length, 3);
  const y = browser(); y.disk[AHEAD_STORE] = '{"kept":7,"spent":"x","copies":[null,5],"played":[]}'; await y.all(y.lobby(), { ready: true, wants: [want(RPS, G, A)] }); assert.equal(y.files().length, 3);
});

test('a browser whose frames do not find what the page read (WebKit: all of it came twice) loads nothing here', async () => {
  const w = net(), s = gameScripts({ here: HERE, fetcher: w.fetcher }); assert.equal(await s.tap({ name: 'x', gameId: G, origin: A }), false); s.ahead({ ready: true, wants: [{ name: 'x', gameId: G, origin: A, soon: true }] }); await settle(); assert.deepEqual(w.asked, []);
  assert.equal(sharesWithFrames({ userAgentData: { brands: [{ brand: 'Not A' }, { brand: 'Chromium' }] } }), true); for (const n of [undefined, {}, { userAgentData: { brands: [{ brand: 'x' }] } }]) assert.equal(sharesWithFrames(n), false);
});

// ---- the page's own part
const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, a); return PAGE.slice(i, PAGE.indexOf(b, i)); };
const R = 'cc'.repeat(32), U8 = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
function page({ name = 'orange-pill-run', committee = async () => [{ node: 'n' }], hosters = [{ origin: null }, { origin: A }, { origin: B }], usable } = {}) {
  const taps = [], aheads = [], picks = [], window = { ARENA_WALLET_BALANCE: { sats: 5 }, ARENA_ROUND_DRAWN: new Set(), ARENA_WALLET_USABLE: usable, ARENA_LOBBY_ROWS: [{ id: R, contract: { gameId: U8(G) } }], ARENA_GAMES_FULL: [{ id: G, manifest: { gameName: name } }], ARENA_HOSTED_COMMITTEE: committee, ARENA_HOSTERS_OF: () => hosters };
  const dom = {}, document = { hidden: false, querySelector: (q) => (dom.busy ? {} : null) }, box = { window, document, location: { origin: HERE }, console: { log() {} }, ARENACLIENT: { toHex: (u) => Buffer.from(u).toString('hex'), gameScripts: () => ({ picked: (x) => { picks.push(x); }, tap: async (x) => { taps.push(x); }, ahead: (x) => { aheads.push(x); }, aside: async () => null, free: () => !dom.slow }) } };
  Object.assign(box, { Map, Promise });  vm.createContext(box); vm.runInContext(cut('    const scripts = ARENACLIENT.gameScripts', '    // THE ROUND A TAP WOULD TAKE IS DRAWN') + '\nthis.scriptsAtTap = scriptsAtTap; this.wantAhead = wantAhead; this.scriptsAhead = scriptsAhead; this.lobbyIdle = lobbyIdle; this.boardAhead = boardAhead;', box); return { box, window, taps, aheads, picks, dom, last: () => { box.scriptsAhead(); return JSON.parse(JSON.stringify(aheads.at(-1))); } };
}
test('the page names the node the rank gives, the first with an address of its own', async () => {
  const p = page(); p.box.scriptsAtTap(R); await settle(); assert.deepEqual(JSON.parse(JSON.stringify(p.taps)), [{ name: 'orange-pill-run', gameId: G, origin: A }]);
});
test('whatever fails here, the join goes on: nothing is thrown', async () => {
  const p = page({ committee: async () => { throw new Error('no committee'); } }); p.box.scriptsAtTap(R); p.window.ARENA_LOBBY_ROWS = [{ id: R, contract: {} }]; p.box.ARENACLIENT.toHex = () => { throw new Error('x'); }; p.box.scriptsAtTap(R); p.box.scriptsAtTap('none'); await settle(); assert.deepEqual(p.taps, []);
});
test('both ways into a hosted round start the scripts before the join', () => {
  const joins = PAGE.match(/window\.ARENA_LOBBY_ACT\.join\(fit\.id[,)]/g) || [], led = PAGE.match(/if \(window\.ARENA_SCRIPTS_AT_TAP\) window\.ARENA_SCRIPTS_AT_TAP\(fit\.id\); window\.ARENA_LOBBY_ACT\.join\(fit\.id[,)]/g) || [];
  assert.equal(joins.length, 2); assert.equal(led.length, 2, 'the scripts first, whatever the join is told');
});
test('the page names the next round\'s node only once its committee is drawn, soonest rounds first, and touches nothing of the round', async () => {
  let drawn = 0; const p = page({ committee: async () => { drawn++; return [{ node: 'n' }]; } }), r = p.window.ARENA_LOBBY_ROWS[0], g = { id: G }, R2 = { id: 'dd'.repeat(32), contract: r.contract };
  for (const k of ['ARENA_HOSTED_LOOK', 'ARENA_HANDOFF', 'ARENA_HOSTED_GO']) p.window[k] = () => { throw new Error('a round was entered or handed over'); }; p.window.ARENA_LOBBY_ACT = { join: () => { throw new Error('joined'); } };
  const pick = [{ r: R2, soon: false }, { r, soon: true }]; p.box.wantAhead(g, pick); await settle(); assert.deepEqual(p.last(), { ready: true, wants: [] }); assert.equal(drawn, 0);
  p.window.ARENA_ROUND_DRAWN.add(R); p.window.ARENA_ROUND_DRAWN.add(R2.id); p.box.wantAhead(g, pick); p.box.wantAhead(g, pick); await settle(); p.box.wantAhead(g, pick); assert.equal(drawn, 2, 'asked once a round');
  assert.deepEqual(p.last().wants, [true, false].map((soon) => ({ name: 'orange-pill-run', gameId: G, origin: A, soon }))); p.box.wantAhead(g, [{ r: R2, soon: true }]); assert.equal(p.last().wants.length, 1);
});
test('the lobby is idle only with the wallet read now, the page looked at and no game starting or open', async () => {
  const p = page(), w = p.window; assert.equal(p.last().ready, true); p.box.document.hidden = true; assert.equal(p.last().ready, false); p.box.document.hidden = false; p.dom.busy = true; assert.equal(p.last().ready, false); p.dom.busy = false;
  for (const [k, v] of [['ARENA_JOIN', { state: 'joining' }], ['ARENA_PLAY_FRAME_AT', { round: R }], ['ARENA_POCKET_BALANCE', { restoring: true }], ['ARENA_WALLET_BALANCE', null], ['ARENA_WALLET_BALANCE', { sats: 5, last: 123 }]]) { const was = w[k]; w[k] = v; assert.equal(p.last().ready, false, k); w[k] = was; } assert.equal(p.last().ready, true);
});
test('ARENA_WALLET_USABLE: open and failed let it start, late waits for the balance', async () => {
  for (const [word, yes] of [['open', true], ['failed', true], ['late', false]]) { const p = page({ usable: Promise.resolve(word) }); p.window.ARENA_WALLET_BALANCE = null; await settle(); assert.equal(p.last().ready, yes, word); }
});
test('an entry that waits for its node (also after a reload) has the line alone: the lobby is not idle, and what runs ahead ends as the wait begins', async () => {
  const p = page(); p.window.ARENA_HOSTER_WAITS = () => true; assert.equal(p.last().ready, false); assert.equal(p.box.lobbyIdle(), false); p.window.ARENA_HOSTER_WAITS = () => false; assert.equal(p.last().ready, true);
  const kept = {}, line = /const HOSTER_WAIT = [^\n]*;/.exec(PAGE)[0], keep = /const keepWait = \(o, other = false\) => \{[\s\S]*?\};(?=\n)/.exec(PAGE)[0], keepWait = new Function('tab', 'window', line + keep + 'return keepWait;')(() => ({ setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } }), p.window);
  const n = p.aheads.length; keepWait({ startByMs: 1 }); assert.equal(Object.keys(kept).length, 1); assert.deepEqual(JSON.parse(JSON.stringify(p.aheads.slice(n))), [{ ready: false, wants: [] }]); keepWait(null); assert.equal(p.aheads.length, n + 1);
});
test('the day\'s board ahead: the round\'s own seats once their draw is here, only while the lobby is idle', async () => {
  const p = page(), got = [], r = p.window.ARENA_LOBBY_ROWS[0]; p.window.ARENA_DAY_BOARD_AHEAD = (...a) => { got.push(a); }; p.box.boardAhead(r); await settle(); assert.equal(got.length, 0, 'not drawn'); p.window.ARENA_ROUND_DRAWN.add(R);
  p.window.ARENA_HOSTER_WAITS = () => true; p.box.boardAhead(r); await settle(); assert.equal(got.length, 0); p.window.ARENA_HOSTER_WAITS = null; p.dom.slow = true; p.box.boardAhead(r); await settle(); assert.equal(got.length, 0, 'not now: asked again a second later'); p.dom.slow = false; p.box.boardAhead(r); await settle(); assert.equal(got[0][0], R); assert.equal(got[0][2].join(), [A, B].join()); assert.equal(typeof got[0][3], 'function');
});
test('a small read beside (the day\'s board) pays from the same hour, stops with the idle lobby and the tap, and never runs on a slow or metered line', async () => {
  const U = A + '/asset/board', w = browser({ size: 1000 }), s = w.lobby(), idle = { ready: true, wants: [] }, ask = async () => { const p = s.aside(U); await settle(); await w.come(U); return p; }; w.held.has = () => false;
  assert.equal(await ask(), null); assert.deepEqual(w.files(), [], 'no word of the lobby yet'); s.ahead(idle); await ask(); assert.equal(w.book().spent[0][1], 1000); w.line = { saveData: true }; s.ahead(idle); await ask(); assert.equal(w.files().length, 1); w.line = null;
  s.ahead(idle); s.aside(U); await settle(); s.ahead({ ready: false, wants: [] }); await settle(); assert.deepEqual(w.aborted, [U]); s.ahead(idle); s.aside(U); await settle(); s.tap({ name: RPS, gameId: G, origin: B }); await settle(); assert.equal(w.aborted.length, 2);
  const full = browser({ size: 9e6 }), f = full.lobby(); f.ahead(idle); const p = f.aside(U); await settle(); await full.come(U); assert.equal(await p, null); f.ahead(idle); assert.equal(await f.aside(U), null); assert.equal(full.files().length, 1, 'the hour is used up');
  const slow = browser({ size: 1e5 }), z = slow.lobby(); z.ahead(idle); const q = z.aside(U); await settle(); slow.t += 4000; z.ahead(idle); await slow.come(U); await q; z.ahead(idle); assert.equal(await z.aside(U), null); assert.equal(slow.files().length, 1, 'measured slow');
});
test('the search takes another node: what the tap asked of rank 1 ends at once, asked or not; the same node: it goes on', async () => {
  const w = net(), s = gameScripts({ here: HERE, shares: () => true, fetcher: w.fetcher }), t = { name: 'x', gameId: G, origin: A }; s.tap(t); await settle(); s.picked(A); assert.deepEqual(w.aborted, []); s.picked(B); await settle(); assert.deepEqual(w.aborted, JS.map((x) => A + x));
  s.tap(t); await settle(); s.picked(null); await settle(); assert.equal(w.aborted.length, 6); const v = net(), z = gameScripts({ here: HERE, shares: () => true, fetcher: v.fetcher }), p = z.tap(t); z.picked(B); assert.equal(await p, false); assert.deepEqual(v.files(), [], 'the list came after the search');
});
test('the page says where the search ended, before the game opens; a draw that comes later starts nothing', async () => {
  let draw; const p = page({ committee: () => new Promise((ok) => { draw = ok; }) }); p.box.scriptsAtTap(R); p.window.ARENA_SCRIPTS_PICKED(B); draw([]); await settle(); assert.deepEqual(p.taps, []); assert.deepEqual(p.picks, [B]);
  const h = PAGE.slice(PAGE.indexOf('window.ARENA_HANDOFF = async (o) => {')), a = h.indexOf('window.ARENA_SCRIPTS_PICKED(pick.ok ? pick.hoster.origin : null)'); assert.ok(a > 0 && a < h.indexOf('goHosted(url, pick.hoster.origin, h)')); assert.match(PAGE, /ARENA_SCRIPTS_PICKED\(to\.origin\);\n\s*playFrame\(/);
});

test('#7690 stands: true once every script of the rounds is kept, or where nothing is loaded ahead', async () => {
  const kept = new Map(), store = () => ({ getItem: (k) => kept.get(k) || null, setItem: (k, v) => kept.set(k, v) }), w = net(), want = { name: 'x', gameId: G, origin: A };
  const s = gameScripts({ here: HERE, shares: () => true, store, fetcher: w.fetcher }); assert.equal(await s.stands([want]), false);
  const p = s.tap(want); await settle(); for (const x of JS) await w.come(A + x); await p; assert.equal(await s.stands([want]), true); assert.equal(await s.stands([{ ...want, origin: B }]), false);
  assert.equal(await gameScripts({ here: HERE, shares: () => false, store, fetcher: w.fetcher }).stands([{ ...want, origin: B }]), true, 'a browser that loads nothing ahead');
});
