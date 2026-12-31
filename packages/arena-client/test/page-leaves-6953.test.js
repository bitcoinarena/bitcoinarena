// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6953: a game that is played at its node's own address opens by a full change of page, and the lobby's own step back in the browser's history (keepStep, each
// second and after each click) ended that move: the player stayed in the lobby. Run here: the page's own lines, in a browser that behaves as measured in Chrome - a step
// in the history ends a move under way, and answers with a popstate a moment later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a), j = PAGE.indexOf(b, i); assert.ok(i > 0 && j > i, a); return PAGE.slice(i, j); };
const HOSTED = cut('      const goHosted = (url, hoster, h) =>', "      // kanban #6029: the round's hosters in the order");
const STEPS = cut('      const overlayOpen = () => Object.values(OVERLAYS)', '\n    }\n    showTheLobbyIfOneWasNamed()');

function browser({ frame = false, inFrame = false, breaks = false, answers = 4 } = {}) {
  let now = 0, seq = 0; const jobs = new Map(), on = {}, went = [], did = []; let pending = null, back = 0;
  const at = (f, ms, every = 0) => { jobs.set(++seq, { f, t: now + ms, every }); return seq; }, clear = (id) => { jobs.delete(id); };
  const run = (ms) => { const end = now + ms; for (;;) { let n = null; for (const [id, j] of jobs) if (j.t <= end && (!n || j.t < n[1].t)) n = [id, j]; if (!n) break;
    now = Math.max(now, n[1].t); if (n[1].every) n[1].t += n[1].every; else jobs.delete(n[0]); n[1].f(); } now = end; };
  const fire = (name, e = {}) => { for (const f of on[name] || []) f(e); };
  const move = (url) => { if (breaks) throw new Error('no such address'); did.push('move'); pending = at(() => { pending = null; went.push(url); }, 300); };
  const history = { pushState() { back++; did.push('push'); }, go(n) { did.push('go ' + n); at(() => { if (pending) { clear(pending); pending = null; } back += n; fire('popstate'); }, answers); } };
  const window = { addEventListener: (n, f) => { (on[n] = on[n] || []).push(f); }, ...(inFrame ? { ARENA_FRAME: { openRound: () => move('framed') } } : {}) };
  const chosen = new Set(['arena-game-chosen']), box = { open: false };
  const document = { body: { classList: { contains: (c) => chosen.has(c) } }, addEventListener: window.addEventListener, getElementById: () => null };
  const goHosted = new Function('window', 'document', 'history', 'location', 'OVERLAYS', 'C', 'playFrame', 'gameOfHandoff', 'setTimeout', 'clearTimeout', 'setInterval', `${STEPS}\n${HOSTED}\nreturn goHosted;`)(
    window, document, history, { assign: move, href: 'https://lobby.example/' }, { box: { open: () => box.open, close: () => { box.open = false; } } }, { frameSpeaks: () => frame }, () => did.push('frame'), () => null, at, clear, (f, ms) => at(f, ms, ms));
  return { window, run, went, did, box, fire, click: () => fire('click'), go: () => goHosted('https://seat.example/play', 'https://seat.example', {}), steps: () => did.filter((x) => x.startsWith('go')).length, stop: () => { if (pending) clear(pending); pending = null; } };
}
// a game chosen: one entry in the history; its round named: the next look steps back
const chosenThenRound = (o) => { const b = browser(o); b.click(); b.run(1500); assert.deepEqual(b.did, ['push']); return b; };

