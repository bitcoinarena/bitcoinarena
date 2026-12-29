// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN v35's HOSTED CLIENT AS IT RUNS (docs/regression/up-or-down.md): hosted.js, the market screen and the game script in one sandbox, framed by a
// lobby, over seven stand-in seats - what the player reads and what the lobby is sent. The view is a stand-in that keeps the last model it was drawn.
// UD_DIR names another folder of the three scripts (the ones before v35, to see it red).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { clientHtml, scriptsOf } from '../../../tools/hosted-games/client.mjs';
import { inlineHashes, playCsp } from '../src/hosted-client.js';
import { confirmOrderMost, frameBackOf, frameUpOf } from '../../arena-client/src/handoff.js';

const DIR = process.env.UD_DIR || new URL('../../../tools/hosted-games/', import.meta.url).pathname;
const FILES = [scriptsOf('btc-updown-15m').find((s) => s.key === 'hosted').path.replace('tools/hosted-games/', ''), 'updown-v30-market.js', 'updown-v30.js'].map((f) => readFileSync(join(DIR, f), 'utf8'));   // the shared part THIS version went out with (client.mjs pins it, kanban #7726)
const RID = 'ab'.repeat(32), GID = 'cd'.repeat(32), ENTRY = 'ee'.repeat(32), ORIGIN = 'https://lobby.example', SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => `https://n${n}.example`);
const HOSTER = SEATS[0], sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOOK = { batches: [{ k: '1', price: '50000' }], positions: [], refused: [], resting: { buys: [], sells: [] }, levels: { buys: [], sells: [{ outcome: 0, price: '50000', sharesMsat: '900000' }] } };
const json = (x) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(x)) });
/** The two ways a hosting seat dies, and an answer cut off while its body is read. */
const DEAD = { 'a proxy answers 502': async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('html'); } }),
  'a proxy answers 200 with its own page': async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }),
  'no answer at all': (u, o) => new Promise((_, no) => { if (o && o.signal) o.signal.addEventListener('abort', () => no(new Error('timeout')), { once: true }); }),
  'the connection is refused': async () => { throw new TypeError('Failed to fetch'); } };

async function client({ closeInMs = 600000, kept = {}, book = () => BOOK } = {}) {
  const w = { posted: [], drawn: null, on: null, dead: null, asks: [], timers: [], listeners: [], close: Date.now() + closeInMs };
  const parent = { postMessage: (m, o) => w.posted.push({ m: JSON.parse(JSON.stringify(m)), o }), closed: false };
  const h = { v: 1, round: RID, game: GID, hoster: '01'.repeat(32), rank: 1, client: '02'.repeat(32), back: ORIGIN + '/', committee: SEATS.map((endpoint) => ({ endpoint })), session: '00', expires: Date.now() + 3600000 };
  const mem = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; } });
  w.local = {}; const tab = { ['arena.hosted.handoff.' + RID]: JSON.stringify(h), ...kept };
  const el = () => ({ classList: { toggle() {}, add() {}, remove() {} }, textContent: '', className: '' }), els = {};
  const document = { hidden: false, getElementById: (id) => (els[id] = els[id] || el()), body: el() };
  const manifest = { outcomes: ['Up', 'Down'], roundPeriodMs: 900000, marketTerms: { nodeFeeBps: 50, donationBps: 50 } };
  const W = { parent, document, addEventListener: (t, f) => w.listeners.push(f), removeEventListener: (t, f) => { const i = w.listeners.indexOf(f); if (i >= 0) w.listeners.splice(i, 1); },
    sessionStorage: mem(tab), localStorage: mem(w.local), matchMedia: () => ({ matches: false, addEventListener() {} }), ARENA_CURVE: {},
    UpDownView: { mount: () => ({ kind() {}, draw: (m, on) => { w.drawn = m; if (on) w.on = on; } }) },
    ARENACLIENT: { CONFIRM_REQUEST: 'arena-confirm-request', CONFIRM_ANSWER: 'arena-confirm-answer', CONFIRM_READY: 'arena-confirm-ready', CONFIRM_PRICE_SCALE: 100000, confirmOrderMost,
      handoffDecode: () => ({ ok: false }), handoffCheck: (x) => ({ ok: true, handoff: x }), confirmUrl: () => '', handoffReturnUrl: (x) => `${x.back}?returned=${x.round}`, fromHex: () => new Uint8Array(48), toHex: (x) => x, roundId: () => RID,
      fetchGames: async () => ({ games: [{ id: GID, manifest }] }), joinFromQuery: async () => ({ round: { entryCloseMs: w.close, marketKind: 'book', stakeMsat: 0 }, nodes: SEATS }) } };
  const fetch = (u, o) => { const s = new URL(u).origin; w.asks.push(u); if (w.dead && s === HOSTER) return w.dead(u, o);
    return Promise.resolve(json(u.includes('/book') ? book() : { samples: [{ tick: 0, priceCents: 4500000 }, { tick: 300, priceCents: 4500100 }] })); };
  const every = (f, ms) => { const t = setInterval(f, ms); w.timers.push(t); return t; };
  const once = (f, ms) => { const t = setTimeout(() => { if (!w.over) f(); }, ms); if (ms > 2000) t.unref(); return t; };
  const ctx = { window: W, document, fetch, location: { pathname: '/play/' + RID, hash: '' }, history: { replaceState() {} }, atob: () => 'x'.repeat(32), AbortSignal, URL, console: { log() {}, error() {} },
    crypto: { subtle: { importKey: async () => ({}), exportKey: async () => ({ x: 'AA' }) } }, localStorage: W.localStorage, setTimeout: once, clearTimeout, setInterval: every, clearInterval, Uint8Array };
  for (const src of FILES) runInNewContext(src, ctx);
  await W.ARENA_HOSTED.ready; for (let i = 0; i < 200 && !(w.drawn && w.drawn.chance !== '…'); i++) await sleep(5);
  w.W = W; w.document = document; w.end = () => { w.over = true; w.timers.forEach(clearInterval); };
  w.asked = () => w.posted.filter((x) => x.m.type === 'arena-confirm-request').map((x) => x.m);
  w.answer = (r, a) => { for (const f of [...w.listeners]) f({ source: parent, origin: ORIGIN, data: { type: 'arena-confirm-answer', v: 1, id: r.id, ...a } }); return sleep(5); };
  w.live = () => W.ARENA_UPDOWN_V30.live;
  return w;
}
const run = (name, opts, f) => test(name, async () => { const c = await client(opts); try { await f(c); } finally { c.end(); } });

