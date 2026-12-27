// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, live 2026-12-22 15:30Z: an Orange Pill Run tap spent 1.86 s in its join - 0.48 s in the day's board, read after the tap, and 0.71 s waiting for the last of 14 nodes to
// take the entry while the round's own seats held it after 0.1 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { joinsOf, roundSeatsOf } from '../src/client.js';
import * as D from '../src/day-entry.js';
import { dayEntryFits } from '../../arena-protocol/src/day-round.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms)), key = (i) => String(i).padStart(2, '0').repeat(32), at = (i) => `https://s${i}`;
const seven = [1, 2, 3, 4, 5, 6, 7], rows = seven.map((i) => ({ node: key(i), origin: at(i), endpoint: at(i) + '/' }));
const run = async ({ peers, slow = {}, no = [], ...o }) => { const t = Date.now(); const out = await joinsOf({ peers, graceMs: 200, joinOn: (b) => later(slow[b] ?? 5, { base: b, ok: !no.includes(b) }), seats: roundSeatsOf(rows, [seven.map(key), seven.map(key)]), homeSeat: key(1), ...o }); return { out, ms: Date.now() - t }; };

test('five of the round\'s seven seats hold a free entry: nobody else is waited for, and the others are still asked', async () => {
  const peers = [2, 3, 4, 5, 6, 7, 8, 9].map(at), r = await run({ peers, slow: { [at(6)]: 600, [at(9)]: 600 } }); assert.ok(r.ms < 100, `${r.ms} ms`); assert.equal(r.out.roundHolds, true); assert.equal(r.out[4].pending, true); await later(650); assert.equal(r.out[4].ok, true);
});
test('nodes outside the round and a seat\'s second address do not count for it', async () => {
  // home s1, its own public address s1 again, s2, s3, s4 and three strangers: four seats of the round
  const peers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(at), r = await run({ peers, slow: { [at(5)]: 90, [at(6)]: 600, [at(7)]: 600 } }); assert.ok(r.ms >= 85 && r.ms < 190, `${r.ms} ms: until the fifth seat`); assert.equal(r.out.roundHolds, true);
  const q = await run({ peers, slow: { [at(6)]: 600, [at(7)]: 600 }, no: [at(5)] }); assert.ok(q.ms >= 195, `${q.ms} ms: four seats alone wait as before`); assert.equal(q.out.roundHolds, false);
});
test('two committees: both must hold it; an unknown one or none leaves the old rule; a paid entry keeps its own number', async () => {
  const other = [1, 2, 3, 4, 8, 9, 10].map(key), all = [...rows, ...[8, 9, 10].map((i) => ({ node: key(i), origin: at(i), endpoint: null }))], peers = [2, 3, 4, 5, 8].map(at);
  const r = await run({ peers, slow: { [at(8)]: 80 }, seats: roundSeatsOf(all, [seven.map(key), other]) }); assert.ok(r.ms >= 75, `${r.ms} ms`);
  assert.equal(roundSeatsOf(rows, [seven.map(key), []]), null); assert.equal(roundSeatsOf(rows, null), null); assert.deepEqual(roundSeatsOf(rows.slice(0, 2), [[key(1), key(2)]]).map((c) => c.need), [2]);
  const n = await run({ peers: [2, 3, 4, 5, 6, 7].map(at), slow: { [at(7)]: 600 }, seats: null }); assert.ok(n.ms >= 195);
  const p = await run({ peers: [2, 3, 4, 5, 6, 7].map(at), slow: { [at(7)]: 150 }, needed: 7 }); assert.ok(p.ms >= 145, 'a paid one waits for its seven');
});
test('the refusals of a seat that knows a newer run, in its own words', () => {
  const day = { startMs: 0n, entryOpenMs: 0n, entryCloseMs: 86400000n, attempts: 3, runTicks: 7200 }, why = (held, entry) => dayEntryFits({ day, entry, held, nowMs: 1000 }).why;
  assert.equal(D.dayBoardStale('the node refused the entry: ' + why([{ attempt: 0, joinTick: 0 }], { attempt: 0, joinTick: 9000 })), true); assert.equal(D.dayBoardStale(why([{ attempt: 0, joinTick: 8000 }], { attempt: 1, joinTick: 9000 })), true);
  assert.equal(D.dayBoardStale(why([0, 1, 2].map((attempt) => ({ attempt, joinTick: 0 })), { attempt: 1, joinTick: 9000 })), true); assert.equal(D.dayBoardStale(why([], { attempt: 0, joinTick: 0 }) || ''), false); assert.equal(D.dayBoardStale(null), false);
});