test('the game opens although the page\'s own look at its history comes while the browser is on its way', () => {
  for (const ms of [1, 200, 499]) { const b = chosenThenRound(); b.run(500 - ms); b.window.ARENA_ROUND = {}; b.go(); b.run(2000); assert.deepEqual(b.went, ['https://seat.example/play'], ms + ' ms before the look'); assert.equal(b.steps(), 0); }
  const f = chosenThenRound({ inFrame: true }); f.window.ARENA_ROUND = {}; f.go(); f.run(2000); assert.deepEqual(f.went, ['framed']);
});
test('a paid entry: an overlay shut while the game\'s page is on its way ends nothing', () => {
  const b = chosenThenRound(); b.window.ARENA_ROUND = {}; b.box.open = true; b.click(); b.run(3000); assert.equal(b.steps(), 0);
  b.go(); b.box.open = false; b.click(); b.run(2000); assert.deepEqual(b.went, ['https://seat.example/play']);
});
test('a step back under way ends first, then the page leaves; also when it takes a second; one that never answers holds it 2 s', () => {
  for (const [answers, by] of [[4, 400], [1000, 1400], [1e9, 2400]]) { const b = chosenThenRound({ answers }); b.window.ARENA_ROUND = {}; b.click(); b.run(31); assert.equal(b.steps(), 1); b.go(); b.run(by);
    assert.deepEqual(b.went, ['https://seat.example/play'], answers + ' ms'); b.run(5000); assert.equal(b.did.filter((x) => x === 'move').length, 1); }
});
test('the page that stays steps again: after a move that threw, the browser\'s back, a page given back by the browser, and a minute', () => {
  const thrown = chosenThenRound({ breaks: true }); thrown.window.ARENA_ROUND = {}; assert.throws(() => thrown.go(), /no such address/); thrown.run(1500); assert.equal(thrown.steps(), 1);
  const shown = chosenThenRound(); shown.window.ARENA_ROUND = {}; shown.go(); shown.stop(); shown.run(1500); assert.equal(shown.steps(), 0); shown.fire('pageshow', { persisted: false }); shown.run(1500); assert.equal(shown.steps(), 0);
  shown.fire('pageshow', { persisted: true }); shown.run(1500); assert.equal(shown.steps(), 1);
  const back = chosenThenRound(); back.go(); back.stop(); back.fire('popstate'); back.click(); back.run(1500); assert.deepEqual(back.did, ['push', 'move', 'push']);
  const late = chosenThenRound(); late.window.ARENA_ROUND = {}; late.go(); late.stop(); late.run(59000); assert.equal(late.steps(), 0); late.run(2500); assert.equal(late.steps(), 1);
});
test('a game in the lobby\'s own frame leaves nothing: the steps go on', () => {
  const b = chosenThenRound({ frame: true }); b.window.ARENA_ROUND = {}; b.go(); b.run(1500); assert.deepEqual(b.did, ['push', 'frame', 'go -1']);
});

// kanban #8110: the lobby tells the login page around it when a game runs, so that back does not throw it away. Without that page around it (no stage) it says nothing
const HEADPART = cut("    var staged = false, from = '';", '    if (top) { d.write(NOTICE');
const PLAYFRAME = cut('      const playFrame = (url, hoster, h,', '      const gameOfHandoff = (h) =>');

function loaded(staged) {
  const posted = [], parent = { postMessage: (m, to) => posted.push([m, to]) }, window = { parent, top: parent, ARENA_OUR_LOGIN: () => true, addEventListener() {}, removeEventListener() {} };
  new Function('framed', 'guarded', 'window', 'location', 'd', HEADPART)(true, staged, window, { ancestorOrigins: ['https://login.example'], origin: 'https://lobby.example', hostname: 'lobby.example' }, {});
  return { window, posted };
}
// the page's own playFrame, with a document that only takes what it is given
function frameFor(window) {
  const el = () => ({ style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, remove() {}, addEventListener() {}, contentWindow: {} });
  const document = { getElementById: () => null, createElement: el, body: el(), documentElement: el() };
  const C = { frameSaysUp: () => false, frameWatch: () => ({ end() {}, said() {}, loaded() {} }) };
  return new Function('window', 'document', 'C', 'frameScrollsOf', 'gameOfHandoff', 'close', 'confirmPage', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', `${PLAYFRAME}\nreturn playFrame;`)(
    window, document, C, () => false, () => null, () => {}, () => {}, () => 0, () => {}, () => 0, () => {});
}

