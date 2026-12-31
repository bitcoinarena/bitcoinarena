// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PAID JOIN THAT NEEDS A MOVE IS ONLY MADE INTO A ROUND IT CAN REACH IN TIME (kanban #5118, the daily playtest #5112 2026-12-14 21:19Z):
// a new wallet holds its 3,000 sat welcome in federation b18947f0; every paid RPS round stakes into 337ae01a. The player joined a round
// that closed 63 s later; the page moved the stake across federations (the exchange, then its arrival) and the round closed before the
// lock - "the round's entry closed ... before the deposit arrived". Earlier (20:01Z) the join had no invite for 337ae01a at all ("the link
// names no federation to make it in"), and the lobby's wallet never opened ("that invite is to federation b18947f0 ...").
// index.html now (a) takes a round in a federation that already holds the stake as it is, (b) when a move is needed, joins a round only if
// its entry closes later than the measured move time plus a margin - else the next table's round of the same stake, with a plain line -
// and refuses a stake confirmation that cannot make it before anything is moved, and (c) takes the round federation's invite from the
// records this page verified (kept once seen) for the lobby's wallet, the move made ahead, and the move at the join.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const A = 'b1'.repeat(32), B = '33'.repeat(32), G = 'ef'.repeat(32);
const u8 = (hex) => Uint8Array.from(hex.match(/../g).map((x) => parseInt(x, 16)));
const row = (id, fed, closeInMs, now, stakeSats = 100, free = false) => ({ id: id.repeat(64 / id.length), joinable: true, free, stakeSats: stakeSats, entryCloseMs: now + closeInMs,
  contract: { federationId: u8(fed), gameId: u8(G), stakeMsat: String(stakeSats * 1000) } });

// the block of index.html this card added (from its heading to the next act), run as the page runs it
function block(extra = {}) {
  const a = PAGE.indexOf('    // A PAID JOIN THAT NEEDS A MOVE FITS ITS ROUND (kanban #5118');
  const b = PAGE.indexOf('    // A STAKE AND AN ORDER ASKED FROM A HOSTED ROUND', a);
  assert.ok(a > 0 && b > a, 'index.html has no #5118 block before the hosted acts');
  const store = new Map();
  const w = { console: { log() {}, warn() {}, error() {} }, Date, Math, Number, String, BigInt, Array, Object, JSON, Map, Set };
  w.window = w;
  w.ARENA_BROWSER_STORE = () => ({ getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) });
  w.ARENACLIENT = {
    inviteNamesFederation: (inv, fid) => String(inv).startsWith('inv:' + fid),
    rememberedInvite: (s, fid) => s.getItem('arena.invite.' + fid),
  };
  Object.assign(w, extra);
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  return { w, store };
}

test('#5118 (b) a round that closes before the measured move arrives is not joined: the next table of the same stake is', () => {
  const now = 1797283157000;   // 21:19:17Z, when the playtest picked 34feeae1 (entry close 21:20:20, 63 s on)
  const { w } = block();
  const rows = [row('34', B, 63000, now), row('bd', B, 123000, now), row('cc', B, 183000, now), row('f1', B, 63000, now, 0, true)];
  const parts = [{ federation: A, sats: 3000 }];
  const c = w.ARENA_PAID_CHOICE({ rows, parts, nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[0].id });
  assert.equal(c.move, true);
  assert.equal(c.swapped, true);
  assert.equal(c.id, rows[1].id, 'the first round whose entry closes after the move and its margin (110 s): 123 s');
  assert.match(c.why, /federation b1b1b1b1/);
  assert.match(c.why, /about 90 s/);
  assert.match(c.why, /round bdbdbdbd, its entry closes in 123 s/i);
  // with a measured move of 40 s the picked round itself fits
  const d = w.ARENA_PAID_CHOICE({ rows, parts, nowMs: now, moveMs: 40000, marginMs: 20000, wanted: rows[0].id });
  assert.deepEqual([d.id, d.move, d.swapped], [rows[0].id, true, false]);
});

