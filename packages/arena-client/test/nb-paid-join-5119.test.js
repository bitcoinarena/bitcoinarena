// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NEXT BLOCK PAID: THE JOIN NEVER STARTED (kanban #5119, the daily playtest #5112 2026-12-14 19:1xZ, 2026-12-15 00:22Z and 04:15Z, page 7578ab14):
// a new wallet holds its 3,000 sat welcome in federation b18947f0, every paid Next Block round stakes into 337ae01a. The hosted lobby's Join asked
// #5118's ARENA_PAID_PICK, which joins a round that needs a move only when its entry closes later than the move (90 s until one is measured)
// + 20 s + 30 s "to the hoster" = 140 s. Next Block's paid rounds come every 90 s and are listed at most ~122 s before their close - no round
// ever fitted, so every tap ended in "No round of this stake closes late enough yet - nothing was moved" (measured 04:26:24Z, round e2b15c58,
// 67 s left), and paint() wiped that line within a second: the card showed nothing, the play page never opened. The move made ahead in the lobby
// (ARENA_PREPARE_FUNDS) never ran either: "no seat of the round's committee (nor one this site names) to exchange at" every minute - it handed
// the exchange no committee, and daily.json (the site's own seats) is gone, so it had no seat to hand notes to.
// Now: (1) no round fits: the round of the stake that closes last is joined and the move starts (a miss goes on to the next table with the money
// moved, moveOnIfMissed); the stake confirmation does not refuse such a round; (2) a game entered in the lobby (Next Block) counts no lead to
// the hoster; (3) the card keeps its line; (4) the move made ahead hands the exchange the round's drawn committee, as the join does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const A = 'b1'.repeat(32), B = '33'.repeat(32), G = 'ef'.repeat(32);
const u8 = (hex) => Uint8Array.from(hex.match(/../g).map((x) => parseInt(x, 16)));
const row = (id, fed, closeInMs, now, stakeSats = 100, free = false) => ({ id: id.repeat(64 / id.length), joinable: true, free, stakeSats, entryCloseMs: now + closeInMs,
  contract: { federationId: u8(fed), gameId: u8(G), stakeMsat: String(stakeSats * 1000) } });

function choiceBlock(extra = {}) {
  const a = PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118');
  const b = PAGE.indexOf('    // A STAKE AND AN ORDER ASKED FROM A HOSTED ROUND', a);
  assert.ok(a > 0 && b > a);
  const store = new Map();
  const w = { console: { log() {}, warn() {}, error() {} }, Date, Math, Number, String, BigInt, Array, Object, JSON, Map, Set };
  w.window = w;
  w.ARENA_BROWSER_STORE = () => ({ getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) });
  w.ARENACLIENT = { inviteNamesFederation: (inv, fid) => String(inv).startsWith('inv:' + fid), rememberedInvite: () => null };
  Object.assign(w, extra);
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return w;
}

test('#5119 (1) no round of the stake fits the move: the one that closes last is joined and the move starts, said plainly', () => {
  const now = 1797308784000;   // 04:26:24Z, when the playtest tapped e2b15c58 (67 s left; the next paid round listed closed 157 s on at most)
  const w = choiceBlock();
  const rows = [row('e2', B, 67000, now), row('47', B, 122000, now), row('f1', B, 67000, now, 0, true)];
  const c = w.ARENA_PAID_CHOICE({ rows, parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 50000, wanted: rows[0].id });
  assert.equal(c.id, rows[1].id, 'the paid round of the stake that closes last, not none');
  assert.equal(c.move, true);
  assert.equal(c.fallback, true);
  assert.match(c.why, /federation b1b1b1b1/);
  assert.match(c.why, /round 47474747, its entry closes in 122 s/);
  assert.doesNotMatch(c.why, /nothing was moved/);
  // the wanted round is that last one itself: it is joined as it is
  const one = w.ARENA_PAID_CHOICE({ rows: [rows[0]], parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 50000, wanted: rows[0].id });
  assert.deepEqual([one.id, one.move, one.swapped, one.fallback], [rows[0].id, true, false, true]);
  // a round that fits is still taken before the fallback (#5118 unchanged)
  const fit = w.ARENA_PAID_CHOICE({ rows: [...rows, row('cc', B, 183000, now)], parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 50000, wanted: rows[0].id });
  assert.deepEqual([fit.id, fit.fallback], ['cc'.repeat(32), undefined]);
});

