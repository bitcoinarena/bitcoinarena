// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1406: the hosted Rock Paper Scissors page words WIN/LOSS from the two open moves; the result the round's nodes sign has the last word - VOID, FORFEIT or another
// count is shown instead. The page runs whole in a stand-in window, as in hosted-rps-dead-seat-6083.test.js (whose stand-ins these are).
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as handoff from '../../arena-client/src/handoff.js';
import * as h2h from '../../arena-client/src/head-to-head.js';
import * as join from '../../arena-client/src/join.js';
import * as keptMove from '../../arena-client/src/kept-move.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { LIBS_RPS } from '../../../tools/hosted-games/client.mjs';
import { rpsTable, WAYS } from '../../arena-client/test/rps-table-6083.js';

const T = new URL('../../../tools/hosted-games/', import.meta.url), HOSTED = readFileSync(new URL('hosted.js', T), 'utf8'), RPS = readFileSync(process.env.RPS_JS || new URL('rps.js', T), 'utf8');
// a frozen library is loaded anew with each page: a reload keeps nothing it had read
const req = createRequire(import.meta.url), fresh = () => { delete req.cache[req.resolve(process.env.RPS_LIB)]; return req(process.env.RPS_LIB); };
const MODULES = { ...handoff, ...h2h, ...join, ...keptMove, roundId, toHex, fromHex };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (f, ms, what) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`${what} not within ${ms} ms`); await wait(20); } return Date.now() - t0; };

/** One load of the page at `t`'s first seat; `tab` its storage (the same one again is a reload), `answer` the login page's answer to a stake (null: none comes). */
function load(t, { tab = new Map(), fragment = true, answer = () => ({ ok: true, result: { entry: t.mine } }), handoffWith = {}, signed = null, strikeAfter = null } = {}) {
  const LIB = process.env.RPS_LIB ? fresh() : MODULES;
  const els = new Map(), on = {}, said = [], out = { back: null, tab, said };
  const el = (id) => { if (!els.has(id)) els.set(id, { id, style: {}, disabled: false, setAttribute() {}, removeAttribute() {}, set textContent(x) { this.t = x; if (id === 'say') said.push(x); }, get textContent() { return this.t; }, classList: { add() {}, remove() {} }, addEventListener() {}, querySelector: () => null, appendChild() {} }); return els.get(id); };
  const h = { ...t.handoff, ...handoffWith }, origin = 'https://login.example';
  const parent = { postMessage: (m) => { if (m.type === 'arena-hosted-back') { out.back = m; return; } if (m.type !== handoff.CONFIRM_REQUEST) return; out.asked = m;
    const a = answer(m); if (a) setTimeout(() => (on.message || []).forEach((f) => f({ source: parent, origin, data: { type: handoff.CONFIRM_ANSWER, v: 1, id: m.id, ...a } })), 30); } };
  windows.push(parent);
  const location = { pathname: '/play/' + h.round, hash: fragment ? '#' + handoff.handoffEncode(h) : '', host: 'seat1.example', assign() {} };
  // the stand-in seats have no bonds and sign no results: the round is read by the library's own fetchRound (a game's small library, #6928, has no fetchRound of its own: the sources' is taken, the same module), the result stands
  // once five seats hold the move (the read of a signed result past dead seats is in kept-move-6083.test.js)
  const C = { ...LIB, fetchGames: async () => ({ games: [{ id: h.game, title: 'Rock Paper Scissors' }] }),
    handoffSignedResult: async () => ({ ok: true, final: true, signers: t.seats.slice(2), needed: 5, ...(out.over ? {} : signed) }),   // `over`: the case is read, the page's polling may end
    joinFromQuery: async () => ({ round: (await (LIB.fetchRound || join.fetchRound)(h.round, t.seats, { fetcher: t.fetch })).contract, nodes: t.seats }) };
  // a table that takes `strikeAfter` ms to draw the strike: the words wait for it
  let struck = 0;
  el('stagehost').appendChild = () => {};
  const stage = { create: () => ({ box: {}, busy: false, attachIcons() {}, iconHover() {}, iconChosen() {}, preview() {}, celebrate() {},
    show(v) { if (v.phase === 'result' && !struck) struck = Date.now() + (strikeAfter || 0); }, strikeIn: () => (struck && Date.now() < struck ? 1 : 0) }) };
  const W = { ARENA_RPS_STAGE: stage, ARENACLIENT: C, ARENA_CURVE: { verify: (s, m, k) => schnorr.verify(s, m, k) }, parent, fetch: (...a) => t.fetch(...a), sessionStorage: { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, String(v)), removeItem: (k) => tab.delete(k) },
    addEventListener: (k, f) => { (on[k] = on[k] || []).push(f); }, removeEventListener: (k, f) => { on[k] = (on[k] || []).filter((x) => x !== f); } };
  // the big verdicts on the screen: what was appended and not removed
  const shown = [];
  const document = { getElementById: el, createElement: () => { const e = el('x' + els.size); e.appendChild = () => {}; e.remove = () => { const i = shown.indexOf(e); if (i >= 0) shown.splice(i, 1); }; return e; },
    body: { appendChild: (e) => { if (String(e.className || '').startsWith('verdict-big')) shown.push(e); }, classList: { add() {} } } };
  out.big = () => shown.map((e) => e.className.split(' ')[1]);
  globalThis.fetch = (...a) => t.fetch(...a);   // the library's own reads
  for (const src of [HOSTED, RPS]) new Function('window', 'document', 'location', 'history', 'crypto', 'console', 'setInterval', src)(W, document, location, { replaceState() {}, back() {} }, globalThis.crypto, { log() {}, warn() {}, error() {} }, every);
  return Object.assign(out, { A: W.ARENA_HOSTED, el, leaving: () => { let stopped = false; (on.beforeunload || []).forEach((f) => f({ preventDefault() { stopped = true; }, set returnValue(x) {} })); return stopped; } });
}
let seed = 10; const open = [], windows = [], timers = [];
// hosted.js looks every 2 s at the seats' time once its library can read it (a pinned one can): a case's end stops that, or the file's process never ends
const every = (f, ms) => { const id = setInterval(f, ms); timers.push(id); return id; };
// a page still waiting for its login page's answer would keep the process for ten minutes: its window is said to be closed
afterEach(() => { for (const id of timers.splice(0)) clearInterval(id); for (const t of open.splice(0)) t.close(); for (const w of windows.splice(0)) w.closed = true; });
const table = async (o) => { join.forgetRounds(); const t = await rpsTable({ seed: seed++, ...o }); open.push(t); return t; };
const step = (p, s) => p.A.log.some((x) => x.step === s);
const held = (t, n) => () => t.revealed.size >= n;

