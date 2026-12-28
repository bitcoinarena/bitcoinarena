// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6896, #6083: the hosted Rock Paper Scissors page reloaded before it knew its entry, with one silent seat, the table closing at any moment of its looking. The seats
// name an entry only from the close on, and a silent seat makes a search take 4 s: a search read just before the close and an "over" read just after the certificate, and
// the page gave up without having read that certificate's entries. The stand-ins are those of hosted-rps-dead-seat-6083.test.js.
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
function load(t, { tab = new Map(), fragment = true, answer = () => ({ ok: true, result: { entry: t.mine } }), handoffWith = {}, signed = null, strikeAfter = null, skew = 0, ran = () => 0, result = null } = {}) {
  const off = typeof skew === 'function' ? skew : () => skew;
  const PageDate = class extends Date { static now() { return Date.now() + off(); } };
  const LIB = process.env.RPS_LIB ? fresh() : MODULES;
  const els = new Map(), on = {}, said = [], out = { back: null, tab, said }, mine = { gone: false };
  pages.push(mine);
  const el = (id) => { if (!els.has(id)) els.set(id, { id, style: {}, disabled: false, set textContent(x) { this.t = x; if (id === 'say') said.push(x); }, get textContent() { return this.t; }, classes: new Set(), attrs: {}, classList: { add(c) { els.get(id).classes.add(c); }, remove(c) { els.get(id).classes.delete(c); } }, setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; }, addEventListener() {}, querySelector: () => null, appendChild() {} }); return els.get(id); };
  const h = { ...t.handoff, ...handoffWith }, origin = 'https://login.example';
  const parent = { postMessage: (m, to) => { if (m.type === 'arena-hosted-up') { (out.up ||= []).push([m, to]); return; } if (m.type === 'arena-hosted-back') { out.back = m; return; } if (m.type !== handoff.CONFIRM_REQUEST) return; out.asked = m;
    const a = answer(m); if (a) setTimeout(() => (on.message || []).forEach((f) => f({ source: parent, origin, data: { type: handoff.CONFIRM_ANSWER, v: 1, id: m.id, ...a } })), 30); } };
  windows.push(parent);
  const location = { pathname: '/play/' + h.round, hash: fragment ? '#' + handoff.handoffEncode(h) : '', host: 'seat1.example', origin: 'https://seat1.example', assign() {} };
  // the stand-in seats have no bonds and sign no results: the round is read by the library's own fetchRound (a game's small library, #6928, has no fetchRound of its own: the sources' is taken, the same module), the result stands
  // once five seats hold the move (the read of a signed result past dead seats is in kept-move-6083.test.js)
  const C = { ...LIB, fetchGames: async () => ({ games: [{ id: h.game, title: 'Rock Paper Scissors' }] }),
    handoffSignedResult: result || (async () => ({ ok: true, final: true, signers: t.seats.slice(2), needed: 5, outcome: 'VOID', score: 0 })),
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
  for (const src of [HOSTED, RPS]) new Function('window', 'document', 'location', 'history', 'crypto', 'console', 'Date', 'setTimeout', 'setInterval', 'performance', src)(W, document, location, { replaceState() {}, back() {} }, globalThis.crypto, { log() {}, warn() {}, error() {} }, PageDate, (f, ms) => (mine.gone ? 0 : later(f, ms)), (f, ms) => (mine.gone ? 0 : every(f, ms)), { now: () => performance.now() + ran() });
  out.send = (data, { source = parent, from = origin } = {}) => (on.message || []).forEach((f) => f({ source, origin: from, data }));
  return Object.assign(out, { A: W.ARENA_HOSTED, el, leaving: () => { let stopped = false; (on.beforeunload || []).forEach((f) => f({ preventDefault() { stopped = true; }, set returnValue(x) {} })); return stopped; } });
}
let seed = 10; const open = [], windows = [], timers = [], pages = [];
// a test's end closes its pages: their waits are dropped (a device ten minutes behind would hold the process for ten minutes)
const later = (f, ms) => { const id = setTimeout(f, ms); timers.push(id); return id; }, every = (f, ms) => { const id = setInterval(f, ms); timers.push(id); return id; };
// a page still waiting for its login page's answer would keep the process for ten minutes: its window is said to be closed
afterEach(() => { for (const p of pages.splice(0)) p.gone = true; for (const id of timers.splice(0)) clearTimeout(id); for (const t of open.splice(0)) t.close(); for (const w of windows.splice(0)) w.closed = true; });
// the hosting seat's answers carry its Date, as a seat's HTTP server writes it
const table = async (o, { dated = true } = {}) => { join.forgetRounds(); const t = await rpsTable({ seed: seed++, ...o }); open.push(t);
  if (!dated) { const real = t.fetch; t.fetch = async (u, i) => (String(u).includes('/identity') ? new Response('no', { status: 404 }) : real(u, i)); }   // no seat says its time
  return t; };
