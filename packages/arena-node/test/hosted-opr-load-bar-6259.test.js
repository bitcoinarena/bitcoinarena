// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259: Orange Pill Run's first HTML carries a loading bar that moves with what is really done. The built page's inline script, hosted.js and the game script run in one
// sandbox over a stand-in page and library; the test releases the two reads of the round one after the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { entryId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { clientHtml, scriptsOf } from '../../../tools/hosted-games/client.mjs';
import { inlineHashes, playCsp } from '../src/hosted-client.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const HTML = clientHtml('orange-pill-run'), T = HTML.toString('utf8');
// the inline blocks that stand before the first script by hash
const INLINE = [...T.slice(0, T.indexOf('<script src=')).matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#6259 Orange Pill Run: the bar is in the HTML before any script, under the words; its steps widen and none creeps to the next; the play policy allows its script', () => {
  const at = T.indexOf('<div id="load" role="progressbar" aria-label="Loading the round"><i></i></div>');
  assert.ok(at > T.indexOf('>Loading …</p>') && T.indexOf('>Loading …</p>') > 0, 'under the words');
  assert.ok(at < T.indexOf('<script'), 'before any script');
  const style = /<style>([\s\S]*?)<\/style>/.exec(T)[1];
  const steps = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => {
    const m = new RegExp(`#load${n ? `\\[data-at="${n}"\\]` : ''} i\\{width:(\\d+)%;animation:load${n} \\d+s ease-out forwards\\}@keyframes load${n}\\{to\\{width:(\\d+)%`).exec(style);
    assert.ok(m, `step ${n} has its width`);
    return [Number(m[1]), Number(m[2])];
  });
  steps.forEach(([done, to], n) => { assert.ok(done < to, `step ${n} creeps`); assert.ok(to < (n < 7 ? steps[n + 1][0] : 100), `step ${n} never reaches the next by itself`); });
  assert.match(style, /@media \(prefers-reduced-motion:reduce\)\{#load i\{animation:none!important\}\}/);
  assert.doesNotMatch(T, /aria-valuenow|<div id="load"[^>]*>[^<]*%/, 'no percentage');
  const block = INLINE.find((x) => x.includes('arenaBar'));
  const hash = `'sha256-${createHash('sha256').update(block, 'utf8').digest('base64')}'`;
  assert.ok(inlineHashes(HTML, 'script').includes(hash));
  assert.ok(playCsp({ origin: 'http://127.0.0.1:9', client: HTML }).includes(hash));
});

