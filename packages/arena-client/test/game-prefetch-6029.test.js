// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: Next Block's ~29 MB were fetched after the stake, from each hoster anew: on a slow link the game was ready 86 s after the start, 15 s are
// allowed, and the paid entry was FORFEIT. The files are loaded once from the lobby's seat, and the stake waits for them without a time limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prefetchListOf, loadGame, loadHosterScripts, scriptsOf, loadsFirst, loadWords } from '../src/game-prefetch.js';

const H = (c) => c.repeat(64);
const HTML = `<script src="/asset/${H('a')}"></script><script src="https://x/y.js"></script><script>const C={"build":{"loader":"/asset/${H('c')}","framework":"/asset/${H('d')}","code":"/asset/${H('e')}","data":"/asset/${H('f')}","dataAstc":"/asset/${H('2')}"}}</script>`;
const SEAT = 'https://seat3.example/';
const slowBody = (bytes, everyMs, gap = 0) => new Response(new ReadableStream({ async start(c) { for (let i = 0; i < bytes; i++) { await new Promise((ok) => setTimeout(ok, everyMs)); c.enqueue(new Uint8Array(1)); if (gap && i === 0) await new Promise(() => {}); } c.close(); } }), { headers: { 'content-length': String(bytes) } });

test('the start files in order, only /asset/ paths', () => {
  assert.deepEqual(prefetchListOf(HTML), ['a', 'c', 'd', 'e', 'f'].map((x) => `/asset/${H(x)}`));
  assert.equal(prefetchListOf(HTML, { astc: true }).at(-1), `/asset/${H('2')}`);
  assert.deepEqual(prefetchListOf('"build":{not json}'), []);
});
test('one load per game; every file from the one seat, cors + force-cache; ready only at the end', async () => {
  const asked = [];
  const fetcher = async (url, init) => { asked.push([url, init.mode, init.cache]); return url.includes('/hosting/client') ? new Response(HTML) : new Response(new Uint8Array(10)); };
  const loads = new Map(), l = loadGame({ seat: SEAT, gameId: H('9'), fetcher, loads });
  assert.equal(l.ready, false); assert.equal(loadGame({ seat: SEAT, gameId: H('9'), fetcher, loads }), l);
  await l.promise;
  assert.equal(l.ready, true); assert.equal(l.files, 4); assert.equal(l.bytes, 40); assert.equal(asked.length, 5);   // the page's scripts come from the hosting seat
  assert.ok(asked.every(([u, m, c]) => u.startsWith('https://seat3.example/') && m === 'cors' && c === 'force-cache'));
  assert.equal(loadGame({ seat: SEAT, gameId: 'zz', fetcher, loads }), null);
});
test('a slow file that keeps moving is never cut, however long it takes', async () => {
  let cuts = 0;
  const fetcher = async (url, init) => { init.signal.addEventListener('abort', () => { cuts += 1; }); return url.includes('/hosting/client') ? new Response(HTML) : slowBody(8, 15); };
  const l = loadGame({ seat: SEAT, gameId: H('8'), fetcher, loads: new Map(), stallMs: 60, retryMs: 1 });
  await l.promise;   // 4 files of ~120 ms each, twice the stall limit
  assert.equal(cuts, 0); assert.equal(l.tries, 0); assert.equal(l.bytes, 32);
});
test('a failed and a stalled file are asked again until they are there', async () => {
  const n = new Map();
  const fetcher = async (url, init) => {
    const k = (n.get(url) || 0) + 1; n.set(url, k);
    if (url.includes('/hosting/client')) { if (k === 1) throw new Error('offline'); return new Response(HTML); }
    if (url.endsWith(H('c')) && k === 1) return new Response('no', { status: 503 });
    if (url.endsWith(H('e')) && k === 1) { const r = slowBody(3, 1, 1); const b = r.body.getReader(); return { ok: true, headers: r.headers, body: { getReader: () => ({ read: () => Promise.race([b.read(), new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('cut'))))]) }) } }; }
    return new Response(new Uint8Array(4));
  };
  const l = loadGame({ seat: SEAT, gameId: H('7'), fetcher, loads: new Map(), stallMs: 40, retryMs: 1 });
  await l.promise;
  assert.equal(l.ready, true); assert.equal(l.tries, 3); assert.equal(l.bytes, 16);
});
test('only versions whose client reads the lobby\'s files wait', () => {
  assert.equal(loadsFirst({ name: 'nextblock', version: 15 }), true); assert.equal(loadsFirst({ name: 'nextblock', version: 14 }), false);
  assert.equal(loadsFirst({ name: 'rock-paper-scissors', version: 20 }), false); assert.equal(loadsFirst(), false);
  assert.match(loadWords({ ready: false, count: 5, files: 1, bytes: 2.5e6 }), /file 2 of 5, 2\.5 MB.*pay when it is ready/); assert.equal(loadWords({ ready: true }), '');
});
test('the lobby joins, also at the end of a wait, only behind the load', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const go = html.slice(html.indexOf('THE GAME FIRST, THEN THE STAKE (kanban #6029'));
  const load = go.indexOf('if (load && !load.ready)'), pick = go.indexOf('const fit = window.ARENA_PAID_PICK'), forced = go.indexOf('!force && Number(stakeSats)');
  assert.ok(load > 0 && load < pick && pick < forced);
});
test('the first hoster\'s scripts under its own address, once per seat; the lobby\'s own seat needs none; an undrawn committee is asked again', async () => {
  const asked = [], loads = new Map(), rounds = new Map();
  const fetcher = async (url) => { asked.push(url); return url.includes('/hosting/client') ? new Response(HTML) : new Response(new Uint8Array(3)); };
  const base = { gameId: H('9'), here: 'https://seat3.example', fetcher, loads, rounds };
  assert.deepEqual(scriptsOf(HTML), [`/asset/${H('a')}`]);
  const one = loadHosterScripts({ ...base, roundId: 'r1', hosters: async () => [{ origin: null }, { origin: 'https://seat5.example' }] });
  assert.equal(one.ready, false); await one.promise; assert.equal(one.ready, true);
  assert.deepEqual(asked, [`https://seat5.example/hosting/client?game=${H('9')}`, `https://seat5.example/asset/${H('a')}`, `https://seat5.example/asset/${H('d')}`]);
  await loadHosterScripts({ ...base, roundId: 'r2', hosters: async () => [{ origin: 'https://seat5.example' }] }).promise; assert.equal(asked.length, 3, 'that seat\'s are here');
  await loadHosterScripts({ ...base, roundId: 'r3', hosters: async () => [{ origin: 'https://seat3.example' }] }).promise; assert.equal(asked.length, 3, 'the lobby\'s own');
  const no = loadHosterScripts({ ...base, roundId: 'r4', hosters: async () => { throw new Error('no committee in 60 s'); } }); await no.promise;
  assert.equal(no.ready, false); assert.equal(rounds.has('r4'), false, 'asked again by the next paint');
});
