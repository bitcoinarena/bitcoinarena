// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: Next Block's ~29 MB were fetched after the stake, from each hoster anew: on a slow link the game was ready 86 s after the start, 15 s are
// allowed, and the paid entry was FORFEIT. All files are loaded before the stake, without a time limit, from seats the play page may ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { prefetchListOf, scriptsOf, nearOf, loadGame, loadRound, loadsFirst, loadWords, takesAstc } from '../src/game-prefetch.js';

const H = (c) => c.repeat(64), G = H('9'), HERE = 'https://seat3.example';
const HTML = `<script src="/asset/${H('a')}"></script><script src="https://x/y.js"></script><script>const C={"build":{"loader":"/asset/${H('c')}","framework":"/asset/${H('d')}","code":"/asset/${H('e')}","data":"/asset/${H('f')}","dataAstc":"/asset/${H('2')}"}}</script>`;
// a browser: another origin's GET /hosting/client has no CORS header (live 2026-12-21), a file is cached under its own address
const browser = ({ down = [], keeps = true, ms = 0, n = 20, seen = [] } = {}) => { const cache = new Set(); return { seen, fetcher: async (url, o1 = {}) => {
  const o = new URL(url).origin;
  if (down.includes(o)) throw new TypeError('Failed to fetch');
  if (url.includes('/hosting/client')) { if (o !== HERE) throw new TypeError('CORS'); return new Response(HTML); }
  if (o1.cache === 'only-if-cached' && !cache.has(url)) throw new TypeError('not cached');
  if (cache.has(url)) return new Response(new Uint8Array(n));
  seen.push(url.replace('https://', '').replace('.example/asset/', ':').slice(0, 7)); if (keeps) cache.add(url);
  // over the line: a byte at a time, all of them in `ms`
  return !ms ? new Response(new Uint8Array(n)) : new Response(new ReadableStream({ async start(c) { try { for (let i = 0; i < n; i++) { c.enqueue(new Uint8Array(1)); await new Promise((ok) => setTimeout(ok, ms / n)); } c.close(); } catch { /* cut */ } } }));
} }; };
const slow = (bytes, everyMs) => new Response(new ReadableStream({ async start(c) { for (let i = 0; i < bytes; i++) { await new Promise((ok) => setTimeout(ok, everyMs)); c.enqueue(new Uint8Array(1)); } c.close(); } }), { headers: { 'content-length': String(bytes) } });
const at = (...n) => async () => n.map((x) => ({ origin: x ? `https://seat${x}.example` : null }));
const round = (b, o) => loadRound({ right: null, gameId: G, here: HERE, fetcher: b.fetcher, rounds: new Map(), loads: new Map(), unkept: new Map(), retryMs: 1, ...o });

