// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, #6017: THE TAPPED ROUND HAS THE LINE. Measured 2026-12-23: a tap drew its committee beside the other tiles' warm-ups,
// the lobby's federation check and up to six more draws, all ending together. Run from the page's own code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (a, b, from = 0) => { const i = PAGE.indexOf(a, from); assert.ok(i >= 0, 'in the page: ' + a); const j = PAGE.indexOf(b, i); assert.ok(j > i, 'in the page: ' + b); return PAGE.slice(i, j); };
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

// the warm queue, the line and prepRound as the page has them, with the draws held open until the test ends them
function page({ walletCodeOut = false } = {}) {
  // (a page without the line starts at its warm queue, so these run against it too)
  const block = between(PAGE.includes('    // THE TAPPED ROUND HAS THE LINE') ? '    // THE TAPPED ROUND HAS THE LINE' : '    const WARM_AT_ONCE = 2', '\n      return p;\n    }\n') + '\n      return p;\n    }\n';
  const draws = new Map(), started = [], timers = new Map(); let clock = 1000000, seq = 0;
  const window = { ARENA_LINE_HELD: walletCodeOut, ARENA_WALLET_CODE: new Promise(() => {}), ARENA_JOIN: null };
  const client = { roundPays: () => false, checkedCensusFor: () => null, namedClaims: () => true, fromHex: (x) => x, fetchDonationSet: async () => ({ ok: true }),
    clientSettlementSignerNodes: (id) => { started.push(id); return new Promise((ok, no) => draws.set(id, { ok: () => ok({ signerNodes: [], agreed: 1, refused: [], derived: { ms: { total: 1 }, census: { entries: [] }, beacon: {}, seats: [] } }), no })); } };
  const ctx = vm.createContext({ window, ARENACLIENT: client, ROUND_PREP: new Map(), Map, Set, Array, Object, Number, String, Promise, Math, Error, JSON,
    console: { log() {}, warn() {}, error() {} }, document: { hidden: false }, pageEd25519Verify: () => true, Date: { now: () => clock },
    setTimeout, setInterval: (f, ms) => { const id = ++seq; timers.set(id, { f, ms, at: clock + ms }); return id; }, clearInterval: (id) => timers.delete(id) });
  const prep = vm.runInContext(block + '\n;prepRound;', ctx);
  const tick = async (ms) => { const end = clock + ms; for (;;) { let next = null; for (const t of timers.values()) if (t.at <= end && (!next || t.at < next.at)) next = t; if (!next) break; clock = next.at; next.at += next.ms; next.f(); } clock = end; await flush(); };
  const warm = (id, close = 0) => window.ARENA_WARM_ROUND(id, { entryCloseMs: clock + 600000 + close }, []);
  // a tap: the line is taken and the join asks for the round's committee
  const tap = (id, pays = true) => { if (window.ARENA_ROUND_LINE) window.ARENA_ROUND_LINE.take(id, pays); prep(id, { entryCloseMs: clock + 600000 }, []); };
  const end = async (id, how = 'ok') => { draws.get(id)[how](new Error('no committee')); await flush(); };
  return { window, started, tick, warm, tap, end, prep };
}

test('warm-ups wait until the tapped round\'s committee is drawn; a draw already under way goes on', async () => {
  const p = page(); p.warm('A', 1); p.warm('B', 2); p.warm('C', 3); await flush();
  assert.deepEqual(p.started, ['A', 'B'], 'two at a time, as before');
  p.tap('T'); await flush(); assert.deepEqual(p.started, ['A', 'B', 'T'], 'the tapped round is drawn at once, beside the two under way');
  await p.end('A'); await p.end('B'); assert.deepEqual(p.started, ['A', 'B', 'T'], 'a free slot starts no other draw while the tapped one is under way');
  await p.end('T'); assert.deepEqual(p.started, ['A', 'B', 'T', 'C'], 'drawn: what waited starts by itself');
});

test('20 s at the most: a tapped draw that never ends does not hold the others longer', async () => {
  const p = page(); p.tap('T'); p.warm('C'); await flush();
  await p.tick(19750); assert.deepEqual(p.started, ['T']);
  await p.tick(250); assert.deepEqual(p.started, ['T', 'C']);
});

