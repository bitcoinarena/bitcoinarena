// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET'S CODE FIRST (kanban #5990): a tab that holds a wallet seed asks for the lock client's module in the head, before every other
// file, and the reads nobody waits for stand back until it is in. Measured before: the module was asked for only once the games screen stood,
// and a new player waited 27 of 28 s for it at 500 KB/s. The page's own lines are run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POCKET_SEED_FROM } from '../src/pocket-lobby.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const SEED = 'a'.repeat(64);
const later = () => new Promise((r) => setImmediate(r));

function headScript() {
  const m = /<script id="arena-wallet-code">([\s\S]*?)<\/script>/.exec(HTML);
  assert.ok(m, 'the page has the wallet-code script');
  return { code: m[1], at: m.index };
}

/** The head script in a tab with this session: what it asked for, and how to end the compile. */
function start({ seed = SEED, from = '', had = true } = {}) {
  const asked = [], window = {}, kept = had ? { 'arena.wallet.code': '1' } : {};
  window.localStorage = { getItem: (k) => kept[k] || null, setItem: (k, v) => { kept[k] = v; } };
  const session = { 'arena.player.seed': seed, 'arena.player.seed.from': from };
  window.sessionStorage = { getItem: (k) => session[k] || null };
  let ok, no;
  const WebAssembly = { compileStreaming: () => new Promise((r, x) => { ok = r; no = x; }) };
  const timers = [];
  new Function('window', 'WebAssembly', 'fetch', 'setTimeout', headScript().code)(window, WebAssembly, (url, init) => { asked.push([url, init]); return Promise.resolve({}); }, (f, ms) => timers.push([f, ms]));
  return { window, asked, timers, kept, ok: (m) => ok(m), no: (e) => no(e) };
}

test('a browser that had the module asks for it first, at high priority, and holds the line until it is in', async () => {
  const t = start(); await later();
  assert.deepEqual(t.asked, [['blwp_lock_client_bg.wasm', { priority: 'high' }]]);
  assert.equal(t.window.ARENA_LINE_HELD, true);
  t.ok('the module'); await later();
  assert.equal(t.window.ARENA_LINE_HELD, false);
  assert.equal(await t.window.ARENA_WALLET_CODE, true);
  assert.equal(await t.window.ARENA_LOCK_EARLY, 'the module');
  const { at } = headScript(), first = HTML.search(/<script\b[^>]*\bsrc=|<link rel="(stylesheet|preload)"/);
  assert.ok(at < first && at < HTML.search(/^<\/head>$/m), 'it stands in the head, before every other file of the page');
});

test('a module that does not come holds nothing for good: refused, or 20 s', async () => {
  const t = start(); await later(); t.no(new Error('503')); await later(); await later();
  assert.equal(t.window.ARENA_LINE_HELD, false);
  assert.equal(await t.window.ARENA_WALLET_CODE, false);
  const s = start(); const hold = s.timers.find((x) => x[1] === 20000); assert.ok(hold); hold[0]();
  assert.equal(s.window.ARENA_LINE_HELD, false);
});