test('the lists: scripts and framework for the hoster, Unity\'s files for the cache, ASTC when the device takes it', () => {
  assert.deepEqual(scriptsOf(HTML), [`/asset/${H('a')}`]); assert.deepEqual(nearOf(HTML), [`/asset/${H('a')}`, `/asset/${H('d')}`]);
  assert.equal(prefetchListOf(HTML).at(-1), `/asset/${H('f')}`); assert.equal(prefetchListOf(HTML, { astc: true }).at(-1), `/asset/${H('2')}`);
});
test('a slow file that keeps moving is never cut, however long it takes', async () => {
  let cuts = 0;
  const l = loadGame({ right: null, seat: HERE, gameId: G, loads: new Map(), stallMs: 60, retryMs: 1, fetcher: async (u, i) => { i.signal.addEventListener('abort', () => { cuts += 1; }); return u.includes('client') ? new Response(HTML) : slow(8, 15); } });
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
  assert.equal(two.filesFrom, HERE); assert.equal(two.host, 'https://seat5.example'); assert.deepEqual(b.seen.slice(n), [], 'its scripts are here too (kanban #7667)');
  const three = round(b, { roundId: 'r3', hosters: at(7, 3), loads, rounds }); await three.promise; assert.deepEqual(b.seen.slice(n).sort(), ['seat7:a', 'seat7:d'], 'only the new hoster\'s scripts');
});
test('a new round while the files still come: the seat they come from goes on, nothing starts anew', async () => {
  const b = browser({ ms: 25 }), o = { rounds: new Map(), loads: new Map() };
  const one = round(b, { ...o, roundId: 'r1', hosters: at(1, 2) }); for (let i = 0; i < 100 && !(one.load && one.load.came > 0); i++) await new Promise((ok) => setTimeout(ok, 2));
  assert.ok(one.load && !one.ready, 'the first round is still loading');
  // the lobby's own seat (3) is in the second round and would have gone first
  const two = await round(b, { ...o, roundId: 'r2', hosters: at(3, 1) }).promise; await one.promise;
  assert.equal(two.filesFrom, 'https://seat1.example'); assert.ok(!b.seen.some((x) => /^seat3:[cef]/.test(x)), 'big files from a second seat: ' + b.seen.join(' '));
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
  // the load takes 3 x 100 ms, 150 ms are the limit: the read again is still coming when the check's time is over
  const st = round(browser({ keeps: false, ms: 100 }), { roundId: 'q', hosters: at(5), againMs: 150 }); await st.promise;
  assert.equal(st.ready, false); assert.match(st.why, /does not keep the game's files/); assert.match(st.why, /Safari and every iPhone browser keep no file this big/); assert.match(st.why, /normal window, or free some storage and reload this page\.$/);
});
test('a browser that keeps nothing, but loads it all again in time, is let in', async () => {
  const slowly = browser({ keeps: false, ms: 100 }), quickly = browser({ keeps: false, ms: 10 }), asked = new Set();
  const fetcher = (url, o = {}) => { const again = asked.has(url); if (o.method !== 'HEAD') asked.add(url); return (again ? quickly : slowly).fetcher(url, o); };
  const st = round({ fetcher }, { roundId: 'r', hosters: at(5), againMs: 250 }); await st.promise; assert.equal(st.why, ''); assert.equal(st.ready, true); assert.notEqual(st.keptMs, undefined, 'it was checked');
});
test('#6771 a browser that keeps the files but reads them slowly is not told that it keeps nothing; a refusal is judged again by a later tap', async () => {
  // a store read that needs longer than KEPT_MS but moves far faster than the line did: the files come whole, piece by piece
  const stored = (perPieceMs) => { const seen = new Map(); return { fetcher: async (url, o = {}) => {
    if (/\/hosting\/client/.test(url)) return new Response(HTML);
    const n = (seen.get(url) || 0) + (o.method === 'HEAD' ? 0 : 1); seen.set(url, n); const again = n > 1; let i = 0;
    return { ok: true, status: 200, headers: { get: () => '1000' }, body: { getReader: () => ({ read: async () => { if (i >= 10) return { done: true }; i++; if (again) await new Promise((ok) => setTimeout(ok, perPieceMs)); return { done: false, value: new Uint8Array(100) }; } }) } }; } }; };
  // the first load is told as 60 s long by the clock; real time passes in the second read alone
  const clock = () => { const t0 = Date.now(); let add = 0, asks = 0; return () => { if (asks++ === 1) add = 60000; return Date.now() - t0 + add; }; };
  const st = round(stored(100), { roundId: 'k', hosters: at(5), now: clock() }); await st.promise;
  assert.equal(st.why, ''); assert.equal(st.ready, true);
  const rounds = new Map(), loads = new Map(); let later = 0; const o = { roundId: 'q', hosters: at(5), rounds, loads, againMs: 150, now: () => Date.now() + later };
  const no = round(browser({ keeps: false, ms: 100 }), o); await no.promise; assert.match(no.why, /does not keep/);
  // the next tap asks anew - and a browser that really keeps nothing is refused again, never let in by the first load it remembers
  later = 11000; const no2 = round(browser({ keeps: false, ms: 100 }), o); assert.notEqual(no2, no); await no2.promise; assert.match(no2.why, /does not keep/);
});
test('#6771 a browser that keeps the small files and drops the big one is refused before the stake: a fast part says nothing of the whole', async () => {
  // the big file (f) comes from the line every time, the others once
  const one = browser({ keeps: false, ms: 200 }), rest = browser();
  const fetcher = (url, o = {}) => (url.endsWith(H('f')) && o.method !== 'HEAD' ? one : rest).fetcher(url, o);
  const st = round({ fetcher }, { roundId: 'big', hosters: at(5), againMs: 100 }); await st.promise;
  assert.equal(st.ready, false); assert.match(st.why, /does not keep/);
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
  const go = html.slice(html.search(/const go = \(\) => \{(?:(?!const go = )[\s\S]){0,700}?const fit = window\.ARENA_PAID_PICK/));
  assert.ok(go.startsWith('const go = '), 'the join is found'); const fit = go.indexOf('const fitRow ='), load = go.indexOf('const files = filesOf(fitRow,'), held = go.indexOf('if (!files.ready)'), forced = go.indexOf('!force && Number(stakeSats)');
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
    let t = 0;   // kanban #7562: after a 429 to the list the seat is left alone for 30 s, on the clock handed in
    const l = loadGame({ right: null, seat: HERE, gameId: G, loads: new Map(), retryMs: 1, fetcher, now: () => t, pause: async (ms) => { t += ms; } });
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
  const l = loadGame({ right: null, seat: HERE, gameId: G, loads: new Map(), retryMs: 1, fetcher }); await l.promise;
  assert.equal(l.ready, true); assert.ok(modes.length > 1 && modes.every((m) => m === 'force-cache'));
});

// ---- kanban #6910: in a private window every tap loaded the whole game again (140 MB in five minutes), to be refused again
/** A browser with one clock (300 bytes a ms on the line), its store as the test says, and every byte that came over the line. */
const line = ({ keeps = () => false, pace = 300 } = {}) => { const w = { t: 0, bytes: 0, asks: [], cut: 0, stored: new Set() }; w.fetcher = async (url, o = {}) => {
  if (url.includes('/hosting/client')) return new Response(HTML); const n = url.endsWith(H('f')) ? 14.8e6 : 1.5e6;
  if (o.cache === 'only-if-cached') { w.asks.push([url, o.mode]); if (!w.stored.has(url)) throw new TypeError('not cached'); return new Response(new Uint8Array(1)); }
  if (o.method === 'HEAD') return { ok: true, headers: { get: () => String(n) } };
  const kept = w.stored.has(url); let i = 0; return { ok: true, status: 200, headers: { get: () => String(n) }, body: { getReader: () => ({ read: async () => { await new Promise((ok) => setTimeout(ok, 1)); if (o.signal && o.signal.aborted) { w.cut += 1; throw new Error('aborted'); } if (i++ >= 10) { if (keeps(url)) w.stored.add(url); return { done: true }; } if (!kept) { w.bytes += n / 10; w.t += n / 10 / pace; } return { done: false, value: new Uint8Array(1) }; } }) } }; }; return w; };
test('#6910 once shown that the browser keeps nothing: the next taps, also in the next rounds, are refused without a byte; the second read ends with the refusal', async () => {
  const w = line({ pace: 30000 }), o = { rounds: new Map(), loads: new Map(), unkept: new Map(), fetcher: w.fetcher, now: () => w.t, againMs: 30 };
  const a = round(w, { ...o, roundId: 'a', hosters: at(3, 5) }); await a.promise; assert.match(a.why, /does not keep/); await new Promise((ok) => setTimeout(ok, 40)); const first = w.bytes; await new Promise((ok) => setTimeout(ok, 120)); assert.equal(w.bytes, first, 'the second read went on after the refusal');
  for (const roundId of ['a', 'b', 'c']) { w.t += 95000; const n = round(w, { ...o, roundId, hosters: at(3, 5) }); await n.promise; assert.equal(n.ready, false); assert.match(n.why, /reload this page\.$/); }
  assert.equal(w.bytes, first, 'a later tap loaded again'); assert.ok(w.asks.length > 0 && w.asks.every(([u, mode]) => u === w.asks[0][0] && u.startsWith(HERE) && mode === 'same-origin'), 'the file it lacked, of the store alone');
});
test('#6910 a browser that keeps them after all is judged by the whole read again, and let in; files that came from another seat stay refused in this page', async () => {
  const w = line({ pace: 30000 }), o = { rounds: new Map(), loads: new Map(), unkept: new Map(), fetcher: w.fetcher, now: () => w.t, againMs: 30 }; await round(w, { ...o, roundId: 'a', hosters: at(3) }).promise;
  for (const c of 'acdef') w.stored.add(`${HERE}/asset/${H(c)}`); const before = w.bytes; const b = round(w, { ...o, roundId: 'b', hosters: at(3), againMs: 700 }); await b.promise; assert.equal(b.why, ''); assert.equal(b.ready, true); assert.equal(w.bytes, before); assert.equal(o.unkept.size, 0);
  const v = line({ pace: 30000 }), q = { rounds: new Map(), loads: new Map(), unkept: new Map(), fetcher: v.fetcher, now: () => v.t, againMs: 30 }; await round(v, { ...q, roundId: 'a', hosters: at(5) }).promise; const got = v.bytes, n = round(v, { ...q, roundId: 'b', hosters: at(6) }); await n.promise; assert.match(n.why, /does not keep/); assert.equal(v.bytes, got); assert.deepEqual(v.asks, []);
});
test('#6910 a seat that stops answering during the check read says nothing about the browser: no pass, no refusal, the files come from the next seat and are checked there', async () => {
  const w = line({ keeps: (u) => !u.startsWith('https://seat5.') }), real = w.fetcher, asked = new Map(); let dead = false;
  const f = async (u, x = {}) => { if (dead && u.startsWith('https://seat5.')) throw new TypeError('Failed to fetch'); if (u.endsWith(H('f')) && u.startsWith('https://seat5.') && x.method !== 'HEAD') { asked.set(u, (asked.get(u) || 0) + 1); if (asked.get(u) > 1) { dead = true; throw new TypeError('Failed to fetch'); } } return real(u, x); };
  const o = { rounds: new Map(), loads: new Map(), unkept: new Map(), now: () => w.t, againMs: 3000 }, a = round({ fetcher: f }, { ...o, roundId: 'a', hosters: at(5, 6) }); await a.promise; assert.equal(a.ready, false, 'let in on a check that never came'); assert.equal(a.why, ''); assert.equal(o.unkept.size, 0); assert.equal(o.rounds.size, 0, 'asked again by the next paint');
  const b = round({ fetcher: f }, { ...o, roundId: 'a', hosters: at(5, 6) }); await b.promise; assert.equal(b.why, ''); assert.equal(b.ready, true); assert.equal(b.filesFrom, 'https://seat6.example');
});
// kanban #5990, 2026-12-23 05:16Z at 300 KB/s: five rounds were asked for while the big files came; then all five read their own hoster's scripts at once, and the files were read once more for each
const passing = async (how = {}) => {
  let bigDone, big = 0; const wait = new Promise((ok) => { bigDone = ok; }), b = browser(how), quick = browser({ ...how, ms: 0 }), reads = [], fetcher = async (url, o = {}) => {
    if (o.method !== 'HEAD' && url.includes('/asset/')) reads.push(url.replace('https://', '').replace('.example/asset/', ':').slice(0, 7));
    if (url.endsWith(H('f')) && o.method !== 'HEAD' && !big++) await wait; return (/seat3/.test(url) ? b : quick).fetcher(url, o); };
  const o = { rounds: new Map(), loads: new Map(), unkept: new Map(), againMs: 600 }, ask = (n) => round({ fetcher }, { ...o, roundId: 'r' + n, hosters: at(n, 3) }), all = [];
  for (const n of [5, 6, 7, 8, 9]) { all.push(ask(n)); await new Promise((ok) => setTimeout(ok, 5)); }
  await new Promise((ok) => setTimeout(ok, 700)); if (how.late) all.push(ask(4)); bigDone(); await Promise.all(all.map((x) => x.promise)); return { all, reads, ask, rounds: o.rounds };
};
test('#5990 rounds that passed while the big files came read no scripts and check nothing; the last one does', async () => {
  const { all, reads, ask, rounds } = await passing();   // the load took longer than againMs: the check that the files are kept runs
  assert.deepEqual(all.map((x) => x.ready), [false, false, false, false, true]);
  assert.deepEqual([...new Set(reads.filter((x) => /^seat[5-9]/.test(x)).map((x) => x.slice(0, 5)))], ['seat9'], 'scripts of passed rounds: ' + reads.join(' '));
  assert.equal(reads.filter((x) => x === 'seat3:f').length, 2, 'once over the line, once to see that it is kept');
  assert.deepEqual([...rounds.keys()], ['r9'], 'a passed round is not kept as if it still loaded');
  const n = reads.length, again = ask(5); await again.promise;
  assert.equal(again.ready, true, 'asked for again: it starts anew'); assert.ok(!reads.slice(n).some((x) => x === 'seat3:f'), 'the big files are there and proven');
});
test('#5990 a browser that keeps nothing is found out too when the round still open was asked for just before the files were in', async () => {
  const { all, ask } = await passing({ keeps: false, ms: 250, late: true });
  assert.deepEqual(all.map((x) => x.ready), [false, false, false, false, false, false]); assert.match(all.at(-1).why, /does not keep the game's files/);
  const next = ask(7); await next.promise; assert.equal(next.ready, false, 'and the next round neither');
});
// ---- kanban #6924, the critic of dcf471beb1: "could not be checked" was a refusal, and stood until the page was loaded anew
/** A normal window on a slow line: every file is kept. `list`, `store`: from that ask on the page's own seat, or the browser's store, stands still once for `ms`. */
const normal = ({ list = 0, store = false, mid = false, ms = 500 } = {}) => { const b = browser({ ms: 80 }), w = { lists: 0, late: 0, seen: b.seen, done: new Set() }; let still = store;
  const wait = (o) => new Promise((ok, no) => { const t = setTimeout(ok, ms); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); no(new Error('cut')); }); });
  w.fetcher = async (url, o = {}) => { if (url.includes('/hosting/client')) { if (++w.lists === list) await wait(o); return b.fetcher(url, o); }
    if (o.method === 'HEAD') return new Response(new Uint8Array(4)); const again = w.done.has(url); w.done.add(url); if (again && still && url.endsWith(H('f'))) { still = false; if (!mid) await wait(o); else return new Response(new ReadableStream({ async start(c) { try { c.enqueue(new Uint8Array(5)); await wait(o); c.enqueue(new Uint8Array(15)); c.close(); } catch (e) { c.error(e); } } })); } return b.fetcher(url, o); }; return w; };
