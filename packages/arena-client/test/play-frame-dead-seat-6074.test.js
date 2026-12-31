// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074: the hosting seat dies while a framed game (Up or Down, Rock Paper Scissors) loads - the frame stayed empty for good. The page's own playFrame
// over stand-in seats: the round is opened at the next node that stands, with the same session. PAGE_HTML names another index.html, to see it red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as H from '../src/handoff.js';

const HTML = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const SRC = HTML.slice(HTML.indexOf('      const playFrame = ('), HTML.indexOf('      const goHosted = '));
const RID = 'ab'.repeat(32), GID = 'cd'.repeat(32), CLIENT = 'ef'.repeat(32), key = (i) => String(i).repeat(64), at = (i) => `https://n${i}.example`, flush = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
const WAYS = { 'a proxy answers 502': async () => ({ ok: false, status: 502, text: async () => 'Bad gateway' }), 'nothing answers': () => new Promise(() => {}), 'the connection is refused': async () => { throw new TypeError('Failed to fetch'); } };

function lobby({ name = 'btc-updown-15m', version = 35 } = {}) {
  const w = { ms: 0, timers: [], dead: new Map(), frames: [], cards: [], ls: [], kept: null, asked: [] };
  const later = (f, ms) => { w.timers.push({ at: w.ms + (ms || 0), f }); return w.timers.length; };
  w.pass = async (ms) => { for (const end = w.ms + ms; ;) { await flush(); const t = w.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!t) { w.ms = end; return; } w.timers.splice(w.timers.indexOf(t), 1); w.ms = Math.max(w.ms, t.at); t.f(); } };
  const node = (o = {}) => ({ style: {}, children: [], setAttribute() {}, appendChild(c) { this.children.push(c); c.parent = this; if (c.isFrame) c.fire('load'); }, remove() { this.gone = true; }, ...o });
  const frame = () => { const f = node({ isFrame: true, contentWindow: {}, on: [], addEventListener(t, g) { if (t === 'load') this.on.push(g); }, fire() { this.on.forEach((g) => g()); } }); w.frames.push(f); return f; };
  const document = { getElementById: () => null, createElement: (t) => (t === 'iframe' ? frame() : node()), body: node(), documentElement: { classList: { add() {}, remove() {} } } };
  // the frame's own load of the empty page, as a browser says it when the frame is put in
  document.body.appendChild = (c) => { for (const x of [c, ...c.children]) if (x.isFrame) x.fire('load'); };
  const manifest = { gameName: name, version, resultType: 2 };
  const window = { ARENA_STAKE_WORDS: (id, said) => `${said} (${id})`, ARENA_GAMES_FULL: [{ id: GID, manifest }], addEventListener: (t, g) => w.ls.push(g), removeEventListener: (t, g) => { w.ls = w.ls.filter((x) => x !== g); } };
  w.window = window;
  const seat = (u, o) => { const i = new URL(u).host[1]; w.asked.push(u); const d = w.dead.get(i); return d ? d(u, o) : Promise.resolve({ ok: true, status: 200, text: async () => '{}' }); };
  // whether a node stands is the library's own check (handoff-3978.test.js); here a dead one does not
  const stands = async (origin) => !w.dead.has(new URL(origin).host[1]);
  const C = { ...H, handoffProveAt: async (o) => (await stands(o) ? key(new URL(o).host[1]) : null), handoffReadyAt: async (o) => { await new Promise((r) => later(r, 1500)); return !w.notReady && (await stands(o)) ? { ok: true, client: CLIENT } : { ok: false, why: 'not ready' }; },
    seatAnswers: H.seatAnswers && ((o, x) => Promise.race([H.seatAnswers(o, x), new Promise((r) => later(() => r(false), 10000))])), frameWatch: H.frameWatch && ((x) => H.frameWatch({ ...x, later })) };
  const rec = { round: RID, clients: [CLIENT], sent: [{ node: key(1), origin: at(1), rank: 1, atMs: 1 }] };
  C.handoffRecordOf = () => w.kept || rec; C.handoffRemember = (s, r) => { w.kept = r; }; C.handoffPendingKeep = (t, h) => { w.pending = h; };
  const h = H.handoffMake({ roundId: RID, entryId: null, gameId: GID, clientHash: CLIENT, sessionKeyPkcs8: '302e020100300506032b657004220420' + '5a'.repeat(32), committee: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ node: key(i), endpoint: at(i) })), hoster: { node: key(1), rank: 1 }, expiresMs: 9e12, back: 'https://lobby.example/' });
  const play = new Function('C', 'window', 'document', 'fetch', 'store', 'tab', 'verify', 'card', 'close', 'roundCrumbs', 'confirmPage', 'returned', 'location', 'history', 'setTimeout', 'Date', 'console', `const frameScrollsOf = () => true;\n${SRC}\nreturn playFrame;`)(
    C, window, document, seat, () => null, () => null, () => true, (t, l) => w.cards.push([t, ...l]), () => {}, () => [], (r, e) => { w.opener = e.opener; }, async () => { w.back = true; }, { origin: 'https://lobby.example', pathname: '/' }, { replaceState() {} }, later, { now: () => w.ms }, { log() {}, warn() {}, error(x) { throw new Error(x); } });
  w.open = (files) => play(H.handoffPlayUrl(at(1), h).replace('#', files ? '?files=' + encodeURIComponent(files) + '#' : '#'), at(1), h);
  w.now = () => w.frames[w.frames.length - 1]; w.where = () => new URL(w.now().src).host;
  w.say = (state, f = w.now()) => { for (const g of [...w.ls]) g({ source: f.contentWindow, origin: new URL(f.src).origin, data: { type: 'arena-hosted-up', v: 1, round: RID, state } }); };
  return w;
}
for (const [what, dead] of Object.entries(WAYS)) {
  test(`#6074 ${what} while the game loads: the round is opened at the next node, with the same session`, async () => {
    const w = lobby(); w.open(); await w.pass(1000); w.dead.set('1', dead); w.dead.set('2', dead); await w.pass(30000);
    assert.equal(w.where(), 'n3.example', 'the frame stayed at the dead node');
    const d = H.handoffDecode(new URL(w.now().src).hash, { nowMs: 1 }); assert.equal(d.ok, true, d.why);
    assert.deepEqual([d.handoff.rank, d.handoff.session.slice(-4), d.handoff.round], [3, '5a5a', RID]);
    assert.deepEqual(w.kept.sent.map((x) => x.origin), [at(1), at(3)], 'the confirmation takes requests from the new node'); assert.equal(w.opener, w.now().contentWindow);
    w.say('here'); w.say('up'); const n = w.frames.length; w.dead.set('3', dead); await w.pass(120000); assert.equal(w.frames.length, n, 'a game that is up is never moved');
  });
  test(`#6074 ${what} before the first byte, an older client (Up or Down v33) that says nothing of itself: moved too`, async () => {
    const w = lobby({ version: 33 }); w.dead.set('1', dead); w.open(); await w.pass(30000); assert.equal(w.where(), 'n2.example');
    w.now().fire('load'); await w.pass(10000); const n = w.frames.length; w.dead.set('2', dead); await w.pass(120000); assert.equal(w.frames.length, n, 'loaded and its seat there: left alone from then on');
  });
}
test('#6074 the seat is back at once but its page was the proxy\'s error, or a script is missing: opened again at the next node', async () => {
  const a = lobby(); a.open(); await a.pass(500); a.now().fire('load'); await a.pass(6000); assert.equal(a.where(), 'n2.example');
  const b = lobby(); b.open(); await b.pass(500); b.say('broken'); await b.pass(3000); assert.equal(b.where(), 'n2.example');
});
test('#6074 a slow line is no dead seat: a seat that takes 8 s for each answer keeps its frame', async () => {
  const w = lobby(); w.dead.set('1', () => new Promise((r) => w.timers.push({ at: w.ms + 8000, f: () => r({ ok: true, status: 200 }) }))); w.open(); await w.pass(120000); assert.equal(w.frames.length, 1);
});
test('#6074 the player\'s own line is away for a moment: the frame is kept, no word of a failed game', async () => {
  const w = lobby(); w.open(); await w.pass(1000); for (let i = 1; i <= 7; i++) w.dead.set(String(i), WAYS['the connection is refused']);
  await w.pass(9000); w.dead.clear(); await w.pass(8000); assert.ok(w.frames.length <= 2); assert.deepEqual(w.cards, []);
});
test('#6074 no node stands: said, not an empty frame', async () => {
  const w = lobby(); w.open(); for (let i = 1; i <= 7; i++) w.dead.set(String(i), WAYS['a proxy answers 502']);
  await w.pass(90000); assert.equal(w.cards.length, 1); assert.equal(w.cards[0][0], 'Your game did not load');
  assert.match(w.cards[0][1], new RegExp(`Nothing was paid on the way\\. \\(${RID}\\)`), 'what became of the stake is asked for this round');
});
test('#6074 a player who left, or asked for his order, is not moved', async () => {
  const w = lobby(); w.open(); await w.pass(500);
  for (const g of [...w.ls]) g({ source: w.now().contentWindow, origin: at(1), data: { type: 'arena-confirm-request', id: 'x' } });
  w.dead.set('1', WAYS['a proxy answers 502']); await w.pass(60000); assert.equal(w.frames.length, 1);
});
const say = (w, data) => { for (const g of [...w.ls]) g({ source: w.frames[0].contentWindow, origin: at(1), data }); };
for (const [name, version] of [['btc-updown-15m', 35], ['rock-paper-scissors', 30]])
  test(`#6074 ${name}: the player taps his order or move while the next node is asked: his frame must stay`, async () => {
    const w = lobby({ name, version }); w.open(); await w.pass(500); w.say('here'); w.now().fire('load'); w.dead.set('1', WAYS['a proxy answers 502']);
    await w.pass(5000);   // both asks missed; the next node's ready probe (1.5 s of its 2 s) runs
    assert.equal(w.frames.length, 1); if (version === 35) w.say('up'); say(w, { type: 'arena-confirm-request', id: 'x' });
    await w.pass(5000); assert.equal(w.frames.length, 1, 'the frame with the player\'s order in it was taken away');
  });

