// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK v17, WHAT THE PLAYER SEES FROM THE TAP TO HIS FIRST TICK (kanban #7581, #7561, #7566). The whole shell runs here as the play page runs it: its own code and the page's elements, a
// network of seven seats, and in place of the Unity build a stand-in that does what the built one was read to do: it fetches code and data, waits for its run dependencies, asks for the core
// once (CoreDrivenTruck.Start), opens a session when there is a chain (NetSession.Update), and drives from the start on. Time is the test's own: nothing waits for a real second.
// NB_SHELL=<file> runs another shell, as the one of version 16.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash, generateKeyPairSync, webcrypto } from 'node:crypto';
import { handoffMake, handoffEncode, handoffDecode, handoffReturnUrl, FRAME_BACK, frameBackOf } from '../../arena-client/src/handoff.js';
import { agreedChain, httpProvider } from '../../arena-client/src/headers.js';
import { prefetchListOf, nearOf } from '../../arena-client/src/game-prefetch.js';
import { MARK_LAG_TICKS } from '../../arena-client/src/client.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { clientHtml, cutBuild, PARTS, PART_MAX, buildOf } from '../../../tools/hosted-nextblock/client.mjs';

const SHELL = readFileSync(process.env.NB_SHELL || new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
const PURE = {}; runInNewContext(SHELL, { window: PURE, globalThis: PURE, URL, btoa, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Promise, Response, ReadableStream, Uint8Array });
const S = PURE.NB_HOSTED;
// hashes at once: the test's time must not run on while a real thread counts
// the browser's key work runs in other threads: on a loaded machine the test's clock ran on for seconds meanwhile. A turn waits for it (kanban #3919)
let working = 0; const beside = (name) => async (...a) => { working++; try { return await webcrypto.subtle[name](...a); } finally { working--; } };
const CRYPTO = { getRandomValues: (a) => webcrypto.getRandomValues(a), subtle: { importKey: beside('importKey'), exportKey: beside('exportKey'), sign: beside('sign'),
  digest: async (_n, b) => new Uint8Array(createHash('sha256').update(new Uint8Array(b.buffer || b, b.byteOffset || 0, b.byteLength)).digest()).buffer } };
const sha = (b) => createHash('sha256').update(b).digest('hex'), hx = (n) => n.toString(16).padStart(2, '0').repeat(32), turn = async () => { do await new Promise((ok) => setImmediate(ok)); while (working); };
const ROUND = hx(0xab), ENTRY = hx(0xcd), GAME = hx(0x11), CORE = hx(0x22), T0 = Date.parse('2026-12-24T17:58:42Z');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PKCS8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex'), PUB = new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
const seat = (r) => `https://seat${r}.example`, committee = [1, 2, 3, 4, 5, 6, 7].map((r) => ({ node: hx(r), endpoint: seat(r) }));
const HANDOFF = handoffMake({ roundId: ROUND, entryId: ENTRY, gameId: GAME, clientHash: hx(0x33), sessionKeyPkcs8: PKCS8, committee, hoster: { node: hx(1), rank: 1 }, expiresMs: T0 + 3600000, back: 'https://lobby.example/play/' });
// a small build of three files that share a part, laid out as client.mjs lays out the big one
const some = (n, k) => Buffer.from(Array.from({ length: n }, (_, i) => (i * i * k + (i >> 5)) & 255)), FILE = { code: some(3000, 1), data: some(4000, 3), dataAstc: some(3500, 5) }, P = { a: FILE.code.subarray(0, 2000), b: Buffer.concat([FILE.code.subarray(2000), FILE.dataAstc.subarray(2000)]), c: FILE.data.subarray(0, 2000), d: FILE.data.subarray(2000), e: FILE.dataAstc.subarray(0, 2000) };
const BYTES = new Map(Object.values(P).map((b) => [sha(b), b])), FRAME = Buffer.from('framework'), ph = (k) => sha(P[k]); BYTES.set(sha(FRAME), FRAME);
const FILES = { core: CORE, paths: {}, product: {}, framework: '/asset/' + sha(FRAME), frameworkBytes: FRAME.length, build: { framework: '/asset/' + sha(FRAME), code: '/asset/' + ph('a'), data: '/asset/' + ph('c') },
  whole: { code: { hash: sha(FILE.code), bytes: 3000, from: [[ph('a'), 0, 2000], [ph('b'), 0, 1000]] }, data: { hash: sha(FILE.data), bytes: 4000, from: [[ph('c'), 0, 2000], [ph('d'), 0, 2000]] },
    dataAstc: { hash: sha(FILE.dataAstc), bytes: 3500, from: [[ph('e'), 0, 2000], [ph('b'), 1000, 2500]] } }, partBytes: Object.fromEntries(Object.values(P).map((b) => [sha(b), b.length])) };
const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i], get length() { return m.size; } }; };

/**
 * One load of the play page. `startIn` ms to the round's start; `unity`: { noCore, noSession, neverIn (the session never lets the run begin), slowMs (its files) }; `held` ticks the seats hold;
 * `framed`; `locks: false` a browser without them; `serve(seat, hash)` false: that seat has not that file. `run(ms)` lets time go by, 25 ms at a time.
 */
