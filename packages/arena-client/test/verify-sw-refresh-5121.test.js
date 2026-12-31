// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121b (the owner's phone 2026-12-15 17:25 local, "This page's code did not load on this device"): the node's guard kept the file list
// of the sign-in; after a page swap every new file was refused until the login page ran again, and a reload never runs it. The guard now reads
// its node's signed release again on a miss and takes it only under the release keys the login page configured; the lobby goes back through the
// login page when the guard still stops a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../../src/arena-ui/verify-sw.js', import.meta.url));
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const LOGIN = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const REG = readFileSync(new URL('../../../src/arena-ui/verify-sw.html', import.meta.url), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const MARK = '18cfd38c879ae352ceec8144e5c9afc26ce04427e223614b7922a42274314887';

function guard(net) {
  const store = new Map();
  const caches = { open: async () => ({ match: async (k) => (store.has(k) ? new Response(store.get(k)) : undefined), put: async (k, r) => { store.set(k, await r.text()); } }) };
  const told = [];
  const self = { ARENA_SW_TEST: true, location: { href: 'https://node.example/site/verify-sw.js', origin: 'https://node.example' }, registration: { scope: 'https://node.example/site/' },
    clients: { matchAll: async () => [{ postMessage: (m) => told.push(m) }] }, addEventListener: () => {} };
  const fetchFn = async (req) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    const k = u.pathname.startsWith('/site/') ? (u.pathname.slice(6) || 'index.html') : u.pathname;
    const b = net.get(k);
    return b ? new Response(b, { status: 200, headers: { 'content-type': 'text/plain' } }) : new Response('no', { status: 404 });
  };
  const ctx = vm.createContext({ self, caches, crypto: webcrypto, fetch: fetchFn, Request, Response, Headers, URL, TextEncoder, TextDecoder, DataView, BigInt, Uint8Array, Array, Number, String, Math, Date, JSON,
    module: { exports: null }, decodeURIComponent, atob, Set, Promise });
  vm.runInContext(SRC.toString(), ctx);
  return { sw: ctx.module.exports, told };
}
const listOf = (files) => ['arena-page-hashes/1', "csp default-src 'none'", ...Object.entries(files).map(([p, b]) => `${sha(b)}  ${b.length}  ${p}`)].join('\n') + '\n';
const req = (path, nav = false) => ({ url: `https://node.example/site/${path}`, mode: nav ? 'navigate' : 'cors', destination: nav ? 'document' : 'script' });
async function release(files, key, { mark = MARK } = {}) {
  const list = enc.encode(listOf(files));
  const sums = enc.encode(`${sha(list)}  PAGE-SHA256SUMS\n${mark}  TESTNET-DEV-BUILD\n`);
  const sig = Buffer.from(await webcrypto.subtle.sign({ name: 'Ed25519' }, key.privateKey, sums)).toString('base64');
  const pub = Buffer.from(await webcrypto.subtle.exportKey('raw', key.publicKey)).toString('hex');
  return { list, sums, sigs: enc.encode(`${pub} ${sig}\n`), pub };
}

test('#5121b a page swap: the guard takes the node\'s newer release under the configured key and serves the new files', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const v1 = { 'index.html': enc.encode('<p>b6</p>'), 'arena-client.js': enc.encode('x=6'), 'verify-sw.js': SRC };
  const net = new Map(Object.entries(v1));
  const { sw, told } = guard(net);
  const r1 = await release(v1, key);
  await sw.configure({ list: listOf(v1), selfHash: sha(SRC), trust: { keys: [r1.pub], threshold: 1, devMark: MARK } });
  assert.equal((await sw.answer(req('arena-client.js'))).status, 200);
  // the swap: new files, a new signed release at the node
  const v2 = { 'index.html': enc.encode('<p>b7</p>'), 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': SRC };
  const r2 = await release(v2, key);
  for (const [k, b] of Object.entries(v2)) net.set(k, b);
  net.set('/release/sums', r2.sums); net.set('/release/sums.sigs', r2.sigs); net.set('/release/page-hashes', r2.list);
  const a = await sw.answer(req('arena-client.js'), { files: false });
  assert.equal(a.status, 200, await a.clone().text());
  assert.equal(await a.text(), 'x=7');
  assert.ok(told.some((m) => m.t === 'arena-sw-refreshed'));
  const b = await sw.answer(req('index.html', true), { files: false });
  assert.equal(await b.text(), '<p>b7</p>', 'the kept list is the new one now');
});

