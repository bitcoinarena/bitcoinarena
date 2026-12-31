// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7557, the owner 2026-12-24: "Why do we wait the first time and then a second time?" The numbers behind the one wait: when the lobby leaves for the game, what the browser may load
// again, how much time a stake needs, and a round whose seats are seated before their list says so. The screen itself: loading-screen-6128.test.js; the wait: hoster-wait-6734.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hostedLeaveAtMs, hostedEntryLead, HOSTED_FULL_RUN_LEAD_MS } from '../src/handoff.js';
import { entryOpenUntilMs, isLateJoinRound, lateJoinTick } from '../src/late-join.js';
import { loadRound } from '../src/game-prefetch.js';
import { rowMayBeSeated, roundSeatedNow, rowAsSeated, lobbyRowNotOffered } from '../src/lobby.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const hex = (c) => c.repeat(64);

test('when he goes: 35 s before a start whose first mark counts for 15 s more, earlier where the files may load again, at once where nobody knows', () => {
  const at = (againMs, deadline = 15000) => hostedLeaveAtMs({ startMs: 200000, startByMs: 200000 + deadline, againMs });
  assert.equal(at(0), 165000); assert.equal(at(0, 20000), 170000); assert.equal(at(0, 60000), 170000, 'never later than 30 s before the start');
  assert.equal(at(4000), 165000); assert.equal(at(20000), 145000); assert.equal(at(60000), 85000);
  for (const no of [null, undefined, NaN]) assert.equal(at(no), -Infinity);
});
test('the time a stake needs is never less than it was, and more where the files may load again', () => {
  const lead = (againMs, coming = false) => hostedEntryLead({ stakeSats: 100, coming, againMs });
  assert.deepEqual([lead(0), lead(0, true), lead(5000), lead(5000, true)], [45000, 80000, 45000, 80000]); assert.deepEqual([lead(18000), lead(18000, true)], [62000, 97000]);
  assert.equal(hostedEntryLead({ stakeSats: 0, againMs: 60000 }), 0);
});
// kanban #7606: a round was taken until shortly before its start, and the join then entered 30 s from the tap: the first seconds of the run were gone.
// The close the page counts to is the one of its listed row (entryOpenUntilMs: 32 s after the start), not the contract's 45 s
test('where a whole run is asked for, a round that has the lead is entered at its start: no second of the run is gone', () => {
  const start = 1800000000000, round = { seriesId: new Uint8Array(32), startTimeMs: BigInt(start), entryCloseMs: BigInt(start + 45000) };
  assert.ok(isLateJoinRound(round), 'the round takes late joins');
  const close = entryOpenUntilMs(round), lead = hostedEntryLead({ stakeSats: 100, fullRun: true });
  assert.equal(close, start + 32000);
  let taken = 0;
  for (let now = start - 200000; now <= start + 45000; now += 1000) {
    if (close - now < lead) continue;
    taken += 1; assert.equal(lateJoinTick(round, now + 5000, 30000).joinTick, 0, `${(start - now) / 1000} s before the start`);
  }
  assert.equal(taken, 166, 'every round 35 s or more before its start is still taken');
  assert.equal(HOSTED_FULL_RUN_LEAD_MS, 67000); assert.equal(lead, 67000);
  assert.equal(hostedEntryLead({ stakeSats: 100, fullRun: true, coming: true }), 80000);
  assert.equal(hostedEntryLead({ stakeSats: 100, fullRun: true, againMs: 60000 }), 125000);
  assert.equal(hostedEntryLead({ stakeSats: 0, fullRun: true, againMs: 60000 }), 0);
});