function page({ startIn = 78000, unity = {}, held = 0, framed = false, locks = true, tab = storage(), hash = '#' + handoffEncode(HANDOFF), serve = () => true, core = CORE, gone = [], clock = { now: T0 }, start = clock.now + startIn, stakeMsat = 100000n, joinHangs = false, gamesAnswer = null, entryAnswer = null, seatsGiven = committee, identity = () => null, secure = null, marks = () => true, deviceOff = 0, ready = null, mute = [], search = '' } = {}) {
  const handoff = { ...HANDOFF, committee: seatsGiven }; if (hash === '#' + handoffEncode(HANDOFF)) hash = '#' + handoffEncode(handoff);
  const t0 = clock.now, timers = new Map(); let ids = 0, hidden = false;
  const at = (f, ms, every) => { timers.set(++ids, { f, at: clock.now + Math.max(0, ms || 0), every }); return ids; }, off = (id) => timers.delete(id);
  const pg = { asked: [], files: [], reloads: [], left: [], sent: [], said: [], focus: 0, tab, clock, start, calls: {}, hide: (x) => { hidden = x; }, frame: null };
  const el = (id) => { const e = { id, style: {}, className: '', textContent: '', on: {}, addEventListener: (n, f) => { e.on[n] = f; }, focus: () => { if (id === 'canvas') pg.focus++; }, getContext: () => null }; return e; };
  const els = Object.fromEntries(['canvas', 'nb-say', 'nb-wait', 'nb-title', 'nb-text', 'nb-bar', 'nb-fill', 'nb-mb', 'nb-back'].map((k) => [k, el(k)])); els['nb-files'] = { textContent: JSON.stringify(FILES) };
  const location = { origin: seat(1), host: 'seat1.example', hostname: 'seat1.example', pathname: `/play/${ROUND}`, search, hash, get href() { return this.origin + this.pathname + this.search + this.hash; },
    assign: (u) => { pg.left.push(u); }, reload: () => { pg.reloads.push({ at: clock.now, hash: location.hash }); timers.clear(); } };
  const history = { replaceState: (_s, _t, to) => { const u = new URL(to, location.origin); location.pathname = u.pathname; location.search = u.search; location.hash = u.hash; } };
  const fetchFake = async (url, init) => {
    const u = new URL(String(url), location.href), r = Number(/seat(\d)/.exec(u.host)[1]); pg.asked.push(u.host + u.pathname + u.search);
    if (gone.includes(r)) throw new TypeError('Failed to fetch');
    if (u.pathname.startsWith('/asset/')) { const h = u.pathname.slice(7), b = BYTES.get(h); pg.files.push([r, h]); const s = serve(r, h, init); if (s && s.then) return s; if (!b || !s) return new Response('no', { status: 404 }); return new Response(s === true ? b : s); }
    if (u.pathname === '/hosting/ready' && ready) return ready(r);
    if (u.pathname === '/transcript' && mute.includes(r)) throw new TypeError('no answer in time');
    if (u.pathname === '/transcript') return new Response(null, { status: 200, headers: { 'x-ticks': String(held) } });
    if (u.pathname === '/identity') { const a = identity(u.host, u.searchParams); return a ? new Response(JSON.stringify(a)) : new Response('no', { status: 404 }); }
    if (u.pathname === '/entry') { if (entryAnswer) return entryAnswer(clock.now - t0); return new Response(new Uint8Array([1])); } if (u.pathname === '/census') return new Response('{"entries":[]}');
    return new Response('{}');
  };
  class D extends Date { constructor(...a) { if (a.length) super(...a); else super(D.now()); } static now() { return clock.now + deviceOff; } }
  const round = { startTimeMs: BigInt(start), entryCloseMs: BigInt(start + 45000), blockTicks: 4920 };
  const C = { toHex, fromHex, handoffDecode, handoffEncode, handoffReturnUrl, handoffHosterFetch: async (path, o) => o.fetcher(path, {}), Client: { at: async () => ({}) }, sharesNeededFor: () => 5, runTicksForEntry: (j, n) => n - j, roundEndMs: () => BigInt(start + 157000),
    decodeEntryContract: () => ({ roundId: fromHex(ROUND), sessionPubkey: PUB, stakeMsat, joinTick: 0 }), entryId: () => fromHex(ENTRY), roundId: () => fromHex(ROUND), roundCoreHex: () => core, fetchGames: async (o) => { const g = pg.gamesAsked = (pg.gamesAsked || []); g.push([clock.now - t0, o.answerMs]); return gamesAnswer ? gamesAnswer(o, pg) : { games: [{ id: GAME }] }; },
    advertInTransaction: () => null, bondProvider: (tag) => ({ tag }), joinFromQuery: () => (joinHangs ? new Promise(() => {}) : Promise.resolve({ round, nodes: committee.map((c) => c.endpoint), chain: { headers: [1, 2], bonds: [1] }, advert: {} })),
    secureTranscript: async (o) => (secure ? secure(o) : { safe: true, holders: o.nodes.slice(0, 5), need: 5, marked: 5 }) };
  function XHR() {} XHR.prototype = { open() {}, send() {} }; function Script() {} Object.defineProperty(Script.prototype, 'src', { configurable: true, get: () => '', set() {} });
  function WS() {} class Url extends URL {} Url.createObjectURL = () => 'blob:x'; class Signal extends AbortController {}
  const lockSet = pg.lockSet = new Set();
  const W = pg.W = { ARENACLIENT: C, ARENA_CURVE: { verify: () => true }, NEXTBLOCK_CORE: { name: 'the core' }, location, history, sessionStorage: tab, addEventListener() {}, innerWidth: 900, innerHeight: 600, fetch: fetchFake, WebSocket: WS, crypto: CRYPTO,
    requestAnimationFrame: (f) => { pg.frame = f; } };
  if (deviceOff) C.verifyIdentityAt = (a) => a.node;   // the seats say the right time
  W.parent = framed ? { postMessage: (m, to) => pg.sent.push([JSON.parse(JSON.stringify(m)), to]) } : W;
  /** The built program, as read: what it asks of the page and when. */
  const createUnityInstance = (canvas, o, progress) => new Promise((up) => {
    pg.calls.coreAtCreate = W.BLWP; const M = Object.assign({ preRun: [] }, o); let deps = 0, began = false;
    M.addRunDependency = () => { deps++; if (M.monitorRunDependencies) M.monitorRunDependencies(deps); }; M.removeRunDependency = () => { deps--; if (M.monitorRunDependencies) M.monitorRunDependencies(deps); go(); };
    const read = (url) => W.fetch(url, { method: 'GET' }).then(async (r) => { const said = Number(r.headers.get('content-length')), b = Buffer.from(await r.arrayBuffer()); if (r.status !== 200) throw new Error(String(r.status)); pg.got = { ...pg.got, [url]: b, ['length ' + url]: said }; });
    const go = () => { if (deps || began) return; began = true; pg.calls.coreAtMain = W.BLWP; if (!unity.noCore && W.BLWP) M.arenaCore = { core: W.BLWP };   // CoreDrivenTruck.Start: once
      const inst = { Module: M }; progress(1); up(inst); let ticks = 0;
      at(() => { if (hidden) return;
        if (!M.arenaCore) return; ticks++;
        if (ticks >= 30 && W.ARENA_CHAIN && !M.arenaNet && !unity.noSession) M.arenaNet = { inWorld: false, seen: 0, state: 'opening', client: { runOver: () => false, head: new Uint8Array(32), get nextTick() { return M.arenaNet.seen; } } };
        const n = M.arenaNet; if (n && !n.inWorld && !unity.neverIn && W.ARENA_JOIN && !W.ARENA_JOIN.held) { n.inWorld = true; n.seen = W.ARENA_RESUME ? held : 0; pg.calls.inWorldAt = clock.now; } else if (n && n.inWorld && !pg.stuck) { n.seen++; if (n.seen % 60 === 0 && marks(n.seen)) n.client.head = Uint8Array.from(sha(String(n.seen)).match(/../g).map((x) => parseInt(x, 16))); } }, 16, 16); };
    M.preRun.forEach((f) => f(M)); M.addRunDependency(); progress(0.6);
    at(() => { Promise.all([read(o.codeUrl), read(o.dataUrl), read(o.frameworkUrl)]).then(() => M.removeRunDependency(), () => { /* the loader writes it to the console and waits for good */ }); }, unity.slowMs || 0);
  });
  runInNewContext(SHELL, { window: W, globalThis: W, Date: D, document: { getElementById: (id) => els[id] || null, createElement: () => ({ getContext: () => null }), referrer: '' }, location, history, sessionStorage: tab,
    navigator: locks ? { locks: { request: (n, { signal }, f) => { lockSet.add(n); return f(); } } } : {}, XMLHttpRequest: XHR, HTMLScriptElement: Script, ProgressEvent: class {}, Response, ReadableStream, URL: Url, AbortSignal: { timeout: () => new Signal().signal }, AbortController, crypto: CRYPTO,
    atob, btoa, Uint8Array, TextEncoder, TextDecoder, Promise, performance: { now: () => clock.now - t0 }, console: { log: (x) => pg.said.push(String(x)), error: (x) => pg.said.push(String(x)), warn() {} }, createUnityInstance,
    setTimeout: (f, ms) => at(f, ms), clearTimeout: off, setInterval: (f, ms) => at(f, ms, ms), clearInterval: off });
  const due = () => { for (const [id, t] of [...timers]) { if (!timers.has(id) || t.at > clock.now) continue; if (t.every) t.at += t.every; else timers.delete(id); t.f(); } };
  pg.run = async (ms) => { for (const to = clock.now + ms; clock.now < to;) { clock.now = Math.min(to, clock.now + 25); if (!hidden && pg.frame) { const f = pg.frame; pg.frame = null; f(); } due(); await turn(); } };
  /** Time stands still but for what the real key work needs, until `f()`; then it is true, or the test says what it waited for. */
  pg.until = async (f, what, turns = 40) => { for (let i = 0; i < 40000; i++) { if (f()) return; due(); await turn(); if (i % turns === turns - 1) await pg.run(25); } throw new Error(`never: ${what}; state ${JSON.stringify(W.NB_HOSTED.state)}`); };
  pg.handed = () => pg.until(() => W.NB_HOSTED.state.step === 'handed', 'the hand-over', 400);
  pg.up = () => pg.until(() => W.unityInstance, 'Unity up');
  pg.net = () => W.unityInstance && W.unityInstance.Module.arenaNet;
  /** What the player sees over the game: { title, text }, or null: the game. */
  pg.over = () => (els['nb-wait'].style.display === 'none' ? null : { title: els['nb-title'].textContent, text: els['nb-text'].textContent });
  pg.at = (f, ms) => at(f, ms); pg.els = els; pg.location = location; return pg;
}
const UP = (state, more) => [{ v: 1, round: ROUND, type: 'arena-hosted-up', state, ...more }, 'https://lobby.example'];

test('#7581 the core is there before Unity is asked for, whatever the seats take; a round that runs another core is not played', async () => {
  const slow = page({ joinHangs: true }); await slow.run(200); assert.ok(slow.calls.coreAtCreate, 'at createUnityInstance'); assert.equal(slow.calls.coreAtCreate.name, 'the core'); assert.equal(slow.calls.coreAtMain, undefined, 'and the program waits for the round all the same');
  const other = page({ core: hx(0x99) }); await other.until(() => other.W.NB_HOSTED.state.step === 'stopped', 'the stop'); assert.match(other.W.NB_HOSTED.state.why, /that round runs core 9999/); await other.run(3000);
  assert.equal(other.calls.coreAtMain, undefined, 'the program never began');
});