test('#5121b no newer release is taken without the configured key, without the mark, or naming another guard', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const other = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const v1 = { 'arena-client.js': enc.encode('x=6'), 'verify-sw.js': SRC };
  const v2 = { 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': SRC };
  const cases = [
    ['another key signed it', async () => release(v2, other)],
    ['no testnet mark', async () => release(v2, key, { mark: '00'.repeat(32) })],
    ['another guard', async () => release({ 'arena-client.js': enc.encode('x=7'), 'verify-sw.js': enc.encode('evil guard') }, key)],
  ];
  for (const [label, make] of cases) {
    const net = new Map(Object.entries(v1));
    const { sw } = guard(net);
    const r1 = await release(v1, key);
    await sw.configure({ list: listOf(v1), selfHash: sha(SRC), trust: { keys: [r1.pub], threshold: 1, devMark: MARK } });
    const r2 = await make();
    net.set('arena-client.js', enc.encode('x=7'));
    net.set('/release/sums', r2.sums); net.set('/release/sums.sigs', r2.sigs); net.set('/release/page-hashes', r2.list);
    assert.equal((await sw.answer(req('arena-client.js'), { files: false })).status, 409, label);
  }
  // and a guard configured with no keys (an older login page) refreshes nothing
  const net = new Map(Object.entries(v1));
  const { sw } = guard(net);
  await sw.configure({ list: listOf(v1), selfHash: sha(SRC) });
  net.set('arena-client.js', enc.encode('x=7'));
  assert.equal((await sw.answer(req('arena-client.js'), { files: false })).status, 409);
});

test('#5121b the login page hands its keys to the guard; the lobby goes back through the login page on a guard stop or missing code', () => {
  assert.match(LOGIN, /const trust = \{ keys: \[\.\.\.p\.keys\], threshold: p\.threshold, \.\.\.\(testBuild \? \{ devMark: TESTNET_DEV\.mark \} : \{\}\) \};/);
  assert.match(LOGIN, /\.\.\.\(c\.trust \? \{ trust: c\.trust \} : \{\}\),/);
  assert.match(REG, /\.\.\.\(c\.trust && typeof c\.trust === 'object' \? \{ trust: c\.trust \} : \{\}\)/);
  assert.match(PAGE, /window\.ARENA_RELOGIN = \(why, ask = 'guard'\) => \{/);   // kanban #5414: the reason for the page around it goes with it; a guard stop is the default
  assert.match(PAGE, /m\.t === 'arena-sw-stop' && m\.path !== 'daily\.json' && \/does not list this file\|are not the signed ones\|no verified release\//);
  assert.match(PAGE, /if \(window\.ARENA_RELOGIN && window\.ARENA_RELOGIN\('arena-client\.js did not load'\)\)/);
});

test('#5121b the registrar never waits silently: limits on the guard, a stale guard dropped and the current one registered once more', () => {
  assert.match(REG, /const within = \(p, ms, v\) => Promise\.race/);
  assert.match(REG, /\}\), 5000, \{ t: 'arena-sw-refused', why: 'the guard did not answer within 5 s' \}\);/);
  assert.match(REG, /let reg = await within\(first, 10000, null\);/);
  assert.match(REG, /navigator\.serviceWorker\.getRegistrations\(\), 5000, \[\]\)\) await within\(r\.unregister\(\), 5000\)/);
  assert.match(REG, /return tries\(navigator\.serviceWorker\.register\('verify-sw\.js'/);
});

