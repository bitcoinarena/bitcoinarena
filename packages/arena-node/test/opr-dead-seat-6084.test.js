// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6084: a seat of an Orange Pill Run day round dies - while the game loads, in mid-run, at the end - by a 502 of the proxy in front of it, a refused
// connection, or silence. The built game script (tools/hosted-games/opr.js) in a page of its own over seven seats' real stores (round.js: the doors, the chain, the
// receipts), its clock SPEED times as fast; and the guard (opr-guard.js) that moves a loading tab to the next node.
// OPR_SCRIPT names another build of the script (version 3's, packages/orange-pill-run/hosted-v3/assets/<hash>.js, to see it red).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ROOT, SPEED, CLOCK, world, later, cancel, until, sleep, finished } from './opr-seats-fixture.js';

const run = (name, o, f) => test(name, { timeout: 110000 }, async () => { const w = world(o); try { await f(w); } finally { w.end(); } });

for (const how of ['proxy', 'refused', 'silent']) {
  run(`#6084 while loading: the hosting seat is dead (${how}) and the first in every list - nothing waits out its 6 s limit, the run starts on time`, {}, async (w) => {
    w.dead[1] = how; const t0 = w.now(), p = w.load();
    await until(() => p.did('level') || p.O().stopped, 20000, 'the level'); assert.equal(p.O().stopped, undefined);
    const last = Math.max(...w.asks.filter((x) => x[1] === '/day-board').map((x) => x[2])) - t0, first = w.asks.filter((x) => x[1] === '/entry').map((x) => x[2] - t0);
    assert.ok(last < 5500, `the level was asked ${Math.round(last)} ms after the load (the entry at ${first.map(Math.round)})`);
    const took = p.did('level')[2] - w.asks.filter((x) => x[1] === '/day-board')[0][2]; assert.ok(took < 5500, `a silent seat held the level ${Math.round(took)} ms`);
    await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5); assert.equal(p.did('late'), undefined); assert.equal(p.bare, undefined, 'nobody is asked at the bare shared host');
  });
  run(`#6084 in mid-run: the hosting seat dies (${how}); the player notices nothing, six seats hold the run`, {}, async (w) => {
    const p = w.load({ press: 4000 }); await until(() => w.marks(2) >= 1, 20000, 'the first mark'); w.dead[1] = how;
    await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5); for (const n of [2, 3, 4, 5, 6, 7]) assert.equal(w.held(n), p.O().local.steps); assert.equal(w.twice(), 0);
  });
}
run('#6084 in mid-run: the hoster died and the tab went to the next node, where nothing is kept: it goes on from the seats, no second run is signed', {}, async (w) => {
  const a = w.load({ at: 1, press: 4000 }); await until(() => w.marks(2) >= 1 && w.held(2) >= 60, 20000, 'the first mark'); await sleep(100); const had = w.held(2); a.close(); w.dead[1] = 'refused';
  const b = w.load({ at: 2 }); await finished(b, 'the run at the next node');
  assert.equal(b.refused, undefined, `a seat refused: ${b.refused} (kept against the player at the seats: ${w.twice()})`); assert.equal(w.twice(), 0, 'no second mark of any tick or parent'); assert.ok(b.did('resumed'), 'the run is gone on with');
  assert.ok(b.O().local.steps > had); for (const n of [2, 3, 4, 5, 6, 7]) assert.equal(w.held(n), b.O().local.steps); assert.ok(b.O().result.receipts >= 5, `held by ${b.O().result.receipts}`);
});
run('#6084 back at the first node after the run went on at another: what that address kept is old and is not gone on from', {}, async (w) => {
  const tab = new Map(), a = w.load({ at: 1, tab, press: 4000 }); await until(() => w.marks(2) >= 1 && [...tab.values()].length, 20000, 'the first mark'); await sleep(60); a.close();
  const b = w.load({ at: 2 }); await until(() => w.held(3) >= 660, 20000, 'the run went on'); await sleep(60); b.close();
  const c = w.load({ at: 1, tab }); await finished(c, 'the run at the first node'); assert.equal(c.refused, undefined, `a seat refused: ${c.refused}`); assert.equal(w.twice(), 0); assert.ok(c.did('kept run is old'));
  for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(w.held(n), c.O().local.steps); assert.ok(c.O().result.receipts >= 5);
});
run('#6084 the first node kept a part of the run that reached nobody, the run ended early at another: back at the first, the run the seats hold is the one that stands', {}, async (w) => {
  const tab = new Map(), a = w.load({ at: 1, tab, press: 4000 }); await until(() => w.marks(2) >= 1 && w.held(2) === 60, 20000, 'the first mark'); await sleep(60); w.dead = { 1: 'silent', 2: 'silent', 3: 'silent', 4: 'silent', 5: 'silent', 6: 'silent', 7: 'silent' };
  await until(() => [...tab.values()].some((v) => JSON.parse(v).sentTo >= 660), 20000, 'a cut that reached nobody'); a.close(); w.dead = {};
  const b = w.load({ at: 2 }); await until(() => w.held(3) === 660, 20000, 'another second cut'); await sleep(60); b.close();
  const c = w.load({ at: 1, tab }); await finished(c, 'the run'); assert.equal(c.refused, undefined, `a seat refused: ${c.refused}`); assert.equal(w.twice(), 0); assert.ok(c.did('kept run is old')); assert.ok(c.O().result.receipts >= 5);
});
run('#6084 the round could not be read: started over three times, then said', {}, async (w) => {
  const tab = new Map(); for (let n = 0; n < 3; n++) { const p = w.load({ tab, unread: 'no node answered' }); await until(() => p.again, 5000, 'the new start'); assert.equal(p.O().stopped, undefined); p.close(); }
  const p = w.load({ tab, unread: 'no node answered' }); await until(p.done, 5000, 'the word'); assert.equal(p.O().stopped, 'no node answered'); assert.equal(p.again, undefined);
});
run('#6084 Back during the run is asked for twice, and not once the run is held', {}, async (w) => {
  const p = w.load({ press: 4000 }); await until(() => p.did('running'), 20000, 'the start'); await sleep(30); const back = p.el('back').onclick; back(); assert.equal(p.backs, 0); assert.ok(p.said.some((x) => /press Back again/.test(x)));
  back(); assert.equal(p.backs, 1); p.close(); const q = w.load({ at: 2 }); await finished(q, 'the run'); q.el('back').onclick(); assert.equal(q.backs, 1);
});
run('#6084 at the end: the tab goes to the next node after the run: it shows the same result and plays nothing', {}, async (w) => {
  const a = w.load({ press: 4000 }); await finished(a, 'the run'); const want = a.O().local; a.close(); w.dead[1] = 'silent';
  const b = w.load({ at: 2 }); await finished(b, 'the result at the next node');
  assert.equal(JSON.stringify([b.O().local.outcome, b.O().local.score, b.O().local.steps]), JSON.stringify([want.outcome, want.score, want.steps])); assert.equal(b.did('running'), undefined); assert.equal(w.twice(), 0); assert.ok(b.O().result.receipts >= 5);
});
run('#6084 three seats are away for 12 s from the first batch on: they get the whole run when they are back, the run is held', {}, async (w) => {
  const p = w.load({ press: 4000 }); await until(() => p.did('running'), 20000, 'the start'); w.dead = { 1: 'proxy', 2: 'refused', 3: 'proxy' }; const t0 = w.now();
  await until(() => w.now() - t0 > 12000, 20000, 'the outage'); w.dead = {};
  await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5, `held by ${p.O().result.receipts}`); assert.equal(w.twice(), 0);
});
for (const reload of [false, true]) run(`#6089 the player's own line is away for 6 s as a cut falls due${reload ? ', and he reloads after it' : ''}: the seats hold the whole run`, {}, async (w) => {
  const all = { 1: 'refused', 2: 'refused', 3: 'refused', 4: 'refused', 5: 'refused', 6: 'refused', 7: 'refused' }, tab = new Map(), a = w.load({ tab, press: 4000 });
  await until(() => a.did('running'), 20000, 'the start'); const t0 = a.did('running')[2]; await until(() => w.now() - t0 > 10000, 20000, 'the second cut'); w.dead = all; await until(() => w.now() - t0 > 16000, 20000, 'the line'); w.dead = {};
  let p = a; if (reload) { a.close(); p = w.load({ tab }); }
  await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5, `held by ${p.O().result.receipts}; ${p.refused}`); assert.equal(w.twice(), 0); for (let n = 1; n <= 7; n++) assert.equal(w.held(n), p.O().local.steps);
});
run('#6084 the game comes up after the last moment of the first mark: said at once, nothing is signed', { leadMs: -40000 }, async (w) => {
  const p = w.load(); await until(p.done, 30000, 'an answer'); assert.match(String(p.O().stopped), /came up too late/); assert.equal(w.held(2), 0);
});
run('#6092 only four seats hold the level: the player waits for the fifth and his run starts with it', { leadMs: 20000, levelAt: 4 }, async (w) => {
  const p = w.load(); await until(() => p.said.some((x) => /only 4 of the round's nodes/.test(x)), 20000, 'the word'); w.levelAt = 5; await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5);
});
run('#6092 the fifth seat never has the level: the player is told as soon as his run can no longer begin', { leadMs: 1000, levelAt: 4 }, async (w) => {
  const t0 = w.now(), p = w.load(); await until(p.done, 40000, 'the word'); assert.match(String(p.O().stopped), /only 4 .*could not begin in time.*next attempt/); assert.ok(w.now() - t0 < 45000); assert.equal(w.held(2), 0);
});
run('#6084 only three seats took the entry: the page puts it to the others before the run begins, and the run counts', { leadMs: 20000, entryAt: 3 }, async (w) => {
  const p = w.load(); await until(() => w.rounds.every((r) => r.entry(w.eid)), 20000, 'the entry at seven seats'); await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5, `held by ${p.O().result.receipts}`);
});
run('#6084 three seats hold the entry and the others can take it no more: the player is told that the run may not count', { leadMs: -14000, entryAt: 3 }, async (w) => {
  const p = w.load(); await until(() => p.said.some((x) => /^pill: Only 3 of the 5 nodes your run needs hold your entry/.test(x)), 20000, 'the word');
});
run('#6084 closing the tab is asked about while only the tab holds the run, not before and not after', {}, async (w) => {
  const p = w.load({ press: 4000 }), leave = () => { let asked = false; for (const f of p.listeners.beforeunload || []) f({ preventDefault() { asked = true; } }); return asked; };
  assert.equal(leave(), false); await until(() => p.did('running'), 20000, 'the start'); await sleep(30); assert.equal(leave(), true); await finished(p, 'the run'); assert.equal(leave(), false);
});

// ------------------------------------------------------------ the guard: the seat dies while the client's scripts load
const GUARD = readFileSync(ROOT + 'tools/hosted-games/opr-guard.js', 'utf8'), R = 'ab'.repeat(32), CL = 'cc'.repeat(32), KEY = [1, 2, 3].map((n) => String(n).repeat(64));
const H = { v: 1, round: R, entry: 'ee'.repeat(32), game: 'dd'.repeat(32), client: CL, hoster: KEY[0], rank: 1, session: '00', name: 'Zoë', back: 'https://login.example/', expires: 9e15, committee: KEY.map((node, i) => ({ node, endpoint: `wss://seat${i + 1}.example` })) };
const frag = (h) => '#arena-handoff=' + Buffer.from(JSON.stringify(h)).toString('base64url');
// The guard's page on the fixture's stand-in clock (kanban #3919): its timers, its `performance` and the answers run on it, a hundred times as fast as they would be.
function guarded({ dead = {}, hash = frag(H) } = {}) {
  const g = { went: [], reloads: 0, asks: [], on: {}, said: '', dead, timers: [], held: [] };
  // the line comes back: what was asked of a silent node meanwhile is answered now, to whoever still waits for it
  g.answers = () => { g.dead = {}; for (const answer of g.held.splice(0)) answer(); };
  const fetch = (url, init) => new Promise((ok, no) => { const u = new URL(url), n = Number(/seat(\d)/.exec(u.href)[1]), d = g.dead[n]; g.asks.push([n, u.pathname]);
    if (init && init.signal) init.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true });
    const answer = () => { const nonce = u.searchParams.get('nonce'); later(() => ok(new Response(u.pathname === '/hosting/ready' ? JSON.stringify({ round: R, nonce, node: KEY[n - 1], client: g.client || CL }) : `seat${n}`)), 2 * SPEED); };
    if (d === 'silent') { g.held.push(answer); return; } if (d === 'refused') { no(new TypeError('Failed to fetch')); return; } if (d) { ok(new Response('bad gateway', { status: 502 })); return; }
    answer(); });
  const fast = (f, ms) => { if (g.over) return 0; const t = later(f, ms * SPEED / 100); g.timers.push(t); return t; }, mono = { now: () => CLOCK.t * 100 / SPEED };
  const W = { fetch, sessionStorage: { getItem: () => null }, addEventListener: (t, f) => { g.on[t] = f; }, document: { getElementById: () => ({ set textContent(t) { g.said = t; } }) }, console: { log() {} }, URL, TextEncoder, TextDecoder, Uint8Array, Promise, JSON, AbortController,
    atob, btoa, crypto, performance: mono, setTimeout: fast, clearTimeout: cancel, location: { origin: 'https://seat1.example', href: 'https://seat1.example/play/' + R, pathname: '/play/' + R, hash, assign: (u) => g.went.push(u), reload: () => { g.reloads++; } } };
  W.window = W; W.globalThis = W; runInNewContext(GUARD, W); g.G = W.ARENA_OPR_GUARD; g.W = W; g.end = () => { g.over = true; g.timers.forEach(cancel); };
  return g;
}
const handed = (u) => JSON.parse(Buffer.from(u.split('#arena-handoff=')[1], 'base64url').toString('utf8'));
for (const how of ['proxy', 'refused', 'silent']) test(`#6084 the hoster dies while the scripts load (${how}): the tab goes to the next node with the same handoff, once`, async () => {
  const g = guarded({ dead: { 1: how, 2: how } }); if (how !== 'silent') g.on.error({ target: { tagName: 'SCRIPT' } });
  await until(() => g.went.length, 4000, 'the move'); await sleep(60); assert.equal(g.went.length, 1); assert.match(g.went[0], new RegExp(`^https://seat3\\.example/play/${R}#`));
  assert.deepEqual(handed(g.went[0]), { ...H, hoster: KEY[2], rank: 3 }); g.end();
});
test('#6084 a slow load at a node that answers is not left; nor is one that came through; an image that fails is no script', async () => {
  const g = guarded(); g.on.error({ target: { tagName: 'IMG' } }); await sleep(250); assert.deepEqual(g.went, []); g.G.up(); g.dead[1] = 'refused'; await sleep(150); assert.deepEqual(g.went, []); assert.equal(g.G.leaving(), false); g.end();
});
test('#6084 a line so busy that no node answers in time: nothing is left, and the load is waited for; the same when the node answers again', async () => {
  const g = guarded({ dead: { 1: 'silent', 2: 'silent', 3: 'silent' } }); await sleep(260); assert.deepEqual(g.went, []);
  assert.equal(g.G.leaving(), true, 'the looking has begun'); for (const n of [1, 2, 3]) assert.ok(g.asks.some((x) => x[0] === n), `node ${n} was asked`);
  const asked = g.asks.length; g.answers(); await sleep(200); assert.deepEqual(g.went, []); assert.equal(g.G.leaving(), false);
  assert.ok(g.asks.slice(asked).some((x) => x[0] === 1), 'the load is watched again'); g.end();
});
test('#6084 no other node stands: asked again until one does; a node with another client is none', async () => {
  const g = guarded({ dead: { 1: 'proxy', 2: 'proxy', 3: 'proxy' } }); g.on.error({ target: { tagName: 'SCRIPT' } }); await sleep(80); assert.deepEqual(g.went, []); g.client = '99'.repeat(32); g.dead = { 1: 'proxy' }; await sleep(80); assert.deepEqual(g.went, []);
  // either of the two that stand now: the guard asks seat 2, then seat 3, and takes the first that answers with the right client - turned right between the two
  // answers, that is seat 3 (measured: 5 of 5 each way; red once under load)
  g.client = CL; await until(() => g.went.length, 3000, 'the move'); assert.match(g.went[0], /seat[23]/); g.end();
});
test('#6084 starting over: this page again when its node answers, else the next node', async () => {
  const a = guarded(); a.G.up(); assert.equal((await a.G.startOver('the round could not be read')).ok, true); assert.equal(a.reloads, 1); assert.deepEqual(a.went, []); a.end();
  const b = guarded({ dead: { 1: 'proxy' } }); b.G.up(); await b.G.startOver('x'); assert.equal(b.reloads, 0); assert.match(b.went[0], /seat2/); b.end();
});
test('#6084 seats behind one host: each is read at its own path, and none of them can host', async () => {
  const C2 = [...H.committee, { node: '4'.repeat(64), endpoint: 'wss://shared.example/seat4' }], G = guarded({ hash: frag({ ...H, committee: C2 }) }); G.dead = { 1: 'refused', 2: 'refused', 3: 'refused' };
  const real = G.asks; const r = await G.W.fetch('https://seat1.example/round?id=' + R, {}).then((x) => x.text(), (e) => e.message); assert.equal(r, 'seat4'); assert.deepEqual(real.at(-1), [4, '/seat4/round']);
  assert.deepEqual([...G.G.ranksAfter({ ...H, committee: C2 })].map((x) => x.rank), [2, 3]); G.end();
});
test('#6084 the round\'s contract: a silent first seat costs a moment, not the library\'s 30 s; every other read is left alone', async () => {
  const g = guarded({ dead: { 1: 'silent' } }), ask = async (p) => { const r = await g.W.fetch('https://seat1.example' + p, {}); return [r.status, await r.text()]; };
  assert.deepEqual(await ask('/round?id=' + R), [200, 'seat2']); assert.deepEqual(await ask('/series-template?id=' + R), [200, 'seat2']);
  g.dead = { 1: 'proxy' }; assert.deepEqual(await ask('/round?id=' + R), [200, 'seat2']); assert.deepEqual(await ask('/entry?id=1'), [502, 'bad gateway']);
  g.dead = { 1: 'proxy', 2: 'proxy', 3: 'proxy' }; assert.deepEqual(await ask('/round?id=' + R), [502, 'bad gateway']);
  g.dead = { 1: 'refused', 2: 'refused', 3: 'refused' }; await assert.rejects(ask('/round?id=' + R), /Failed to fetch/); g.end();
});