test('#7561 from the first moment to the first tick: loading with the bar, "You are in. Your round starts in 1:18.", then the game, at the start and not over a running truck', async () => {
  const p = page({ startIn: 80000, unity: { slowMs: 900 } }); await p.run(25); assert.equal(p.over().title, 'Loading Next Block …'); assert.equal(p.els['nb-bar'].style.display, 'block'); const w0 = parseInt(p.els['nb-fill'].style.width, 10);
  await p.handed(); await p.up(); await p.run(p.start - 78000 - p.clock.now); assert.equal(p.over().title, 'You are in. Your round starts in 1:18.'); assert.equal(p.els['nb-bar'].style.display, 'none'); assert.equal(p.over().text, ''); assert.equal(p.els['nb-wait'].className, 'alone', 'and nothing else: the line at the bottom goes too'); assert.match(clientHtml().toString('utf8'), /#nb-wait\.alone\+#nb-say\{display:none\}/); assert.ok(parseInt(p.els['nb-fill'].style.width, 10) > w0);
  assert.ok(p.els['nb-wait'].on.mousedown, 'a click on it does not take the keys away');
  await p.run(1000); assert.equal(p.over().title, 'You are in. Your round starts in 1:17.');
  const focus = p.focus; await p.run(p.start - 100 - p.clock.now); assert.equal(p.over().title, 'You are in. Your round starts in 0:01.'); assert.equal(p.focus, focus);
  await p.run(200); assert.equal(p.over(), null, 'gone at the start'); assert.ok(p.focus > focus, 'the keys are the game\'s at that moment');
  await p.run(2000); assert.ok(p.net().seen > 60, 'the truck runs'); assert.equal(p.over(), null); assert.deepEqual(p.reloads, []);
});

test('#7561 a load that is ready only after the start: the loading screen stays, then it goes with the first tick; a reload in mid-run the same', async () => {
  const late = page({ startIn: 3000, unity: { slowMs: 5000 } }); await late.handed(); await late.run(late.start + 1000 - late.clock.now); assert.deepEqual(late.over(), { title: 'Loading Next Block …', text: 'Your round has started. Your run begins as soon as the game is loaded.' });
  await late.up(); await late.run(100); assert.equal(late.over().title, 'Your run begins …'); await late.until(() => late.net() && late.net().seen > 0, 'the first tick'); await late.run(100); assert.equal(late.over(), null);
  const again = page({ startIn: -20000, held: 900 }); await again.handed(); await again.up(); await again.run(100); assert.equal(again.over().title, 'Your run goes on in a moment …'); await again.until(() => again.net() && again.net().inWorld, 'taken back'); await again.run(125); assert.equal(again.over(), null);
});

test('#7561 waitView: no end known, a word, a start that is put ahead again; what is not played is said there with the way back', async () => {
  const other = page({ core: hx(0x99) }); await other.until(() => other.W.NB_HOSTED.state.step === 'stopped', 'the stop'); assert.equal(other.over().title, 'Not played'); assert.match(other.over().text, /runs core 9999/); assert.equal(other.els['nb-back'].style.display, 'block');
  const v = (o) => { const x = S.waitView({ word: null, over: false, begun: false, up: true, handed: true, resume: false, startMs: 10000, now: 0, counted: false, ...o }); return x && x.title; };
  assert.equal(v({ startMs: NaN }), 'Your run begins …'); assert.equal(v({ startMs: NaN, begun: true }), null); assert.equal(v({ now: 10000, counted: true }), null); assert.equal(v({ now: 9000, counted: true }), 'You are in. Your round starts in 0:01.');
  assert.equal(v({ word: { title: 'x', text: '' }, now: 11000, counted: true }), 'x'); assert.equal(v({ word: { title: 'x' }, begun: true }), null, 'never over a running truck'); assert.equal(v({ over: true }), null);
});

test('#7581 no core, no session: said, loaded again twice, then the truth with how long there is and what becomes of the stake', async () => {
  for (const [unity, why] of [[{ noCore: true }, 'the game has no core'], [{ noSession: true }, 'the game opened no session']]) {
    const tab = storage(), clock = { now: T0 }, start = T0 + 78000; let p = page({ unity, tab, clock, start });
    for (const n of [1, 2]) {
      await p.up(); await p.handed(); await p.run(4000); assert.equal(p.reloads.length, 0, 'a game that needs a few seconds is not cut'); await p.until(() => p.reloads.length, `reload ${n}`);
      assert.match(p.over().title, /^The game did not start\. It is loaded again/); assert.ok(p.said.some((x) => x.includes(`${why}: loaded again (${n} of 2)`)));
      p = page({ unity, tab, clock, start, hash: '' });
    }
    await p.up(); await p.handed(); await p.run(9000); assert.equal(p.reloads.length, 0, 'twice at most'); assert.equal(p.over().title, 'The game could not start.');
    const left = /in the next (\d+:\d\d)\. (.*)$/.exec(p.over().text); assert.ok(left, p.over().text); assert.equal(left[2], 'The round\'s nodes then count your entry as given up: your stake of 100 sat does not come back.');
    await p.run(start + 21000 - clock.now); assert.equal(p.over().title, 'Your run did not start in time.'); assert.match(p.over().text, /given up: your stake of 100 sat does not come back\.$/); assert.equal(p.els['nb-back'].style.display, 'block');
    p.els['nb-back'].onclick(); assert.equal(p.left.length, 1); assert.match(p.left[0], /^https:\/\/lobby\.example\/play\/\?returned=/);
  }
});

test('#7581 the seats\' door: no load is begun that ends behind it, and the numbers are the seats\'', async () => {
  const p = page({ startIn: 1000, unity: { noSession: true, slowMs: 9000 } }); await p.handed(); await p.up(); const door = p.start + 20000; assert.ok(p.clock.now < p.start + 12000);
  await p.run(p.start + 14000 - p.clock.now); assert.deepEqual(p.reloads, []); assert.equal(p.over().title, 'The game could not start.'); await p.run(door + 500 - p.clock.now); assert.equal(p.over().title, 'Your run did not start in time.');
  const s = { startTimeMs: 1000000n }, near = (a, b) => assert.ok(Math.abs(a - b) <= 2, `${a} ${b}`), grace = Number(/const DOOR_GRACE_MS = (\d+);/.exec(readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'))[1]);
  near(S.startDoorOf(s, 0, null), 1000000 + Number(msForTicks(START_DEADLINE_TICKS).ms) + grace); near(S.startDoorOf({ ...s, startDeadlineTicks: 120 }, 600, null), 1000000 + Number(msForTicks(720).ms) + grace);
  near(S.startDoorOf(s, 600, 900), 1000000 + Number(msForTicks(1500 + MARK_LAG_TICKS + START_DEADLINE_TICKS).ms));
});

test('#7581 a browser without locks keeps no hand-over in the tab: it goes along in the address for the reload', async () => {
  const p = page({ unity: { noCore: true }, locks: false }); await p.up(); await p.handed(); await p.until(() => p.reloads.length, 'the reload'); assert.equal(handoffDecode(p.reloads[0].hash, { nowMs: 0 }).ok, true);
  const q = page({ unity: { noCore: true } }); await q.up(); await q.handed(); await q.until(() => q.reloads.length, 'the reload'); assert.equal(q.reloads[0].hash, '');
});

test('#7581 a hidden tab draws nothing and that is no fault; a session that comes late takes the words back', async () => {
  const p = page({ startIn: 300000 }); await p.handed(); p.hide(true); await p.up(); const frames = p.clock.now; await p.run(60000); assert.ok(p.clock.now - frames >= 60000); assert.deepEqual(p.reloads, []); assert.equal(p.net(), undefined, 'it has no session yet, and nobody is told so');
  p.hide(false); await p.run(2000); assert.ok(p.net()); assert.match(p.over().title, /^You are in/);
  const tab = storage(); tab.setItem('arena.handoff.guard.' + ROUND, '2'); const unity = { noSession: true }, q = page({ tab, unity }); await q.up(); await q.handed(); await q.run(7000); assert.equal(q.over().title, 'The game could not start.');
  unity.noSession = false; await q.run(1000); assert.match(q.over().title, /^You are in/); await q.run(q.start + 1000 - q.clock.now); assert.equal(q.over(), null); assert.equal(tab.getItem('arena.handoff.guard.' + ROUND), null, 'the count is done with');
});

test('#7581 after the start: the wait for the nodes is said; a run that begins too late is said; a run that stands still is said and taken back when it goes on', async () => {
  const unity = { neverIn: true }, p = page({ startIn: 3000, unity }); await p.handed(); await p.up(); await p.run(p.start + 6000 - p.clock.now); assert.match(p.els['nb-say'].textContent, /^Your round has started\. Your run waits for an answer/); assert.equal(p.over(), null, 'gone at the start');
  await p.run(p.start + 21000 - p.clock.now); assert.equal(p.over().title, 'Your run did not start in time.'); unity.neverIn = false; await p.run(500); assert.equal(p.over(), null); assert.equal(p.els['nb-say'].textContent, 'This run began late: your run may not count. Drive on, the nodes decide after the round.'); assert.deepEqual(p.reloads, []);
  const q = page({ startIn: 3000 }); await q.handed(); await q.up(); await q.run(q.start + 3000 - q.clock.now); assert.match(q.els['nb-say'].textContent, / · playing$/); q.stuck = true; const seen = q.net().seen; await q.run(5000); assert.match(q.els['nb-say'].textContent, / · playing$/);
  await q.run(2000); assert.equal(q.net().seen, seen); assert.match(q.els['nb-say'].textContent, /^The game stands still\. Load this page again/); assert.deepEqual(q.reloads, [], 'a run is never loaded again by the page itself'); q.stuck = false; await q.run(500); assert.match(q.els['nb-say'].textContent, / · playing$/);
});

test('#7581 a file nobody gives: Unity\'s loader waits for good, the page says it and loads again; a silent seat holds it 15 s', async () => {
  const p = page({ serve: (r, h) => h !== ph('b') }); await p.handed(); await p.until(() => p.reloads.length, 'the reload'); assert.equal(p.W.unityInstance, undefined); assert.ok(p.said.some((x) => /A part of the game did not come \(no seat of the round gives a part of it\)/.test(x)));
  assert.deepEqual([...new Set(p.files.filter(([, h]) => h === ph('b')).map(([r]) => r))], [1, 2, 3, 4, 5, 6, 7], 'every seat was asked');
  const q = page({ serve: (r, h, init) => (r === 1 && h === ph('a') ? new Promise((ok, no) => init.signal.addEventListener('abort', () => no(new Error('ended')))) : true) }); await q.handed(); await q.run(14000); assert.equal(q.W.unityInstance, undefined); await q.run(4000); await q.up(); assert.deepEqual(Buffer.compare(q.got['/asset/' + sha(FILE.code)], FILE.code), 0);
});

test('#7566 Unity gets the pinned bytes out of the parts, each part asked for once, the other format\'s not at all; wrong bytes of one seat are not taken', async () => {
  const p = page({ serve: (r, h) => (r === 1 && h === ph('d') ? Buffer.alloc(2000, 9) : true) }); await p.handed(); await p.up();
  for (const [k, hash] of [['code', sha(FILE.code)], ['data', sha(FILE.data)]]) { assert.equal(Buffer.compare(p.got['/asset/' + hash], FILE[k]), 0, k); assert.equal(p.got['length /asset/' + hash], FILE[k].length, 'its length is said, or Unity makes two copies'); }
  assert.deepEqual(p.files.filter(([, h]) => h !== sha(FRAME)), [[1, ph('a')], [1, ph('b')], [1, ph('c')], [1, ph('d')], [2, ph('d')]]);
  assert.ok(!p.asked.some((x) => x.includes(sha(FILE.code)) || x.includes(sha(FILE.data))), 'no seat is asked for a whole file');
});

test('#7566 gather: a part two files share is read once; a whole that is not the pinned one is refused, the other file stands; no bytes are kept beside the files', async () => {
  const digest = async (b) => sha(Buffer.from(b.buffer || b, b.byteOffset || 0, b.byteLength)), asked = [], read = async (h) => { asked.push(h); const b = BYTES.get(h); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
  const got = S.gather([FILES.whole.code, FILES.whole.dataAstc], read, digest); assert.equal(Buffer.compare(Buffer.from(await got[sha(FILE.code)]), FILE.code), 0); assert.equal(Buffer.compare(Buffer.from(await got[sha(FILE.dataAstc)]), FILE.dataAstc), 0); assert.deepEqual(asked, [ph('a'), ph('b'), ph('e')]);
  const bad = S.gather([{ ...FILES.whole.code, hash: hx(7) }, FILES.whole.dataAstc], read, digest); await assert.rejects(bad[hx(7)], /do not make the pinned file/); assert.equal((await bad[sha(FILE.dataAstc)]).length, 3500);
  const none = S.gather([FILES.whole.code, FILES.whole.data], async (h) => { if (h === ph('a')) throw new Error('nobody has it'); return read(h); }, digest); await assert.rejects(none[sha(FILE.code)], /nobody has it/); assert.equal((await none[sha(FILE.data)]).length, 4000);
});

test('#7566 the parts: at most 8 MB each, in the list the lobby loads by, the framework from the play page\'s own seat, and the cut makes exactly them', () => {
  const html = clientHtml().toString('utf8'), files = JSON.parse(/<script id="nb-files" type="application\/json">([^<]*)<\/script>/.exec(html)[1]), b = buildOf();
  assert.ok(PART_MAX < 8e6); for (const n of Object.values(files.partBytes)) assert.ok(n > 0 && n <= PART_MAX);
  for (const astc of [true, false]) { const list = prefetchListOf(html, { astc }); for (const w of [files.whole.code, files.whole[astc ? 'dataAstc' : 'data']]) { for (const [h] of w.from) assert.ok(list.includes('/asset/' + h)); assert.equal(w.from.reduce((n, [, s, e]) => n + e - s, 0), w.bytes); }
    assert.ok(![b.code, b.data, b.dataAstc].some((f) => list.includes('/asset/' + f.hash)), 'no whole file'); }
  assert.ok(nearOf(html).includes('/asset/' + b.framework.hash)); assert.ok(!nearOf(html).some((x) => Object.keys(files.partBytes).some((h) => x.endsWith(h))));
  assert.deepEqual([files.whole.code.hash, files.whole.data.hash, files.whole.dataAstc.hash], [b.code.hash, b.data.hash, b.dataAstc.hash]); assert.deepEqual(files.whole, JSON.parse(JSON.stringify(PARTS[b.code.hash].whole)));
  const big = { code: Buffer.alloc(PART_MAX + 10, 1), data: Buffer.alloc(PART_MAX + 20, 2), dataAstc: Buffer.alloc(PART_MAX + 30, 3) }, cut = cutBuild(big), byHash = new Map(Object.keys(cut.parts).map((k) => [cut.parts[k].hash, cut.bodies[k]]));
  for (const k of Object.keys(big)) assert.equal(sha(Buffer.concat(cut.whole[k].from.map(([h, s, e]) => byHash.get(h).subarray(s, e)))), sha(big[k])); assert.throws(() => cutBuild({ ...big, code: Buffer.alloc(3 * PART_MAX) }), /at most 7900000/);
});

test('#7561 framed: "up" once and only when core and session are there, "broken" when it does not come to that, the way back as a message; every word at the hand-over\'s own origin', async () => {
  const p = page({ framed: true, startIn: 5000, unity: { slowMs: 1000 } }); await p.handed(); assert.equal(p.els['nb-say'].className, 'off', 'no line of its own before Unity is up'); await p.until(() => p.W.unityInstance, 'up'); assert.deepEqual(p.sent, []); await p.until(() => p.net(), 'the session'); await p.run(300); assert.deepEqual(p.sent, [UP('up')]); assert.equal(p.els['nb-say'].className, '');
  await p.run(p.start + 2000 - p.clock.now); p.W.ARENA_RUN_OVER('FINISHED'); await p.until(() => p.sent.length > 1, 'the way back'); const [m, to] = p.sent[1]; assert.deepEqual([Object.keys(m).sort(), m.type, to], [['round', 'type', 'url', 'v'], FRAME_BACK, 'https://lobby.example']); assert.deepEqual(p.left, [], 'the frame itself goes nowhere');
  assert.ok(frameBackOf({ source: 1, origin: seat(1), data: m }, { win: 1, origin: seat(1), round: ROUND, here: { origin: 'https://lobby.example', pathname: '/play/' } }));
  const q = page({ framed: true, core: hx(0x99) }); await q.until(() => q.W.NB_HOSTED.state.step === 'stopped', 'the stop'); assert.deepEqual(q.sent, [UP('up', { stopped: true })], 'no other node can help: the lobby leaves the words on the screen'); assert.equal(q.over().title, 'Not played');
  const alone = page({ startIn: 5000 }); await alone.handed(); await alone.up(); await alone.run(alone.start + 2000 - alone.clock.now); alone.W.ARENA_RUN_OVER('FINISHED'); await alone.run(12000); assert.equal(alone.left.length, 1); assert.deepEqual(alone.sent, []);
  assert.deepEqual(['https://a.example:8443/x', 'http://127.0.0.1:9/', 'file:///x', 'nonsense'].map(S.backOriginOf), ['https://a.example:8443', 'http://127.0.0.1:9', null, null]);
});

test('#7561 the page\'s last line: "here" or "broken" to the hand-over\'s origin, also when the shell did not come; not framed it says a missing part', () => {
  const html = clientHtml().toString('utf8'), tail = [...html.matchAll(/<script>([^<]*)<\/script>/g)].at(-1)[1], all = () => ({ ARENACLIENT: {}, ARENA_CURVE: {}, NEXTBLOCK_CORE: {}, ARENA_PRICES: {}, createUnityInstance() {}, NB_HOSTED: { state: {}, back: 'https://lobby.example' } });
  const run = (w, { hash = '', tab = storage(), framed = true } = {}) => { const sent = [], line = { textContent: '' }; w.sessionStorage = tab; w.parent = framed ? { postMessage: (m, to) => sent.push([m.state, m.round, to]) } : w; runInNewContext(tail, { window: w, document: { getElementById: () => line }, location: { pathname: '/play/' + ROUND, hash }, URL, atob, JSON }); return { sent, said: line.textContent }; };
  assert.deepEqual(run(all()).sent, [['here', ROUND, 'https://lobby.example']]); const noShell = all(); delete noShell.NB_HOSTED; assert.deepEqual(run(noShell, { hash: '#' + handoffEncode(HANDOFF) }).sent, [['broken', ROUND, 'https://lobby.example']]);
  const tab = storage(); S.keepHandoff(tab, HANDOFF); const kept = all(); delete kept.NB_HOSTED; assert.deepEqual(run(kept, { tab }).sent, [['broken', ROUND, 'https://lobby.example']]); const lost = all(); delete lost.NB_HOSTED; assert.deepEqual(run(lost).sent, [], 'no origin known: nobody is told');
  const alone = all(); delete alone.NB_HOSTED; const got = run(alone, { framed: false }); assert.deepEqual(got.sent, []); assert.match(got.said, /^A part of the game did not come/); assert.equal(run(all(), { framed: false }).said, '');
});

/** Real mined headers, the first of them the known anchor for the test. */
function chainOf(n, from = null, seed = 1) { const out = from ? from.slice() : []; let prev = out.length ? blockHashOf(out.at(-1)) : new Uint8Array(32); while (out.length < n) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + out.length) & 0xff)], { previous: prev }); out.push(header); prev = blockHashOf(header); } return out; }
test('#7581 the block height: the whole chain once or never, then the new headers only; what is there stays when nobody answers; a chain that turned further down is read whole again', async () => {
  const seats = [1, 2, 3, 4]; let chain = chainOf(60), dead = false, now = 0, kept = null; const bytes = [], first = blockHashOf(chain[0]), show = (h) => Buffer.from(blockHashOf(h)).reverse().toString('hex');
  const serve = async (url) => { if (dead) throw new TypeError('Failed to fetch'); const f = new URL(url).searchParams.get('from'), part = Buffer.concat(chain.slice(f === null ? 0 : Number(f))); bytes.push(part.length); return new Response(part, { headers: f === null ? {} : { 'x-arena-headers-from': f } }); };
  const of = (from, anchor) => agreedChain(seats.map((r) => { const p = httpProvider(seat(r) + '/headers', { fetcher: serve }); if (from === null) return p; const t = async (ask, o) => { const hs = await p(ask, { ...o, from }); if (hs.fromHeight !== from) throw new Error('whole'); return hs; }; t.tag = p.tag; return t; }), { anchor });
  const src = SHELL.replace("0000000071bdcfebf7356cac050858e1044bbbbeb10705bba51052da193495': 154000", `0': 0, '${show(chain[0])}': 154000`), w = {}; runInNewContext(src, { window: w, globalThis: w, URL, btoa, Promise }); assert.ok(w.NB_HOSTED.chainKeeper);
  const make = () => w.NB_HOSTED.chainKeeper({ now: () => now, later: (f) => setImmediate(f), kept: () => kept, whole: () => of(null, first), tail: (from, h) => of(from, new Uint8Array(Buffer.from(h, 'hex').reverse())), hash: async (hs) => hs.map(show) });
  const height = async (v) => { const x = await v(); return x.first + x.headers.length - 1; }, view = make(), sum = () => bytes.splice(0).reduce((a, b) => a + b, 0);
  assert.deepEqual(await Promise.all([height(view), height(view), height(view)]), [154059, 154059, 154059]); assert.equal(sum(), 60 * 80 + 3 * 12 * 80, 'three asks at once are one read, whole from one seat (kanban #7601)');
  now += 30000; await height(view); assert.equal(sum(), 0); now += 31000; chain = chainOf(62, chain); assert.equal(await height(view), 154061); assert.equal(sum(), 4 * 14 * 80, 'the twelve below its newest, and the two new ones');
  now += 61000; dead = true; assert.equal(await height(view), 154061, 'what is there stays'); dead = false; now += 61000; chain = chainOf(63, chain.slice(0, 55), 77); assert.equal(await height(view), 154062, 'eight blocks replaced'); assert.equal(sum(), 4 * 13 * 80); assert.deepEqual((await view()).hashes, chain.map(show));
  now += 700000; chain = chainOf(64, chain.slice(0, 30), 99); assert.equal(await height(view), 154063, 'turned 33 blocks down'); assert.deepEqual((await view()).hashes, chain.map(show)); sum();
  kept = chain.slice(); const own = make(); assert.equal(await height(own), 154063); assert.equal(sum(), 0, 'the chain the session\'s library agreed is taken');
  kept = null; dead = true; await assert.rejects(make()());
});