// kanban #7895: a guard that refuses new files never takes a player out of a game, a run or a payment. The lobby's own code, cut from the page and
// run here on a clock of the test's own; the guard's messages are the ones the real guard sends.
const cut = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to); assert.ok(a >= 0 && b > a, `the page's code from "${from}" to "${to}"`); return PAGE.slice(a, b); };
const RELOGIN_CODE = cut('window.ARENA_LOGIN_PAGE_URL = () => {', "let loadSeen = '', loadChangedAt");
const QUIET_CODE = cut('let healing = false, lastTap', 'window.ARENA_HEAL_WALLETS = async');
const WORDS = 'A new version of Bitcoin Arena is here. Sign in once more to get it.';
const BACK = 'https://login.example/login.html';
function lobby({ path = '/site/', framed = false, back = BACK, quietCode = true } = {}) {
  let now = 1_000_000, seq = 0, message = null;
  const timers = new Map(), ids = new Map(), left = [], taps = [], lines = [];
  const el = (tag) => ({ tag, id: '', kids: [], textContent: '', style: {}, setAttribute() {}, append(...k) { this.kids.push(...k); }, appendChild(k) { this.kids.push(k); }, remove() { ids.delete(this.id); },
    before(n) { ids.set(n.id, n); lines.push(n); } });
  const lobbyEl = el('div'); lobbyEl.id = 'arena-lobby'; ids.set('arena-lobby', lobbyEl);
  const session = new Map();
  const ctx = vm.createContext({
    document: { getElementById: (id) => ids.get(id) || null, createElement: el, createTextNode: (t) => ({ tag: '#text', textContent: t }), addEventListener: (n, f) => taps.push(f), body: { appendChild: (n) => { ids.set(n.id, n); lines.push(n); } } },
    location: { pathname: path, hostname: 'node.example', replace: (u) => left.push(u), assign: (u) => left.push(u) },
    navigator: { serviceWorker: { addEventListener: (n, f) => { if (n === 'message') message = f; } } },
    sessionStorage: { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => session.set(k, String(v)) },
    console: { warn() {}, log() {}, error() {} }, Date: { now: () => now }, Math, Number, String,
    setInterval: (f, ms) => { timers.set(++seq, { f, at: now + ms, every: ms }); return seq; },
    setTimeout: (f, ms) => { timers.set(++seq, { f, at: now + ms, every: 0 }); return seq; },
    clearInterval: (i) => timers.delete(i), clearTimeout: (i) => timers.delete(i),
  });
  ctx.window = ctx;
  ctx.ARENA_BROWSER_STORE = () => ({ getItem: (k) => (k === 'arena.login.back' ? back : null) });
  if (framed) ctx.ARENA_FRAME = {};
  vm.runInContext(RELOGIN_CODE, ctx);
  if (quietCode) vm.runInContext(QUIET_CODE, ctx);
  const tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      const [i, t] = next; now = t.at; if (t.every) t.at += t.every; else timers.delete(i); t.f();
    }
    now = end;
  };
  const open = (id) => { const e = el('iframe'); e.id = id; ids.set(id, e); };
  const close = (id) => ids.delete(id);
  const line = () => ids.get('arena-new-version') || null;
  return {
    ctx, left, lines, tick, open, close, line,
    tap: () => taps.forEach((f) => f()),
    tapOn: (target) => taps.forEach((f) => f({ target })),
    words: () => (line() ? line().kids[0].textContent : null),
    button: () => line().kids.find((k) => k.tag === 'button'),
    file: (p = 'arena-client.js') => message({ data: { t: 'arena-sw-stop', path: p, why: 'the signed release does not list this file' } }),
    guardRefused: () => message({ data: { t: 'arena-sw-stop', path: 'verify-sw.js', why: 'a changed guard was refused' } }),
  };
}
const BUSY_CASES = [
  ['a play frame', (p) => p.open('arena-play-frame'), (p) => p.close('arena-play-frame')],
  ['the client', (p) => p.open('arena-client'), (p) => p.close('arena-client')],
  ['a join', (p) => { p.ctx.ARENA_JOIN = { state: 'joining' }; }, (p) => { p.ctx.ARENA_JOIN = null; }],
  ['a stake asked', (p) => { p.ctx.ARENA_PRESSES_OPEN = new Set(['r']); }, (p) => { p.ctx.ARENA_PRESSES_OPEN.delete('r'); }],
  ['an order or take-back', (p) => { p.ctx.ARENA_ORDER_BUSY_UNTIL = 1e12; }, (p) => { p.ctx.ARENA_ORDER_BUSY_UNTIL = 0; }],
  ['a run in play', (p) => { p.ctx.ARENA_OPR_IN_PLAY = () => true; }, (p) => { p.ctx.ARENA_OPR_IN_PLAY = () => false; }],
  ['a hosted entry being made', (p) => { p.ctx.ARENA_HOSTED_GOING = 1; }, (p) => { p.ctx.ARENA_HOSTED_GOING = 0; }],
  // only this tab's own kept entry (here === true): an entry of another tab does not hold this one
  ['a kept entry of this tab', (p) => { p.ctx.ARENA_HOSTER_WAITS = (here) => here === true; }, (p) => { p.ctx.ARENA_HOSTER_WAITS = (here) => here !== true; }],
  ['a kept entry being checked', (p) => { p.ctx.ARENA_HOSTER_CHECKING = true; }, (p) => { p.ctx.ARENA_HOSTER_CHECKING = false; }],
  ['a withdrawal', (p) => { p.ctx.ARENA_WITHDRAWING = true; }, (p) => { p.ctx.ARENA_WITHDRAWING = false; }],
  ['an order going in or being taken back', (p) => { p.ctx.ARENA_ORDERS_GOING = new Set(['r:0']); }, (p) => { p.ctx.ARENA_ORDERS_GOING.delete('r:0'); }],
  ['the wallet sheet\'s ring', (p) => { p.ctx.ARENA_WALLET_BUSY = () => ({ text: 'x', ring: true }); }, (p) => { p.ctx.ARENA_WALLET_BUSY = () => ({ text: '', ring: false }); }],
];

