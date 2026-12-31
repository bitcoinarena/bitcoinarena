// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A JOIN THAT GAVE UP ON ITS OWN SEATED ENTRY (kanban #5858, #5112 diagnosis 2026-12-19 comment 16963, round 6997a90c): B's hosted stake was
// asked at 23:36:51Z; its entry was stored and locked on the seats at 23:37:26-30Z, certified and won. The confirmation (confirmJoin in
// index.html) said "no seat took the entry in 90 s" at 23:38:21Z; the game asked again and every seat answered "that round already seats ...
// 2 players" - "not entered", and B never saw the win. After a timeout or a "round full" answer the page looks its own entries up on the seats
// (ARENACLIENT.ownEntrySeated) and finishes as entered when one is held by two addresses; the 90 s are counted from the join, not the lobby.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ownEntrySeated, joinSaidRoundFull } from '../src/page-lock.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'cd'.repeat(32), G = 'ef'.repeat(32);
const E1 = 'e1'.repeat(32), E2 = 'e2'.repeat(32);
const NODES = ['https://seats.example/guardian-1', 'https://seats.example/guardian-2', 'https://seats.example/guardian-3'];
const FULL = 'that round already seats game "Rock Paper Scissors"\'s 2 players';

// the confirmation acts (from their comment to openMoney), run as order-replace-after-cancel-5410.test.js runs them; the lobby's join and the
// seats' GET /entry?id= are the test's; the clock can be moved on (`skip`) so 90 s pass in a moment
function acts({ heldBy = {}, lobbyLate = false } = {}) {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a > 0 && b > a, 'index.html has no confirmJoin before openMoney');
  const loc = { pathname: '/', search: '' };
  let off = 0;
  const RealDate = Date;
  class FakeDate extends RealDate { static now() { return RealDate.now() + off; } }
  const asked = [];
  const fetcher = async (u) => {
    const m = /^(.*)\/entry\?id=([0-9a-f]{64})$/.exec(u);
    asked.push(u);
    if (!m) return new Response('no', { status: 404 });
    return (heldBy[m[2]] || []).includes(m[1]) ? new Response(new Uint8Array([1]), { status: 200 }) : new Response('this node holds no such entry', { status: 404 });
  };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} } };
  w.window = w;
  const joins = [];
  const rows = [{ id: R, joinable: true, stakeSats: 100 }];
  Object.assign(w, {
    location: loc, URLSearchParams, Date: FakeDate, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Object, JSON, String, Number, Array, Math,
    history: { state: null, replaceState: (s, t, u) => { const i = u.indexOf('?'); loc.search = i < 0 ? '' : u.slice(i); } },
    ARENACLIENT: { confirmOrderMost: () => 51, joinSaidRoundFull, ownEntrySeated: (o) => ownEntrySeated({ ...o, fetcher }) },
    openMoney: async () => ({ ok: true }),
    showTheLobbyIfOneWasNamed: async () => {
      w.ARENA_LOBBY_ACT = { join: (id, { press }) => { joins.push({ id, press }); return true; } };
      if (!lobbyLate) w.ARENA_LOBBY_ROWS = rows;
      return true;
    },
  });
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  // what index.html's asked-stake join does before its entry goes out: the entry is kept per round with the round's seats
  const made = (id) => { const m = w.ARENA_STAKE_MADE = w.ARENA_STAKE_MADE || {}; const r = m[R] = m[R] || { entries: [], nodes: [] }; r.entries.push(id); r.nodes = NODES.slice(); };
  return { w, joins, made, rows, asked, skip: (ms) => { off += ms; } };
}
const req = { kind: 'stake', round: R, stake: 100, session: '11'.repeat(32) };
const settle = (p, ms = 3000) => Promise.race([p, new Promise((r) => setTimeout(() => r({ pending: true }), ms))]);
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

test('#5858 timed out after 90 s, but its entry is held by the seats -> entered with that entry', async () => {
  const { w, joins, made, skip } = acts({ heldBy: { [E1]: [NODES[0], NODES[2]] } });
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick(); assert.equal(joins.length, 1); made(E1);
  skip(91000);   // the seats were slow and blind: no answer of the join within 90 s
  const r = await settle(got);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, result: { entry: E1 } });   // the page's objects are of the vm realm
});

