// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: a seat dies, or the player reloads, at every moment of a hosted Rock Paper Scissors round - the game's own page (tools/hosted-games/hosted.js and rps.js) run
// whole in a stand-in window against seven stand-in seats. A dead seat is seen in three ways: 5xx of its proxy, connection refused, connection taken and silence.
// RPS_JS=<file> runs another rps.js (v20's), RPS_LIB=<bundle> a frozen client library in place of this tree's modules.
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
function load(t, { tab = new Map(), fragment = true, answer = () => ({ ok: true, result: { entry: t.mine } }), handoffWith = {} } = {}) {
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
    handoffSignedResult: async () => (t.isShut() || t.revealed.size >= 5 ? { ok: true, final: true, outcome: 'DELIVERED', score: 2, signers: t.seats.slice(2), needed: 5 } : { ok: false, why: 'not yet' }),
    joinFromQuery: async () => ({ round: (await (LIB.fetchRound || join.fetchRound)(h.round, t.seats, { fetcher: t.fetch })).contract, nodes: t.seats }) };
  const W = { ARENACLIENT: C, ARENA_CURVE: { verify: (s, m, k) => schnorr.verify(s, m, k) }, parent, fetch: (...a) => t.fetch(...a), sessionStorage: { getItem: (k) => tab.get(k) ?? null, setItem: (k, v) => tab.set(k, String(v)), removeItem: (k) => tab.delete(k) },
    addEventListener: (k, f) => { (on[k] = on[k] || []).push(f); }, removeEventListener: (k, f) => { on[k] = (on[k] || []).filter((x) => x !== f); } };
  const document = { getElementById: el, createElement: () => el('x' + els.size), body: { appendChild() {}, classList: { add() {} } } };
  globalThis.fetch = (...a) => t.fetch(...a);   // the library's own reads
  for (const src of [HOSTED, RPS]) new Function('window', 'document', 'location', 'history', 'crypto', 'console', 'setTimeout', 'setInterval', src)(W, document, location, { replaceState() {}, back() {} }, globalThis.crypto, { log() {}, warn() {}, error() {} }, later, every);
  return Object.assign(out, { A: W.ARENA_HOSTED, el, leaving: () => { let stopped = false; (on.beforeunload || []).forEach((f) => f({ preventDefault() { stopped = true; }, set returnValue(x) {} })); return stopped; } });
}
let seed = 10; const open = [], windows = [], timers = [];
// a closed page asks no seat: all it could still do is told that its table is void, so its loops end (silence would have them look on for ten minutes)
const closed = async () => new Response(JSON.stringify({ required: true, void: true, views: [], signatures: [], certificate: null }));
// a case's end closes its pages: their waits are dropped, or a page still looking would hold the process
const later = (f, ms) => { const id = setTimeout(f, ms); timers.push(id); return id; }, every = (f, ms) => { const id = setInterval(f, ms); timers.push(id); return id; };
// a page still waiting for its login page's answer would keep the process for ten minutes: its window is said to be closed
afterEach(() => { for (const id of timers.splice(0)) clearTimeout(id); for (const t of open.splice(0)) t.close(); for (const w of windows.splice(0)) w.closed = true; });
const table = async (o) => { join.forgetRounds(); const t = await rpsTable({ seed: seed++, ...o }); open.push(t); return t; };
const step = (p, s) => p.A.log.some((x) => x.step === s);
const held = (t, n) => () => t.revealed.size >= n;