test('#7895 busy and quiet: each condition holds both, a recent tap holds quiet only, an error while asking is busy', () => {
  for (const [label, start, end] of BUSY_CASES) {
    const p = lobby(); p.tick(200000);
    assert.equal(p.ctx.ARENA_QUIET(), true, label + ': before');
    start(p);
    assert.equal(p.ctx.ARENA_QUIET(), false, label);
    assert.equal(p.ctx.ARENA_BUSY(), true, label);
    end(p);
    assert.equal(p.ctx.ARENA_QUIET(), true, label + ': after');
    assert.equal(p.ctx.ARENA_BUSY(), false, label + ': after');
  }
  const p = lobby(); p.tick(200000); p.tap();
  assert.equal(p.ctx.ARENA_QUIET(), false, 'a tap');
  assert.equal(p.ctx.ARENA_BUSY(), false, 'a tap is not busy');
  p.tick(180000); assert.equal(p.ctx.ARENA_QUIET(), false); p.tick(1); assert.equal(p.ctx.ARENA_QUIET(), true);
  p.ctx.ARENA_OPR_IN_PLAY = () => { throw new Error('x'); };
  assert.equal(p.ctx.ARENA_BUSY(), true);
  assert.equal(p.ctx.ARENA_QUIET(), false);
});

test('#7895 a refused file while not busy leaves at once, also before the busy code has run', () => {
  for (const quietCode of [true, false]) {
    const p = lobby({ quietCode }); p.file();
    assert.deepEqual(p.left, [BACK]);
    assert.equal(p.line(), null);
  }
  const d = lobby(); d.file('daily.json'); d.tick(600000); assert.deepEqual(d.left, []);
});

test('#7895 a refused file in a game, a run or a payment: no leave and nothing said until it is over, then the line and the leave 10 s later', () => {
  for (const [label, start, end] of BUSY_CASES) {
    const p = lobby(); start(p); p.file(); p.file('other.js');
    p.tick(/ring/.test(label) ? 540000 : 600000);   // the ring counts for 10 minutes only
    assert.deepEqual(p.left, [], label);
    assert.equal(p.line(), null, label);
    end(p); p.tick(2000);
    assert.equal(p.words(), WORDS, label);
    p.file('third.js');
    p.tick(9999);
    assert.deepEqual(p.left, [], label + ': not before 10 s');
    p.tick(1);
    assert.deepEqual(p.left, [BACK], label);
    p.tick(600000);
    assert.equal(p.left.length, 1, label + ': one leave');
    assert.equal(p.lines.length, 1, label + ': one line');
  }
});

test('#7895 busy again when the 10 s are over: no leave, and it comes after that', () => {
  const p = lobby(); p.open('arena-play-frame'); p.file();
  p.close('arena-play-frame'); p.tick(2000);
  p.open('arena-play-frame'); p.tick(600000);
  assert.deepEqual(p.left, []);
  p.close('arena-play-frame'); p.tick(12000);
  assert.deepEqual(p.left, [BACK]);
});

test('#7895 a changed guard refused: one calm line, no leave while the player taps, leave when quiet', () => {
  const p = lobby(); p.guardRefused(); p.guardRefused();
  assert.equal(p.words(), WORDS);
  assert.equal(p.button().textContent, 'Sign in');
  for (let i = 0; i < 10; i++) { p.tick(60000); p.tap(); }
  assert.deepEqual(p.left, []);
  p.tick(184000);
  assert.deepEqual(p.left, [BACK]);
  p.tick(600000); p.guardRefused(); p.tick(600000);
  assert.equal(p.left.length, 1, 'once per page load');
  assert.equal(p.lines.length, 1);
});

test('#7895 the button leaves; while busy it says "after your game" and does not; then quiet brings the leave', () => {
  const p = lobby(); p.guardRefused(); p.button().onclick();
  assert.deepEqual(p.left, [BACK]);
  const q = lobby(); q.open('arena-client'); q.guardRefused(); q.button().onclick();
  assert.deepEqual(q.left, []);
  assert.match(q.words(), /after your game/);
  q.tick(600000);
  assert.deepEqual(q.left, []);
  q.close('arena-client'); q.tick(2000);
  assert.deepEqual(q.left, [BACK]);
});

test('#7895 the button still leads to the login page when no way back is kept', () => {
  const p = lobby({ back: '' }); p.guardRefused(); p.button().onclick();
  assert.deepEqual(p.left, ['https://arena-verify.github.io/login.html']);
});

