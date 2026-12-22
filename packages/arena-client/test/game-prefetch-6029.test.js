// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: Next Block's ~29 MB were fetched after the stake, from each hoster anew: on a slow link the game was ready 86 s after the start, 15 s are
// allowed, and the paid entry was FORFEIT. All files are loaded before the stake, without a time limit, from seats the play page may ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prefetchListOf, scriptsOf, nearOf, loadGame, loadRound, loadsFirst, loadWords, takesAstc } from '../src/game-prefetch.js';

const H = (c) => c.repeat(64), G = H('9'), HERE = 'https://seat3.example';
const HTML = `<script src="/asset/${H('a')}"></script><script src="https://x/y.js"></script><script>const C={"build":{"loader":"/asset/${H('c')}","framework":"/asset/${H('d')}","code":"/asset/${H('e')}","data":"/asset/${H('f')}","dataAstc":"/asset/${H('2')}"}}</script>`;
// a browser: another origin's GET /hosting/client has no CORS header (live 2026-12-21), a file is cached under its own address
const browser = ({ down = [], keeps = true, ms = 0, n = 4, seen = [] } = {}) => { const cache = new Set(); return { seen, fetcher: async (url) => {
  const o = new URL(url).origin;
  if (down.includes(o)) throw new TypeError('Failed to fetch');
  if (url.includes('/hosting/client')) { if (o !== HERE) throw new TypeError('CORS'); return new Response(HTML); }
  if (!cache.has(url)) { seen.push(url.replace('https://', '').replace('.example/asset/', ':').slice(0, 7)); if (ms) await new Promise((ok) => setTimeout(ok, ms)); if (keeps) cache.add(url); }
  return new Response(new Uint8Array(n));
} }; };
const slow = (bytes, everyMs) => new Response(new ReadableStream({ async start(c) { for (let i = 0; i < bytes; i++) { await new Promise((ok) => setTimeout(ok, everyMs)); c.enqueue(new Uint8Array(1)); } c.close(); } }), { headers: { 'content-length': String(bytes) } });
const at = (...n) => async () => n.map((x) => ({ origin: x ? `https://seat${x}.example` : null }));
const round = (b, o) => loadRound({ gameId: G, here: HERE, fetcher: b.fetcher, rounds: new Map(), loads: new Map(), retryMs: 1, ...o });