/** The page from the table to the signed result: move 2 against the other's 1 - by the open moves, a win. */
async function played(signed, opts = {}) {
  const t = await table({ closeInMs: 1200 }), p = load(t, { signed, ...opts });
  await until(() => step(p, 'choose'), 1100, 'the table'); p.el('move-2').onclick(); await until(() => step(p, 'entered'), 1000, 'the entry');
  await until(() => step(p, 'signed'), 15000, 'the signed result');
  await wait((opts.strikeAfter || 0) + 400);
  assert.equal(p.A.verdict.verdict, 'win', 'the moves say a win');
  t.close();
  return { words: p.el('verdict').textContent, big: p.big() };
}

for (const [name, signed, words, big] of [
  ['VOID', { outcome: 'VOID', score: 0 }, 'Round called off', []],
  ['FORFEIT', { outcome: 'FORFEIT', score: 0 }, 'Round forfeited', []],
  ['the loss', { outcome: 'FAILED', score: 0 }, 'You lose', ['loss']],
  ['the draw', { outcome: 'DELIVERED', score: 1 }, 'Draw', ['draw']],
  ['the same win', { outcome: 'DELIVERED', score: 2 }, 'You win', ['win']],
]) {
  test(`#1406 the moves say a win and the nodes sign ${name}: the page says "${words}"`, async () => {
    const r = await played(signed);
    assert.equal(r.words, words);
    assert.deepEqual(r.big, big);
  });
}

test('#1406 the signed result is in while the strike is still drawn: the words of the moves never cover it', async () => {
  const r = await played({ outcome: 'VOID', score: 0 }, { strikeAfter: 2500 });
  assert.equal(r.words, 'Round called off');
  assert.deepEqual(r.big, []);
});

test('#1406 a result not yet final changes no word', async () => {
  const t = await table({ closeInMs: 1200 }), p = load(t, { signed: { outcome: 'VOID', score: 0, final: false } });
  await until(() => step(p, 'choose'), 1100, 'the table'); p.el('move-2').onclick(); await until(() => step(p, 'decided'), 9000, 'the verdict');
  await wait(500);
  assert.equal(p.el('verdict').textContent, 'You win');
  p.over = true;
  await until(() => step(p, 'signed'), 9000, 'the end of the polling');
  t.close();
});