for (const [n, from] of [['the page\'s own seat', 3], ['another seat', 5]]) {
  const o = () => ({ hosters: at(from), rounds: new Map(), loads: new Map(), unkept: new Map(), againMs: 150 });
  test(`#6924 a normal window that kept every file, from ${n}: nothing fails, it gets in, each file once over the line and no list asked for in the check`, async () => {
    const w = normal(), st = round(w, { ...o(), roundId: 'r' }); await st.promise; assert.equal(st.why, ''); assert.equal(st.ready, true); assert.notEqual(st.keptMs, undefined, 'it was checked');
    assert.equal(w.seen.length, new Set(w.seen).size); assert.equal(w.lists, 1, 'one for the big files and the scripts (kanban #7655)');
  });
  test(`#6924 the page's own seat is silent during the check, files from ${n}: it asks that seat for nothing and lets him in`, async () => {
    const w = normal({ list: 3 }), st = round(w, { ...o(), roundId: 'r' }); await st.promise; assert.equal(st.why, ''); assert.equal(st.ready, true);
  });
  for (const [where, how] of [['before the first byte', { store: true }], ['after the first bytes', { store: true, mid: true }], ['after the first bytes and goes on right after the time is over', { store: true, mid: true, ms: 155 }]]) test(`#6924 the store stands still ${where}, files from ${n}: no pass, no refusal, and the next ask lets him in without a byte`, async () => {
    const w = normal(how), q = o(), st = round(w, { ...q, roundId: 'r' }); await st.promise; assert.equal(st.ready, false); assert.equal(st.why, ''); assert.equal(q.unkept.size, 0);
    const n1 = w.seen.length, two = round(w, { ...q, roundId: 'r' }); await two.promise; assert.equal(two.why, ''); assert.equal(two.ready, true); assert.equal(w.seen.length, n1);
  });
  test(`#6924 the tab slept during the check, files from ${n}: no refusal, and the next ask lets him in`, async () => {
    const w = normal(), q = o(); let slept = 0, asks = 0; const real = w.fetcher; w.fetcher = async (url, i = {}) => { if (i.method !== 'HEAD' && url.endsWith(H('f')) && ++asks === 2) slept = 60000; return real(url, i); };
    const now = () => Date.now() + slept, st = round(w, { ...q, now, roundId: 'r' }); await st.promise; assert.equal(st.ready, false, 'its length is not known'); assert.equal(st.why, ''); assert.equal(q.unkept.size, 0);
    const two = round(w, { ...q, now, roundId: 'r' }); await two.promise; assert.equal(two.ready, true);
  });
}
test('#6924 a check that ended while it waited to ask again loads nothing more', async () => {
  const b = browser({ keeps: false, ms: 100 }); let reads = 0, no = 0; const asked = new Map(), fetcher = async (url, i = {}) => { if (url.includes('/asset/') && i.method !== 'HEAD') { reads += 1; const n = (asked.get(url) || 0) + 1; asked.set(url, n); if (n === 2 && !no++) return new Response('', { status: 503 }); } return b.fetcher(url, i); };
  const st = round({ fetcher }, { roundId: 'r', hosters: at(5), againMs: 150, retryMs: 300 }); await st.promise; assert.match(st.why, /does not keep/); const n = reads; await new Promise((ok) => setTimeout(ok, 700)); assert.equal(reads, n, 'files asked for after the refusal');
});
test('#6924 a browser that keeps nothing and reads it all again a little too late: refused the second time, not loaded for ever', async () => {
  // the read again takes 3 x 72 + 2 = about 220 ms, the check's time is 200, the looks go on to 240
  const b = browser({ keeps: false, ms: 1 }), at0 = new Map(); let games = 0; const fetcher = async (url, i = {}) => { if (i.method === 'HEAD' || !/\/asset\//.test(url)) return b.fetcher(url, i); if (url.endsWith(H('f'))) games += 1;
    const first = !at0.has(url); at0.set(url, 1); const until = Date.now() + (first ? 100 : /[cef]$/.test(url) ? 71 : 0);
    return new Response(new ReadableStream({ async start(c) { try { do { c.enqueue(new Uint8Array(1)); await new Promise((ok) => setTimeout(ok, 3)); } while (Date.now() < until); c.close(); } catch { /* cut */ } } })); };
  const q = { hosters: at(5), rounds: new Map(), loads: new Map(), unkept: new Map(), againMs: 200 }; let st, asks = 0; do { st = round({ fetcher }, { ...q, roundId: 'r' + asks }); await st.promise; asks += 1; } while (!st.ready && !st.why && asks < 6);
  assert.equal(st.ready, false); assert.match(st.why, /does not keep/); assert.ok(asks <= 2 && games <= 3, `${asks} asks, ${games} whole games over the line`);
});

// kanban #7655 (measured 2026-12-26: the round's first host hung, 44 s until another seat was asked for the small files, the round missed, in after 115 s). Files with real names here
const sha = (b) => createHash('sha256').update(b).digest('hex'), FILES = Object.fromEntries(['js', 'fw', 'load', 'code', 'data'].map((k) => [k, Buffer.from(k.repeat(200))])), nameOf = (k) => `/asset/${sha(FILES[k])}`;
const PAGE7 = `<script src="${nameOf('js')}"></script><script>const C={"build":{"loader":"${nameOf('load')}","framework":"${nameOf('fw')}","code":"${nameOf('code')}","data":"${nameOf('data')}"}}</script>`;
const sleep7 = (ms) => new Promise((ok) => setTimeout(ok, ms)), S = (n) => `https://seat${n}.example`;
/** Seats of a round: `how[n]` 'hangs', 'missing' (404), 'wrong' (other bytes), or { first, every, piece }: ms to the first byte, ms between pieces and their size; `stops`: bytes of a file after which it is silent for `stopMs`. */
const CLIENT7 = createHash('sha256').update(PAGE7).digest('hex');
const seats7 = (how = {}, list = '') => { const w = { asked: [], bytes: {} }; w.fetcher = async (url, o = {}) => {
  const u = new URL(url), n = u.hostname.replace(/\D/g, ''), h = how[n] || {}, cut = () => new Promise((_, no) => { if (o.signal) o.signal.addEventListener('abort', () => no(new DOMException('cut', 'AbortError')), { once: true }); });
  if (u.pathname === '/hosting/client') { w.lists = (w.lists || 0) + 1; if (list === 'hangs') await cut(); return list === 'missing' ? new Response('no', { status: 404 }) : new Response(list === 'wrong' ? PAGE7 + ' ' : PAGE7); }
  if (u.pathname === '/plugin') { w.plugins = [...(w.plugins || []), n]; if (h === 'hangs') await cut(); return h === 'missing' ? new Response('no', { status: 404 }) : new Response(JSON.stringify({ cores: [], clients: [{ hash: CLIENT7, body: Buffer.from(h === 'wrong' ? 'other' : PAGE7).toString('base64') }] })); }
  if (o.method === 'HEAD') { if (h === 'hangs') await cut(); return new Response(null); }
  const k = Object.keys(FILES).find((x) => nameOf(x) === u.pathname); w.asked.push(`${n}:${k}`);
  if (h === 'hangs') await cut(); if (h === 'missing') return new Response('no', { status: 404 }); if (h === 'wrong') return new Response(Buffer.from('x'.repeat(400)));
  if (h.first) await Promise.race([sleep7(h.first), cut()]);
  const all = FILES[k], piece = h.piece || all.length; let at = 0;
  return new Response(new ReadableStream({ async pull(c) { if (at >= all.length) { c.close(); return; } if (at && h.every) await sleep7(h.every); if (h.stops && at >= h.stops && !h.stopped) { h.stopped = true; await sleep7(h.stopMs); }
    const part = all.subarray(at, at + piece); at += part.length; w.bytes[n] = (w.bytes[n] || 0) + part.length; try { c.enqueue(new Uint8Array(part)); } catch { /* cut */ } } }, { highWaterMark: 0 }));
}; return w; };
const round7 = (w, o) => loadRound({ gameId: G, here: HERE, fetcher: w.fetcher, rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), besideMs: 60, retryMs: 30, roundId: 'r', ...o });
const SMALL = FILES.js.length + FILES.fw.length;