test('#5858 asked again, the seats answer "round full", its first entry is seated -> entered with the first entry', async () => {
  const { w, joins, made } = acts({ heldBy: { [E1]: NODES.slice() } });
  made(E1);   // the first ask's entry (the confirmation gave up on it)
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick();
  // the second ask's join: the handout is refused by every seat, the table being full (index.html's put.ok false path)
  joins[0].press.seatsSaid = NODES.map((n) => n + ': ' + FULL).join('; ');
  joins[0].press.refused = '0 of the 2 seats needed to open this stake took the handout, so it could never be settled';
  const r = await settle(got);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, result: { entry: E1 } });   // the page's objects are of the vm realm
});

test('#5858 asked again, a new entry refused "round full" by the seats, the first one seated -> entered with the first entry', async () => {
  const { w, joins, made } = acts({ heldBy: { [E1]: NODES.slice() } });
  made(E1);
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick(); made(E2);
  joins[0].press.done = { ok: false, why: 'the seats refused the entry: ' + FULL };
  const r = await settle(got);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, result: { entry: E1 } });   // the page's objects are of the vm realm
});

test('#5858 "round full" and no own entry held -> still not entered, with the seats\' words', async () => {
  const { w, joins, made } = acts({ heldBy: {} });
  made(E1);
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick();
  joins[0].press.done = { ok: false, why: 'the seats refused the entry: ' + FULL };
  const r = await settle(got);
  assert.equal(r.ok, false);
  assert.match(r.why, /already seats/);
});

test('#5858 not on one seat\'s word: a timeout with one address holding the entry stays not entered', async () => {
  const { w, made, skip } = acts({ heldBy: { [E1]: [NODES[1]] } });
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick(); made(E1); skip(91000);
  const r = await settle(got);
  assert.equal(r.ok, false);
  assert.match(r.why, /no seat took the entry in 90 s/);
});

test('#5858 another refusal (not "round full") is not looked up and stays as said', async () => {
  const { w, joins, made, asked } = acts({ heldBy: { [E1]: NODES.slice() } });
  made(E1);
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick();
  joins[0].press.refused = 'the fees at this round could not be read: busy';
  const r = await settle(got);
  assert.equal(r.ok, false);
  assert.equal(asked.length, 0);
});

test('#5858 the 90 s are counted from the join, not from the lobby opening', async () => {
  const { w, joins, rows, skip } = acts({ lobbyLate: true });
  const got = w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 });
  await tick(100);
  skip(25000); w.ARENA_LOBBY_ROWS = rows;   // the lobby took 25 s to list the round
  await tick(400); assert.equal(joins.length, 1, 'the join started once the lobby listed the round');
  skip(70000);                              // 95 s since the ask, 70 s since the join
  await tick(400);
  joins[0].press.done = { ok: true, entry: E1 };
  const r = await settle(got);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, result: { entry: E1 } });   // the page's objects are of the vm realm
});

// a press reads its own record (kanban #7822): what another press or the page's own join says or gets meanwhile is not its answer
test('#7822 two asks for the same round: each is answered by its own join, whichever ends first', async () => {
  const { w, joins } = acts(), ask = () => settle(w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 }));
  const one = ask(); await tick(); const two = ask(); await tick(); assert.equal(joins.length, 2);
  w.ARENA_JOIN_REFUSED = 'another join says no'; joins[1].press.refused = 'its own no'; const second = await two;
  joins[0].press.done = { ok: true, entry: E1 };
  assert.deepEqual([(await one).result.entry, second.ok, second.why], [E1, false, 'its own no']);
});
test('#7822 the same choice asked twice is one join, and both hear its end', async () => {
  const { w, joins } = acts(), ask = () => settle(w.ARENA_CONFIRM_ACTS.stake(req, { round: R, game: G, index: 0 }));
  const one = ask(); await tick(); const join = w.ARENA_LOBBY_ACT.join; w.ARENA_LOBBY_ACT.join = (id, { press }) => { press.as = joins[0].press; return true; };
  const two = ask(); await tick(); w.ARENA_LOBBY_ACT.join = join; joins[0].press.done = { ok: true, entry: E1 };
  assert.deepEqual([(await one).ok, (await two).result.entry, joins.length], [true, E1, 1]);
});

test('#5858 joinSaidRoundFull reads the seats\' wording', () => {
  assert.equal(joinSaidRoundFull(FULL), true);
  assert.equal(joinSaidRoundFull('handout refused: that table is full'), true);
  assert.equal(joinSaidRoundFull('the entry closed before it went in'), false);
});