test('#7895 a refused file and a refused guard together: one line, one leave', () => {
  const p = lobby(); p.open('arena-play-frame'); p.guardRefused(); p.file();
  p.close('arena-play-frame'); p.tick(600000);
  assert.deepEqual(p.left, [BACK]);
  assert.equal(p.lines.length, 1);
});

test('#7895 no line and no leave in the framed app, nor on a page outside /site/', () => {
  const f = lobby({ framed: true }); f.guardRefused(); f.tick(600000);
  assert.equal(f.line(), null);
  assert.deepEqual(f.left, []);
  const p = lobby({ path: '/other/' });
  assert.throws(() => p.guardRefused(), 'nothing listens there');
  assert.equal(p.line(), null);
});

test('#7895 a hosted entry is busy while ARENA_HOSTED_GO runs, also read again inside itself, and not after it, however it ends', async () => {
  const WRAP = cut('const hostedGo = window.ARENA_HOSTED_GO;', '// LOOKING (kanban #3978');
  const p = lobby(), gates = [];
  p.ctx.ARENA_JOIN = { state: 'hosted' };
  assert.equal(p.ctx.ARENA_BUSY(), false, 'the join state alone is not busy');
  p.ctx.ARENA_HOSTED_GO = async (id) => { const r = await new Promise((res, rej) => gates.push({ res, rej })); return r === 'again' ? p.ctx.ARENA_HOSTED_GO(id) : { id, r }; };
  vm.runInContext('{' + WRAP + '}', p.ctx);
  const settle = () => new Promise((r) => setImmediate(r));
  const going = p.ctx.ARENA_HOSTED_GO('r1');
  assert.equal(p.ctx.ARENA_BUSY(), true, 'at once');
  p.file(); p.tick(60000); assert.deepEqual(p.left, []); assert.equal(p.line(), null);
  gates[0].res('again'); await settle();
  assert.equal(gates.length, 2); assert.equal(p.ctx.ARENA_BUSY(), true, 'the nested call');
  gates[1].res('stayed'); assert.deepEqual({ ...(await going) }, { id: 'r1', r: 'stayed' });
  assert.equal(p.ctx.ARENA_HOSTED_GOING, 0); assert.equal(p.ctx.ARENA_BUSY(), false, 'after it, with the join still hosted');
  p.tick(12000); assert.deepEqual(p.left, [BACK]);
  const failed = p.ctx.ARENA_HOSTED_GO('r2'); assert.equal(p.ctx.ARENA_BUSY(), true);
  gates[2].rej(new Error('no node')); await assert.rejects(failed, /no node/);
  assert.equal(p.ctx.ARENA_BUSY(), false, 'after a refusal');
});

test('#7895 a refused file while an entry is kept or checked: no leave until it is over', () => {
  for (const [label, start, end] of BUSY_CASES.filter(([l]) => /kept|withdraw/.test(l))) {
    const p = lobby(); start(p); p.file(); p.tick(600000);
    assert.deepEqual(p.left, [], label); assert.equal(p.line(), null, label);
    end(p); p.tick(12000); assert.deepEqual(p.left, [BACK], label);
  }
});

test('#7895 the wallet sheet\'s ring holds the new version for 10 minutes in a row, not for ever', () => {
  const ring = (on) => () => ({ text: '', ring: on });
  const p = lobby(); p.ctx.ARENA_WALLET_BUSY = ring(true); p.file();
  p.tick(9 * 60000); assert.equal(p.ctx.ARENA_BUSY(), true, '9 minutes'); assert.deepEqual(p.left, []);
  p.tick(2 * 60000); assert.equal(p.ctx.ARENA_BUSY(), false, '11 minutes'); assert.deepEqual(p.left, [BACK]);
  // a ring that stopped starts the 10 minutes anew, and so does one that was not looked at for a while: it may be another one
  const q = lobby(), sample = (min) => { for (let i = 0; i < min * 2; i++) { q.tick(30000); q.ctx.ARENA_BUSY(); } };
  q.ctx.ARENA_WALLET_BUSY = ring(true); q.ctx.ARENA_BUSY(); sample(8);
  q.ctx.ARENA_WALLET_BUSY = ring(false); assert.equal(q.ctx.ARENA_BUSY(), false); q.ctx.ARENA_WALLET_BUSY = ring(true);
  sample(9); assert.equal(q.ctx.ARENA_BUSY(), true, 'a new ring');
  q.tick(3600000); assert.equal(q.ctx.ARENA_BUSY(), true, 'not looked at for an hour');
  // another question stays busy beside an old ring
  sample(11); assert.equal(q.ctx.ARENA_BUSY(), false); q.ctx.ARENA_WITHDRAWING = true; assert.equal(q.ctx.ARENA_BUSY(), true);
});