test('a refused tap gives the line back; an older refusal of the same round does not', async () => {
  const p = page(); p.window.ARENA_JOIN = { round: 'T', state: 'refused' };
  p.tap('T'); p.warm('C'); await p.tick(1000); assert.deepEqual(p.started, ['T'], 'the refusal from before this tap says nothing about it');
  p.window.ARENA_JOIN = { round: 'T', state: 'joining' }; await p.tick(500); assert.deepEqual(p.started, ['T']);
  p.window.ARENA_JOIN.state = 'refused'; await p.tick(250); assert.deepEqual(p.started, ['T', 'C']);
});

test('the draw fails: the line is free', async () => {
  const p = page(); p.tap('T'); p.warm('C'); await flush();
  await p.end('T', 'no'); assert.deepEqual(p.started, ['T', 'C']);
});

test('the loading screen is closed: the line is free', async () => {
  const p = page(); p.tap('T'); p.warm('C'); await flush(); assert.deepEqual(p.started, ['T']);
  p.window.ARENA_ROUND_LINE.drop(); await flush(); assert.deepEqual(p.started, ['T', 'C']);
});

test('a second tap on another tile moves the right of way, and a tap on a drawn round frees it', async () => {
  const p = page(); p.tap('T1'); p.warm('C'); await flush();
  p.tap('T2'); await p.end('T1'); assert.deepEqual(p.started, ['T1', 'T2'], 'the first tap\'s draw ending frees nothing: the line is the second\'s');
  await p.end('T2'); assert.deepEqual(p.started, ['T1', 'T2', 'C']);
  const q = page(); q.tap('A'); await q.end('A'); q.tap('B'); q.warm('C'); await flush(); assert.deepEqual(q.started, ['A', 'B']);
  q.window.ARENA_ROUND_LINE.take('A', true); await flush(); assert.deepEqual(q.started, ['A', 'B', 'C'], 'A is drawn: nothing to wait for');
});

test('what waits for the tapped round itself goes on when it is tapped', async () => {
  const p = page(); p.tap('T1'); const ran = [];
  p.window.ARENA_ROUND_LINE.after('T2', () => ran.push('T2')); p.window.ARENA_ROUND_LINE.after('X', () => ran.push('X')); await flush(); assert.deepEqual(ran, []);
  p.window.ARENA_ROUND_LINE.take('T2', true); await flush(); assert.deepEqual(ran, ['T2']);
});

test('the tapped round does not wait for the wallet\'s code', async () => {
  for (const pays of [false, true]) { const p = page({ walletCodeOut: true }); p.tap('T', pays); p.warm('C'); await flush(); assert.deepEqual(p.started, ['T']); }
});

test('the line is the tap\'s from the tile on, before its round is named; the round then takes it over', async () => {
  const p = page(); p.warm('A', 1); p.warm('R', 2); p.warm('C', 3); await flush(); assert.deepEqual(p.started, ['A', 'R']);
  p.window.ARENA_ROUND_LINE.take('tap:g', true); await p.end('A'); await p.end('R'); assert.deepEqual(p.started, ['A', 'R'], 'nothing starts between the tap and the round');
  p.tap('T'); await flush(); await p.end('T'); assert.deepEqual(p.started, ['A', 'R', 'T', 'C']);
  const q = page(); q.window.ARENA_ROUND_LINE.take('tap:g', true); q.warm('C'); await flush(); assert.deepEqual(q.started, []);
  q.window.ARENA_ROUND_LINE.end('tap:g'); await flush(); assert.deepEqual(q.started, ['C'], 'the try ended without a round');
});

test('a tile\'s game takes the line when it is tapped, and gives it back where no round is on its way', () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {'), body = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  assert.match(body, /if \(quiet && window\.ARENA_ROUND_LINE\) window\.ARENA_ROUND_LINE\.take\('tap:' \+ id, tapStakes\);/);
  for (const at of ['if (dropped || (tapped && left.has(tapped))) { freeTap();', 'if (gaveUp) { freeTap();', 'freeTap();   // the price is shown first']) assert.ok(body.includes(at), at);
});