test('#7561 the list of games, the round and the entry are asked for until the seats close the start; the page is loaded again only as the last try', async () => {
  // round 0a0eb95e: every answer takes 7 s, the first try has 6
  const late = (o, pg) => new Promise((ok, no) => { pg.at(() => ok({ games: [{ id: GAME }] }), 7000); pg.at(() => no(new Error('no answer in ' + o.answerMs)), o.answerMs); });
  const p = page({ startIn: 60000, gamesAnswer: late }); await p.run(5000); assert.equal(p.W.NB_HOSTED.state.step, 'reading'); await p.run(9000); await p.handed(); assert.deepEqual(p.gamesAsked.map((x) => x[1]).slice(0, 2), [6000, 12000]); assert.deepEqual(p.reloads, []);
  // the entry is at no seat yet for a while: asked again
  const e = page({ startIn: 60000, entryAnswer: (t) => (t < 9000 ? new Response('no', { status: 404 }) : new Response(new Uint8Array([1]))) }); await e.run(8000); assert.equal(e.W.NB_HOSTED.state.step, 'reading'); assert.equal(e.els['nb-mb'].textContent, 'The nodes answer slowly. They are asked again …'); await e.run(2500); await e.handed();
  // seats that say no to the end: asked until 20 s after the start, never loaded again since they do answer, then the truth
  const no = page({ startIn: 30000, gamesAnswer: async (o) => { await o.fetcher(seat(1) + '/games', {}); return { games: [] }; } }); await no.run(no.start + 19500 - no.clock.now); assert.equal(no.W.NB_HOSTED.state.step, 'reading'); assert.ok(no.gamesAsked.length > 20); await no.run(1500);
  assert.equal(no.W.NB_HOSTED.state.step, 'stopped'); assert.deepEqual(no.reloads, []); assert.match(no.over().text, /^no seat of the round serves the game .*given up: your stake of 100 sat does not come back$/); const asked = no.gamesAsked.length; await no.run(5000); assert.equal(no.gamesAsked.length, asked, 'then nobody is asked any more');
  // a device 10 minutes ahead: by its own clock the start is closed before anything was read
  const ahead = page({ startIn: 40000, deviceOff: 600000, gamesAnswer: late, identity: (host) => ({ node: hx(Number(host[4])), time: Math.floor(ahead.clock.now / 1000) }) }); await ahead.run(14000); await ahead.handed(); assert.deepEqual(ahead.reloads, []);
  // not one answer to the list of games: loaded again once, 8 s before that, and not a second time
  const tab = storage(), clock = { now: T0 }, start = T0 + 30000, mute = () => new Promise(() => {}); const m = page({ tab, clock, start, gamesAnswer: mute }); await m.run(start + 11000 - clock.now); assert.deepEqual(m.reloads, []); await m.until(() => m.reloads.length, 'the last try'); assert.ok(clock.now < start + 14000);
  const again = page({ tab, clock, start, gamesAnswer: mute, hash: '' }); await again.run(start + 19000 - clock.now); assert.equal(again.W.NB_HOSTED.state.step, 'reading'); assert.deepEqual(again.reloads, []); await again.run(2000); assert.equal(again.W.NB_HOSTED.state.step, 'stopped'); assert.deepEqual(again.reloads, []);
});