test('#7895 a question whose function is not there is a no', () => {
  const p = lobby();
  for (const k of ['ARENA_OPR_IN_PLAY', 'ARENA_HOSTER_WAITS', 'ARENA_HOSTER_CHECKING', 'ARENA_WALLET_BUSY', 'ARENA_HOSTED_GOING', 'ARENA_WITHDRAWING', 'ARENA_MONEY_GOING', 'ARENA_ORDERS_GOING']) assert.equal(p.ctx[k], undefined, k);
  assert.equal(p.ctx.ARENA_BUSY(), false);
});

// Money on its way: each of the page's own sends, cut from the page where it stands and run against a client whose answer the test holds back
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const held = () => { const calls = []; return { calls, fn: () => new Promise((res, rej) => calls.push({ res, rej })) }; };
const COMMON = { seed: 's', vault: () => ({}), lockClient: async () => ({}), inviteOf: () => 'i', ctx: { ok: true, round: 'r', invite: 'i', seed: 's', gateways: [] } };
const MONEY = {
  'the withdraw window': (p, client) => {
    const code = cut('send: async ({ amountMsat, invoice, onStep })', 'say: (text) => { window.ArenaText.say(why, text); },');
    Object.assign(p.ctx, COMMON, { ARENACLIENT: { withdrawPlayerWallet: client } });
    const { send } = vm.runInContext('({' + code + '})', p.ctx);
    return () => send({ amountMsat: 1000n, invoice: 'lnbc', onStep() {} });
  },
  'a move': (p, client) => {
    const code = cut('move: async ({ from, to, amountMsat, onStep })', '// AFTER A MOVE, ONE BALANCE');
    Object.assign(p.ctx, COMMON, { ARENACLIENT: { movePlayerWallet: client }, refusedNow: async () => '' });   // the check at the press (#8045) lets it through
    const { move } = vm.runInContext('({' + code + '})', p.ctx);
    return () => move({ from: 'a', to: 'b', amountMsat: 1000n, onStep() {} });
  },
  'paying an invoice': (p, client) => {
    const code = cut('async function pay(invoice) {', 'let job = null, choice = CHOICES[0]');
    Object.assign(p.ctx, COMMON, { ARENACLIENT: { withdrawPlayerWallet: client, invoiceAmountMsat: () => ({ ok: true, msat: 1000n }) },
      nwcUri: () => '', moneyContext: () => COMMON.ctx, paintHistory() {}, ARENA_TRACK() {}, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }) });
    const pay = vm.runInContext('{' + code + '; pay; }', p.ctx);
    return () => pay('lnbc');
  },
  'a zap': (p, client) => {
    const code = cut('async function zapInFederation(mine) {', 'if (!job || !job.address || busy) return;') + '}';
    const job = { recipient: 'ab', name: 'x' };
    Object.assign(p.ctx, { job, busy: false, choice: 21000n, set() {}, say() {}, vault: () => ({}), zapSeats: () => [], itemsKey: () => ({ pubkey: 'k', sign() {} }),
      donateWallets: async () => [{ msat: 100000n, c: {}, fid: 'f' }], ARENACLIENT: { zapPlayer: client, fromHex: (x) => x, zapSatLine: () => '21 sat' } });
    const send = vm.runInContext('{' + code + '; send; }', p.ctx);
    // what the dialog is told stands in ARENA_ZAP_LAST: a refused or thrown send is one too
    return async () => { await send(); const z = p.ctx.ARENA_ZAP_LAST; if (!z.ok) throw new Error(z.why); return z; };
  },
};