test('#5118 (a) a round whose federation already holds the stake is joined as it is; a free round needs no move', () => {
  const now = 1797283157000;
  const { w } = block();
  const rows = [row('34', B, 20000, now), row('f1', B, 20000, now, 0, true)];
  const held = w.ARENA_PAID_CHOICE({ rows, parts: [{ federation: B, sats: 500 }, { federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[0].id });
  assert.deepEqual([held.id, held.move, held.swapped, held.why], [rows[0].id, false, false, '']);
  const free = w.ARENA_PAID_CHOICE({ rows, parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[1].id });
  assert.deepEqual([free.id, free.move, free.swapped], [rows[1].id, false, false]);
  // money still arriving there is no money that pays now: a move is needed
  const arriving = w.ARENA_PAID_CHOICE({ rows: [row('34', B, 200000, now)], parts: [{ federation: B, sats: 500, arriving: 500 }, { federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: '34'.repeat(32) });
  assert.equal(arriving.move, true);
  // among the next tables, one its money already pays is taken before one a move must reach
  const rows2 = [row('34', B, 30000, now), row('aa', A, 60000, now), row('bd', B, 150000, now)];
  const pref = w.ARENA_PAID_CHOICE({ rows: rows2, parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows2[0].id });
  assert.deepEqual([pref.id, pref.move, pref.swapped], [rows2[1].id, false, true]);
});

test('#5118 (b) no table far enough ahead: said plainly, the one that closes last joined (kanban #5119); a wallet with nothing to move keeps its own join (the deposit)', () => {
  const now = 1797283157000;
  const { w } = block();
  const rows = [row('34', B, 63000, now), row('bd', B, 100000, now)];
  const none = w.ARENA_PAID_CHOICE({ rows, parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[0].id });
  // kanban #5119: none was joined at all before - Next Block's paid rounds never fitted; now the one closing last, the move started
  assert.deepEqual([none.id, none.move, none.fallback], [rows[1].id, true, true]);
  assert.match(none.why, /no round of this stake closes later - you join round bdbdbdbd/i);
  const empty = w.ARENA_PAID_CHOICE({ rows, parts: [], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[0].id });
  assert.deepEqual([empty.id, empty.move, empty.swapped], [rows[0].id, false, false]);
  // a CRITICAL federation is never drawn from: nothing to move, the join says why as before
  const crit = w.ARENA_PAID_CHOICE({ rows, parts: [{ federation: A, sats: 3000 }], nowMs: now, moveMs: 90000, marginMs: 20000, wanted: rows[0].id, statusOf: () => 'CRITICAL' });
  assert.deepEqual([crit.id, crit.move, crit.swapped], [rows[0].id, false, false]);
});

test('#5118 the move time is measured: 90 s until one is kept, then the longest of the last five (never under 30 s)', () => {
  const { w, store } = block();
  const s = w.ARENA_BROWSER_STORE();
  assert.equal(w.ARENA_MOVE_MS(s), 90000);
  w.ARENA_NOTE_MOVE_MS(s, 52000); w.ARENA_NOTE_MOVE_MS(s, 81000); w.ARENA_NOTE_MOVE_MS(s, 12000);
  assert.equal(w.ARENA_MOVE_MS(s), 81000);
  for (let i = 0; i < 5; i++) w.ARENA_NOTE_MOVE_MS(s, 10000);
  assert.equal(w.ARENA_MOVE_MS(s), 30000, 'five quick moves: the floor');
  assert.ok(JSON.parse(store.get('arena.move.ms')).length <= 5);
  w.ARENA_NOTE_MOVE_MS(s, 'x'); w.ARENA_NOTE_MOVE_MS(s, -5);
  assert.equal(w.ARENA_MOVE_MS(s), 30000);
});

test('#5118 (c) the round federation\'s invite: from the records this page verified, kept once seen; else the one this browser used', () => {
  const { w, store } = block();
  assert.equal(w.ARENA_INVITE_OF(B), null);
  w.ARENA_FED_LOADS = new Map([[B, { status: 'OPEN', invite: 'inv:' + B }], [A, { status: 'OPEN', invite: 'inv:' + B + '-wrong' }]]);
  w.ARENA_NOTE_FED_INVITES(w.ARENA_FED_LOADS);
  assert.equal(w.ARENA_INVITE_OF(B), 'inv:' + B);
  assert.equal(w.ARENA_INVITE_OF(A), null, 'an invite naming another federation is never taken');
  // a later read that failed (or listed only another federation) does not lose it
  w.ARENA_FED_LOADS = new Map();
  assert.equal(w.ARENA_INVITE_OF(B), 'inv:' + B);
  store.set('arena.invite.' + A, 'inv:' + A);
  assert.equal(w.ARENA_INVITE_OF(A), 'inv:' + A);
});

test('#5118 ARENA_PAID_PICK reads the lobby: the wallet\'s parts, the rows of the same game and stake, the kept move time', () => {
  const now = Date.now();
  const rows = [row('34', B, 63000, now), row('bd', B, 123000, now), row('cc', B, 183000, now), row('dd', B, 183000, now, 200)];
  const { w } = block({ ARENA_LOBBY_ROWS: rows, ARENA_WALLET_BALANCE: { parts: [{ federation: A, sats: 3000 }] } });
  const lobby = w.ARENA_PAID_PICK(rows[0].id, { leadMs: 30000 });
  assert.equal(lobby.id, rows[2].id, 'the lobby counts the way to the hoster and the choice too (90 + 20 + 30 s)');
  const confirm = w.ARENA_PAID_PICK(rows[1].id, { leadMs: 0 });
  assert.deepEqual([confirm.id, confirm.swapped], [rows[1].id, false]);
  assert.equal(w.ARENA_PAID_PICK('99'.repeat(32)).id, '99'.repeat(32), 'a round the lobby does not list is left to the join');
});

test('#5118 the page uses them: the hosted Join, the stake confirmation, the move made ahead, the lobby\'s wallet', () => {
  // the hosted Join itself, run with the block's own ARENA_PAID_PICK: the tapped round closes before a move can arrive, so the round it
  // joins is the first whose entry closes after the move, its margin and, for a game that takes the stake inside itself, that game's lead
  const from = PAGE.indexOf('      const join = (stakeSats, '), to = PAGE.indexOf('      // "Try again" after no game node of a round answered', from);
  assert.ok(from > 0 && to > from, 'the hosted lobby has its Join');
  for (const [entersInGame, fits] of [[true, 'cc'], [false, 'bd']]) {
    const now = Date.now();
    const rows = [row('34', B, 63000, now), row('bd', B, 123000, now), row('cc', B, 183000, now)];
    const joined = [], notes = new Map();
    const { w } = block({ ARENA_LOBBY_ROWS: rows, ARENA_WALLET_BALANCE: { parts: [{ federation: A, sats: 3000 }] }, ARENA_LOBBY_ACT: { join: (id) => joined.push(id) },
      ARENA_FED_LOADS: new Map([[B, { status: 'OPEN', invite: 'inv:' + B }]]),
      entersInGame, quiet: false, loading: null, wait: null, notes,
      openRows: () => rows, pickOf: () => rows[0], tooSlow: () => false, leadFor: () => (entersInGame ? 30000 : 0), stakeLead: () => 0, startLead: () => 0,
      expects: () => {}, askSeated: () => {} });
    vm.runInContext(PAGE.slice(from, to) + 'join(100);', w);
    assert.deepEqual(joined, [rows.find((x) => x.id.startsWith(fits)).id], 'the round the paid move reaches is joined, not the one tapped');
    assert.match(notes.get(100), new RegExp('about 90 s.*round ' + fits.repeat(4) + ', its entry closes in'), 'and the lobby says so');
  }
  const acts = PAGE.slice(PAGE.indexOf('window.ARENA_CONFIRM_ACTS = Object.assign('), PAGE.indexOf('function openMoney('));
  assert.match(acts, /ARENA_PAID_PICK\(req\.round, \{ leadMs: 0 \}\)/, 'the stake confirmation asks ARENA_PAID_PICK');
  const prep = PAGE.slice(PAGE.indexOf('window.ARENA_PREPARE_FUNDS = async'), PAGE.indexOf('window.ARENA_PAINT_CONFIRMED', PAGE.indexOf('window.ARENA_PREPARE_FUNDS = async')));
  assert.match(prep, /window\.ARENA_INVITE_OF\(to\)/, 'the move made ahead takes the round federation\'s invite');
  const warm = PAGE.slice(PAGE.indexOf('function warmPlayerWallet(named, rows)'), PAGE.indexOf('function warmPlayerWallet(named, rows)') + 1500);
  assert.match(warm, /ARENA_INVITE_OF/, 'the lobby\'s wallet opens with the round federation\'s invite');
  assert.match(PAGE, /ARENA_NOTE_FED_INVITES\(all\)/, 'the verified records\' invites are kept');
  assert.match(PAGE, /ARENA_NOTE_MOVE_MS\(vault\(\), /, 'the join measures its move');
});

test('#5118 the stake confirmation refuses in words, before anything is moved, when its round cannot be reached in time', async () => {
  const a = PAGE.indexOf('    // A TOP-UP ASKED FROM A HOSTED ROUND');
  const b = PAGE.indexOf('    function openMoney(', a);
  const now = Date.now();
  const rows = [row('34', B, 40000, now), row('cc', B, 183000, now)];
  const joined = [];
  const loc = { pathname: '/', search: '' };
  const w = { console: { log() {}, warn() {}, error() {} }, sessionStorage: { getItem: () => null, setItem() {} }, Date, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    Object, JSON, String, Number, Array, Math, BigInt, Map, Set, URLSearchParams, location: loc,
    history: { state: null, replaceState() {} }, openMoney: async () => ({ ok: true }), showTheLobbyIfOneWasNamed: async () => true,
    ARENA_BROWSER_STORE: () => ({ getItem: () => null, setItem() {} }),
    ARENACLIENT: { confirmOrderMost: () => 100, lobbyStakeSats: () => 100, inviteNamesFederation: () => false, rememberedInvite: () => null },
    ARENA_LOBBY_ROWS: rows, ARENA_WALLET_BALANCE: { parts: [{ federation: A, sats: 3000 }] },
    ARENA_LOBBY_ACT: { join: (id) => { joined.push(id); return true; } } };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(PAGE.slice(a, b), w);
  const out = await w.ARENA_CONFIRM_ACTS.stake({ kind: 'stake', round: rows[0].id, stake: 100, commit: true }, { round: rows[0].id, game: G, index: 0 });
  assert.equal(out.ok, false);
  assert.match(out.why, /about 90 s, and its entry closes in 4\d s\. Nothing was moved or locked - join round cccccccc from the lobby instead\.$/);
  assert.deepEqual(joined, [], 'no join started');
});