test('#7590 the end screen counts nodes by their key: a shared and an own address of one node are one, an address where another node answers is that node\'s', async () => {
  const at = (n, u) => ({ node: hx(n), endpoint: u }), shared = 'https://shared.example/n4', com = [at(1, seat(1)), at(2, seat(2)), at(3, seat(3)), at(4, seat(4)), at(4, shared), at(5, seat(5)), at(6, seat(6))], ids = {}, who = async (u) => ids[u] || null;
  const five = [seat(1), seat(2), seat(3), seat(4), shared]; assert.deepEqual([...await S.nodesHolding(five, com, who)], [1, 2, 3, 4].map(hx));
  ids[seat(5)] = { node: hx(6), proven: true }; assert.deepEqual([...await S.nodesHolding([seat(5), seat(6)], com, who)], [hx(6)], 'the dead one\'s address, another node behind it'); ids[seat(5)].proven = false; assert.deepEqual([...await S.nodesHolding([seat(5)], com, who)], [], 'and a key nobody signed for counts for none');
  let holders = five; const p = page({ startIn: 3000, seatsGiven: com, secure: async () => ({ safe: true, holders, need: 5, marked: 5 }) }); await p.handed(); await p.up(); await p.run(p.start + 2000 - p.clock.now); p.W.ARENA_RUN_OVER('DELIVERED');
  await p.until(() => /Securing your run/.test(p.els['nb-say'].textContent), 'the count'); assert.match(p.els['nb-say'].textContent, /Securing your run: 4 of 5 nodes hold all of it/); await p.run(2000); assert.deepEqual(p.left, []);
  holders = [...five, seat(5)]; await p.until(() => /Your run is safe/.test(p.els['nb-say'].textContent), 'safe'); assert.match(p.els['nb-say'].textContent, /Your run is safe: 5 of the round's nodes hold all of it/);
});

test('#7561 framed: another node is asked for only when this one did not give the files and a run can still begin', async () => {
  const tab = storage(); tab.setItem('arena.handoff.guard.' + ROUND, '2');
  const p = page({ framed: true, tab, serve: (r, h) => h !== ph('b') }); await p.handed(); await p.until(() => p.sent.length, 'the word'); assert.deepEqual(p.sent, [UP('broken')]);
  const q = page({ framed: true, tab, unity: { noCore: true } }); await q.up(); await q.handed(); await q.run(9000); assert.deepEqual(q.sent, [UP('up', { stopped: true })]); assert.equal(q.over().title, 'The game could not start.');
  const late = page({ framed: true, startIn: 3000, unity: { slowMs: 60000 } }); await late.handed(); await late.run(late.start + 19000 - late.clock.now); assert.deepEqual(late.sent, []); await late.run(1500); assert.deepEqual(late.sent, [UP('up', { stopped: true })]); assert.equal(late.over().title, 'Your run did not start in time.');
});

test('#7561 in the run: ten marks without five seats behind one are said, and no longer once one is carried; nothing else changes', async () => {
  const p = page({ startIn: 3000, marks: (t) => t <= 720 || t >= 2400 }), words = 'Too few nodes are answering, your run may not count', tick = (n) => p.until(() => p.net() && p.net().seen >= n, 'tick ' + n);
  await p.handed(); await p.up(); await tick(1280); assert.match(p.els['nb-say'].textContent, / · playing$/); await tick(1360); assert.equal(p.els['nb-say'].textContent, words); assert.equal(p.els['nb-say'].className, 'bad'); assert.equal(p.over(), null, 'nothing over the running truck'); assert.deepEqual(p.reloads, []);
  await tick(2440); assert.match(p.els['nb-say'].textContent, / · playing$/);
  const none = page({ startIn: 3000, marks: () => false }); await none.handed(); await none.up(); await none.until(() => none.net() && none.net().seen >= 660, 'tick 660'); assert.equal(none.els['nb-say'].textContent, words, 'not one mark carried since the start');
});

test('#7611 #7645 too few nodes took the first mark: a warning and no verdict, no word on the stake, the truck drives on; it goes once a mark is carried; an entry the nodes voided gets its stake back', async () => {
  const p = page({ startIn: 3000, marks: () => false }), said = () => p.els['nb-say'].textContent, words = 'Your first mark reached too few nodes in time: your run may not count. Drive on, the nodes decide after the round.'; await p.handed(); await p.up(); await p.until(() => p.net() && p.net().seen >= 300, 'tick 300'); assert.match(said(), / · playing$/);
  const c = p.net().client, out = {}; Object.assign(c, { base: 'a', peers: ['b', 'c', 'd', 'e', 'f', 'g'], markFeed: (b) => ({ out: out[b] || null }) }); let late = true; c.firstMarkTooLate = () => late; for (const b of ['a', 'b', 'c']) out[b] = { why: 'error FORFEIT: this signer node signed the entry FORFEIT at the door' };
  await p.run(1000); assert.equal(said(), words); assert.equal(p.els['nb-say'].className, 'bad'); const seen = p.net().seen; await p.run(20000); assert.equal(said(), words); assert.ok(p.net().seen > seen + 500, 'the truck drives on'); assert.equal(p.over(), null); assert.deepEqual(p.reloads, []); assert.deepEqual(p.left, []);
  late = false; c.head = new Uint8Array(32).fill(7); await p.run(1000); assert.match(said(), / · playing$/, 'a mark is carried after all'); late = true; await p.run(1000); assert.equal(said(), words);
  for (const b of ['a', 'b', 'c', 'd']) out[b] = { why: 'error this signer node holds the entry ENTRY_VOID: its stake was seen held only after its start deadline' }; await p.run(1000); assert.equal(said(), words, 'four nodes\' word brings no stake back');
  out.e = out.a; await p.run(1000); assert.equal(said(), 'The round\'s nodes have voided this entry, your stake of 100 sat comes back.');
});

test('#7645 the first tick comes more than 20 s after the start: a warning, no word on the stake, and it goes once a mark is carried, not before', async () => {
  for (const carried of [false, true]) {
    const unity = { neverIn: true }, p = page({ startIn: 3000, unity, marks: (t) => carried && t >= 900 }), said = () => p.els['nb-say'].textContent; await p.handed(); await p.up(); await p.run(p.start + 21000 - p.clock.now); assert.equal(p.net() ? p.net().inWorld : false, false);
    unity.neverIn = false; await p.run(500); await p.until(() => p.net().seen >= 60, 'it drives'); const words = 'This run began late: your run may not count. Drive on, the nodes decide after the round.'; assert.equal(said(), words); assert.equal(p.els['nb-say'].className, 'bad');
    await p.until(() => p.net().seen >= 840, 'tick 840'); assert.equal(said(), words, 'no mark is carried yet'); await p.until(() => p.net().seen >= 980, 'tick 980'); if (carried) assert.match(said(), / · playing$/); else assert.equal(said(), words); assert.equal(p.over(), null, 'nothing over the running truck'); assert.deepEqual(p.left, []);
  }
});

test('#7645 the warning in the run and the line at its end say the same: with no mark ever carried by five nodes nothing counts "as far as they do"; with one carried it does', async () => {
  for (const carried of [false, true]) {
    const p = page({ startIn: 3000, marks: () => carried, secure: async (o) => ({ safe: false, holders: o.nodes.slice(0, 7), need: 5, marked: 0, why: 'too few' }) }), said = () => p.els['nb-say'].textContent; await p.handed(); await p.up(); await p.until(() => p.net() && p.net().seen >= 300, 'tick 300');
    if (!carried) { p.net().client.firstMarkTooLate = () => true; await p.run(1000); assert.equal(said(), 'Your first mark reached too few nodes in time: your run may not count. Drive on, the nodes decide after the round.'); }
    p.W.ARENA_RUN_OVER('DELIVERED at tick 300'); await p.run(130000); const end = said(); assert.match(end, /^Run over \(.*\)\. .* Back to your login page …$/); assert.equal(p.els['nb-say'].className, 'bad');
    assert.equal(end.includes('Your first mark reached too few nodes in time: your run may not count. The nodes decide after the round.'), !carried, end); assert.equal(end.includes('as far as they do'), carried, end); assert.ok(!/stake/.test(end), end);
  }
});

test('#7561 framed: the lobby takes the way back, or the page goes there itself 3 s later', async () => {
  const back = 'https://lobby.example/favicon.ico', p = page({ framed: true, startIn: 5000, hash: '#' + handoffEncode({ ...HANDOFF, back }) }); await p.handed(); await p.up(); await p.run(p.start + 2000 - p.clock.now); p.W.ARENA_RUN_OVER('FINISHED');
  await p.until(() => p.sent.some((x) => x[0].type === FRAME_BACK), 'the word'); const m = p.sent.at(-1)[0]; assert.equal(frameBackOf({ source: 1, origin: seat(1), data: m }, { win: 1, origin: seat(1), round: ROUND, here: { origin: 'https://lobby.example', pathname: '/' } }), null, 'this lobby does not take it');
  await p.run(2500); assert.deepEqual(p.left, []); await p.run(1000); assert.deepEqual(p.left, [m.url]);
});

test('#7561 a session that opens while the hoster is asked: a truck that drives is not loaded again, and not taken to another node', async () => {
  for (const gone of [false, true]) {
    const unity = { noSession: true }; let p; p = page({ startIn: 7000, unity, ready: () => new Promise((ok, no) => p.at(() => (gone ? no(new Error('gone')) : ok(new Response('{}'))), 2800)) });
    // the hoster is gone: the library finds the next node, and only then hands over its address
    const C = p.W.ARENACLIENT; C.handoffHosterFetch = async (path, o) => { try { return await o.fetcher(path, {}); } catch (e) { o.assign('https://seat2.example/play/x#y'); throw e; } };
    await p.handed(); await p.up(); await p.until(() => p.said.some((x) => /loaded again \(1 of 2\)/.test(x)), 'the guard'); unity.noSession = false; await p.until(() => p.net() && p.net().seen > 10, 'it drives'); await p.run(4000);
    assert.ok(p.said.some((x) => /the game is there after all/.test(x)), 'the ask had ended, and was not followed'); assert.deepEqual(p.reloads, []); assert.deepEqual(p.left, []); assert.equal(p.over(), null);
  }
});

test('#7561 loaded again by hand before the start: the help goes on, and he is told when the start is closed; loaded again in the run: asked as long as the round runs', async () => {
  const tab = storage(), clock = { now: T0 }, start = T0 + 40000, none = () => { throw new Error('no answer'); }, a = page({ tab, clock, start, joinHangs: true }); await a.until(() => tab.getItem('arena.handoff.tab.' + ROUND), 'kept'); await a.run(3000);
  const p = page({ tab, clock, start, hash: '', gamesAnswer: none }); await p.run(start + 14000 - clock.now); assert.equal(p.reloads.length, 1, 'the last try is made'); const q = page({ tab, clock, start, hash: '', gamesAnswer: none }); await q.run(start + 21000 - clock.now);
  assert.equal(q.W.NB_HOSTED.state.step, 'stopped'); assert.match(q.over().text, /your stake of 100 sat does not come back$/);
  const t2 = storage(), c2 = { now: T0 }, s2 = T0 + 5000, r = page({ tab: t2, clock: c2, start: s2 }); await r.handed(); await r.up(); await r.run(s2 + 3000 - c2.now); const back = page({ tab: t2, clock: c2, start: s2, hash: '', gamesAnswer: none }); await back.run(s2 + 40000 - c2.now);
  assert.equal(back.W.NB_HOSTED.state.step, 'reading'); assert.deepEqual(back.reloads, []);
  // and to the next node it goes along
  const m = page({ tab: t2, clock: c2, start: s2, hash: '', held: 200 }); await m.handed(); m.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { o.assign('https://seat2.example/play/x#arena-handoff=y'); throw new Error('gone'); }; m.W.ARENA_ENTRY_REFUSED('no seat of the committee answered'); await m.until(() => m.left.length, 'the next node'); assert.match(m.left[0], /&begun=1$/);
});

test('#7561 three silent seats of seven: once the start is closed he is told, with the stake; with a run to take back he is told what counts, and it goes on when they answer', async () => {
  const p = page({ startIn: 10000, mute: [5, 6, 7] }); await p.until(() => p.said.some((x) => /4 of 5 answered/.test(x)), 'asked'); await p.run(p.start + 19000 - p.clock.now); assert.match(p.over().title, /^Loading/); await p.run(3000);
  assert.equal(p.over().title, 'Not played'); assert.match(p.over().text, /\(4 of 5\)\. .*given up: your stake of 100 sat does not come back$/); assert.equal(p.els['nb-back'].style.display, 'block');
  const mute = [5, 6, 7], q = page({ startIn: -25000, held: 1200, mute }); await q.run(4000); assert.equal(q.over().title, 'Your run is not back yet.'); assert.match(q.over().text, /\(4 of 5\)/); assert.equal(q.W.NB_HOSTED.state.step, 'reading');
  mute.length = 0; await q.handed(); await q.until(() => q.net() && q.net().inWorld, 'the run'); await q.run(200); assert.equal(q.over(), null);
});

test('#7561 "broken" is never said once the run may have begun: the lobby would open the next node without what this tab alone has signed', async () => {
  const tab = storage(), clock = { now: T0 }, start = T0 + 5000, a = page({ framed: true, tab, clock, start }); await a.handed(); await a.up(); await a.run(start + 2000 - clock.now); assert.ok(a.net().seen > 10); tab.setItem('arena.handoff.guard.' + ROUND, '2');
  const p = page({ framed: true, tab, clock, start, hash: '', held: 100, serve: (r, h) => h !== ph('b') }); await p.handed(); await p.until(() => p.sent.length, 'the word'); assert.deepEqual(p.sent, [UP('up', { stopped: true })]); assert.match(p.over().title, /could not/);
  const tail = [...clientHtml().toString('utf8').matchAll(/<script>([^<]*)<\/script>/g)].at(-1)[1], sent = [], w = { ARENACLIENT: {}, sessionStorage: tab, parent: { postMessage: (m) => sent.push(m) } };
  runInNewContext(tail, { window: w, document: { getElementById: () => ({}) }, location: { pathname: '/play/' + ROUND, hash: '' }, URL, atob, JSON }); assert.deepEqual(JSON.parse(JSON.stringify(sent)), [UP('up', { stopped: true })[0]], 'a script missing at a reload in the run');
});

const silent = (init) => new Promise((ok, no) => init.signal.addEventListener('abort', () => no(new Error('ended'))));
test('#7561 a silent seat of the lobby costs 15 s once, not for each part', async () => {
  const p = page({ startIn: 60000, search: '?files=' + encodeURIComponent(seat(2)), serve: (r, h, init) => (r === 2 && h !== sha(FRAME) ? silent(init) : true) }), t0 = p.clock.now; await p.handed(); await p.run(14000); assert.equal(p.W.unityInstance, undefined); await p.run(3000 - (p.clock.now - t0 - 14000)); await p.up(); assert.ok(p.clock.now - t0 < 20000, `${p.clock.now - t0} ms`);
  assert.equal(p.files.filter(([r, h]) => r === 2 && h !== sha(FRAME)).length, 1, 'asked for one part, and for no other');
});
/** A file of `size` bytes from seats A, B, C in the test's own time: `plan(seat, ask)` -> { bps, stopAt: bytes after which nothing comes, status, range: does it know Range }; `line.up` false: nobody answers, and what is on its way stands still. */
async function fileFrom(plan, { size = 1000000, until = 200000, events = [] } = {}) {
  let now = 0, id = 0; const timers = new Map(), line = { up: true }, asks = [], left = [], body = Buffer.from(Array.from({ length: size }, (_, i) => (i * 7 + (i >> 8)) & 255)), flows = new Set(); let here = 0, most = 0, slow = false;
  const every = (f, ms) => { timers.set(++id, { f, at: now + ms, ms }); return id; }, later = (f, ms) => { timers.set(++id, { f, at: now + ms }); };
  const fetcher = async (url, init) => {
    const at = url[0], range = init.headers && Number(/bytes=(\d+)-/.exec(init.headers.range)[1]); asks.push([at, range || 0, now]); if (!line.up) throw new TypeError('Failed to fetch'); const p = plan(at, asks.length); if (p.refuseRange && range) throw new TypeError('preflight');
    if (p.status) return new Response('no', { status: p.status }); let i = p.range && range ? range : 0, sent = 0, c; const f = { go(ms) { if (!line.up || sent >= (p.stopAt ?? Infinity)) return; const n = Math.min(size - i, Math.floor(p.bps * ms / 1000)); if (n) { c.enqueue(new Uint8Array(body.subarray(i, i + n))); i += n; sent += n; } if (i >= size) { flows.delete(f); c.close(); } } };
    return new Response(new ReadableStream({ start(x) { c = x; flows.add(f); init.signal.addEventListener('abort', () => { if (flows.delete(f)) c.error(new Error('ended')); }); } }), { status: p.range && range ? 206 : 200 });
  };
  let got = null; S.seatFile({ path: '/f', size, hash: sha(body), from: () => ['A', 'B', 'C'].sort((x, y) => left.includes(x) - left.includes(y)), fetcher, sha256hex: async (b) => sha(b), others: async () => line.up, came: (n) => { here = n; most = Math.max(most, n); }, left: (x, why) => { left.push(x); if (why === 'slow') slow = true; },
    mayLeave: () => !slow, crawlMs: 20000, crawlBps: 10000, quietMs: 15000, lineMs: 30000, slowMs: 10000, slowBps: 100000, now: () => now, later, every, clear: (t) => timers.delete(t) }).then((b) => { got = Buffer.compare(Buffer.from(b), body) === 0 ? 'whole' : 'other bytes'; }, (e) => { got = e.message; });
  while (!got && now < until) { now += 250; for (const e of events) if (e.at === now) e.go(line); for (const f of [...flows]) f.go(250); for (const [k, t] of [...timers]) if (timers.has(k) && t.at <= now) { if (t.ms) t.at += t.ms; else timers.delete(k); t.f(); } for (let i = 0; i < 4; i++) await turn(); }
  return { got, now, asks, left, here, most };
}
test('#7561 a seat that trickles is left once, and the next goes on from the byte that was reached, or from the start where a seat knows no such ask', async () => {
  const a = await fileFrom((at) => (at === 'A' ? { bps: 20000 } : { bps: 500000, range: true })); assert.equal(a.got, 'whole'); assert.deepEqual(a.left, ['A']); assert.equal(a.asks.length, 2); assert.ok(a.asks[1][1] >= 190000, `from byte ${a.asks[1][1]}`); assert.ok(a.now < 13000, `${a.now} ms`);
  const b = await fileFrom((at) => (at === 'A' ? { bps: 20000 } : { bps: 500000 })); assert.equal(b.got, 'whole'); assert.equal(b.asks.length, 2); const c = await fileFrom((at) => (at === 'A' ? { bps: 20000 } : { bps: 500000, refuseRange: true })); assert.equal(c.got, 'whole'); assert.deepEqual(c.asks.map((x) => x[1] > 0), [false, true, false]); assert.deepEqual(c.left, ['A']);
  const own = await fileFrom(() => ({ bps: 20000 })); assert.equal(own.got, 'whole'); assert.deepEqual(own.left, ['A'], 'the player\'s own slow line: one seat is left, and no third is asked'); assert.equal(own.asks.length, 2);
});
test('#7561 the player\'s line stops: under 30 s the same answer goes on, later the part goes on where it was; no seat is left for it. A seat that stops while others answer is left after 15 s', async () => {
  const cut = (from, to) => [{ at: from, go: (l) => { l.up = false; } }, { at: to, go: (l) => { l.up = true; } }], fast = () => ({ bps: 150000, range: true });
  const a = await fileFrom(fast, { events: cut(5000, 27000) }); assert.equal(a.got, 'whole'); assert.equal(a.asks.length, 1, 'one download'); assert.deepEqual(a.left, []); assert.ok(a.now <= 33000, `${a.now} ms`);
  const b = await fileFrom(fast, { events: cut(5000, 60000) }); assert.equal(b.got, 'whole'); assert.deepEqual(b.left, []); assert.ok(b.asks.length > 10 && b.asks.every((x) => x[0] === 'A')); assert.ok(b.asks.at(-1)[1] >= 400000, `from byte ${b.asks.at(-1)[1]}`); assert.ok(b.now < 68000, `${b.now} ms`);
  const c = await fileFrom((at) => (at === 'A' ? { bps: 100000, stopAt: 300000 } : { bps: 500000, range: true })); assert.equal(c.got, 'whole'); assert.deepEqual(c.left, ['A']); assert.ok(c.asks[1][2] >= 17000 && c.asks[1][2] <= 19000, `after ${c.asks[1][2]} ms`); assert.ok(c.asks[1][1] >= 200000);
  const no = await fileFrom(() => ({ status: 404 })); assert.equal(no.got, 'no seat of the round gives a part of it'); assert.deepEqual(no.asks.map((x) => x[0]), ['A', 'B', 'C']);
});

test('#7561 the hoster is silent for the framework: after 15 s the round is opened at the next node, while a run can still begin; framed, by the lobby', async () => {
  for (const framed of [false, true]) {
    const p = page({ framed, startIn: 40000, serve: (r, h, init) => (r === 1 && h === sha(FRAME) ? silent(init) : true) }); p.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { try { return await o.fetcher(seat(1) + path, {}); } catch (e) { o.assign('https://seat2.example/play/x#arena-handoff=y'); throw e; } };
    await p.handed(); await p.run(13000); assert.deepEqual([p.left, p.sent], [[], []]); await p.until(() => p.left.length || p.sent.length, 'the next node'); assert.ok(p.clock.now < p.start - 15000); assert.deepEqual(p.reloads, []);
    if (framed) { assert.deepEqual(p.sent, [UP('broken')]); assert.deepEqual(p.left, []); await p.run(5500); } assert.deepEqual(p.left, ['https://seat2.example/play/x#arena-handoff=y']);
  }
});

test('#7561 the page is left while the reads end: nothing is handed over and no tick driven any more; when the lobby does not take it, and the reads have ended, it goes on here', async () => {
  for (const framed of [false, true]) {
    let p; p = page({ framed, startIn: 20000, gamesAnswer: () => { if (!p || p.clock.now < p.start + 13500) throw new Error('no answer'); return { games: [{ id: GAME }] }; } });
    p.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { await new Promise((ok) => p.at(ok, 200)); o.assign(seat(2) + '/play/' + ROUND + '#x'); throw new Error('moved'); };
    await p.run(p.start + 11500 - p.clock.now); await p.until(() => p.W.NB_HOSTED.state.step === 'moved', 'the move'); const t = p.clock.now; assert.ok(t < p.start + 13500); await p.run(4000); assert.equal(p.W.NB_HOSTED.state.step, 'moved'); assert.equal(p.net(), undefined); assert.equal(p.W.ARENA_CHAIN, undefined); await p.run(p.start + 22000 - p.clock.now);
    if (!framed) { assert.equal(p.left.length, 1); assert.equal(p.W.NB_HOSTED.state.step, 'moved'); assert.equal(p.net(), undefined, 'not one tick after leaving'); }
    else { assert.deepEqual(p.left, []); assert.equal(p.W.NB_HOSTED.state.step, 'handed'); assert.ok(p.net().seen > 0, 'the page stayed, and plays'); }
  }
  // a session that waits for the start when the page is left does not begin its run
  const q = page({ startIn: 8000 }); await q.handed(); await q.up(); await q.until(() => q.net(), 'the session'); q.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { o.assign(seat(2) + '/play/x#x'); throw new Error('moved'); }; q.W.ARENA_ENTRY_REFUSED('no seat of the committee answered'); await q.until(() => q.left.length, 'left'); await q.run(q.start + 3000 - q.clock.now); assert.equal(q.net().inWorld, false); assert.equal(q.net().seen, 0);
});
test('#7633 in the lobby\'s frame a session opens in the moment the page is being left: not one tick is driven while the lobby may open the next node; when it does not, the run begins here after all', async () => {
  const unity = { noSession: true }; let p; p = page({ framed: true, startIn: 7000, unity }); const seen = [];
  p.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { await new Promise((ok) => p.at(ok, 1500)); if (p.clock.now < p.start) return new Response('{}'); o.assign(seat(2) + '/play/' + ROUND + '#x'); if (p.W.NB_HOSTED.state.step === 'moved') { unity.noSession = false; seen.push(p.W.ARENA_JOIN.held); } throw new Error('moved'); };
  await p.handed(); await p.up(); unity.noSession = true; await p.until(() => p.W.NB_HOSTED.state.step === 'moved' || p.reloads.length, 'the move'); assert.deepEqual(p.reloads, []); assert.ok(p.clock.now > p.start, 'after the start, when nothing else holds the run'); assert.deepEqual(p.sent, [UP('broken')]);
  await p.until(() => p.net(), 'the session'); for (let i = 0; i < 40; i++) { await p.run(100); if (p.W.NB_HOSTED.state.step === 'moved') { assert.equal(p.net().inWorld, false, `held, ${i * 100} ms after the session`); assert.equal(p.net().seen, 0); } }
  assert.deepEqual(seen, [true], 'held in the same step'); assert.deepEqual(p.left, []); await p.run(3000); assert.ok(p.net().seen > 0, 'the page stayed, and plays');
});
test('#7633 in the lobby\'s frame the session has just passed its wait for the start, not a tick is driven and the guard has not seen it yet: the lobby hears no "broken", and the page itself takes the run along', async () => {
  const unity = { noSession: true }, p = page({ framed: true, startIn: 3000, unity }); await p.handed(); await p.up(); await p.run(p.start + 500 - p.clock.now); assert.deepEqual(p.reloads, []); assert.deepEqual(p.sent, []);
  let moved = 0; p.W.ARENACLIENT.handoffHosterFetch = async (path, o) => { moved++; o.assign(seat(2) + '/play/x#x'); throw new Error('moved'); };
  p.stuck = true; unity.noSession = false; await p.until(() => p.net() && p.net().inWorld, 'past the wait'); assert.equal(p.net().seen, 0); assert.deepEqual(p.sent, [], 'the guard has not looked yet'); p.W.ARENA_ENTRY_REFUSED('no seat of the committee answered');
  await p.until(() => moved, 'the next node'); assert.deepEqual(p.sent.filter((x) => x[0].state === 'broken'), []); await p.until(() => p.left.length, 'left by itself'); assert.equal(p.net().seen, 0);
});
test('#7561 a hoster that sends the framework one byte every ten seconds is left while another seat answers; a slow line of the player is not', async () => {
  const drip = (p) => new ReadableStream({ start(c) { let i = 0; const next = () => { try { c.enqueue(FRAME.subarray(i, ++i)); } catch { return; } p.at(next, 10000); }; Promise.resolve().then(() => p.at(next, 1000)); } });
  let p; p = page({ startIn: 40000, serve: (r, h) => (r === 1 && h === sha(FRAME) ? drip(p) : true) }); await p.handed(); await p.until(() => p.reloads.length, 'loaded again or elsewhere'); assert.ok(p.clock.now < p.start - 10000);
  const a = await fileFrom((at) => ({ bps: at === 'A' ? 100 : 500000 })); assert.equal(a.got, 'whole'); assert.deepEqual(a.left, ['A']);
  const b = await fileFrom(() => ({ bps: 40000 }), { size: 1500000 }); assert.equal(b.got, 'whole'); assert.equal(b.asks.length, 2, 'one seat is left for slowness, and no more');
});
test('#7561 a page opened after the start is not marked as begun by that alone', async () => {
  const tab = storage(), p = page({ tab, startIn: -5000, mute: [5, 6, 7] }); await p.until(() => p.said.some((x) => /4 of 5 answered/.test(x)), 'asked'); await p.run(3000); assert.equal(S.keptBegun(tab, ROUND), false); assert.equal(p.W.NB_HOSTED.state.step, 'reading');
});

/** The player's line in the test's time: one queue for all that comes down it, `bps`. A download has up to 6 MB on its way, as a browser lets one have; ended, what is on its way comes all the same. */
function lineOf(p, bps, stands = () => false) {
  const q = []; let left = 0; const step = () => { if (!stands()) left += bps / 40; while (q.length && q[0].n <= left) { const x = q.shift(); left -= x.n; x.f(); } if (!q.length) left = 0; p().at(step, 25); };
  return { start: () => p().at(step, 25), send: (n, f) => q.push({ n, f }), file: (bytes, init, done = () => {}) => { let sent = 0, open = true, ctl; const more = () => { if (!open || sent >= bytes.length) return; const part = bytes.subarray(sent, sent += 65536), last = sent >= bytes.length; q.push({ n: part.length, f: () => { if (!open) return; ctl.enqueue(new Uint8Array(part)); if (last) { open = false; done(); ctl.close(); } else more(); } }); };
    return new ReadableStream({ start(c) { ctl = c; init.signal.addEventListener('abort', () => { if (open) { open = false; done(); c.error(new Error('ended')); } }); for (let i = 0; i < 92; i++) more(); } }); } };
}
/** A round with five models of 4 MB waiting. `bps` the line; `startIn`; `cut` [from, to] ms after the start in which nothing comes; batches ten a second, a mark a second once the batch before it is answered, as the library sends them. */
async function withModels({ bps, startIn = 30000, cut = null, runMs = 60000, silentSeats = 0 }) {
  const models = Array.from({ length: 5 }, (_, i) => Buffer.alloc(4e6, i + 1)), names = models.map((_, i) => `ServerData/WebGL/m${i}.bundle`), ofModel = new Map(models.map((b) => [sha(b), b])); models.forEach((b, i) => { FILES.paths[names[i]] = '/asset/' + sha(b); BYTES.set(sha(b), b); });
  let p, over = false; const line = lineOf(() => p, bps, () => cut && p.clock.now >= p.start + cut[0] && p.clock.now < p.start + cut[1]), asks = [], got = [], late = []; let ends = 0, most = 0, now = 0;
  p = page({ startIn, marks: () => false, serve: (r, h, init) => { if (!ofModel.has(h)) return true; asks.push([h, r, p.clock.now - p.start]); now++; most = Math.max(most, now); init.signal.addEventListener('abort', () => { ends++; }); return line.file(ofModel.get(h), init, () => { now--; }); } });
  line.start(); await p.handed(); await p.up(); (async () => { for (const n of names) { const r = await p.W.fetch(n); if (r.ok && (await r.arrayBuffer()).byteLength === 4e6) got.push(p.clock.now - p.start); } })();   // ModelStreamer: one after the other
  await p.run(p.start - p.clock.now); await p.until(() => p.net() && p.net().seen > 0, 'the run'); const c = p.net().client, due = [];
  // the library as it was read and measured (random-runs-6126 "is the line free"): a batch goes to every seat, each confirms it in its own feed; with a silent seat a mark waits 3 s for its inputs, and it is carried by five
  const has = Object.fromEntries([2, 3, 4, 5, 6, 7].map((r) => [seat(r), { ticks: 0 }])), live = [1, 2, 3, 4, 5, 6, 7].slice(0, 7 - silentSeats); c.peers = Object.keys(has); c.peerFeed = (x) => has[x]; Object.defineProperty(c, 'nextTick', { value: 0, writable: true }); Object.defineProperty(c, 'offered', { get: () => p.net().seen });
  let sending = false; const batch = () => { if (!sending && !over) { sending = true; const to = c.offered; line.send(400, () => { sending = false; for (const r of live) if (r === 1) c.nextTick = to; else has[seat(r)].ticks = to; }); } p.at(batch, 100); }; batch();
  let out = false; const mark = () => { if (due.length && !out) { const t = due.shift(); out = true; p.at(() => line.send(400, () => line.send(400, () => { out = false; if (live.length >= 5) { late.push(p.clock.now - t); c.head = Uint8Array.from(sha('mark' + t).match(/../g).map((x) => parseInt(x, 16))); } })), silentSeats && !over ? 3000 : 0); } p.at(mark, 50); }; mark();
  for (let k = 1; k * 1000 <= runMs; k++) p.at(() => { if (!due.length || k * 1000 === runMs) due.push(p.start + k * 1000); }, p.start + k * 1000 - p.clock.now);
  await p.run(p.start + runMs - p.clock.now); over = true; const askedAt = asks.length; p.W.ARENA_RUN_OVER('DELIVERED'); await p.run(26000); names.forEach((n) => { delete FILES.paths[n]; });
  assert.deepEqual(p.reloads, []); return { got, before: got.filter((t) => t < 0).length, inRun: got.filter((t) => t > 0).length, latest: Math.max(...late), last: late.at(-1), open: due.length + (out ? 1 : 0), ends, most, asks: asks.length, afterEnd: asks.length - askedAt, near: asks.filter((x) => x[2] > -10000 && x[2] < 1000).length, seats: new Set(asks.map((x) => x[1])).size };
}
test('#7561 20 MB of models on a line of 300 KB/s: every mark of the run, the last one too, is answered well inside the 25 s', async () => {
  for (const startIn of [30000, 9000]) { const o = await withModels({ bps: 300000, startIn }); console.log(`  FACTS 300 KB/s, loaded ${startIn / 1000} s before the start: ${JSON.stringify(o)}`); assert.equal(o.open, 0); assert.ok(o.latest < 22000, `${o.latest} ms`); assert.ok(o.last < 1500, `the last mark after ${o.last} ms`); assert.equal(o.afterEnd, 0); assert.equal(o.near, 0); }
});
test('#7561 a good line has every model: before the start, or in the run when he comes late; one at a time, one seat each, none twice', async () => {
  const early = await withModels({ bps: 3000000 }); console.log(`  FACTS 3 MB/s: ${JSON.stringify(early)}`); assert.equal(early.before, 5); const o = await withModels({ bps: 3000000, startIn: 9000 }); console.log(`  FACTS 3 MB/s, 9 s before the start: ${JSON.stringify(o)}`);
  assert.equal(o.near, 0); assert.equal(o.inRun, 5); assert.equal(o.most, 1); assert.equal(o.seats, 1); assert.ok(o.latest < 5000, `${o.latest} ms`); assert.ok(o.last < 1000);
});
test('#7561 the line stands still for 10 s in the run: the download is ended, the marks go first, and the models come after all', async () => {
  const o = await withModels({ bps: 3000000, startIn: 9000, cut: [3000, 13000] }); console.log(`  FACTS 3 MB/s, nothing from 3 to 13 s: ${JSON.stringify(o)}`);
  assert.ok(o.ends >= 1); assert.equal(o.inRun, 5, 'every file comes in the end'); assert.equal(o.most, 1); assert.equal(o.open, 0); assert.ok(o.latest < 16000, `${o.latest} ms`); assert.ok(o.last < 1000);
});
test('#7561 one dead seat, or two, neither stop the models nor end a download; with three silent none is loaded', async () => {
  for (const n of [1, 2, 3]) { const o = await withModels({ bps: 3000000, startIn: 9000, silentSeats: n }); console.log(`  FACTS 3 MB/s, ${n} silent: ${JSON.stringify(o)}`); assert.equal(o.near, 0); assert.equal(o.ends, 0); assert.equal(o.inRun, n < 3 ? 5 : 0); assert.equal(o.asks, n < 3 ? 5 : 0); }
});
test('#7561 runLine and quorumLag: by the fifth-best seat; free once a mark is carried, after an ended download only 5 s later', () => {
  let now = 0, lag = 10, head = 'a'; const l = S.runLine({ now: () => now, lag: () => lag, head: () => head }), go = (ms) => { for (const to = now + ms; now < to;) { now += 250; l.look(); } };
  go(1000); assert.equal(l.free(), false, 'no mark is carried yet'); head = 'b'; go(250); assert.equal(l.free(), true); lag = 61; go(250); assert.equal(l.free(), false); assert.equal(l.stuck(), false); lag = 120; go(250); assert.equal(l.stuck(), true); l.ended(); lag = 5; go(250); assert.equal(l.stuck(), false); go(4500); assert.equal(l.free(), false); go(750); assert.equal(l.free(), true);
  go(5000); assert.equal(l.stuck(), true, 'ten seconds without a mark'); assert.equal(l.free(), false);
  const c = (own, ...t) => ({ offered: 600, nextTick: own, peers: t.map((_, i) => i), peerFeed: (i) => ({ ticks: t[i] }) }); assert.equal(S.quorumLag(c(594, 594, 594, 594, 590, 0, 0)), 10); assert.equal(S.quorumLag(c(0, 594, 594, 594, 594, 594, 0)), 6, 'his own seat may be the silent one'); assert.equal(S.quorumLag(c(594, 594, 594, 594, 0, 0, 0)), 600); assert.equal(S.quorumLag(c(594, 500)), 100); assert.equal(S.quorumLag({}), Infinity);
});

test('#7561 opened after the start and loaded again before the first tick: games or entry answering last, the run is taken back all the same', async () => {
  for (const [name, first, again, of] of [['games last', 25000, 28000, (late) => ({ gamesAnswer: async (o, pg) => { await new Promise((ok) => pg.at(ok, late)); return { games: [{ id: GAME }] }; } })], ['entry last', 25000, 28000, (late) => ({ entryAnswer: (t) => (t < late ? new Response('no', { status: 404 }) : new Response(new Uint8Array([1]))) })],
    ['both loads before the start is closed', 5000, 12000, (late) => ({ gamesAnswer: async (o, pg) => { await new Promise((ok) => pg.at(ok, late + 7000)); return { games: [{ id: GAME }] }; } })]]) {
    const tab = storage(), start = T0, clock = { now: T0 + first }, a = page({ tab, clock, start, held: 300, joinHangs: true }); await a.until(() => tab.getItem('arena.handoff.tab.' + ROUND), 'kept'); await a.run(T0 + again - clock.now);
    const p = page({ tab, clock, start, hash: '', held: 300, ...of(2000) }); await p.run(1500); assert.equal(p.W.NB_HOSTED.state.step, 'reading', name); assert.equal(S.keptBegun(tab, ROUND), false, 'and that alone marks nothing'); await p.run(8500); await p.handed(); assert.ok(p.W.ARENA_RESUME, name); await p.until(() => p.net() && p.net().inWorld, 'taken back');
  }
  // a first load before the start says nothing of the kind, however often it is loaded again
  const tab = storage(); assert.equal(S.openedAt(tab, ROUND, true, 1000), 1000); assert.equal(S.openedAt(tab, ROUND, false, 9000), 1000); assert.equal(S.openedAt(tab, ROUND, true, 9500), 9500); assert.equal(S.openedAt(tab, ROUND, false, 500), 500, 'a clock set back');
});

test('#7601 one read of the chain for seed, session and block height: the chain the library agreed goes to the session, the height waits for it, and the library is told how long the page wants it', async () => {
  const p = page({ startIn: 30000 }), C = p.W.ARENACLIENT, told = [], reads = [];
  Object.assign(C, { agreedChainKey: () => 'net', keptAgreedChain: () => null, headersWantedUntil: (ms) => told.push(ms), agreedChain: async (_p, o) => { reads.push(o); return { ok: false, why: 'none' }; }, chainAnchorsFor: () => [new Uint8Array(32)], httpProvider: () => Object.assign(async () => [], { tag: 'x' }) });
  await p.handed(); await p.up(); await p.run(1000); assert.equal(told.at(-1), S.startDoorOf({ startTimeMs: BigInt(p.start) }, 0, null), 'until the seats close the start');
  const height = p.W.fetch('https://mempool.space/api/blocks/tip/height').then((r) => r.status, (e) => e.message); height.catch(() => {}); await p.run(20000); assert.equal(reads.length, 0, 'no read of its own while the session\'s may still come');
  // what the shell hands the library's own Client.at: its wrapper is around the one of before
  const src = SHELL.slice(SHELL.indexOf('var from = Object.assign({ proved')); assert.match(src, /^var from = Object\.assign\(\{ proved: keptChainNow\(\) \|\| undefined \}, discovery,/);
  await p.run(p.start + 3000 - p.clock.now); assert.equal(told.at(-1), 0, 'a run that is on wants no reads beside it');
});