const G = hex('1'), asset = (c) => `/asset/${hex(c)}`, SEAT = 'https://s';
const HTML = `<script src="${asset('a')}"></script><script>const C={"build":{"loader":"${asset('c')}","framework":"${asset('d')}","code":"${asset('e')}","data":"${asset('f')}"}}</script>`;
async function load({ keeps, ms = 40, againMs = 40 }) {
  const had = new Set(), fetcher = async (url, i = {}) => { if (url.includes('/hosting/')) return new Response(HTML); if (i.method === 'HEAD') return new Response(null); if (!(keeps && had.has(url))) await new Promise((ok) => setTimeout(ok, ms)); had.add(url); return new Response(new Uint8Array(4)); };
  const st = loadRound({ right: null, roundId: 'r', gameId: G, here: SEAT, hosters: async () => [{ origin: SEAT }], fetcher, rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), againMs }); await st.promise; return st;
}
test('what the newest whole read took is what the game\'s page may need: the second one where there was one, never nothing, and the same for the rounds after it', async () => {
  const kept = await load({ keeps: true }); assert.equal(kept.ready, true); assert.notEqual(kept.keptMs, undefined); assert.ok(kept.againMs >= 1 && kept.againMs < 60, `${kept.againMs}`);
  for (const keeps of [true, false]) { const st = await load({ keeps, againMs: 20000 }); assert.equal(st.ready, true); assert.equal(st.keptMs, undefined, 'a quick load is not read again'); assert.ok(st.againMs >= 185 && st.againMs < 2000, `${st.againMs}`); }
});

test('the critic\'s case: nothing is kept, the first load stalled, the second read came over the line inside the check\'s time - it is not taken for the browser\'s store', async () => {
  let reads = 0; const fetcher = async (url, i = {}) => { if (url.includes('/hosting/')) return new Response(HTML); if (i.method === 'HEAD') return new Response(null); reads += 1; await new Promise((ok) => setTimeout(ok, reads === 1 ? 160 : 25)); return new Response(new Uint8Array(4)); };
  const o = { gameId: G, here: SEAT, hosters: async () => [{ origin: SEAT }], fetcher, rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), againMs: 260 };
  const st = loadRound({ right: null, roundId: 'r', ...o }); await st.promise; assert.equal(st.ready, true); assert.notEqual(st.keptMs, undefined, 'it was read again'); assert.ok(st.againMs >= 140 && st.againMs < 260, `${st.againMs}`);
  const two = loadRound({ right: null, roundId: 'r2', ...o }); await two.promise; assert.equal(two.againMs, st.againMs, 'kept with the load');
});

test('a node of another site finds nothing of what the lobby loaded: the whole load over the line counts, also when the read again was quick; from the store alone, nobody knows how long', async () => {
  const run = async ({ at = ['https://a.net.x.org'], top, body = 4, ms = 40 } = {}) => { const had = new Set(), here = 'https://a.net.x.org';
    const fetcher = async (url, i = {}) => { if (url.includes('/hosting/')) return new Response(HTML); if (i.method === 'HEAD') return new Response(null); if (!had.has(url) && ms) await new Promise((ok) => setTimeout(ok, ms)); had.add(url); return new Response(new Uint8Array(body)); };
    const st = loadRound({ right: null, roundId: 'r', gameId: G, here, ...(top === undefined ? {} : { top }), hosters: async () => at.map((origin) => ({ origin })), fetcher, rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), againMs: 60 }); await st.promise; assert.equal(st.ready, true); return st.againMs; };
  // five files of the first load are each `ms` late: 200 ms of them, so 185 leaves each timer its early millisecond and no four of the five reach it (kanban #7750)
  assert.ok(await run() < 60, 'the same host'); assert.ok(await run({ at: ['https://a.net.x.org', 'https://b.net.x.org'] }) < 60, 'one site');
  assert.ok(await run({ at: ['https://a.net.x.org', 'https://b.example'] }) >= 185, 'one node of the round is elsewhere'); assert.ok(await run({ top: '' }) >= 185, 'the lobby is a frame of another page');
  assert.equal(await run({ at: ['https://b.example'], body: 5e6, ms: 0 }), null, 'quicker than a line: it came from the store');
});

test('a load that stood still or slept takes no longer than its bytes did', async () => {
  let t = 0; const fetcher = async (url, i = {}) => { if (url.includes('/hosting/')) return new Response(HTML); if (i.method === 'HEAD') return new Response(null); let n = 0; const big = url.endsWith(hex('f'));
    return new Response(new ReadableStream({ pull(c) { if (n++ === 10) { c.close(); return; } t += big && n === 5 ? 600000 : 100; c.enqueue(new Uint8Array(1000)); } }, { highWaterMark: 0 })); };
  const st = loadRound({ right: null, roundId: 'r', gameId: G, here: 'https://a.net.x.org', hosters: async () => [{ origin: 'https://b.example' }], fetcher, now: () => t, rounds: new Map(), loads: new Map(), unkept: new Map(), known: new Map(), againMs: 1e9 }); await st.promise;
  assert.equal(st.ready, true); assert.ok(st.againMs >= 6000 && st.againMs <= 8500, `${st.againMs} ms of 60 s x 10 asleep and 6 s of bytes`);
});