test('what waits for a usable wallet is told once: open, failed, or late after 30 s', async () => {
  const open = start(); open.window.ARENA_WALLET_SAY('open'); open.window.ARENA_WALLET_SAY('failed');
  assert.equal(await open.window.ARENA_WALLET_USABLE, 'open');
  const none = start({ seed: '' });
  assert.equal(await none.window.ARENA_WALLET_USABLE, 'failed', 'no wallet to wait for');
  for (const from of ['', POCKET_SEED_FROM]) {
    const t = start({ from }), late = t.timers.find((x) => x[1] === 30000);
    assert.ok(late); late[0]();
    assert.equal(await t.window.ARENA_WALLET_USABLE, 'late');
  }
  // said by the balance read of an open wallet and by a failed open, never by the kept balance of a last visit
  assert.match(HTML, /if \(window\.ARENA_WALLETS\.size \|\| pocketMain !== null\) \{[\s\S]{0,300}ARENA_WALLET_SAY\('open'\)/);
  assert.match(HTML, /the early player wallet did not open: [\s\S]{0,500}ARENA_WALLET_SAY\('failed'\)/);
  assert.equal(HTML.split("ARENA_WALLET_SAY('open')").length - 1, 1);
});

test('no seed, or a pocket tab (the wallet frame has the copy): nothing is asked and nothing waits', async () => {
  for (const session of [{ seed: '' }, { from: POCKET_SEED_FROM }]) {
    const t = start(session);
    assert.deepEqual(t.asked, []);
    assert.equal(t.window.ARENA_LINE_HELD, false);
    assert.equal(await t.window.ARENA_WALLET_CODE, false);
  }
});

test('the loader takes the module that was compiled, and asks for none itself; without one it loads as before', async () => {
  const from = HTML.indexOf('  const lockWasm = () =>'), to = HTML.indexOf('  (function () {', from);
  assert.ok(from > 0 && to > from);
  for (const [early, want] of [[Promise.resolve('compiled'), { module_or_path: 'compiled' }], [Promise.reject(new Error('gone')), undefined], [undefined, undefined]]) {
    if (early) early.catch(() => {});
    const window = { ARENA_LOCK_EARLY: early }, got = [];
    const lock = { default: async (x) => { got.push(x); } };
    new Function('window', 'unityStartSettled', 'document', '__import', HTML.slice(from, to).replace("import('./blwp_lock_client.js')", "__import('./blwp_lock_client.js')"))(window, async () => {}, { body: { classList: { contains: () => false } } }, async () => lock);
    assert.equal(await window.ARENA_LOCK_WASM(), lock);
    assert.deepEqual(got, [want]);
    assert.ok(!window.ARENA_LOCK_EARLY);
  }
});

test('the rounds ahead are warmed only once the module is in: a committee reads a whole header chain', async () => {
  const from = HTML.indexOf('    const WARM_AT_ONCE = 2'), to = HTML.indexOf('    window.ARENA_WARM_ROUND = warmRound', from);
  assert.ok(from > 0 && to > from);
  let release; const prepared = [];
  const window = { ARENA_LINE_HELD: true, ARENA_WALLET_CODE: new Promise((r) => { release = r; }) };
  const warm = new Function('window', 'ROUND_PREP', 'prepRound', `${HTML.slice(from, to)}\nreturn warmRound;`)(window, new Map(), (id) => { prepared.push(id); return { signer: new Promise(() => {}) }; });
  warm('r1', { entryCloseMs: Date.now() + 60000 }, []);
  await later();
  assert.deepEqual(prepared, [], 'held');
  window.ARENA_LINE_HELD = false; release(true); await later(); await later();
  assert.deepEqual(prepared, ['r1']);
});

test('the games screen\'s federation check, the owed scan, the announcements and a table\'s ask stand back too', () => {
  for (const [after, what] of [['window.ARENA_FED_EARLY = true;\n', 'federation check'], ['async function findTheRoundsOwed(named) {\n', 'owed scan'],
    ['!window.ARENA_CURVE.verify) return;\n        if (window.ARENA_LINE_HELD)', 'announcements'], ['const ask = async () => {\n', 'table ask']]) {
    const at = HTML.indexOf(after);
    assert.ok(at > 0, what);
    assert.ok(HTML.slice(at, at + 2600).includes('if (window.ARENA_LINE_HELD) await window.ARENA_WALLET_CODE;'), what);
  }
});

test('#7690 a browser that never had it: the lobby and the first games go before it; a stake asks at once, a free game that opens goes first', async () => {
  const t = start({ had: false }); await later(); assert.deepEqual(t.asked, []); assert.equal(t.window.ARENA_LINE_HELD, true); assert.equal(t.window.ARENA_WALLET_WAITS(), true);
  t.window.ARENA_WALLET_GO(); await later(); assert.equal(t.asked.length, 1); assert.equal(t.window.ARENA_WALLET_WAITS(), false); t.ok('the module'); await later(); assert.equal(t.kept['arena.wallet.code'], '1');
  t.window.ARENA_WALLET_GO(true); await later(); assert.equal(t.asked.length, 1, 'once');
  const f = start({ had: false }); let up; f.window.ARENA_ROUND_LINE = { free: () => true, pays: () => false, wait: () => new Promise((r) => { up = r; }) };
  f.timers.find((x) => x[1] === 12000)[0](); await later(); assert.deepEqual(f.asked, [], 'a free game opens'); up(); await later(); assert.equal(f.asked.length, 1);
  const p = start({ had: false }); p.window.ARENA_ROUND_LINE = { free: () => true, pays: () => false, wait: () => new Promise(() => {}) }; p.window.ARENA_WALLET_GO(true); await later(); assert.equal(p.asked.length, 1, 'a stake');
  const c = start({ had: false }); c.timers.find((x) => x[1] === 12000)[0](); await later(); assert.equal(c.asked.length, 1, '12 s at the most');
});

test('#7690 a tapped free round asks no reserves and waits for none; the header file is asked for with the page', () => {
  assert.match(HTML, /freeOpens = !!\(window\.ARENA_ROUND_LINE && window\.ARENA_ROUND_LINE\.free\(\)\)\n[^\n]*ARENACLIENT\.dayGameOf\(chosen\.manifest\)\);[^\n]*\n\s+if \(ARENACLIENT\.fetchKeylessFederations [^\n]* && !freeOpens\) \{/);
  assert.ok(HTML.indexOf('ARENACLIENT.chainFileAhead()') > HTML.indexOf('<script src="legacy/games/nextblock/unity-page.js">'));
});

test('#7690 while the games are looked at a wallet opens once a tile has a round to join, at once with a stake, and after 2.5 s in any case', async () => {
  const from = HTML.indexOf('  const lockWasm = () =>'), to = HTML.indexOf('  (function () {', from);
  const open = (over) => { const timers = [], w = { now: 0, in: false, window: { ...over } }; const D = { now: () => 1000 + w.now };
    new Function('window', 'unityStartSettled', 'document', '__import', 'Date', 'setTimeout', HTML.slice(from, to).replace("import('./blwp_lock_client.js')", "__import('./blwp_lock_client.js')"))(w.window, async () => {}, { body: { classList: { contains: () => true } } }, async () => ({ default: async () => {} }), D, (f) => timers.push(f));
    w.window.ARENA_LOCK_WASM().then(() => { w.in = true; }); w.beat = async () => { for (let i = 0; i < 10; i++) await later(); for (const f of timers.splice(0)) f(); for (let i = 0; i < 10; i++) await later(); }; return w; };
  const a = open({}); await a.beat(); assert.equal(a.in, false); a.window.ARENA_TILE_ROWS = [{ joinable: false }]; await a.beat(); assert.equal(a.in, false); a.window.ARENA_TILE_ROWS = [{ joinable: true }]; await a.beat(); assert.equal(a.in, true);
  const b = open({}); await b.beat(); b.now = 2500; await b.beat(); assert.equal(b.in, true);
  const line = { free: () => false, pays: () => true, wait: async () => {} }, c = open({ ARENA_ROUND_LINE: line }); await c.beat(); assert.equal(c.in, true, 'a stake');
  const d = open({ ARENA_HOSTER_WAITS: () => true }); await d.beat(); assert.equal(d.in, true, 'a stake on its way');
});

test('#7690 the reserves\' key is read ahead only for a round whose join reads it: paid, its part not in the fee lock', () => {
  const a = HTML.indexOf('    function prefetchOrderReads(round, nodes) {'), code = HTML.slice(a, HTML.indexOf('\n    }\n', a) + 7); assert.ok(a > 0);
  const reads = ({ pays, inFee }) => { let n = 0; const C = { fetchReserveKey: async () => { n++; return { ok: true }; }, roundPays: () => pays, roundGiftsInFee: () => inFee };
    new Function('window', 'ARENACLIENT', 'round', code + 'prefetchOrderReads(round, []);')({}, C, { federationId: new Uint8Array(32) }); return n; };
  assert.deepEqual([reads({ pays: false, inFee: false }), reads({ pays: true, inFee: true }), reads({ pays: true, inFee: false })], [0, 0, 1]);
});