test('#5119 (1) the stake confirmation does not refuse a round when no round of its stake fits better', async () => {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  assert.ok(a < PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118') && PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118') < b, 'the acts run with the #5118 choice');
  const now = Date.now();
  const rows = [row('34', B, 60000, now), row('cc', B, 100000, now)];
  const joined = [];
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} }, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    Object, JSON, String, Number, Array, Math, BigInt, Map, Set, URLSearchParams, location: { pathname: '/', search: '' },
    history: { state: null, replaceState() {} }, openMoney: async () => ({ ok: true }), showTheLobbyIfOneWasNamed: async () => true,
    ARENA_BROWSER_STORE: () => ({ getItem: () => null, setItem() {} }),
    ARENACLIENT: { confirmOrderMost: () => 100, lobbyStakeSats: () => 100, inviteNamesFederation: () => false, rememberedInvite: () => null },
    ARENA_LOBBY_ROWS: rows, ARENA_WALLET_BALANCE: { parts: [{ federation: A, sats: 3000 }] },
    ARENA_LOBBY_ACT: { join: (id, { press }) => { joined.push(id); press.done = { ok: true, entry: 'e1' }; return true; } } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: rows[0].id, stake: 100, commit: true }, { round: rows[0].id, game: G, index: 0 });
  assert.deepEqual(joined, [rows[0].id], 'the confirmed round is joined: no round of its stake fits the move better');
  assert.equal(out.ok, true);
});

test('#5119 (2)(3) the hosted lobby: no lead to the hoster for a game entered here; the card keeps its line', () => {
  const hosted = PAGE.slice(PAGE.indexOf('function hostedGameLobby(game)'), PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;'));
  assert.match(hosted, /const entersInGame = !!\(ARENACLIENT\.handoffEntersInGame && ARENACLIENT\.handoffEntersInGame\(game\.manifest\)\)/);
  assert.match(hosted, /ARENA_PAID_PICK\(r\.id, \{ leadMs: entersInGame \? 30000 : 0 \}\)/, 'Next Block is entered in the lobby: no 30 s to the hoster before the stake');
  // kanban #5122: one card per kind (free or a stake) since the page picks the round - the line is kept per kind
  assert.match(hosted, /notes\.set\(stakeSats, fit\.why \|\| \(table && table\.moved\) \|\| ''\)/, 'the tap keeps its line per card');
  // kanban #5369: a kind whose join waits shows its wait line first
  assert.match(hosted, /s\.textContent = (?:waiting \? wait\.why : )?here \? \(words \|\| note\) : note;/, 'paint shows the kept line instead of wiping it');
});

test('#5119 (4) the move made ahead hands the exchange the round\'s drawn committee', async () => {
  const a = PAGE.indexOf('    window.ARENA_PREPARE_FUNDS = async () => {');
  const b = PAGE.indexOf('    window.ARENA_PAINT_CONFIRMED', a);
  assert.ok(a > 0 && b > a);
  const now = Date.now();
  const r0 = row('e2', B, 67000, now);
  const calls = [], drawn = [];
  const w = { console: { log() {}, warn() {}, error() {} }, Date, Math, Number, String, BigInt, Array, Object, JSON, Map, Set, Uint8Array, Promise,
    sessionStorage: { getItem: (k) => (k === 'arena.player.seed' ? 'ab'.repeat(32) : null) },
    crypto: { getRandomValues: (x) => x },
    ARENA_FED_LOADS: new Map([[B, { status: 'OPEN', allows: { deposit: true, join: true } }]]),
    ARENA_LOBBY_ROWS: [r0], ARENA_WALLET_BALANCE: { parts: [{ federation: A, sats: 3000 }] },
    ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: function LockClient() {} }),
    ARENA_INVITE_OF: (f) => 'inv:' + f, ARENA_ROW_NODES: () => ['https://seat1.example', 'https://seat2.example'],
    ARENA_COMMITTEE_SEATS: async (id, round, nodes) => { drawn.push([id, round, nodes]); return ['https://seat5.example', 'https://seat6.example']; },
    ARENA_EXCHANGE_INTO: async (o) => { calls.push(o); return { ok: true, msat: 105000, from: A, ms: 1 }; },
    ARENACLIENT: { toHex: (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join(''), tabSeed: () => new Uint8Array(32), federationIsKnown: () => true, roundKnown: async () => ({ ok: true }) } };
  w.window = w;
  w.location = { origin: 'https://page.example' };
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  await w.ARENA_PREPARE_FUNDS();
  assert.equal(calls.length, 1, 'the move made ahead ran');
  assert.equal(calls[0].to, B);
  assert.deepEqual([...calls[0].committee], ['https://seat5.example', 'https://seat6.example'], 'its exchange seats: the round\'s drawn committee');
  assert.equal(drawn[0][0], r0.id);
  assert.equal(drawn[0][1], r0.contract, 'drawn from the row\'s own contract');
});