/** The page's elements (made when named), its load and error events, and the watch over an element's class. */
function standIn() {
  const els = new Map(), watch = [], onDoc = {}, onWin = {}, seen = [];
  const make = (id) => {
    const o = { id, attrs: {}, gone: false, textContent: '', cls: '', hidden: false, style: {}, dataset: {}, childElementCount: 0, classList: { add() {}, remove() {}, toggle() {} },
      get className() { return this.cls; }, set className(v) { this.cls = v; for (const w of watch) if (w.at === proxy) w.f(); },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'data-at') seen.push(Number(v)); }, remove() { this.gone = true; },
      getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) };
    const proxy = new Proxy(o, { get: (t, k) => (k in t ? Reflect.get(t, k) : typeof k === 'string' ? () => make(id + '.' + k) : undefined) });
    return proxy;
  };
  const el = (id) => { if (!els.has(id)) els.set(id, make(id)); return els.get(id); };
  const listen = (on) => (type, f) => { (on[type] ||= []).push(f); };
  const document = { hidden: false, body: make('body'), documentElement: {}, createElement: () => make('new'), addEventListener: listen(onDoc),
    getElementById: (id) => (id === 'load' && (!T.includes('id="load"') || el(id).gone) ? null : el(id)) };
  const window = { document, addEventListener: listen(onWin), removeEventListener() {}, MutationObserver: class { constructor(f) { this.f = f; } observe(at) { watch.push({ at, f: this.f }); } } };
  window.parent = window;
  const fire = (on, type, target) => { for (const f of on[type] || []) f({ type, target }); };
  return { window, document, el, seen,
    loaded: () => fire(onDoc, 'load', { tagName: 'SCRIPT' }), parsed: () => fire(onDoc, 'DOMContentLoaded', document),
    failed: (target) => fire(onWin, 'error', target || window), at: () => (el('load').gone ? 'gone' : Number(el('load').attrs['data-at'] || 0)) };
}
const DAY0 = 1796083200000, RUN = 1800, DAY = JSON.parse(readFileSync(ROOT + 'packages/orange-pill-run/test/fixtures/prototype-day.json', 'utf8'));
const SCRIPT = (f) => readFileSync(ROOT + 'tools/hosted-games/' + f, 'utf8'), b32 = (n) => new Uint8Array(32).fill(n);
const LIB = createRequire(import.meta.url)(ROOT + scriptsOf('orange-pill-run').find((s) => s.key === 'client').path);   // the library the built client loads
/** The page as the browser runs it: the inline block (the guard and the bar), then (scripts) hosted.js and the game script over seven stand-in seats, the reads held back. */
function load({ scripts = true } = {}) {
  const p = standIn(), { window: W, document } = p;
  const t0 = Date.now(), now = () => DAY0 + 700000 + Date.now() - t0;
  class VDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } }
  const contract = { protocolVersion: 42, startTimeMs: DAY0, entryCloseMs: BigInt(DAY0 + 80000000), blockTicks: RUN, gameVerifySlots: 7, nodes: [b32(4)] };
  const rid = 'ab'.repeat(32), pub = b32(6);
  const entry = { roundId: LIB.fromHex(rid), playerPubkey: b32(5), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: ticksGone(DAY0, BigInt(now() + 60000)),
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n },
    claimKeyAttestationRef: b32(0), copiedRunRule: b32(0), attempt: 0 };
  const h = { v: 1, round: rid, game: 'cd'.repeat(32), entry: LIB.toHex(entryId(entry)), hoster: '01'.repeat(32), rank: 1, back: 'https://lobby.example/', session: '00',
    committee: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ node: `0${n}`.repeat(32), endpoint: `wss://n${n}.example` })) };
  W.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const later = {}, held = {};
  const C = { ...LIB, handoffDecode: () => ({ ok: true, handoff: h }), roundId: () => LIB.fromHex(rid),
    fetchGames: () => new Promise((ok) => { later.games = ok; }), joinFromQuery: () => new Promise((ok) => { later.round = ok; }) };
  const candles = DAY.candles.map(([t, ...x]) => [t, ...x.map((c) => Math.round(c * 100))]), seed = CORE.levelSeed(DAY.candles, rid).seed;
  const fetch = async (url) => {
    const u = new URL(url), n = Number(u.hostname.slice(1, 2)), path = u.pathname;
    if (path === '/entry') { await new Promise((ok) => { (held.entry ||= []).push(ok); }); return new Response(encodeEntryContract(entry)); }
    if (path === '/day-board') { await new Promise((ok) => { (held.level ||= []).push(ok); }); return new Response(JSON.stringify({ node: `0${n}`.repeat(32), day: { attempts: 5, runTicks: RUN }, level: { seed, levelHash: 'ab', candles }, runs: [], boards: { players: [], automated: [] } })); }
    return new Response('no', { status: 404 });
  };
  Object.assign(W, { fetch, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1, requestAnimationFrame() {} });
  W.window = W; W.globalThis = W;
  Object.assign(W, { location: { pathname: '/play/' + rid, hash: '', host: 'n1.example', origin: 'https://n1.example' }, history: { replaceState() {} }, console: { log() {}, warn() {}, error() {} }, Response, Headers, URL, TextEncoder, TextDecoder,
    Uint8Array, Promise, Math, JSON, BigInt, Date: VDate, AbortSignal, performance, atob: () => 'x'.repeat(32), localStorage: null,
    crypto: { subtle: { importKey: async () => ({}), exportKey: async () => ({ x: Buffer.from(pub).toString('base64url') }), sign: async () => new Uint8Array(64), verify: async () => true }, getRandomValues: (a) => a },
    setTimeout: (f, ms = 0) => (ms <= 500 ? setTimeout(f, ms) : 0), clearTimeout() {}, setInterval: () => 0, clearInterval() {} });
  for (const src of INLINE) runInNewContext(src, W);
  p.games = (list) => later.games({ games: list }); p.round = () => later.round({ round: contract, nodes: [] }); p.asked = (k) => !!(later[k] || held[k]);
  p.answer = (k) => { for (const ok of held[k].splice(0)) ok(); };
  if (!scripts) return p;
  W.atob = (s) => Buffer.from(s, 'base64').toString('latin1');
  W.ARENACLIENT = C; W.ARENA_CURVE = { verify: () => true };
  for (const f of [scriptsOf('orange-pill-run').find((s) => s.key === 'hosted').path.replace('tools/hosted-games/', ''), 'opr.js']) runInNewContext(SCRIPT(f), W);
  return p;
}
const until = async (f, what) => { for (let i = 0; i < 2000 && !f(); i++) await sleep(5); assert.ok(f(), what); };

test('#6259 Orange Pill Run: the bar grows with the steps done - scripts, game, round, entry, level - and is gone when the run can begin', async () => {
  const p = load();
  assert.equal(p.at(), 0, 'the page alone');
  p.loaded(); assert.equal(p.at(), 1); p.loaded(); assert.equal(p.at(), 2); p.loaded(); assert.equal(p.at(), 2, 'a later script is no step of its own'); p.parsed(); assert.equal(p.at(), 3);
  await until(() => p.asked('games'), 'the game is asked'); assert.equal(p.at(), 3, 'nothing read yet');
  p.games([{ id: 'cd'.repeat(32), title: 'Orange Pill Run' }]);
  await until(() => p.asked('round') && p.at() === 4, 'the game is read');
  p.round(); await until(() => p.asked('entry') && p.at() === 5, 'the round is read');
  p.answer('entry'); await until(() => p.asked('level') && p.at() === 6, 'the entry is read');
  assert.match(p.el('say').textContent, /level/);
  p.answer('level'); await until(() => p.at() === 'gone', `ready: ${p.el('say').textContent}`);
  assert.deepEqual(p.seen, [1, 2, 3, 4, 5, 6, 7]);
  assert.match(p.el('say').textContent, /^Your run starts in /, 'the words of the load went with it');
});

test('#6259 Orange Pill Run: an error takes the bar away - a script that does not load, a script that throws; a picture that fails does not', () => {
  for (const [target, want] of [[{ tagName: 'IMG' }, 0], [{ tagName: 'SCRIPT' }, 'gone'], [undefined, 'gone']]) {
    const p = load({ scripts: false }); p.failed(target); assert.equal(p.at(), want, target ? target.tagName : 'thrown');
    p.loaded(); p.parsed(); assert.equal(p.at(), want === 'gone' ? 'gone' : 3, 'and it stays away');
  }
});

test('#6259 Orange Pill Run: a refusal takes the bar away, the message stands', async () => {
  const p = load(); p.loaded(); p.loaded(); p.parsed(); assert.equal(p.at(), 3);
  p.games([]);
  for (let i = 0; i < 200 && p.at() !== 'gone'; i++) await sleep(5);
  assert.equal(p.at(), 'gone');
  assert.match(p.el('say').textContent, /^Not played: no seat of the round serves the game/); assert.match(p.el('say').className, /\bbad\b/);
});