run('#6083 the hosting seat names its neighbour\'s key over a level of its own and another seat is silent: five seats name the level, the run starts and counts', {}, async (w) => {
  w.names = { 1: 2 }; w.dead[7] = 'silent'; const p = w.load();
  await until(() => p.did('level') || p.O().stopped, 20000, 'the level'); assert.equal(p.O().stopped, undefined, String(p.O().stopped));
  await finished(p, 'the run'); assert.ok(p.O().result.receipts >= 5, `held by ${p.O().result.receipts}`);
});

run('#6083 the device is ten minutes behind and the seats\' time comes while the entry is being read: the 25 s of looking are not over by it', { leadMs: 40000 }, async (w) => {
  w.noEntry = true; const p = w.load({ skew: -600_000, timeFails: 1 });
  await sleep(8000 / 6); w.noEntry = false;   // the entry is at the seats eight seconds (of the page's clock) after the load
  await until(() => p.did('level') || p.O().stopped, 20000, 'the level'); assert.equal(p.O().stopped, undefined, String(p.O().stopped));
});

test('#6083 the clock is set a minute on while the next node is looked for: the looking is not over by it', async () => {
  const g = guarded({ dead: { 1: 'proxy', 2: 'proxy', 3: 'proxy' } }); g.on.error({ target: { tagName: 'SCRIPT' } });
  await sleep(80); runInNewContext('{ const real = Date.now; Date.now = () => real() + 61000; }', g.W); await sleep(80);
  g.dead = { 1: 'proxy' }; await until(() => g.went.length, 3000, 'the move'); assert.match(g.went[0], /seat2/); g.end();
});