for (const [label, make] of Object.entries(MONEY)) {
  test(`#7895 ${label} is busy while it runs, not after it, however it ends, and for 15 minutes at most`, async () => {
    const done = { ok: true, preimage: 'pp', txid: 't' };
    for (const how of ['answers', 'throws']) {
      const p = lobby(), h = held(), run = make(p, h.fn); p.tick(200000);
      assert.equal(p.ctx.ARENA_BUSY(), false, 'before');
      const going = run(); const out = going.then((r) => ({ r }), (e) => ({ e })); await settle();
      assert.equal(h.calls.length, 1, 'the client was called');
      assert.equal(p.ctx.ARENA_BUSY(), true, 'while it runs'); assert.equal(p.ctx.ARENA_QUIET(), false);
      p.file(); p.tick(600000); assert.deepEqual(p.left, []); assert.equal(p.line(), null);
      if (how === 'answers') h.calls[0].res(done); else h.calls[0].rej(new Error('no gateway'));
      const got = await out;
      if (how === 'answers') assert.ok(got.r, 'the answer comes through');
      else assert.match(String(got.e && got.e.message), /no gateway/, 'the error comes through');
      assert.equal(p.ctx.ARENA_BUSY(), false, how + ': after');
      p.tick(12000); assert.deepEqual(p.left, [BACK], how + ': the page goes');
    }
    // one that never ends holds the page for 15 minutes; a later one has its own 15 minutes
    const p = lobby(), h = held(), run = make(p, h.fn);
    run().catch(() => {}); await settle(); p.file();
    p.tick(899000); assert.equal(p.ctx.ARENA_BUSY(), true, 'just under 15 minutes'); assert.deepEqual(p.left, []);
    p.tick(1000); assert.equal(p.ctx.ARENA_BUSY(), false, '15 minutes');
    p.tick(12000); assert.deepEqual(p.left, [BACK]);
  });
}

test('#7895 of two payments the one that is still young holds the page, and one that ends does not free the other', async () => {
  const p = lobby(), h = held(), run = MONEY['the withdraw window'](p, h.fn);
  run().catch(() => {}); await settle(); p.tick(600000);
  run().catch(() => {}); await settle(); p.tick(600000);
  assert.equal(p.ctx.ARENA_BUSY(), true, 'the second is 10 minutes old');
  h.calls[1].res({ ok: true }); await settle();
  assert.equal(p.ctx.ARENA_BUSY(), false, 'only the one of 20 minutes is left');
  run().catch(() => {}); await settle(); h.calls[0].res({ ok: true }); await settle();
  assert.equal(p.ctx.ARENA_BUSY(), true, 'the old one ending does not free the new one');
});

test('#7895 an order being taken back is busy until it is over: at the round\'s close at the latest, and after a throw', async () => {
  const code = cut('const takeBack = async (made, closeMs) => {', 'return {\n          seatsOf, takeBack,');
  for (const how of ['the close comes', 'the cancel is taken', 'a throw']) {
    const p = lobby(); p.tick(200000);
    const closeMs = p.ctx.Date.now() + 600000;
    Object.assign(p.ctx, { roundSeats: () => ['a', 'b', 'c'], taken: new Set(), back: new Set(), wentIn() {}, lastLook: async () => {}, keepMade() {}, stamp() {}, settled() {}, noted: () => true, ARENACLIENT: { orderPlacedSeats: () => 2 },
      booksOf: async () => { if (how === 'a throw' && p.thrown) throw new Error('no seat'); return { books: [1, 2, 3], rows: [{ cancelled: true }, { cancelled: true }, { cancelled: true }], held: 0 }; },
      ARENA_ORDER_ACTS: { cancel: async () => ({ ok: how !== 'the close comes' && !!p.thrown }) } });
    const takeBack = vm.runInContext('{' + code + '; takeBack; }', p.ctx);
    const going = takeBack({ round: 'r', index: 0, entries: ['e'.repeat(64)], nodes: [] }, closeMs).then(() => null, (e) => e); await settle();
    assert.equal(p.ctx.ARENA_BUSY(), true, how + ': while it runs'); p.file(); assert.deepEqual(p.left, []);
    if (how !== 'the close comes') p.thrown = true;
    for (let i = 0; i < 320 && p.ctx.ARENA_ORDERS_GOING.size; i++) { p.tick(2000); await settle(); }
    assert.equal(p.ctx.ARENA_ORDERS_GOING.size, 0, how);
    assert.equal(p.ctx.Date.now() >= closeMs, how === 'the close comes', how);
    const e = await going; if (how === 'a throw') assert.match(String(e && e.message), /no seat/); else assert.equal(e, null);
    assert.equal(p.ctx.ARENA_BUSY(), false, how + ': after'); p.tick(12000); assert.deepEqual(p.left, [BACK], how);
  }
});

