// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259: Rock Paper Scissors's first HTML carries a loading bar that moves with what is really done. The built page's inline script, hosted.js and the game script run in one
// sandbox over a stand-in page and library; the test releases the two reads of the round one after the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { clientHtml } from '../../../tools/hosted-games/client.mjs';
import { inlineHashes, playCsp } from '../src/hosted-client.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const HTML = clientHtml('rock-paper-scissors'), T = HTML.toString('utf8');
// the inline blocks that stand before the first script by hash
const INLINE = [...T.slice(0, T.indexOf('<script src=')).matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#6259 Rock Paper Scissors: the bar is in the HTML before any script, under the words; its steps widen and none creeps to the next; the play policy allows its script', () => {
  const at = T.indexOf('<div id="load" role="progressbar" aria-label="Loading the round"><i></i></div>');
  assert.ok(at > T.indexOf('Reading the round from its nodes') && T.indexOf('Reading the round from its nodes') > 0, 'under the words');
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
const RID = 'ab'.repeat(32), GID = 'cd'.repeat(32);
/** The page as the browser runs it: the inline block, then (scripts) hosted.js and the game script, the library's two reads held back. */
function load({ scripts = true } = {}) {
  const p = standIn(), { window: W, document } = p;
  const h = { v: 1, round: RID, game: GID, hoster: '01'.repeat(32), rank: 1, back: 'https://lobby.example/', committee: [1, 2, 3].map((n) => ({ node: `0${n}`.repeat(32), endpoint: `wss://n${n}.example` })), session: '00' };
  W.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const later = {};
  const C = { handoffDecode: () => ({ ok: true, handoff: h }), fromHex: () => new Uint8Array(32), toHex: (x) => x, roundId: () => RID,
    fetchGames: () => new Promise((ok) => { later.games = ok; }), joinFromQuery: () => new Promise((ok) => { later.round = ok; }),
    keptMoveFind: () => new Promise(() => {}), keptMoveReveal() {}, keptMoveOver() {}, keptMoveSeatsPast() {}, moveCommitment: () => new Uint8Array(32),
  };
  const ctx = { window: W, document, location: { pathname: '/play/' + RID, hash: '', host: 'n1.example' }, history: { replaceState() {} }, console: { log() {}, warn() {}, error() {} }, URL, TextEncoder, Uint8Array, AbortSignal,
    atob: () => 'x'.repeat(32), crypto: { subtle: { importKey: async () => ({}), exportKey: async () => ({ x: 'AA' }), digest: async () => new ArrayBuffer(32) } },
    fetch: () => new Promise(() => {}), setTimeout: (f, ms) => (ms <= 100 ? setTimeout(f, ms) : 0), clearTimeout() {}, setInterval: () => 0, clearInterval() {} };
  for (const src of INLINE) runInNewContext(src, ctx);
  p.games = (list) => later.games({ games: list }); p.round = (x) => later.round(x); p.asked = (k) => !!later[k];
  if (!scripts) return p;
  W.ARENACLIENT = C; W.ARENA_CURVE = {};
  for (const f of ['hosted.js', 'rps.js']) runInNewContext(readFileSync(ROOT + 'tools/hosted-games/' + f, 'utf8'), ctx);
  return p;
}

test('#6259 Rock Paper Scissors: the bar grows with the steps done - the first script, the library, all scripts, the game read, the round read - and is gone as the words go', async () => {
  const p = load({ scripts: true });
  assert.equal(p.at(), 0, 'the page alone');
  p.loaded(); assert.equal(p.at(), 1); p.loaded(); assert.equal(p.at(), 2);
  p.loaded(); p.loaded(); assert.equal(p.at(), 2, 'a later script is no step of its own'); p.parsed(); assert.equal(p.at(), 3);
  for (let i = 0; i < 200 && !p.asked('games'); i++) await sleep(5);
  await sleep(20); assert.equal(p.at(), 3, 'nothing read yet');
  p.games([{ id: GID, title: 'Rock Paper Scissors', manifest: { outcomes: ['Up', 'Down'] } }]);
  for (let i = 0; i < 200 && !(p.asked('round') && p.at() === 4); i++) await sleep(5);
  assert.equal(p.at(), 4, 'the game is read');
  assert.match(p.el('who').textContent, /^$/, 'the words still stand as the HTML has them');
  p.round({ round: { entryCloseMs: Date.now() + 600000, stakeMsat: 0, marketKind: 'book' }, nodes: ['https://n1.example'] });
  for (let i = 0; i < 200 && p.at() !== 'gone'; i++) await sleep(5);
  assert.equal(p.at(), 'gone');
  assert.deepEqual(p.seen, [1, 2, 3, 4, 5]);
  assert.match(p.el('who').textContent, /^Round abababab/, 'the words went with it');
});

test('#6259 Rock Paper Scissors: an error takes the bar away - a script that does not load, a script that throws; a picture that fails does not', () => {
  for (const [target, want] of [[{ tagName: 'IMG' }, 0], [{ tagName: 'SCRIPT' }, 'gone'], [undefined, 'gone']]) {
    const p = load({ scripts: false }); p.failed(target); assert.equal(p.at(), want, target ? target.tagName : 'thrown');
    p.loaded(); p.parsed(); assert.equal(p.at(), want === 'gone' ? 'gone' : 3, 'and it stays away');
  }
});

test('#6259 Rock Paper Scissors: a refusal takes the bar away, the message stands', async () => {
  const p = load(); p.loaded(); p.loaded(); p.parsed(); assert.equal(p.at(), 3);
  p.games([]);
  for (let i = 0; i < 200 && p.at() !== 'gone'; i++) await sleep(5);
  assert.equal(p.at(), 'gone');
  assert.match(p.el('say').textContent, /^Not played: no seat of the round serves the game/); assert.match(p.el('say').className, /\bbad\b/);
});