const step = (p, s) => p.A.log.some((x) => x.step === s);
const held = (t, n) => () => t.revealed.size >= n;

test('#6896 reloaded before the entry was known, one seat silent, the table closing 15 to 24 s later: every one of the 19 moves is opened', { timeout: 90_000 }, async () => {
  const cases = [];
  for (let i = 0; i < 19; i++) cases.push((async () => {
    const closeInMs = 15_000 + 500 * i, t = await table({ closeInMs, dead: { 6: 'silent' } }, { dated: false });
    const tab = new Map([['arena.hosted.rps.' + t.handoff.round, JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' })]]);
    const p = load(t, { tab });
    try { await until(() => t.revealed.size >= 4, closeInMs + 12_000, 'the reveal'); return null; }
    catch (e) { return `${closeInMs} ms: ${p.A.log.map((x) => x.step).join(' > ')}`; }
  })());
  const lost = (await Promise.all(cases)).filter(Boolean);
  assert.deepEqual(lost, []);
});

test('#6083 the page\'s own ten minutes of looking do not end it while the table is open', { timeout: 60_000 }, async () => {
  let jump = 0;
  const t = await table({ closeInMs: 8000 }, { dated: false }), tab = new Map([['arena.hosted.rps.' + t.handoff.round, JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' })]]);
  load(t, { tab, skew: () => jump });
  await wait(1500); jump = 11 * 60_000;   // the page's own Date moves eleven minutes on, the table still open
  await until(() => t.revealed.size >= 4, 8000 + 12_000, 'the reveal');
});

test('#6083 the page holds a copy of the entry a seat served: the move goes to the certified one, and the verdict is read for it', { timeout: 60_000 }, async () => {
  const t = await table({ closeInMs: 2500, lie: { 0: 'copy' } }, { dated: false });
  const tab = new Map([['arena.hosted.rps.' + t.handoff.round, JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' })]]);
  const p = load(t, { tab });
  await until(() => step(p, 'decided'), 20_000, 'the verdict');
  assert.deepEqual([...new Set([...t.revealed.values()].map((r) => r.entry))], [t.mine]);
  assert.equal(p.A.verdict.verdict, 'win');
});

test('#6083 the page\'s Date moves ten minutes on while the result is waited for: the wait is not ended by it', { timeout: 60_000 }, async () => {
  let jump = 0, asks = 0;
  const t = await table({ closeInMs: 1500 }, { dated: false });
  const p = load(t, { skew: () => jump, result: async () => { asks += 1; if (asks === 1) jump = 10 * 60_000; return asks < 3 ? { ok: false, why: 'not yet' } : { ok: true, final: true, outcome: 'DELIVERED', score: 2, signers: t.seats.slice(2), needed: 5 }; } });
  await until(() => step(p, 'choose'), 1400, 'the table'); p.el('move-2').onclick();
  await until(() => step(p, 'signed'), 25_000, 'the signed result');
  assert.deepEqual([p.A.signed.ok, p.A.signed.final], [true, true], `asked ${asks} times`);
});

test('#6083 no seat says its time and no certificate is heard of: the looking ends an hour past the close by the page\'s clock, not before', { timeout: 60_000 }, async () => {
  let jump = 0, ran = 0;
  const t = await table({ closeInMs: 1500, certifies: false, inSet: false }, { dated: false }), real = t.fetch;
  t.fetch = async (u, i) => (/\/(lock-set|entry)/.test(String(u)) ? new Response('busy', { status: 503 }) : real(u, i));   // the seats find nothing and hold no certificate
  const tab = new Map([['arena.hosted.rps.' + t.handoff.round, JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' })]]);
  const p = load(t, { tab, skew: () => jump, ran: () => ran });
  await wait(2500); ran = jump = 11 * 60_000; await wait(6000);   // eleven minutes of looking
  assert.ok(!step(p, 'closed'), 'closed eleven minutes on');
  jump = 2 * 3_600_000; await wait(6000);   // the device's clock alone set two hours on
  assert.ok(!step(p, 'closed'), 'closed by the device\'s clock');
  ran = 2 * 3_600_000;   // two hours of looking: the page's own clock runs with it where the frozen library takes the seats' time (hosted.js), else its Date
  await until(() => step(p, 'closed'), 15_000, 'the end of the looking');
});

test('#6083 reloaded after a stake whose answer never came: after 15 s with no entry named he picks again, and a second stake the login page refuses keeps the first looked for', { timeout: 60_000 }, async () => {
  for (const why of ['this round\'s entry is already made', null]) {
    let ran = 0;
    const t = await table({ closeInMs: 60_000 }), key = 'arena.hosted.rps.' + t.handoff.round, first = JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' }), tab = new Map([[key, first]]);
    const p = load(t, { tab, ran: () => ran, answer: () => (why ? { ok: false, why } : { ok: true, result: { entry: t.mine } }) });
    await wait(2000); assert.ok(!step(p, 'choose again'), 'offered at once'); assert.equal(p.el('move-1').disabled, true);
    ran = 16_000; await until(() => p.el('move-1').disabled === false, 8000, 'the choice');
    assert.equal(p.said.at(-1), 'We have no answer about your entry yet. You can pick again.');
    p.el('move-1').onclick();
    if (why) { await until(() => /still holds your first choice/.test(p.said.at(-1)), 3000, 'the words'); assert.equal(tab.get(key), first, 'the first request is still looked for'); }
    else await until(() => step(p, 'entered'), 3000, 'the entry');
  }
});

test('#6083 a free table and no move picked: the page says it has closed half a minute after the close, not after ten minutes', { timeout: 60_000 }, async () => {
  const t = await table({ closeInMs: 1500, stakeMsat: 0n, required: false, inSet: false, certifies: false }), real = t.fetch;
  t.fetch = async (u, i) => (String(u).includes('/entry') ? new Response('no such entry', { status: 404 }) : real(u, i));
  const p = load(t, {});
  await until(() => step(p, 'closed'), 45_000, 'closed');
  assert.ok(Date.now() > t.closeMs + 25_000, 'too soon');
});

// THE PICK HANDED OVER BY THE LOGIN PAGE (kanban #6928)
const picked = (p) => [0, 1, 2].filter((m) => p.el('move-' + m).classes.has('picked'));
const pick = (t, choice, more = {}) => ({ type: 'arena-prechoice', v: 1, round: t.handoff.round, choice, ...more });
const offered = (p) => until(() => p.el('move-0').disabled === false, 8000, 'the choice');

test('#6928 the lobby\'s pick is shown as picked and staked only by the player\'s own tap; one that came before the buttons is kept for them', { timeout: 60_000 }, async () => {
  for (const early of [false, true]) {
    const t = await table({ closeInMs: 60_000 }), p = load(t, {});
    if (early) p.send(pick(t, 'paper'));
    await offered(p);
    if (!early) { assert.deepEqual(picked(p), []); p.send(pick(t, 'paper')); }
    assert.deepEqual(picked(p), [1]);
    assert.match(p.el('move-1').attrs['aria-label'], /^Play Paper for 100 sat/);
    assert.match(p.said.at(-1), /^Paper is picked\. Tap it to play it for 100 sat/);
    await wait(300);
    assert.equal(p.asked, undefined, 'nothing is staked by the message');
    assert.deepEqual(p.up.map(([m, to]) => [m.state, m.round, to]), [['up', t.handoff.round, 'https://login.example']], 'the lobby is told once');
    p.send(pick(t, 'scissors')); assert.deepEqual(picked(p), [2], 'the lobby\'s later pick');
    p.el('move-0').onclick();   // and the player\'s own: another move
    await until(() => p.asked, 3000, 'the stake request');
    assert.deepEqual(picked(p), []);
    p.send(pick(t, 'paper')); assert.deepEqual(picked(p), [], 'no pick once a move is made');
  }
});

test('#6928 a pick that is not the lobby\'s own word for this round is nothing', { timeout: 60_000 }, async () => {
  const t = await table({ closeInMs: 60_000 }), p = load(t, {});
  await offered(p);
  const words = p.said.at(-1);
  p.send(pick(t, 'paper'), { source: {} });
  p.send(pick(t, 'paper'), { from: 'https://seat1.example' });
  p.send(pick(t, 'paper', { round: 'ab'.repeat(32) }));
  p.send(pick(t, 'paper', { v: 2 }));
  p.send(pick(t, 'paper', { type: 'arena-pre-choice' }));
  for (const choice of [0, 1, 2, '1', 'Paper', 'paper ', 'lizard', '', null, undefined, ['paper']]) p.send(pick(t, choice));
  p.send(null); p.send('arena-prechoice');
  assert.deepEqual(picked(p), []); assert.equal(p.said.at(-1), words); assert.equal(p.asked, undefined);
});

test('#6928 a page reloaded after a move was asked for takes no pick', { timeout: 60_000 }, async () => {
  const t = await table({ closeInMs: 8000 }, { dated: false }), tab = new Map([['arena.hosted.rps.' + t.handoff.round, JSON.stringify({ asked: Date.now(), move: 2, closeMs: t.closeMs, stakeMsat: '100000' })]]);
  const p = load(t, { tab });
  await until(() => step(p, 'looking for the entry'), 8000, 'the looking');
  p.send(pick(t, 'paper')); assert.deepEqual(picked(p), []); assert.equal(p.asked, undefined);
});