for (const way of WAYS) {
  test(`#6083 ${way}: the hosting seat dies after the stake - the player who stays is revealed and sees the verdict in seconds`, async () => {
    const t = await table({ closeInMs: 1500 }), p = load(t);
    await until(() => step(p, 'choose'), 1400, 'the table'); p.el('move-2').onclick(); await until(() => step(p, 'entered'), 1000, 'the entry'); t.dead[0] = way;
    await until(held(t, 6), 8500, 'the reveal'); assert.equal(t.revealed.get(1).move, 2);
    const ms = await until(() => step(p, 'decided'), way === 'silent' ? 7000 : 3000, 'the verdict'); assert.deepEqual(p.A.verdict, { mine: 2, theirs: 1, verdict: 'win' }, `${ms} ms`); t.close();
  });
  test(`#6083 ${way}: a seat is dead while the game loads - the table still opens`, async () => {
    const t = await table({ closeInMs: 9000, dead: { 0: way, 1: way } }), p = load(t);
    await until(() => step(p, 'choose'), 4500, 'the table'); t.close();
  });
  test(`#6083 ${way}: reloaded between the stake and the reveal, the first two seats dead - revealed before the door shuts`, async () => {
    const t = await table({ closeInMs: 1200 }), p = load(t);
    await until(() => step(p, 'choose'), 1100, 'the table'); p.el('move-2').onclick(); await until(() => step(p, 'entered'), 1000, 'the entry');
    const copy = new Map(p.tab); t.asked.length = 0; const was = t.fetch; t.fetch = closed;   // the first page is closed
    await wait(300); join.forgetRounds(); t.dead[0] = way; t.dead[1] = way;
    // the closed page's own timers find no seat: its window kept the old fetcher
    const q = load({ ...t, fetch: was, mine: t.mine }, { tab: copy, fragment: false });
    await until(held(t, 5), 10500, 'the reveal after the reload'); assert.ok(step(q, 'entered')); t.close();
  });
  test(`#6083 ${way}: the hosting seat died and the next one's page has nothing kept - the move is found and revealed`, async () => {
    const t = await table({ closeInMs: 400, dead: { 0: way } }); await wait(500);
    const p = load(t, { handoffWith: { hoster: t.handoff.committee[1].node, rank: 2 } });
    await until(held(t, 5), 10500, 'the reveal at the next hoster'); assert.equal(t.revealed.get(1).move, t.move); assert.ok(step(p, 'entered')); t.close();
  });
}
test('#6083 every post lost from 4.9 s to 5.9 s after the close: the move still reaches the seats before their door shuts', async () => {
  const t = await table({ closeInMs: 1200 }), p = load(t); t.lost = [4900, 5900];
  await until(() => step(p, 'choose'), 1100, 'the table'); p.el('move-2').onclick(); await until(held(t, 5), 11500, 'the reveal'); t.close();
});
test('#6083 reloaded before the login page answered: no second choice is offered, the entry is found and revealed', async () => {
  const t = await table({ closeInMs: 1500 }), p = load(t, { answer: () => null });
  await until(() => step(p, 'choose'), 1400, 'the table'); p.el('move-2').onclick();
  const q = load(t, { tab: new Map(p.tab), fragment: false }); await wait(700); assert.equal(step(q, 'choose'), false, 'choosing again would stake twice');
  await until(held(t, 5), 10500, 'the reveal'); t.close();
});
test('#6083 leaving is asked about from the stake to the reveal, and the way back says what it costs once', async () => {
  const t = await table({ closeInMs: 1500 }), p = load(t);
  await until(() => step(p, 'choose'), 1400, 'the table'); assert.equal(p.leaving(), false, 'nothing staked'); p.el('move-2').onclick(); assert.equal(p.leaving(), true);
  p.el('back').onclick(); assert.equal(p.back, null); assert.match(p.said.at(-1), /not open yet/);
  await until(held(t, 7), 8500, 'the reveal'); await wait(100); assert.equal(p.leaving(), false, 'open: free to go'); p.el('back').onclick(); assert.ok(p.back); t.close();
});
test('#6083 a refused stake leaves nothing behind: the player picks again and may leave', async () => {
  const t = await table({ closeInMs: 3000 }), p = load(t, { answer: () => ({ ok: false, why: 'declined' }) });
  await until(() => step(p, 'choose'), 2000, 'the table'); p.el('move-1').onclick(); await until(() => /Not entered/.test(p.said.at(-1)), 500, 'the refusal'); assert.equal(p.leaving(), false);
  const q = load(t, { tab: new Map(p.tab), fragment: false }); await until(() => step(q, 'choose'), 1500, 'the table again'); t.close();
});
// THE LIBRARY v21 FREEZES (kanban #6083, as #6025 for Next Block): v20's 03464721 has none of this. To do until the build step takes the new one
const PIN = LIBS_RPS.find((l) => l[0] === 'client'), OLD = /^(03464721|da745bfc|89b93f40|182b1d4e|74049eb0)/.test(PIN[2]);
test('#6083 the frozen client library can open a kept move and asks past a silent seat', { todo: OLD && `the build step has not taken a new library: ${PIN[2].slice(0, 8)}` }, () => {
  const src = readFileSync(new URL('../../../' + PIN[1], import.meta.url), 'utf8');
  for (const f of ['keptMoveFind: keptMoveFind', 'keptMoveReveal: keptMoveReveal', 'function firstOfSeats']) assert.ok(src.includes(f), `the library has no ${f}`);
});
