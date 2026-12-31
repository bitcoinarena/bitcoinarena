// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5217 (WebKit, 2026-12-16): an Up or Down order, its cancel, then an order again while the first one's join still sent its entry to the slower seats. The
// lobby starts no second join, so the new order must be refused at once with nothing locked - not answered with the first one's entry (kanban #5410), nor
// waited for in vain. The page's own confirmation runs here over a stand-in join. Also #3075, #3709: an order the round's seats cannot take is refused in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function lobby() {
  const a = PAGE.indexOf('    // THE 90 S RUN FROM THE JOIN'), b = PAGE.indexOf('    function openMoney(', a), store = new Map(), w = { n: 0 };
  assert.ok(a > 0 && b > a);
  Object.assign(w, { window: w, ARENA_STAKE_WORDS: (_, said) => said, console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    ARENACLIENT: { confirmOrderMost: () => 51 }, confirmLobbyFor: async () => {}, openMoney: async () => ({ ok: true }), ARENA_LOBBY_ROWS: [{ id: R, joinable: true }] });
  // entered at once, sent on to the slower seats for `slowMs`; an order beside a join of the round already going is refused; the tile's own look at the round gives way to it
  w.slowMs = 400; w.ARENA_LOBBY_ACT = { join(round, { press }) {
    const g = w.ARENA_JOIN; if (g && g.state === 'joining' && g.round === round && !g.looking) { w.ARENA_JOIN_ANSWER = { ok: false, why: 'still placed' }; return false; }
    if (w.refuse) { w.ARENA_JOIN = press.join = { state: 'refused', round, why: w.refuse }; press.refused = w.refuse; return true; }
    const entry = ['aa', 'bb', 'cc'][w.n++], j = w.ARENA_JOIN = press.join = { state: 'joining', round };
    setTimeout(() => { press.picked = { entryIdHex: entry, state: 'placed' }; }, 30); setTimeout(() => { press.picked = { entryIdHex: entry, state: 'placed' }; j.state = 'picked'; }, w.slowMs);
    return true; } };
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w);
  w.order = () => Promise.race([w.ARENA_CONFIRM_ACTS.order({ kind: 'order', round: R, side: 0, price: 50000, size: 100, expiry: 0 }, { round: R, game: 'g' }).then((x) => JSON.parse(JSON.stringify(x))), sleep(3000).then(() => ({ waits: true }))]);
  return w;
}
test('#5217 a second order while the first still goes in is refused at once; when it is in, a new order is a new entry', async () => {
  const w = lobby(); assert.deepEqual(await w.order(), { ok: true, result: { entry: 'aa' } });
  const two = await w.order(); assert.equal(two.waits, undefined, 'the second order is waited for in vain'); assert.equal(two.ok, false); assert.match(two.why, /still going in - nothing was locked/);
  await sleep(500); assert.deepEqual(await w.order(), { ok: true, result: { entry: 'bb' } }); assert.equal(w.n, 2);
});
test('#5217 the first order is never held back by the join of the tile\'s own tap', async () => {
  const w = lobby(); w.ARENA_JOIN = { state: 'joining', round: R, looking: true };
  assert.deepEqual(await w.order(), { ok: true, result: { entry: 'aa' } });
});
// what the page says of a round that cannot be joined: gone, held back, about to close, its seats waited for, named but not open yet
function notReadyWords() {
  const x = PAGE.indexOf('const notJoinableWhy = (id) => {'), y = PAGE.indexOf('\n      };', x) + 9, now = Date.now();
  const why = (window) => new Function('window', 'ORDER_CUTOFF_MS', `${PAGE.slice(x, y)} return notJoinableWhy('${R}');`)({ ARENA_STAKE_WORDS: (_, said) => said, ...window }, 5000), row = (o) => ({ ARENA_LOBBY_ROWS: [{ id: R, entryCloseMs: now + 600000, ...o }] });
  return [why({}), why({ ARENA_LOBBY_UNOFFERED: [{ id: R, why: 'seating' }] }), why(row({ entryCloseMs: now + 1000 })), why(row({ seating: { state: 'waiting' } })), why(row({ seating: { state: 'named' } }))];
}
test('#3075 #3709 an order for a round its seats have not got ready is refused in the player\'s words, and the game gets them', async () => {
  const said = notReadyWords();
  for (const s of said) assert.match(s, /tap again/, s); assert.match(said[4], /nothing was paid/);
  const w = lobby(); w.refuse = said[3]; const got = await w.order(); assert.equal(got.ok, false); assert.equal(got.why, said[3]);
});
test('#3075 a round that is not ready asks for no "Something went wrong" report; a real failure does', () => {
  const a = PAGE.indexOf('    window.ARENA_ERROR_FEEDBACK = (text) => {'), b = PAGE.indexOf('\n    };', a) + 7, asked = [];
  assert.ok(a > 0 && b > a);
  const node = () => ({ style: {}, setAttribute() {}, append() {}, remove() {} }), w = {};
  const document = { getElementById: () => null, createElement: node, body: { appendChild: (n) => asked.push(n.id) } };
  new Function('window', 'document', 'feedbackUrl', 'bountyForm', 'errorsAsked', 'setTimeout', PAGE.slice(a, b))(w, document, () => 'x', () => false, new Map(), () => {});
  for (const why of notReadyWords()) w.ARENA_ERROR_FEEDBACK('Joining a round failed: ' + why);
  assert.deepEqual(asked, []);
  w.ARENA_ERROR_FEEDBACK('Joining a round failed: the stake was not taken');
  assert.deepEqual(asked, ['arena-error-feedback']);
});
