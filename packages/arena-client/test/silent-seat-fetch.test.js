// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT THAT TAKES A REQUEST AND DOES NOT ANSWER (kanban #5195): the page's fetch closed a dead host for a while, but a hung one held every read
// for its whole time limit, 6 to 30 s each. The page's own script block runs here in a vm, on a clock and a network the test drives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
/** The page's routed fetch block, as index.html carries it. */
function block() {
  const anchor = PAGE.indexOf('const routes = window.ARENA_ALT_ROUTES');
  const start = PAGE.lastIndexOf('(function () {', anchor), end = PAGE.indexOf('})();', PAGE.indexOf('window.fetch = async function routedFetch', anchor));
  assert.ok(anchor > 0 && start > 0 && end > start, 'index.html carries the routed fetch block');
  return PAGE.slice(start, end + '})();'.length);
}
const turns = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const SEATS = Array.from({ length: 14 }, (_, i) => `https://seats.example/s${i}`);

/** A page over 14 seats. `silent`: the seat URLs, or single doors of one, that take a request and never answer. */
async function page({ routes = {} } = {}) {
  let now = 1e6;
  const timers = new Map(), silent = new Set(), open = [], sent = [];
  let dropped = 0;
  let ids = 0;
  const later = (f, ms) => { timers.set(++ids, { at: now + ms, f }); return ids; };
  const pass = async (ms) => {
    for (const end = now + ms; ;) {
      await turns();
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) { now = end; await turns(); return; }
      timers.delete(due[0]); now = Math.max(now, due[1].at); due[1].f();
    }
  };
  const network = (input, init) => new Promise((resolve, reject) => {
    const url = String(input);
    if (url === 'daily.json') return resolve({ ok: false, json: async () => null });
    const seat = [...silent].find((s) => url.startsWith(`${s}/`) || url.startsWith(`${s}?`)), signal = init && init.signal;
    sent.push(`${(init && init.method) || 'GET'} ${url}`);
    signal?.addEventListener('abort', () => reject(signal.reason));
    if (seat) open.push({ seat, answer: () => resolve(new Response(new ReadableStream({ cancel() { dropped++; } }))) }); else resolve(new Response('[]'));
  });
  const ctx = { console, URL, Map, Set, Promise, TypeError, Error, String, Object, Date: { now: () => now }, DOMException, AbortSignal,
    setTimeout: later, clearTimeout: (id) => timers.delete(id), addEventListener() {}, ARENA_ALT_ROUTES: routes, fetch: network,
    location: { hostname: 'page.example', href: 'https://page.example/', origin: 'https://page.example', protocol: 'https:' },
    WebSocket: class { addEventListener() {} send() {} close() {} } };
  ctx.window = ctx;
  vm.runInContext(block(), vm.createContext(ctx));
  /** One request, out of time after `limit` ms, or called off by the page after `cancelAt` -> { ms, how } once settled. */
  const ask = (url, { limit = 8000, cancelAt = null, ...init } = {}) => {
    const c = new AbortController(), from = now, out = { ms: null, how: 'waiting' };
    const t = later(() => c.abort(new DOMException('too long', 'TimeoutError')), limit);
    if (cancelAt !== null) later(() => c.abort(), cancelAt);
    ctx.fetch(url, { ...init, signal: c.signal }).then(() => 'answered', (e) => e.name).then((how) => { timers.delete(t); Object.assign(out, { ms: now - from, how }); });
    return out;
  };
  const p = { ask, pass, silent, sent, dropped: () => dropped, silentSeats: () => [...ctx.ARENA_SILENT_SEATS()],
    /** The silent seats' open requests are answered now. */
    answerLate: async () => { open.splice(0).forEach((o) => o.answer()); await turns(); } };
  for (const s of SEATS) ask(`${s}/rounds`);    // the lobby's read: the page knows its seats
  await turns();
  return p;
}
/** Every seat asked at once, as the page's reads do -> how long the slowest one held it. */
const everySeat = async (p, door = 'absent?root=1') => {
  const all = SEATS.map((s) => p.ask(`${s}/${door}`));
  await p.pass(40000);
  return Math.max(...all.map((x) => x.ms));
};