test('#6074 the other nodes answer but are not ready: a game that is up with an order in it is not closed after 45 s', async () => {
  const w = lobby(); w.notReady = true; w.open(); await w.pass(500); w.say('here'); w.now().fire('load'); w.dead.set('1', WAYS['a proxy answers 502']);
  await w.pass(5500); w.say('up'); say(w, { type: 'arena-confirm-request', id: 'x' }); await w.pass(90000); assert.deepEqual(w.cards, []); assert.equal(w.now().gone, undefined);
});
test('#6074 the own line away for some seconds, the frame kept; the game said up and the order went in meanwhile: ten minutes later its seat dies, the game must stay', async () => {
  const w = lobby(); w.open(); await w.pass(500); w.say('here'); w.now().fire('load'); w.notReady = true; w.dead.set('1', WAYS['the connection is refused']);
  await w.pass(5200); w.dead.clear(); w.say('up'); say(w, { type: 'arena-confirm-request', id: 'x' });
  await w.pass(20000); assert.equal(w.frames.length, 1, 'kept'); w.notReady = false; const n = w.asked.length;
  await w.pass(600000); const asks = w.asked.length - n; w.dead.set('1', WAYS['a proxy answers 502']); await w.pass(30000);
  assert.equal(w.frames.length, 1, `moved ten minutes into the game; its seat was asked ${asks} times meanwhile`);
});
for (const version of [35, 33]) test(`#6074 the own line away while the game loads, version ${version}: the browser's error page in the frame is not left there`, async () => {
  const w = lobby({ version }); w.open(); await w.pass(500); w.notReady = true; w.dead.set('1', WAYS['the connection is refused']);
  await w.pass(5200); w.now().fire('load'); w.dead.clear(); await w.pass(20000); assert.equal(w.frames.length, 2, 'the frame stays empty');   // six nodes are asked one by one, 1.5 s each assert.equal(w.where(), 'n1.example');
  w.say('here'); w.now().fire('load'); w.say('up'); await w.pass(120000); assert.equal(w.frames.length, 2); assert.deepEqual(w.cards, []);
});
test('#6074 version 33, its seat away for one ask while it loaded: loaded once more at the SAME address, where its orders are kept, and then left alone', async () => {
  const w = lobby({ version: 33 }); w.dead.set('1', WAYS['a proxy answers 502']); w.open(); await w.pass(2600); w.now().fire('load'); w.dead.clear(); await w.pass(8000); assert.equal(w.where(), 'n1.example'); assert.equal(w.frames.length, 2);
  w.now().fire('load'); await w.pass(120000); assert.equal(w.frames.length, 2); assert.deepEqual(w.cards, []);
});
test('#6074 version 33, loaded, its seat silent for one ask and no other node ready: the game is loaded again, not closed', async () => {
  const w = lobby({ version: 33 }); w.notReady = true; w.dead.set('1', WAYS['the connection is refused']); w.open(); await w.pass(2600); w.now().fire('load'); w.dead.clear(); await w.pass(10000); w.now().fire('load'); await w.pass(60000);
  assert.deepEqual(w.cards, []); assert.equal(w.where(), 'n1.example'); assert.equal(w.frames.length, 2);
});
for (const [name, first, want] of [['another node gave the files', at(4), at(4)], ['the dead node itself gave them', at(1), at(1)]]) {
  test(`#7712 the hoster dies while the game loads, ${name}: the next address names it`, async () => {
    const w = lobby(); w.open(first);
    await w.pass(1000); w.dead.set('1', WAYS['a proxy answers 502']); await w.pass(30000);
    assert.equal(w.where(), 'n2.example'); assert.equal(new URL(w.now().src).searchParams.get('files'), want);
  });
}
test('#7822 a game that says it is up is handed this round\'s orders; one that is only loading, or says nothing of itself, is not', async () => {
  for (const [version, states, want] of [[35, ['here'], []], [35, ['here', 'up'], [RID]], [33, ['up'], []]]) {
    const w = lobby({ version }), asked = []; w.window.ARENA_ORDER_ACTS = { listKept: async (round) => { asked.push(round); } }; w.open(); await w.pass(500); for (const s of states) w.say(s); assert.deepEqual(asked, want, `version ${version}: ${states}`);
  }
});
