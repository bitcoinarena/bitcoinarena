// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: the hosted Rock Paper Scissors page with a device clock that is wrong. It waited for the close by that clock: 12 s behind, a paid move was sent after the
// reveal door had shut; ahead, a reloaded page stopped looking for its entry and a fresh one showed every table as closed. The stand-ins are those of
// hosted-rps-dead-seat-6083.test.js; only the page's own scripts see the shifted clock, the seats and the library keep the true one (which favours the page as it was).
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as handoff from '../../arena-client/src/handoff.js';
import * as h2h from '../../arena-client/src/head-to-head.js';
import * as join from '../../arena-client/src/join.js';
import * as keptMove from '../../arena-client/src/kept-move.js';
import { identityAtDigest, verifyIdentityAt } from '../../arena-protocol/src/identity-proof.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { LIBS_RPS } from '../../../tools/hosted-games/client.mjs';
import { rpsTable, WAYS } from '../../arena-client/test/rps-table-6083.js';

const T = new URL('../../../tools/hosted-games/', import.meta.url), HOSTED = readFileSync(new URL('hosted.js', T), 'utf8'), RPS = readFileSync(process.env.RPS_JS || new URL('rps.js', T), 'utf8');
// a frozen library is loaded anew with each page: a reload keeps nothing it had read
const req = createRequire(import.meta.url), fresh = () => { delete req.cache[req.resolve(process.env.RPS_LIB)]; return req(process.env.RPS_LIB); };
const MODULES = { ...handoff, ...h2h, ...join, ...keptMove, roundId, toHex, fromHex, verifyIdentityAt };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (f, ms, what) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`${what} not within ${ms} ms`); await wait(20); } return Date.now() - t0; };

/** One load of the page at `t`'s first seat; `tab` its storage (the same one again is a reload), `answer` the login page's answer to a stake (null: none comes). */
function load(t, { tab = new Map(), fragment = true, answer = () => ({ ok: true, result: { entry: t.mine } }), handoffWith = {}, signed = null, strikeAfter = null, skew = 0 } = {}) {
  const off = typeof skew === 'function' ? skew : () => skew;
  const PageDate = class extends Date { static now() { return Date.now() + off(); } };
  const LIB = process.env.RPS_LIB ? fresh() : MODULES;
  const els = new Map(), on = {}, said = [], out = { back: null, tab, said };
  const el = (id) => { if (!els.has(id)) els.set(id, { id, style: {}, disabled: false, setAttribute() {}, removeAttribute() {}, set textContent(x) { this.t = x; if (id === 'say') said.push(x); }, get textContent() { return this.t; }, classList: { add() {}, remove() {} }, addEventListener() {}, querySelector: () => null, appendChild() {} }); return els.get(id); };
  const h = { ...t.handoff, ...handoffWith }, origin = 'https://login.example';
  const parent = { postMessage: (m) => { if (m.type === 'arena-hosted-back') { out.back = m; return; } if (m.type !== handoff.CONFIRM_REQUEST) return; out.asked = m;
    const a = answer(m); if (a) setTimeout(() => (on.message || []).forEach((f) => f({ source: parent, origin, data: { type: handoff.CONFIRM_ANSWER, v: 1, id: m.id, ...a } })), 30); } };
  windows.push(parent);
  const location = { pathname: '/play/' + h.round, hash: fragment ? '#' + handoff.handoffEncode(h) : '', host: 'seat1.example', origin: 'https://seat1.example', assign() {} };
  // the stand-in seats have no bonds and sign no results: the round is read by the library's own fetchRound (a game's small library, #6928, has no fetchRound of its own: the sources' is taken, the same module), the result stands
  // once five seats hold the move (the read of a signed result past dead seats is in kept-move-6083.test.js)
  const C = { ...LIB, fetchGames: async () => ({ games: [{ id: h.game, title: 'Rock Paper Scissors' }] }),
    handoffSignedResult: async () => ({ ok: true, final: true, signers: t.seats.slice(2), needed: 5, outcome: 'VOID', score: 0 }),   // `over`: the case is read, the page's polling may end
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
  for (const src of [HOSTED, RPS]) new Function('window', 'document', 'location', 'history', 'crypto', 'console', 'Date', 'setTimeout', 'setInterval', src)(W, document, location, { replaceState() {}, back() {} }, globalThis.crypto, { log() {}, warn() {}, error() {} }, PageDate, later, every);
  return Object.assign(out, { A: W.ARENA_HOSTED, el, leaving: () => { let stopped = false; (on.beforeunload || []).forEach((f) => f({ preventDefault() { stopped = true; }, set returnValue(x) {} })); return stopped; } });
}
let seed = 10; const open = [], windows = [], timers = [];
// a test's end closes its pages: their waits are dropped (a device ten minutes behind would hold the process for ten minutes)
const later = (f, ms) => { const id = setTimeout(f, ms); timers.push(id); return id; }, every = (f, ms) => { const id = setInterval(f, ms); timers.push(id); return id; };
// a page still waiting for its login page's answer would keep the process for ten minutes: its window is said to be closed
afterEach(() => { for (const id of timers.splice(0)) clearTimeout(id); for (const t of open.splice(0)) t.close(); for (const w of windows.splice(0)) w.closed = true; });
// each seat says its time on GET /identity, signed with its node key over the asker's nonce and the address asked (rps-table-6083.js's seats' keys); `lie` seat -> ms it is off
const NODE_KEYS = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0x31 + i));
const table = async (o, { dated = true, lie = {}, timeFails = 0 } = {}) => { join.forgetRounds(); const t = await rpsTable({ seed: seed++, ...o }); open.push(t);
  if (!dated) { const real = t.fetch; t.fetch = async (u, i) => (String(u).includes('/identity') ? new Response('no', { status: 404 }) : real(u, i)); }
  if (dated) {
    const real = t.fetch, asked = {};
    t.fetch = async (u, i) => {
      const x = new URL(String(u)), n = t.seats.indexOf(x.origin);
      if (x.pathname !== '/identity' || n < 0) return real(u, i);
      if (((asked[n] = (asked[n] || 0) + 1)) <= timeFails) return new Response('busy', { status: 503 });   // the first asks of each seat get no time
      const nonce = x.searchParams.get('nonce'), url = x.searchParams.get('url'), time = Math.floor((Date.now() + (lie[n] || 0)) / 1000);
      return new Response(JSON.stringify({ node: toHex(schnorr.getPublicKey(NODE_KEYS[n])), url, time, urlSig: toHex(schnorr.sign(identityAtDigest(fromHex(nonce), url, time), NODE_KEYS[n])) }));
    };
  }
  return t; };