// ---- the page's own join
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), R = 'cd'.repeat(32), G = 'ef'.repeat(32), ME = 'aa'.repeat(32);
function join({ taken = [], seatSays = () => null, peerSays = () => [] } = {}) {
  const a = PAGE.indexOf('    const dayBoardsKept = new Map();'), b = PAGE.indexOf('    // LOOKING (kanban #3978', a); assert.ok(a > 0 && b > a);
  const START = Date.now() - 5 * 3600000, iso = (x) => new Date(x).toISOString(), day = { entryOpen: iso(START), entryClose: iso(START + 86000000), attempts: 5, runTicks: 7200 }, nodes = seven.map(at);
  const w = { reads: 0, joined: [], clients: [], now: Date.now(), console: { log() {}, warn() {}, error() {} }, AbortSignal, setTimeout, clearTimeout, URL, location: { hostname: 'x' }, Date: Object.assign(function D2() {}, { now: () => w.now, parse: Date.parse }) };
  w.fetch = async (url) => { w.reads++; const i = seven.find((x) => url.startsWith(at(x) + '/')); return { ok: true, json: async () => ({ node: key(i), level: { seed: 1 }, day, runs: taken.map((attempt) => ({ player: ME, attempt, joinTick: 0 })) }) }; };
  w.window = w; Object.assign(w, { ARENA_ROUND: { gameId: fromHex(G), gameVerifySlots: 7, startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 86000000), nodes: [] }, ARENA_CHAIN: { headers: [], bonds: [] }, ARENA_ENTRY: { playerPubkey: fromHex(ME) }, ARENA_ROW_NODES: () => nodes,
    ARENA_GAMES_FULL: [{ id: G, manifest: { duty: [{ kind: 4 }], clients: ['11'.repeat(32)] } }], ARENA_HOSTED_SESSION_KEY: async () => ({ priv: {}, pub: new Uint8Array(32).fill(3), pkcs8Hex: '00' }), ARENA_HOSTED_COMMITTEE: async () => rows, ARENA_HOSTERS_OF: () => rows, ARENA_HANDOFF: async (x) => ({ ok: true, x }),
    prepRound: () => ({ signer: Promise.resolve({ signerNodes: seven.map((i) => fromHex(key(i))) }) }),
    ARENACLIENT: { toHex, fromHex, ...D, readDayBoards: D.readDayBoards, roundSeatsOf, handoffStartByMs: () => 0, entryId: () => new Uint8Array(32).fill(5),
      Client: { at: async () => { const c = { peerJoins: [], openRound: async () => {}, join: async (e) => { w.joined.push(e.attempt); const no = seatSays(e); if (no) throw new Error('the node refused the entry: ' + no); c.peerJoins = peerSays(e); c.peerJoins.roundHolds = c.peerJoins.filter((j) => j.ok).length + 1 >= 5; } }; w.clients.push(c); return c; } } } });
  vm.createContext(w); vm.runInContext(PAGE.slice(a, b), w); w.taken = taken; w.ahead = () => w.ARENA_DAY_BOARD_AHEAD(R, w.ARENA_ROUND, nodes, async (u) => (await w.fetch(u)).json()); return w;
}
const settle = () => later(5);
test('the board read ahead is the entry\'s: nothing of the day is asked after the tap, and the round\'s seats alone are waited for', async () => {
  const w = join({ taken: [0] }); w.ahead(); w.ahead(); await settle(); assert.equal(w.reads, 4, 'four seats, once'); await w.ARENA_HOSTED_GO(R); assert.equal(w.reads, 4); assert.deepEqual(w.joined, [1]); assert.equal(JSON.stringify(w.clients[0].roundSeats.map((c) => [c.need, c.of.length])), '[[5,7],[5,7]]');
  await w.ARENA_HOSTED_GO(R); assert.equal(w.reads, 11, 'one entry uses it, the next asks all seats');
});
test('no board ahead, one still on its way, or one older than half an hour: read at the entry as before', async () => {
  const w = join(); await w.ARENA_HOSTED_GO(R); assert.equal(w.reads, 7); w.ahead(); await settle(); assert.equal(w.reads, 11); w.now += 1800001; await w.ARENA_HOSTED_GO(R); assert.equal(w.reads, 18); w.ahead(); await w.ARENA_HOSTED_GO(R); assert.ok(w.reads >= 25, String(w.reads)); assert.equal(w.joined.length, 3);
});
test('another tab played since: the seats refuse, the board is read again and the next attempt is entered, once', async () => {
  const taken = [], w = join({ taken, seatSays: (e) => (e.attempt === 0 ? 'that player already holds attempt 0 of this day round' : null) }); w.ahead(); await settle(); taken.push(0); await w.ARENA_HOSTED_GO(R); assert.deepEqual(w.joined, [0, 1]);
  const v = join({ seatSays: () => 'that player already holds attempt 0 of this day round' }); v.ahead(); await settle(); await assert.rejects(v.ARENA_HOSTED_GO(R), /already holds/); assert.deepEqual(v.joined, [0, 0], 'a refusal of a fresh board is said');
});
test('the home seat took it and too few others: made again; five seats hold it: it stands', async () => {
  const says = (n) => (e) => [2, 3, 4, 5, 6, 7].map((i, x) => ({ base: at(i), ok: e.attempt > 0 || x < n, why: 'that player already holds attempt 0 of this day round' }));
  const few = [], w = join({ taken: few, peerSays: says(2) }); w.ahead(); await settle(); few.push(0); await w.ARENA_HOSTED_GO(R); assert.deepEqual(w.joined, [0, 1]); const v = join({ peerSays: says(4) }); v.ahead(); await settle(); await v.ARENA_HOSTED_GO(R); assert.deepEqual(v.joined, [0]);
});
test('ahead: one seat after the other, four of seven, a silent or levelless one passed over; too few: nothing is kept', async () => {
  const asked = [], ok = (i, more = {}) => ({ node: key(i), level: { seed: 1 }, runs: [], ...more }), of = (says) => ({ seats: seven.map(at), roundIdHex: R, need: 4, read: async (u) => { asked.push(u); const i = seven.find((x) => u.startsWith(at(x) + '/')); return says(i); } });
  assert.equal((await D.dayBoardsAhead(of((i) => ok(i)))).boards.length, 4); assert.equal(asked.length, 4); asked.length = 0;
  assert.equal((await D.dayBoardsAhead(of((i) => (i === 1 ? null : i === 2 ? ok(2, { level: null }) : i === 4 ? ok(3) : ok(i))))).boards.length, 4); assert.equal(asked.length, 7);
  assert.equal(await D.dayBoardsAhead(of((i) => (i < 5 ? null : ok(i)))), null);
});