test('a silent seat holds one read for its time limit and the next ones for 1.5 s', async () => {
  const p = await page();
  assert.equal(await everySeat(p), 0);
  p.silent.add(SEATS[5]);
  assert.equal(await everySeat(p), 8000);
  assert.deepEqual(p.silentSeats(), [SEATS[5]]);
  assert.equal(await everySeat(p), 1500);
  assert.equal(await everySeat(p, 'reseat?table=1'), 1500);
});

test('three silent seats of 14 are passed over, four are waited for', async () => {
  const p = await page();
  for (const s of SEATS.slice(0, 3)) p.silent.add(s);
  assert.equal(await everySeat(p), 8000);
  assert.equal(await everySeat(p), 1500);
  p.silent.add(SEATS[3]);
  await everySeat(p);
  assert.equal(await everySeat(p), 8000, 'this many silent seats are this device\'s network, or all busy');
});

test('the request still goes out, and its answer, however late, ends it', async () => {
  const p = await page();
  p.silent.add(SEATS[5]);
  await everySeat(p);
  const before = p.sent.length, x = p.ask(`${SEATS[5]}/absent`, { limit: 8000 });
  await p.pass(2000);
  assert.deepEqual([x.how, x.ms, p.sent.length - before], ['TimeoutError', 1500, 1]);
  await p.answerLate();
  assert.deepEqual(p.silentSeats(), []);
  assert.equal(p.dropped(), 1, 'the answer nobody reads gives its connection back');
  const y = p.ask(`${SEATS[5]}/absent`, { limit: 8000 });
  await p.pass(3000);
  await p.answerLate();
  assert.deepEqual([y.how, y.ms], ['answered', 3000], 'a slow seat that answers is given its time again');
});

test('what is posted to a silent seat, and any host that is no seat, keep their time', async () => {
  const p = await page(), explorer = 'https://explorer.example/api';
  p.silent.add(SEATS[5]); p.silent.add(explorer);
  await everySeat(p);
  p.ask(`${explorer}/blocks`);
  await p.pass(9000);
  assert.deepEqual(p.silentSeats(), [SEATS[5]]);
  const post = p.ask(`${SEATS[5]}/handout`, { method: 'POST' }), block = p.ask(`${explorer}/blocks`);
  await p.pass(9000);
  assert.deepEqual([post.ms, block.ms], [8000, 8000]);
});

test('a read the page gives up early says nothing about the seat', async () => {
  const p = await page();
  p.silent.add(SEATS[5]);
  p.ask(`${SEATS[5]}/committee`, { limit: 700 });
  await p.pass(1000);
  assert.deepEqual(p.silentSeats(), []);
});

test('a seat that is passed over is not asked again over its other address', async () => {
  const p = await page({ routes: { 'seats.example/s5': 'alt.example' } });
  p.silent.add('https://alt.example/s5');
  p.ask(`${SEATS[5]}/absent`);
  await p.pass(9000);
  const before = p.sent.length, x = p.ask(`${SEATS[5]}/absent`);
  await p.pass(9000);
  assert.deepEqual([x.ms, p.sent.slice(before)], [1500, ['GET https://alt.example/s5/absent']]);
});

test('a read the page calls off says nothing about the seat', async () => {
  const p = await page();
  p.silent.add(SEATS[5]);
  p.ask(`${SEATS[5]}/forfeit`, { limit: 15000, cancelAt: 5000 });
  await p.pass(6000);
  assert.deepEqual(p.silentSeats(), []);
});

test('one long read runs out of time while the seat answers others: it is not silent', async () => {
  const p = await page(), headers = `${SEATS[5]}/headers`;
  p.silent.add(headers);
  p.ask(`${headers}?from=1`, { limit: 30000 });
  await p.pass(20000);
  await everySeat(p);
  assert.deepEqual(p.silentSeats(), []);
});

test('with no other seat heard since, the silence may be this device\'s network: full time', async () => {
  const p = await page(), alone = async () => { const x = p.ask(`${SEATS[5]}/absent`); await p.pass(9000); return x.ms; };
  await p.pass(1000);
  p.silent.add(SEATS[5]);
  assert.equal(await alone(), 8000);
  assert.deepEqual(p.silentSeats(), [SEATS[5]]);
  assert.equal(await alone(), 8000);
});