const step = (p, s) => p.A.log.some((x) => x.step === s);
const held = (t, n) => () => t.revealed.size >= n;

for (const [skew, name] of [[0, 'right'], [-20_000, '20 s behind'], [-600_000, 'ten minutes behind'], [600_000, 'ten minutes ahead']]) {
  for (const dated of [true, false]) {
    if (!dated && skew > 0) continue;   // ahead and no time of the seats': the page shows the table closed and takes no stake (below)
    test(`#6083 device clock ${name}${dated ? '' : ', the seats say no time'}: a paid move reaches the seats before the reveal door shuts`, { timeout: 60_000 }, async () => {
      const t = await table({ closeInMs: 2500 }, { dated }), p = load(t, { skew });
      await until(() => step(p, 'choose'), 2400, 'the table'); p.el('move-2').onclick(); await until(() => step(p, 'entered'), 1000, 'the entry');
      await until(() => t.revealed.size >= 5, 2500 + 9500, 'the reveal');
    });
  }
}

test('#6083 reloaded after the stake with the device clock 30 s ahead: the page looks for the entry until the seats say the table is over', { timeout: 60_000 }, async () => {
  const t = await table({ closeInMs: 6000 }, { dated: false }), p = load(t, { answer: () => null });
  await until(() => step(p, 'choose'), 3000, 'the table'); p.el('move-2').onclick();
  const copy = new Map(p.tab), was = t.fetch; t.fetch = async () => new Response(JSON.stringify({ required: true, void: true, views: [], signatures: [], certificate: null }));   // the first page is closed: no seat hears it
  await wait(300);
  const q = load({ ...t, fetch: was, mine: t.mine }, { tab: copy, fragment: false, skew: 30_000, answer: () => null });
  await until(() => t.revealed.size >= 5, 6000 + 9500, `the reveal (${q.A.log.map((x) => x.step).join(' > ')})`);
});

test('#6083 device clock ten minutes ahead: the open table is offered and its countdown is the seats\'', async () => {
  const t = await table({ closeInMs: 9000 }), p = load(t, { skew: 600_000 });
  await until(() => step(p, 'choose'), 4000, 'the table');
  await wait(600);
  assert.match(p.el('clock').textContent, /^Table closes in 0:0[5-9]/);
  assert.equal(p.el('move-2').disabled, false);
});

test('#6901 three seats of seven that tell a time ten minutes ahead move nothing: a device 20 s behind still opens its move, its countdown the honest seats\'', async () => {
  const t = await table({ closeInMs: 6000 }, { lie: { 0: 600_000, 1: 600_000, 2: 600_000 } }), p = load(t, { skew: -20_000 });
  await until(() => step(p, 'choose'), 4000, 'the table');
  await wait(600);
  assert.match(p.el('clock').textContent, /^Table closes in 0:0[2-6]/);
  p.el('move-2').onclick(); await until(() => step(p, 'entered'), 1000, 'the entry');
  await until(() => t.revealed.size >= 5, 6000 + 9500, 'the reveal');
});

test('#6901 device clock ten minutes ahead and the first ask for the seats\' time fails: the table is not called closed before the next one', async () => {
  const t = await table({ closeInMs: 9000 }, { timeFails: 1 }), p = load(t, { skew: 600_000 });
  await until(() => step(p, 'choose') || step(p, 'closed'), 6000, 'the table');
  assert.ok(step(p, 'choose') && !step(p, 'closed'), p.A.log.map((x) => x.step).join(' > '));
});