const past = Date.now(), order = { entry: ENTRY, round: RID, pick: 0, limitPrice: 60000, placedMs: past - 90000, orderExpiryMs: past - 30000, stakeMsat: 99000, entryCloseMs: past + 600000, cancelled: false, sells: [] };
for (const [what, how] of Object.entries(DEAD)) {
  run(`#6074 the hosting seat dies while an order goes in, ${what}: the order is asked, taken and shown, the book is read on`, {}, async (c) => {
    c.on.input('amt', '100'); c.dead = how; c.on.go();
    assert.equal(c.asked().length, 1); assert.equal(c.asked()[0].kind, 'order');
    await sleep(2100);   // past the reads two askers share
    const from = c.asks.length, t0 = Date.now(), b = await c.live().A.market.book(RID);
    assert.ok(b && b.levels.sells.length === 1, 'the book of the six living seats is not read');
    assert.ok(Date.now() - t0 < 3000, `the book waited ${Date.now() - t0} ms for the dead seat`); assert.ok(c.asks.length > from);
    await c.answer(c.asked()[0], { ok: true, result: { entry: ENTRY } }); c.on.menu(); c.on.menu();
    assert.equal(c.drawn.open.length, 1); assert.equal(c.drawn.open[0].tx, ENTRY); assert.equal(c.drawn.status.cls, 'ok', c.drawn.status.line);
  });
  run(`#6074 the hosting seat is dead at the window's end, ${what}: the player goes back to the lobby`, { closeInMs: 900 }, async (c) => {
    c.dead = how; for (let i = 0; i < 60 && !c.posted.some((x) => x.m.type === 'arena-hosted-back'); i++) await sleep(50);
    const back = c.posted.filter((x) => x.m.type === 'arena-hosted-back');
    assert.equal(back.length, 1); assert.equal(back[0].o, ORIGIN);
  });
}
const backOf = (c) => frameBackOf({ source: 1, origin: HOSTER, data: c.posted.find((x) => x.m.type === 'arena-hosted-back').m }, { win: 1, origin: HOSTER, round: RID, here: { origin: ORIGIN, pathname: '/' } });
run('#5126 a window that ended without an order of the player: the lobby is asked for the next one', { closeInMs: 700 }, async (c) => {
  await sleep(1000); assert.deepEqual(backOf(c), { search: '?returned=' + RID, next: true });
});
run('#5126 a window that ended with an order: back to its result, not on to the next window', { closeInMs: 700 }, async (c) => {
  c.on.go(); await c.answer(c.asked()[0], { ok: true, result: { entry: ENTRY } });
  await sleep(1000); assert.deepEqual(backOf(c), { search: '?returned=' + RID });
});
run('#3614 two quick taps on Buy: one order asked, and its progress stays on the screen', {}, async (c) => {
  c.on.go(); c.on.go(); await sleep(20); c.on.menu();
  assert.equal(c.asked().length, 1); assert.match(c.drawn.status.line, /^Placing your order/);
});
run('#3075 a window the seats have not ready yet is listed, but Buy is off and says so until they have', {}, async (c) => {
  const A = c.live().A, listed = A.allRows; assert.equal(c.drawn.go.disabled, false, 'Buy is off in a window that is ready');
  A.allRows = () => listed().map((r) => ({ ...r, joinable: false })); c.on.menu();
  assert.deepEqual([c.drawn.go.disabled, c.drawn.go.text], [true, 'Opening…']);
  A.allRows = listed; c.on.menu(); assert.equal(c.drawn.go.disabled, false);
});
run('#3792 a limit order of 10 shares at 60c is an order of 10 shares; a fraction is refused, not dropped', {}, async (c) => {
  c.on.mode('limit'); c.on.input('sh', '10'); c.on.input('lp', '60'); c.on.go();
  assert.deepEqual([c.asked()[0].size, c.asked()[0].price], [10, 60000]);
  await c.answer(c.asked()[0], { ok: false, why: 'declined' });
  for (const [k, v, m] of [['sh', '10.5', 'limit'], ['lp', '60.5', 'limit'], ['amt', '10.5', 'market']]) {
    c.on.mode(m); c.on.input('sh', '10'); c.on.input('amt', '100'); c.on.input(k, v); c.on.go();
    assert.match(c.drawn.err, /whole/, `${k} ${v}: ${c.drawn.err}`); assert.equal(c.drawn.go.disabled, true);
  }
  assert.equal(c.asked().length, 1);
});
run('#3710 an order past its own expiry says so', { kept: { ['arena.hosted.updown30.' + RID]: JSON.stringify([order]) } }, async (c) => {
  await sleep(20); c.on.menu(); assert.equal(c.drawn.open[0].chip[0], 'wait'); assert.match(c.drawn.open[0].chip[1], /^expired unfilled · stake back when the window settles/);
});
run('#3721 the totals of 49.5 won and 50 lost do not read "net −0"', {}, async (c) => {
  c.local['arena.updown.past.v1'] = JSON.stringify([{ entry: '1', closeMs: 1, side: 0, stakeMsat: 1, limit: 50, state: 'settled', pnlMsat: 49500, final: true }, { entry: '2', closeMs: 1, side: 0, stakeMsat: 1, limit: 50, state: 'settled', pnlMsat: -50000, final: true }]);
  c.on.menu(); const t = c.drawn.totals; assert.ok(!(t.netNum === '0' && t.netMsat < 0), `net ${t.netNum} with sign of ${t.netMsat}`);
});
run('#6075 the losing order of a decided window is said as lost, whatever part of it was never spent', {}, async (c) => {
  const U = c.W.ARENA_UPDOWN_V30, l = U.lineOf(order, { outcome: 1, final: true }, { shares: [165000, 0], cost: 66000 });
  assert.equal(l.state, 'settled'); assert.equal(l.payoutMsat, 0); assert.equal(l.netMsat, 66000);
});
run('#3787 #3611 the price to beat of the window stays on the screen when a read brings none', {}, async (c) => {
  for (let i = 0; i < 100 && !/45,000/.test(c.drawn.beat); i++) { c.on.menu(); await sleep(10); }
  assert.match(c.drawn.beat, /45,000\.00/); c.dead = DEAD['the connection is refused']; await sleep(50); c.on.menu(); assert.match(c.drawn.beat, /45,000\.00/);
});
run('#6020 a tab nobody looks at does not read the book', {}, async (c) => {
  c.document.hidden = true; const n = c.asks.length; for (let i = 0; i < 5; i++) await c.live().A.market.book(RID); assert.equal(c.asks.length, n);
});
run('#6074 the lobby hears from the client that its round is read', {}, async (c) => {
  const up = c.posted.filter((x) => x.m.type === 'arena-hosted-up'); assert.equal(up.length, 1); assert.equal(up[0].o, ORIGIN);
  assert.equal(frameUpOf({ source: 1, origin: HOSTER, data: up[0].m }, { win: 1, origin: HOSTER, round: RID }), 'up');
});
test('#6074 the page\'s last line says whether every script came, also when none did; the play policy allows it by its hash', () => {
  const html = clientHtml('btc-updown-15m'), tail = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html.toString('utf8'))[1], all = ['ARENACLIENT', 'ARENA_CURVE', 'ARENA_HOSTED', 'UpDownView', 'ARENA_UPDOWN_MARKET', 'ARENA_UPDOWN_V30'];
  const say = (have, framed = true) => { const got = [], w = Object.fromEntries(have.map((k) => [k, {}])); w.parent = framed ? { postMessage: (m) => got.push(JSON.parse(JSON.stringify(m))) } : w; runInNewContext(tail, { window: w, location: { pathname: '/play/' + RID } }); return got.map((data) => frameUpOf({ source: 1, origin: HOSTER, data }, { win: 1, origin: HOSTER, round: RID })); };
  assert.deepEqual(say(all), ['here']); assert.deepEqual(say([]), ['broken']); for (const k of all) assert.deepEqual(say(all.filter((x) => x !== k)), ['broken'], k); assert.deepEqual(say(all, false), []);
  const h = inlineHashes(html, 'script').at(-1); assert.ok(playCsp({ origin: HOSTER, client: html }).includes(h));   // the last line's (the first is the loading bar's)
});
const asks = (sells) => ({ book: () => ({ ...BOOK, levels: { buys: [], sells } }) });
run('#2836 with nobody selling no payout is promised', asks([]), async (c) => {
  c.on.input('amt', '100'); assert.equal(c.drawn.mwin, '–'); assert.match(c.drawn.mprice, /^no seller yet/);
});
run('#2929 the quote counts the shares that are offered, not the whole stake at the best price; no buyer, no sell', asks([{ outcome: 0, price: '10000', sharesMsat: '5000' }]), async (c) => {
  c.on.input('amt', '100'); assert.equal(c.drawn.mwin, '5 sats'); assert.match(c.drawn.mprice, /only 5 shares rest/);
  c.on.dir('sell'); assert.equal(c.drawn.go.disabled, true);
});
run('#2908 the minus goes down to the next step, not to 1', {}, async (c) => {
  for (const [from, to] of [['101', '100'], ['1001', '1000'], ['150', '100'], ['100', '90'], ['1000', '900']]) { c.on.input('amt', from); c.on.step(-1); assert.equal(c.drawn.form.amt, to); }
});
run('#3079 a locked order says when the window closes, never that it starts', {}, async (c) => {
  const L = c.live().A; c.W.ARENA_UPDOWN_MARKET({ ...L, market: { ...L.market, order: () => true }, state: () => ({ join: { round: RID, state: 'joining', stage: 'round starts in 5:00' }, picks: [] }) });
  c.on.go(); c.on.menu(); assert.equal(c.drawn.status.line, '✓ Order locked · the window closes in 5:00');
});
run('#459 #464 orders of another window or another wallet are never listed here, not even for a moment', { kept: { ['arena.hosted.updown30.' + 'fe'.repeat(32)]: JSON.stringify([order]) } }, async (c) => {
  for (let i = 0; i < 10; i++) { c.on.menu(); assert.equal(c.drawn.open.length, 0); assert.equal(c.drawn.past.length, 0); await sleep(10); }
});
run('#6040 a Buy that cannot be pressed always says why', asks([]), async (c) => {
  for (const mode of ['market', 'limit']) for (const amt of ['', '0', '1', '100', '1000000', 'x']) for (const lp of ['', '0', '60', '100']) for (const sh of ['', '1', '165', '999999999']) {
    c.on.mode(mode); c.on.input('amt', amt); c.on.input('lp', lp); c.on.input('sh', sh);
    if (c.drawn.go.disabled) assert.ok(c.drawn.err || c.drawn.status, `silent at ${mode} amount "${amt}" limit "${lp}" shares "${sh}"`);
  }
  c.on.mode('limit'); c.on.input('lp', '60'); c.on.input('sh', '165'); assert.equal(c.drawn.go.disabled, false, 'the order of the play test: 165 shares at 60');
  c.on.go(); c.on.menu(); assert.equal(c.drawn.go.disabled, true); assert.match(c.drawn.status.line, /^Placing your order/);
});
test('#451 #453 #610 the look: one width for the side on every card, the totals in one line on a phone, and nothing put in after the page is drawn', () => {
  const html = clientHtml('btc-updown-15m').toString('utf8'), css = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  assert.match(css, /\.ord\{grid-template-columns:72px minmax\(0,1fr\) fit-content\(48%\)\}/); assert.match(css, /\.pastc \.ph \.sd\{width:72px;flex:none;/);
  assert.match(css, /@media \(max-width:999px\)\{#histhead\{[^}]*\}#histhead \.tot\{flex:1 0 100%;text-align:left;white-space:nowrap;/);
  assert.ok(css.lastIndexOf('.ord{grid-template-columns:72px') > css.indexOf('.ord { display:grid;'), 'the later rule of the same weight stands');
  assert.ok(html.indexOf('<style>') < html.indexOf('<body>') && html.indexOf('id="back"') < html.indexOf('<script src='), 'its look and its way back stand before any script');
  for (const f of FILES) assert.doesNotMatch(f, /createElement\('style'\)|adoptedStyleSheets/);
});
run('#438 #3601 a tap says that the order is going in, and a refusal stays on the screen with its reason', {}, async (c) => {
  c.on.go(); c.on.menu(); assert.match(c.drawn.status.line, /^Placing your order/); assert.equal(c.drawn.flight.chip[1], 'placing…');
  await c.answer(c.asked()[0], { ok: false, why: 'the seats said no' }); c.on.menu();
  assert.equal(c.drawn.status.line, 'Order not placed: the seats said no'); assert.equal(c.drawn.flight.chip[1], 'not placed'); assert.equal(c.drawn.go.disabled, false);
});
const TRADED = () => ({ ...BOOK, positions: [{ entry: ENTRY, outcome: 0, shares: ['165000', '0'], cost: '66000', cancelled: false }], levels: { buys: [{ outcome: 0, price: '50000', netMsat: '90000' }], sells: [] } });
const handIn = (c, o = {}, from = {}) => { for (const f of [...c.listeners]) f({ source: c.W.parent, origin: ORIGIN, data: { type: 'arena-order-in', v: 1, round: RID, entry: ENTRY, pick: 0, limitPrice: 60000, expiry: 0, stakeMsat: 100000, cancelled: false, ...o }, ...from }); };
run('#6086 an order that traded after "not placed", handed in by the lobby: listed, its shares shown and for sale, the refusal gone', { book: TRADED }, async (c) => {
  for (const f of [...c.listeners]) f({ source: c.W.parent, origin: ORIGIN, data: { type: 'arena-confirm-ready', v: 1, round: RID, kinds: ['order', 'cancel', 'sell'] } });
  c.on.go(); await c.answer(c.asked()[0], { ok: false, why: 'not accepted' }); c.on.menu(); assert.match(c.drawn.status.line, /^Order not placed/);
  handIn(c, {}, { origin: 'https://evil.example' }); handIn(c, { round: 'fe'.repeat(32) }); c.on.menu(); assert.equal(c.drawn.open.length, 0);
  handIn(c); handIn(c); await sleep(10); c.on.menu(); assert.equal(c.drawn.open.length, 1); assert.equal(c.drawn.flight, null); assert.equal(c.drawn.status, null); assert.equal(c.drawn.shares[0].canSell, true);
  c.on.sellSide(0); c.on.max(); c.on.go(); const sell = c.asked().find((x) => x.kind === 'sell'); assert.deepEqual([sell.entry, sell.side, sell.size], [ENTRY, 0, 165]);
});
run('#6086 its cancel came after the trade: the shares are shown, and said to be paid at the close, not sold "in another tab"', { book: TRADED }, async (c) => {
  for (const f of [...c.listeners]) f({ source: c.W.parent, origin: ORIGIN, data: { type: 'arena-confirm-ready', v: 1, round: RID, kinds: ['order', 'cancel', 'sell'] } });
  handIn(c, { cancelled: true }); c.on.dir('sell'); assert.equal(c.drawn.shares[0].why, 'paid at the close'); assert.match(c.drawn.err, /is cancelled: they are not sold any more, but paid when the window closes/); assert.equal(c.drawn.go.disabled, true);
});