test('#7655 the first host hangs: the next one is asked beside it and hosts him, for the small files and for the big ones', async () => {
  const w = seats7({ 5: 'hangs' }), t0 = Date.now(), st = round7(w, { hosters: at(5, 3, 6) }); await st.promise;
  assert.equal(st.ready, true); assert.equal(st.filesFrom, HERE); assert.equal(st.host, HERE, 'the seat that has just given the big files'); assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  assert.deepEqual(w.asked.filter((x) => x.startsWith('5:')), ['5:js'], 'it was asked, once');
  const far = seats7({ 5: 'hangs' }), two = round7(far, { hosters: at(5, 6, 7) }); await two.promise;
  assert.equal(two.ready, true); assert.deepEqual([two.filesFrom, two.host], [S(6), S(6)]); assert.deepEqual(far.asked.filter((x) => x.startsWith('5:')), ['5:load'], 'known to hang: the small files are asked of it last');
});
test('#7655 four of seven hang: the fifth is found, and nothing is loaded twice', async () => {
  const w = seats7({ 1: 'hangs', 2: 'hangs', 4: 'hangs', 5: 'hangs' }), st = round7(w, { hosters: at(1, 2, 4, 5, 6, 7, 8) }); await st.promise;
  assert.equal(st.ready, true); assert.equal(st.host, S(6)); assert.deepEqual(w.bytes, { 6: Object.values(FILES).reduce((n, b) => n + b.length, 0) + FILES.fw.length }, 'the framework is asked for with both, the second time out of the browser\'s store');
});
test('#7655 all hang: never ready, so no stake', async () => {
  const w = seats7(Object.fromEntries([1, 2, 4].map((n) => [n, 'hangs']))), st = round7(w, { hosters: at(1, 2, 4), stallMs: 80, giveUp: 1 }); await st.promise; assert.equal(st.ready, false); assert.equal(st.host, null); assert.equal(new Set(w.asked).size, 3);
});
test('#7655 a host without the version (404), or with other bytes under the name, is left at once and not asked again', async () => {
  for (const how of ['missing', 'wrong']) {
    const w = seats7({ 5: how }), rounds = new Map(), loads = new Map(), t0 = Date.now(), st = round7(w, { hosters: at(5, 6), besideMs: 5000, retryMs: 5000, rounds, loads }); await st.promise;
    assert.equal(st.ready, true, how); assert.equal(st.host, S(6)); assert.ok(Date.now() - t0 < 1500, `${how}: ${Date.now() - t0} ms`); assert.equal(w.asked.filter((x) => x.startsWith('5:')).length, 1, how);
    const next = round7(w, { roundId: 'r2', hosters: at(5, 6), besideMs: 5000, rounds, loads }); await next.promise; assert.equal(next.host, S(6)); assert.equal(w.asked.filter((x) => x.startsWith('5:')).length, 1, `${how}, the next round`);
  }
  const none = seats7({ 5: 'missing', 6: 'missing' }), t0 = Date.now(), st = round7(none, { hosters: at(5, 6), retryMs: 300 }); await st.promise; assert.equal(st.ready, false); assert.ok(Date.now() - t0 >= 280, 'not asked again by every paint of the lobby');
});
test('#7655 a slow line that lives: the first byte after a third more than the wait. The first host stays, no byte comes from another', async () => {
  const slow7 = { first: 80, every: 4, piece: 40 }, w = seats7({ 5: slow7, 6: slow7, 7: slow7 }), st = round7(w, { hosters: at(5, 6, 7) }); await st.promise;
  assert.equal(st.ready, true); assert.deepEqual([st.filesFrom, st.host], [S(5), S(5)]); assert.deepEqual(Object.keys(w.bytes), ['5']); assert.ok(w.asked.filter((x) => !x.startsWith('5:')).length <= 1, 'patience grew with the line: ' + w.asked.join(' '));
});
test('#7655 a host that stops in the middle of the small files is left for the next, which gives all of them', async () => {
  const w = seats7({ 5: { piece: 40, stops: 80, stopMs: 3000 } }), t0 = Date.now(), st = round7(w, { hosters: at(5, 3) }); await st.promise;
  assert.equal(st.ready, true); assert.equal(st.host, HERE); assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`); assert.ok(w.bytes[5] < SMALL);
});
test('#7655 the lobby\'s own seat has left the version out (404), gives another list, or hangs: the list comes from a seat of the round, checked against the manifest', async () => {
  for (const list of ['missing', 'wrong', 'hangs']) {
    const w = seats7({ 1: 'hangs', 2: 'wrong', 4: 'missing' }, list), loads = new Map(), rounds = new Map(), t0 = Date.now(), st = round7(w, { hosters: at(1, 2, 4, 5), clients: [CLIENT7], loads, rounds }); await st.promise;
    assert.equal(st.ready, true, list); assert.equal(st.host, S(5)); assert.deepEqual(w.plugins, ['1', '2', '4', '5'], list); assert.ok(Date.now() - t0 < 2500, `${list}: ${Date.now() - t0} ms`);
    const n = w.lists; await sleep7(120); await round7(w, { roundId: 'r2', hosters: at(5, 6), clients: [CLIENT7], loads, rounds }).promise; assert.equal(w.lists, n, 'known now: nobody is asked for it again'); assert.equal(w.plugins.length, 4);
  }
  const good = seats7(); await round7(good, { hosters: at(5), clients: [CLIENT7] }).promise; assert.equal(good.plugins, undefined, 'the big answer is asked for only when the own seat fails');
});
test('#7655 the lobby hands the manifest\'s clients to the load, and the seat that gave the scripts to the hand-over', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(page, /ARENACLIENT\.loadRound\(\{[^\n]*clients: \(gm\.clients \|\| \[\]\)/); assert.match(page, /window\.ARENA_FILES_FROM = \{ round: fitRow\.id, origin: files\.filesFrom, host: files\.host,/);
});
test('#7655 the own seat\'s list comes late, on a slow line: the other seat\'s big answer ends there, and goes on only while another load waits for it', async () => {
  const world = (ownMs) => { const w = seats7(), files = w.fetcher; Object.assign(w, { plug: 0, cut: 0, pack: 0 }); w.fetcher = async (url, o = {}) => {
    if (url.includes('/hosting/client')) { await sleep7(ownMs); return files(url, o); }
    if (!url.includes('/plugin')) return files(url, o);
    w.plug += 1; o.signal.addEventListener('abort', () => { w.cut += 1; });
    const all = new TextEncoder().encode(JSON.stringify({ clients: [{ body: Buffer.from(PAGE7).toString('base64') }], cores: 'x'.repeat(4000) })); let i = 0;
    return new Response(new ReadableStream({ async pull(c) { await sleep7(10); if (o.signal.aborted || i >= all.length) { try { c.close(); } catch { /* cut */ } return; } c.enqueue(all.slice(i, i += 100)); w.pack += 100; } }, { highWaterMark: 0 }));
  }; return w; };
  const till = async (is) => { for (let i = 0; i < 2000 && !is(); i++) await sleep7(2); assert.ok(is(), 'it came to that'); };
  const w = world(110), st = round7(w, { hosters: at(5, 6), clients: [CLIENT7] }); await till(() => st.big);
  assert.deepEqual([w.plug, w.cut], [1, 1], 'asked beside the silent list, and ended'); assert.ok(w.pack > 0); const n = w.pack; await st.promise; await sleep7(150); assert.equal(st.ready, true); assert.equal(w.plug, 1, 'no second seat'); assert.ok(w.pack <= n + 100, `${w.pack - n} bytes after the list`);
  // two loads share the one answer: one that is ended does not take it from the other
  const v = world(60000), loads = new Map(), o = { gameId: G, listFrom: HERE, others: [S(5)], clients: [CLIENT7], loads, fetcher: v.fetcher, known: new Map(), sizes: false, besideMs: 40, retryMs: 10 };
  const one = loadGame({ ...o, seat: S(5) }), two = loadGame({ ...o, seat: S(6) }); one.promise.catch(() => {}); await till(() => v.pack);
  one.end(); await sleep7(30); assert.equal(v.cut, 0); await two.promise; assert.equal(two.ready, true); assert.equal(v.plug, 1);
  const u = world(60000), alone = loadGame({ ...o, loads: new Map(), fetcher: u.fetcher, seat: S(5) }); alone.promise.catch(() => {}); await till(() => u.pack); alone.end(); await sleep7(5); assert.equal(u.cut, 1, 'nobody waits for it any more');
});

// ---- kanban #7667, live 2026-12-26, two players on one line of 500 KB/s: 'file 1 of 4' again after each missed round, 5.7 minutes from the tap, 59 MB each. A new round every 90 s, drawn from
// other seats, was loaded for at a seat of its own, and the load of the round before went on beside it
const SIZE8 = { a: 3.7e5, d: 1.03e6, c: 7.9e6, e: 6.33e6, f: 8.4e6 }, ALL8 = Object.values(SIZE8).reduce((n, x) => n + x, 0), HTML8 = HTML.replace('<script src="https:', `<script src="/asset/${H('d')}"></script><script src="https:`);   // the framework is a script of the page, as in the built game
/**
 * Players on one line of `rate` bytes a second, shared evenly by all that is under way, on a clock of its own. Each has his browser's store and a lobby that asks once a second for the round it would join: the
 * soonest listed one (122 s before its close) with 45 s left, not one that was left out while there is another. `drawn(i)`: the seats of round i. `hang(seat, t)`: that seat is silent then.
 */
const evening = async (t, { rate, players = 1, drawn, every = 90e3, most = 900, mod = { loadRound }, hang = () => false, here = HERE }) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1e12 }); const t0 = Date.now(), open = new Set(), at0 = () => (Date.now() - t0) / 1000;
  const all = Array.from({ length: players }, () => { const p = { in: null, bytes: {}, twice: 0, stored: new Set(), rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), skip: new Set(), seats: (() => { let was = ''; return { get: () => was, set: (_, x) => { was = x; }, old: () => false }; })(), words: new Set(), asked: [] };
    p.fetcher = async (url, o = {}) => {
      if (url.includes('/hosting/client')) return new Response(HTML8);
      const size = SIZE8[url.at(-1)], headers = { get: (k) => (k === 'content-length' ? String(size) : null) }; if (o.method === 'HEAD') return { ok: true, headers };
      const seat = /seat(\d+)/.exec(url)[1]; let left = p.stored.has(url) ? 0 : size, whole = p.stored.has(url); if (left) p.asked.push(`${seat}:${url.at(-1)}`);
      const x = { p, seat, here: 0, wake: null, get left() { return left; }, give: (n) => { n = Math.min(n, left); left -= n; x.here += n; p.bytes[seat] = (p.bytes[seat] || 0) + n; if (!left) { open.delete(x); p.stored.add(url); } if (x.wake) x.wake(); } }; if (left) open.add(x);
      const cut = () => { if (o.signal && o.signal.aborted) { open.delete(x); throw new DOMException('cut', 'AbortError'); } }; if (o.signal) o.signal.addEventListener('abort', () => { open.delete(x); if (x.wake) x.wake(); });
      return { ok: true, status: 200, headers, body: { getReader: () => ({ read: async () => { cut(); if (whole) { whole = false; return { done: false, value: { byteLength: size } }; } while (!x.here && left) { await new Promise((ok) => { x.wake = ok; }); cut(); } if (!x.here) return { done: true }; const n = x.here; x.here = 0; return { done: false, value: { byteLength: n } }; } }) } };
    }; return p; });
  const step = 100; let beat = 0;
  while (all.some((p) => !p.in) && at0() < most) {
    if (beat++ % 10 === 0) for (const p of all) if (!p.in) {
      const listed = []; for (let i = 0; i * every + 60e3 - (Date.now() - t0) <= 122e3; i++) if (i * every + 60e3 - (Date.now() - t0) >= 45e3) listed.push(i);
      const i = listed.find((x) => !p.skip.has(x)) ?? listed[0]; if (i === undefined) continue;
      const st = mod.loadRound({ right: null, roundId: `r${i}`, gameId: G, here, hosters: async () => drawn(i).map((n) => ({ node: `n${n}`, origin: `https://seat${n}.example` })), later: () => [i + 1, i + 2, i + 3].map((k) => drawn(k).map((n) => `n${n}`)), seats: p.seats, fetcher: p.fetcher, rounds: p.rounds, loads: p.loads, unkept: p.unkept, known: p.known });
      if (st.ready) { p.in = at0(); p.round = i; p.from = st.filesFrom; p.st = st; } else if (st.out) { p.skip.add(i); if (st.words) p.words.add(st.words); }
    }
    const live = [...open].filter((x) => !hang(x.seat, at0())); p2: for (const p of all) { const seats = new Set(live.filter((x) => x.p === p).map((x) => x.seat)); if (seats.size > 1) { p.twice += step; continue p2; } }
    for (const x of live) x.give(rate * step / 1000 / live.length);
    t.mock.timers.tick(step); for (let k = 0; k < 3; k++) await new Promise((ok) => setImmediate(ok));
  }
  for (const p of all) p.all = Object.values(p.bytes).reduce((n, x) => n + x, 0); t.mock.timers.reset(); return all;
};
const LIVE8 = [[9, 10, 4, 1, 11, 3, 2], [9, 11, 4, 1, 3, 10, 2], [10, 1, 2, 9, 3, 4, 11], [11, 3, 4, 10, 2, 9, 1], [4, 3, 2, 11, 9, 1, 10], [13, 1, 4, 10, 11, 8, 3]], live8 = (i) => LIVE8[(i + 4) % 6];   // as the seats listed them that day; the second one here has not got the lobby's own seat (2)
const APART = [[1, 2, 3], [4, 5, 2], [6, 5, 2], [1, 7, 2]], apart = (i) => APART[i % 4];   // the lobby's own seat (3) is in the first only, seat 2 in all
const once8 = (p, what) => { assert.ok(p.in, `${what}: never in`); assert.ok(p.all <= ALL8 + 1, `${what}: ${(p.all / 1e6).toFixed(1)} MB for ${(ALL8 / 1e6).toFixed(1)}: ${p.asked.join(' ')}`); assert.equal(p.twice, 0, `${what}: from two seats at once for ${p.twice} ms`); };
for (const [name, drawn] of [['rounds as drawn live', live8], ['rounds with one seat in common', apart]]) for (const [rate, players, most] of [[3e5, 1, 90], [5e5, 2, 110]]) test(`#7667 ${players} at ${rate / 1000} KB/s, ${name}: every file once over the line, and in as soon as it is there`, async (t) => {
  for (const p of await evening(t, { rate, players, drawn, here: drawn === live8 ? S(2) : HERE })) { once8(p, name); assert.ok(p.in < most, `in after ${p.in} s`); assert.ok(p.round > 0, 'the round of the tap was missed'); }
});
test('#7667 a round without the seat the files are at is left out while a later one has it: nothing is loaded for it, and the tile says that the game is ready', async (t) => {
  const seen = [[3, 4], [5, 6], [3, 7], [3, 8]], [p] = await evening(t, { rate: 3e5, drawn: (i) => seen[Math.min(i, 3)] }); once8(p, 'left out'); assert.equal(p.round, 2); assert.ok(p.asked.every((x) => x.startsWith('3:')), p.asked.join(' ')); assert.ok(p.skip.has(1));
  // the tile's words stand for a tap older than three minutes too (index.html, `loads`)
  assert.match([...p.words].join(), /^Your game is ready\. You join the next round by yourself\.$/);
});
test('#7667 the seat of the files is in none of the next rounds: he does not wait for it, and the old load ends before the new one starts', async (t) => {
  const [p] = await evening(t, { rate: 3e5, drawn: (i) => (i ? [5, 6] : [3, 4]) }); assert.ok(p.in < 220, `in after ${p.in} s`); assert.equal(p.from, S(5)); assert.equal(p.twice, 0); assert.ok(p.all < 2 * ALL8);
});
test('#7667 the seat falls silent while the round after it is left out: another one takes over, he is in', async (t) => {
  const seen = [[3, 4], [5, 6], [3, 4]], [p] = await evening(t, { rate: 3e5, drawn: (i) => seen[Math.min(i, 2)], hang: (seat, s) => seat === '3' && s > 60 }); assert.ok(p.in && p.in < 330, `in after ${p.in} s`); assert.notEqual(p.from, HERE);
});
test('#7667 scripts that are here are not loaded again from the next round\'s first host', async () => {
  const w = seats7(), o = { rounds: new Map(), loads: new Map() }; await round7(w, { ...o, hosters: at(5, 6) }).promise; const n = w.asked.length;
  const st = round7(w, { ...o, roundId: 'r2', hosters: at(6, 5) }); await st.promise; assert.equal(st.ready, true); assert.equal(st.host, S(5)); assert.equal(w.asked.length, n, w.asked.slice(n).join(' '));
});
test('#7667 he who comes back: the seat he got the files from is asked first, on a page that had none kept yet the lobby\'s own as before', async () => {
  const keep = (was, old) => { const k = { was, get: () => k.was, set: (_, x) => { k.was = x; }, old: () => old }; return k; }, later = () => [['n6'], ['n6']];
  const hosters = async () => [5, 6, 3, 7].map((n) => ({ node: `n${n}`, origin: S(n) })), go = async (seats) => { const st = round7(seats7(), { hosters, later, seats }); await st.promise; return st.filesFrom; };
  const first = keep('', false); assert.equal(await go(first), S(6), 'the seat of the next rounds'); assert.equal(first.was, S(6)); assert.equal(await go(keep(S(7), false)), S(7)); assert.equal(await go(keep('', true)), HERE);
});
test('#7667 the seats of the round before are drawn only after the next one was asked for: it starts no load and ends none', async () => {
  const w = seats7({ 5: { every: 5, piece: 40 } }), o = { rounds: new Map(), loads: new Map() }; let draw; const late = new Promise((ok) => { draw = ok; });
  const one = round7(w, { ...o, hosters: async () => { await late; return [{ origin: S(7) }]; } }), two = round7(w, { ...o, roundId: 'r2', hosters: at(5) });
  for (let i = 0; i < 500 && !(two.load && two.load.came); i++) await sleep7(2); assert.ok(two.load.came > 0); draw(); await one.promise; await two.promise;
  assert.equal(two.ready, true); assert.equal(two.load, null); assert.deepEqual(w.asked, ['load', 'fw', 'code', 'data', 'js', 'fw'].map((k) => `5:${k}`));
});