// ---- a round its seats seated since their list was signed

const T = 1800000000000, ID = hex('b');
const row = (more = {}) => ({ id: ID, free: false, phase: 'open', needed: 5, signerNodesAgree: 7, joinable: false, seating: { state: 'pending' }, entryCloseMs: T + 152000, contract: { startTimeMs: BigInt(T + 120000) },
  said: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ key: 'k' + n, node: `https://n${n}/`, counts: true, committee: { drawn: true, seated: { game: false, settlement: false } } })), ...more });
test('its seats are asked from the close of its seating on, 120 s before the start, and only where the seating alone holds it back', () => {
  assert.equal(rowMayBeSeated(row(), T - 1), false); assert.equal(rowMayBeSeated(row(), T), true); assert.equal(rowMayBeSeated(row(), T + 152000), false);
  for (const no of [{ free: true }, { phase: 'pending' }, { signerNodesAgree: 4 }, { seating: null }, { seating: { state: 'named' } }, { seating: { state: 'equivocated' } }]) assert.equal(rowMayBeSeated(row(no), T), false, JSON.stringify(no));
});
test('as many seats as the round needs must hold both certificates; a silent one holds nobody up', async () => {
  const ask = (holds, more) => { const asked = []; return roundSeatedNow(row(more), { ms: 300, fetcher: (u, o) => { asked.push(u); const n = Number(/n(\d)/.exec(u)[1]), role = /role=(\w+)/.exec(u)[1], h = holds(n, role);
    return h === null ? new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('late')))) : Promise.resolve(h ? new Response(JSON.stringify({ cert: 'ab', index: 0 })) : new Response('no seating certificate', { status: 404 })); } }).then((yes) => ({ yes, asked })); };
  const all = await ask(() => true); assert.equal(all.yes, true); assert.equal(all.asked.length, 14); assert.equal(all.asked[0], `https://n1/seating?round=${ID}&role=game`);
  assert.equal((await ask((n) => n <= 4)).yes, false, 'four of the five it needs: an entry the others refuse'); assert.equal((await ask((n) => n <= 5)).yes, true);
  assert.equal((await ask((n, role) => role === 'game')).yes, false, 'the settlement role has none yet');
  const t0 = Date.now(); assert.equal((await ask((n) => (n > 5 ? null : true))).yes, true); assert.ok(Date.now() - t0 < 200); assert.equal((await ask((n) => (n > 4 ? null : true))).yes, false);
  assert.equal((await ask(() => true, { said: row().said.map((c, i) => ({ ...c, counts: i < 4 })) })).yes, false, 'only the seats whose word counts');
});
test('the lobby offers such a round as its next list would, and takes it back if that list names two seatings', () => {
  const at = PAGE.indexOf('        const drawable = (r) => {'), src = PAGE.slice(at, PAGE.indexOf('        // A PAID ROUND THIS WALLET CAN ENTER', at)); assert.ok(at > 0);
  const run = (r, now, seated) => new Function('ARENACLIENT', 'window', 'got', 'now', `const unoffered = new Map(); let got2 = null; ${src}; return { rows: got.rows.filter(drawable), held: [...unoffered.values()] };`)({ lobbyRowNotOffered, rowMayBeSeated, rowAsSeated }, seated ? { ARENA_SEATED_NOW: new Set([ID]) } : {}, { rows: [r] }, now);
  const held = run(row(), T, false); assert.equal(held.rows.length, 0); assert.equal(held.held[0].why, 'not seated'); assert.equal(held.held[0].row.id, ID);
  const taken = run(row(), T, true); assert.equal(taken.rows.length, 1); assert.equal(taken.rows[0].joinable, true); assert.equal(taken.rows[0].seating.state, 'named');
  assert.equal(run(row({ seating: { state: 'equivocated' } }), T, true).rows.length, 0);
});