test('#8110 the lobby says when a game runs', () => {
  const said = (posted) => posted.map(([m, to]) => { assert.equal(to, 'https://login.example'); assert.equal(m.t, 'arena-stage/1'); assert.equal(m.ask, 'play'); return m.framed ? [m.on, 'framed'] : [m.on]; });
  const l = loaded(true);
  assert.deepEqual(said(l.posted), [[false]], 'every load of the lobby');
  // a game at its node's own address: said before the page leaves; the page stays after all: said
  for (const breaks of [false, true]) {
    const words = [], b = chosenThenRound({ breaks }); b.window.ARENA_STAGE_PLAY = (on, framed) => { words.push([on, ...(framed ? ['framed'] : [])]); b.did.push('say ' + on); }; b.window.ARENA_ROUND = {};
    if (breaks) { assert.throws(() => b.go(), /no such address/); assert.deepEqual(words, [[true], [false]]); }
    else { b.go(); b.run(2000); assert.deepEqual(words, [[true]]); assert.deepEqual(b.did.slice(-2), ['say true', 'move']); b.fire('popstate'); assert.deepEqual(words, [[true], [false]], 'back while it was leaving: it stays'); b.fire('popstate'); assert.equal(words.length, 2, 'a later back says nothing'); }
  }
  // a game framed in the lobby, and its end
  l.posted.length = 0;
  frameFor(l.window)('https://seat.example/play', 'https://seat.example', { game: 'aa', round: 'r1' });
  assert.deepEqual(said(l.posted), [[true, 'framed']]);
  l.window.ARENA_PLAY_FRAME_END();
  assert.deepEqual(said(l.posted), [[true, 'framed'], [false]]);
  // a back in the lobby while a framed game runs does not end the protection, also with a leave still counted
  const words = [], b = chosenThenRound(); b.window.ARENA_STAGE_PLAY = (on) => words.push(on); b.window.ARENA_ROUND = {}; b.go(); b.stop(); words.length = 0;
  b.window.ARENA_PLAY_FRAME_END = () => {}; b.fire('popstate'); b.run(61000); assert.deepEqual(words, []);
});

test('#8110 a minute gone by does not drop the hold: no play false is said; a move that threw, the browser\'s back and a page given back still say it', () => {
  const staged = (o) => { const b = chosenThenRound(o), words = []; b.window.ARENA_STAGE_PLAY = (on) => words.push(on); b.window.ARENA_ROUND = {}; return { b, words }; };
  // a game's page that takes more than a minute: the lobby steps again, the page around it keeps its hold, and a new leave starts clean
  const slow = staged(); slow.b.go(); slow.b.stop(); slow.b.run(61000); assert.deepEqual(slow.words, [true]); assert.equal(slow.b.steps(), 1);
  slow.b.go(); slow.b.run(2000); assert.deepEqual(slow.words, [true, true]); assert.deepEqual(slow.b.went, ['https://seat.example/play']);
  const thrown = staged({ breaks: true }); assert.throws(() => thrown.b.go(), /no such address/); assert.deepEqual(thrown.words, [true, false]);
  for (const [name, e] of [['popstate', {}], ['pageshow', { persisted: true }]]) { const x = staged(); x.b.go(); x.b.stop(); x.b.fire(name, e); assert.deepEqual(x.words, [true, false], name); }
  const next = staged(); next.b.go(); next.b.stop(); next.b.go(); assert.deepEqual(next.words, [true, false, true]);
});

test('#8110 without the stage nothing is posted', () => {
  const l = loaded(false);
  assert.equal(l.window.ARENA_STAGE_PLAY, undefined); assert.equal(l.window.ARENA_TO_LOGIN, undefined);
  frameFor(l.window)('https://seat.example/play', 'https://seat.example', { game: 'aa', round: 'r1' });
  l.window.ARENA_PLAY_FRAME_END();
  assert.deepEqual(l.posted, []);
  const b = chosenThenRound(); b.window.ARENA_ROUND = {}; b.go(); b.run(2000); b.fire('popstate'); assert.deepEqual(b.went, ['https://seat.example/play']);
});