test('#7895 a payment by the connected wallet is busy while it runs, not after it, and keeps its answer', async () => {
  const code = cut('async function pay(invoice) {', 'let job = null, choice = CHOICES[0]');
  for (const how of ['answers', 'may have paid']) {
    const p = lobby(), h = held(); p.tick(200000);
    Object.assign(p.ctx, { nwcUri: () => 'nostr+walletconnect://x', ARENA_TRACK() {}, ARENA_NOSTR_LOAD: async () => ({ nwcPay: h.fn }) });
    const pay = vm.runInContext('{' + code + '; pay; }', p.ctx);
    const going = pay('lnbc'); await settle();
    assert.equal(h.calls.length, 1, 'the payment is on its way');
    assert.equal(p.ctx.ARENA_BUSY(), true, how + ': while it runs'); p.file(); assert.deepEqual(p.left, []);
    if (how === 'answers') h.calls[0].res({ preimage: 'pp' }); else h.calls[0].rej(Object.assign(new Error('no answer'), { sent: true }));
    const out = await going;
    assert.deepEqual({ ...out }, how === 'answers' ? { ok: true, preimage: 'pp', by: 'your connected wallet' } : { ok: false, unknown: true, why: 'no answer' });
    assert.equal(p.ctx.ARENA_BUSY(), false, how + ': after'); p.tick(12000); assert.deepEqual(p.left, [BACK], how);
  }
});

// The deposit window as the page opens it: its own code, with the React window held by the test
const DEPOSIT_CODE = cut('function depositPlace() {', 'window.ARENA_SHOW_DEPOSIT = showDepositOffer');
function depositPage() {
  const p = lobby(); p.tick(200000);
  let kids = [];
  const box = { id: 'arena-deposit', dataset: {}, style: {}, className: '', appendChild(k) { kids.push(k); },
    get childElementCount() { return kids.length; }, get textContent() { return ''; }, set textContent(v) { kids = []; }, contains: (t) => t === box || kids.includes(t) };
  p.ctx.document.body.appendChild(box); box.parentElement = p.ctx.document.body;
  const win = {};
  Object.assign(p.ctx, { location: p.ctx.location, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, ARENACLIENT: {}, depositWhyLine: () => '',
    ArenaDeposit: { open: (host, props) => { if (win.fails) throw new Error('no window'); win.done = props.onDone; return { unmount() {} }; },
      wait: (host, props) => { win.cancel = props.onClose; return { say() {}, unmount() {} }; } } });
  const d = vm.runInContext('{' + DEPOSIT_CODE + '; ({ offer: showDepositOffer, wait: depositWait }); }', p.ctx);
  return { p, box, win, open: () => d.offer({ restMsat: null }, { overSettings: true }), wait: () => d.wait('Deposit', 'making the invoice') };
}

test('#7895 an open deposit window is busy, and not after it is closed, however it closes', () => {
  const ways = {
    'done or its close button': (w) => w.win.done(),
    'emptied by hand': (w) => { w.box.textContent = ''; w.box.className = ''; },
  };
  for (const [how, close] of Object.entries(ways)) {
    const w = depositPage(); assert.equal(w.p.ctx.ARENA_BUSY(), false, 'before');
    w.open(); assert.equal(w.p.ctx.ARENA_BUSY(), true, how + ': open'); w.p.file(); assert.deepEqual(w.p.left, []);
    close(w); assert.equal(w.p.ctx.ARENA_BUSY(), false, how + ': closed'); w.p.tick(12000); assert.deepEqual(w.p.left, [BACK], how);
  }
  // the wait before the invoice is made is the same window: busy, and not after its close
  const w = depositPage(); w.wait(); assert.equal(w.p.ctx.ARENA_BUSY(), true, 'the wait'); w.win.cancel(); assert.equal(w.p.ctx.ARENA_BUSY(), false, 'cancelled');
  // a window that fails to open leaves nothing busy
  const q = depositPage(); q.win.fails = true; assert.throws(() => q.open(), /no window/); assert.equal(q.p.ctx.ARENA_BUSY(), false, 'an error at opening');
});

test('#7895 an open deposit window holds the page for 15 minutes from the last tap in it at the longest', () => {
  const a = depositPage(); a.open(); a.p.file();
  a.p.tick(899000); assert.equal(a.p.ctx.ARENA_BUSY(), true, 'just under 15 minutes'); assert.deepEqual(a.p.left, []);
  a.p.tick(61000); assert.equal(a.p.ctx.ARENA_BUSY(), false, '16 minutes without a tap'); a.p.tick(12000); assert.deepEqual(a.p.left, [BACK]);
  // not asked before: the time runs from the opening, not from the first question
  const b = depositPage(); b.open(); b.p.tick(960000); assert.equal(b.p.ctx.ARENA_BUSY(), false, 'first asked after 16 minutes');
  const c = depositPage(); c.open(); c.p.tick(600000); c.p.tapOn(c.box);
  c.p.tick(600000); assert.equal(c.p.ctx.ARENA_BUSY(), true, 'a tap in it starts the 15 minutes anew');
  c.p.tapOn({}); c.p.tick(300000); assert.equal(c.p.ctx.ARENA_BUSY(), false, 'a tap elsewhere does not');
});