test('the lobby\'s federation check stands behind the tapped round - but not where a waiting stake needs the federation it names', async () => {
  const body = between('      const checkFederationsEarly = async (nodes) => {', '\n      };\n').replace('      const checkFederationsEarly = ', '') + '\n      }';
  const run = async ({ pays, named }) => {
    const p = page(); const asked = [];
    p.tap('T', pays);
    const window = p.window; window.ARENA_LEDGER_LOBBY = { federation: named };
    const ARENACLIENT = { fetchRound: async () => ({ contract: null }), roundLocks: () => false };
    const fn = vm.runInNewContext('(' + body + ')', { window, ARENACLIENT, console: { log() {}, warn() {}, error() {} },
      fetch: async (u) => { asked.push(u); return { json: async () => ({ rounds: [] }) }; }, Promise, Number, Array, Date, setTimeout, Map, Object, String, Error, AbortSignal });
    fn(['http://seat']).catch(() => {}); await flush(); const before = asked.length; await p.end('T'); return [before, asked.length];
  };
  assert.deepEqual(await run({ pays: true, named: 'fed1x' }), [0, 1], 'the wallet\'s federation is known: the check waits');
  assert.deepEqual(await run({ pays: false, named: null }), [0, 1], 'no stake: the check waits');
  assert.deepEqual(await run({ pays: true, named: null }), [1, 1], 'a stake waits for the wallet and no federation is named: the check goes on');
});

// the lobby's own join as the page has it, up to the point where the pages part
function lobbyJoin({ next = false, stakeSats = 100, waiting = false, closedIn = 600000 } = {}) {
  const i = PAGE.indexOf('join(id, { holdUntilMs = 0, next = false, link = false, leave = false } = {}) {'), j = PAGE.indexOf('          const back = location.search;\n          window.ARENA_LOBBY_BACK = back;', i);
  assert.ok(i > 0 && j > i);
  const said = [], row = { id: 'r1', joinable: true, free: !stakeSats, entryCloseMs: Date.now() + closedIn, contract: { gameId: 'n' } };
  const window = { ARENA_LOBBY: [{ id: 'r1', join: '?x', stakeSats, free: !stakeSats, raw: row }], ARENA_LOBBY_ROWS: [row], ARENA_GAMES_FULL: [], ARENA_HOSTER_WAITS: () => waiting,
    ARENA_ROUND_LINE: { take: (...a) => said.push(['take', ...a]), end: (id) => said.push(['end', id]) } };
  vm.runInNewContext('window.ARENA_LOBBY_ACT = { ' + PAGE.slice(i, j) + '\n return "JOINS"; } };', { window, ARENACLIENT: { toHex: (x) => x, lobbyJoinSearch: () => '?x' },
    ORDER_CUTOFF_MS: 3000, pickFor: () => null, notJoinableWhy: () => 'x', console: { log() {}, warn() {}, error() {} }, Date, Number, String, Object, Promise, Math, setTimeout });
  window.ARENA_LOBBY_ACT.join('r1', { next });
  return said;
}

test('a tap on the lobby takes the line for its round; the page\'s own next join does not; a refusal gives it back', () => {
  assert.deepEqual(lobbyJoin(), [['take', 'r1', true]]);
  assert.deepEqual(lobbyJoin({ stakeSats: 0 }), [['take', 'r1', false]]);
  assert.deepEqual(lobbyJoin({ next: true }), []);
  assert.deepEqual(lobbyJoin({ waiting: true }), [['end', 'r1']]);
  assert.deepEqual(lobbyJoin({ closedIn: 1000 }), [['end', 'r1']]);
});

// the other places that draw for a round nobody tapped (run in the page only with the whole lobby): each stands behind the line. The version
// verdict's census and the cards' own rounds belong to the tapped game and do not wait
test('every other draw of the page asks the line first', () => {
  for (const [what, near, before] of [
    ['the wallet lobby\'s rounds', 'prepRound(r.id, r.raw.contract, ', 'window.ARENA_ROUND_LINE.after(r.id, draw)'],
    ['the round on screen', 'window.ARENA_PREP_STAKE(id, row.contract, all)', 'window.ARENA_ROUND_LINE.after(id, deal)'],
    ['the owed scan\'s census', 'clientCommittee(row.id, Object.assign({}, row.contract', 'window.ARENA_ROUND_LINE.wait(row.id)'],
    ['money moved ahead', 'window.ARENA_COMMITTEE_SEATS(first.id, ', 'window.ARENA_ROUND_LINE.wait(first.id)'],
    ['the day\'s round opened ahead', 'window.ARENA_DAY_AHEAD(r.id)', 'window.ARENA_ROUND_LINE.after(r.id, open)'],
    ['Next Block\'s files', 'ARENACLIENT.loadRound({ roundId: fitRow.id', 'window.ARENA_ROUND_LINE.take(fit.id, Number(stakeSats) > 0)'],
    ['the loading screen\'s way back', 'back: () => {', 'window.ARENA_ROUND_LINE.drop()'],
  ]) {
    const at = PAGE.indexOf(near); assert.ok(at > 0, what); assert.ok(PAGE.slice(Math.max(0, at - 700), at + 700).includes(before), what);
  }
});