test('the lists: scripts and framework for the hoster, Unity\'s files for the cache, ASTC when the device takes it', () => {
  assert.deepEqual(scriptsOf(HTML), [`/asset/${H('a')}`]); assert.deepEqual(nearOf(HTML), [`/asset/${H('a')}`, `/asset/${H('d')}`]);
  assert.equal(prefetchListOf(HTML).at(-1), `/asset/${H('f')}`); assert.equal(prefetchListOf(HTML, { astc: true }).at(-1), `/asset/${H('2')}`);
});
test('a slow file that keeps moving is never cut, however long it takes', async () => {
  let cuts = 0;
  const l = loadGame({ seat: HERE, gameId: G, loads: new Map(), stallMs: 60, retryMs: 1, fetcher: async (u, i) => { i.signal.addEventListener('abort', () => { cuts += 1; }); return u.includes('client') ? new Response(HTML) : slow(8, 15); } });
  await l.promise; assert.equal(cuts, 0); assert.equal(l.bytes, 32); assert.equal(l.ready, true);
});
test('the lobby\'s seat outside the round: the files come from a seat of the round, the list from the lobby\'s own', async () => {
  const b = browser(), st = round(b, { roundId: 'r', hosters: at(null, 5, 6) }); assert.equal(st.ready, false); await st.promise;
  assert.equal(st.ready, true); assert.equal(st.filesFrom, 'https://seat5.example'); assert.ok(b.seen.length && b.seen.every((x) => x.startsWith('seat5:')));
});
test('the lobby\'s seat in the round gives the big files; a seat they were loaded from before goes first', async () => {
  const b = browser(), loads = new Map(), rounds = new Map();
  const one = round(b, { roundId: 'r1', hosters: at(5, 3), loads, rounds }); await one.promise; assert.equal(one.filesFrom, HERE);
  const n = b.seen.length; const two = round(b, { roundId: 'r2', hosters: at(7, 5, 3), loads, rounds }); await two.promise;
  assert.equal(two.filesFrom, HERE); assert.deepEqual(b.seen.slice(n).sort(), ['seat7:a', 'seat7:d'], 'only the new hoster\'s scripts');
});
test('a hoster that is down does not hold the player: the next one is taken', async () => {
  const st = round(browser({ down: ['https://seat5.example'] }), { roundId: 'r', hosters: at(5, 6) }); await st.promise;
  assert.equal(st.ready, true); assert.equal(st.filesFrom, 'https://seat6.example');
});
test('no committee yet, or every seat down: never ready, asked again by the next paint', async () => {
  const rounds = new Map();
  const a = round(browser(), { roundId: 'r', rounds, hosters: async () => { throw new Error('no committee in 60 s'); } }); await a.promise; assert.equal(a.ready, false); assert.equal(rounds.size, 0);
  const b = round(browser({ down: ['https://seat5.example'] }), { roundId: 'r', rounds, hosters: at(5) }); await b.promise; assert.equal(b.ready, false); assert.equal(rounds.size, 0);
});
test('a browser that keeps nothing on a slow link is told, and does not pay', async () => {
  let t = 0; const st = round(browser({ keeps: false }), { roundId: 'r', hosters: at(5), now: () => (t += 30000) });
  // the second read answers at once here, so it is made slow: nothing kept, every byte again
  const b = browser({ keeps: false, ms: 1500 }); let u = 0; const st2 = round(b, { roundId: 'q', hosters: at(5), now: () => (u += 30000) });
  await st.promise; await st2.promise; assert.equal(st.ready, true); assert.equal(st2.ready, false); assert.match(st2.why, /does not keep the game's files/);
});
test('only versions whose client reads these files wait; the words; no WebGL is no ASTC', () => {
  assert.equal(loadsFirst({ name: 'nextblock', version: 15 }), true); assert.equal(loadsFirst({ name: 'nextblock', version: 14 }), false); assert.equal(loadsFirst({ name: 'rock-paper-scissors', version: 20 }), false);
  assert.match(loadWords({ ready: false, count: 5, files: 1, bytes: 2.5e6 }), /file 2 of 5, 2\.5 MB.*pay when it is ready/); assert.match(loadWords(null), /starting/); assert.equal(loadWords({ ready: true }), '');
  assert.equal(takesAstc({ createElement: () => ({ getContext: () => null }) }), false);
  const doc = (ex) => ({ createElement: () => ({ getContext: () => ({ getSupportedExtensions: () => ex, getExtension: () => null }) }) });
  assert.equal(takesAstc(doc(['WEBGL_compressed_texture_astc'])), true); assert.equal(takesAstc(doc(['WEBGL_compressed_texture_astc', 'WEBGL_compressed_texture_s3tc'])), false);
});
test('the lobby loads for the round it really joins, and joins only behind the load', () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const go = html.slice(html.search(/const go = \(\) => \{\s*const fit = window\.ARENA_PAID_PICK/));
  const fit = go.indexOf('const fitRow ='), load = go.indexOf('ARENACLIENT.loadRound({ roundId: fitRow.id'), held = go.indexOf('if (!files.ready)'), forced = go.indexOf('!force && Number(stakeSats)');
  assert.ok(fit > 0 && fit < load && load < held && held < forced);
});
test('#6050 a refusal the browser keeps is not asked of the browser again: the seat is asked, for the list and for a file', async () => {
  for (const what of ['/hosting/client', '/asset/']) {
    // a browser that keeps every answer under its address, a 429 too, and gives it back on `force-cache`; the seat refuses once
    const kept = new Map(); let asked = 0, refused = false;
    const fetcher = async (url, i) => {
      if (i.cache === 'force-cache' && kept.has(url)) return kept.get(url)();
      asked += 1;
      const no = !refused && url.includes(what); if (no) refused = true;
      const answer = no ? () => new Response('{}', { status: 429 }) : url.includes('/hosting/client') ? () => new Response(HTML) : () => new Response(new Uint8Array(4));
      kept.set(url, answer); return answer();
    };
    const l = loadGame({ seat: HERE, gameId: G, loads: new Map(), retryMs: 1, fetcher });
    await Promise.race([l.promise, new Promise((ok) => setTimeout(ok, 1500))]);
    assert.equal(l.ready, true, `${what}: still loading after ${l.tries} tries, the seat was asked ${asked} times`);
    assert.equal(l.tries, 1);
    l.dead = true;
  }
});
test('#6050 a file cut on its way is taken up again with what the browser holds of it', async () => {
  const modes = []; let cut = true;
  const fetcher = async (url, i) => {
    if (url.includes('/hosting/client')) return new Response(HTML);
    modes.push(i.cache); if (!cut) return new Response(new Uint8Array(4));
    cut = false; return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2)); c.error(new TypeError('network')); } }));
  };
  const l = loadGame({ seat: HERE, gameId: G, loads: new Map(), retryMs: 1, fetcher }); await l.promise;
  assert.equal(l.ready, true); assert.ok(modes.length > 1 && modes.every((m) => m === 'force-cache'));
});
