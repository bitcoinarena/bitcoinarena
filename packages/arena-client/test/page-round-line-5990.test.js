// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, #6017: THE TAPPED ROUND HAS THE LINE. Measured 2026-12-23: a tap drew its committee beside the other tiles' warm-ups,
// the lobby's federation check and up to six more draws, all ending together. Run from the page's own code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { tileTapFree } from '../src/handoff.js';
import { dayGameOf } from '../src/day-entry.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const between = (a, b, from = 0) => { const i = PAGE.indexOf(a, from); assert.ok(i >= 0, 'in the page: ' + a); const j = PAGE.indexOf(b, i); assert.ok(j > i, 'in the page: ' + b); return PAGE.slice(i, j); };
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

// the warm queue, the line and prepRound as the page has them, with the draws held open until the test ends them
function page({ walletCodeOut = false } = {}) {
  // (a page without the line starts at its warm queue, so these run against it too)
  const block = between(PAGE.includes('    // THE TAPPED ROUND HAS THE LINE') ? '    // THE TAPPED ROUND HAS THE LINE' : '    const WARM_AT_ONCE = 2', '\n      return p;\n    }\n') + '\n      return p;\n    }\n';
  const draws = new Map(), started = [], timers = new Map(); let clock = 1000000, seq = 0;
  const window = { ARENA_LINE_HELD: walletCodeOut, ARENA_WALLET_CODE: new Promise(() => {}), ARENA_JOIN: null };
  const client = { roundKnown: async () => ({ ok: true }),   // kanban #8013: an honest round
    roundPays: () => false, checkedCensusFor: () => null, namedClaims: () => true, fromHex: (x) => x, fetchDonationSet: async () => ({ ok: true }),
    clientSettlementSignerNodes: (id) => { started.push(id); return new Promise((ok, no) => draws.set(id, { ok: () => ok({ signerNodes: [], agreed: 1, refused: [], derived: { ms: { total: 1 }, census: { entries: [] }, beacon: {}, seats: [] } }), no })); } };
  const ctx = vm.createContext({ window, ARENACLIENT: client, location: { origin: 'https://page.example' }, ROUND_PREP: new Map(), Map, Set, Array, Object, Number, String, Promise, Math, Error, JSON,
    console: { log() {}, warn() {}, error() {} }, document: { hidden: false }, pageEd25519Verify: () => true, Date: { now: () => clock },
    setTimeout, setInterval: (f, ms) => { const id = ++seq; timers.set(id, { f, ms, at: clock + ms }); return id; }, clearInterval: (id) => timers.delete(id) });
  const prep = vm.runInContext(block + '\n;prepRound;', ctx);
  const tick = async (ms) => { const end = clock + ms; for (;;) { let next = null; for (const t of timers.values()) if (t.at <= end && (!next || t.at < next.at)) next = t; if (!next) break; clock = next.at; next.at += next.ms; next.f(); } clock = end; await flush(); };
  const warm = (id, close = 0) => window.ARENA_WARM_ROUND(id, { entryCloseMs: clock + 600000 + close }, []);
  // a tap: the line is taken and the join asks for the round's committee
  const tap = (id, pays = true) => { if (window.ARENA_ROUND_LINE) window.ARENA_ROUND_LINE.take(id, pays); prep(id, { entryCloseMs: clock + 600000 }, []); };
  const end = async (id, how = 'ok') => { draws.get(id)[how](new Error('no committee')); await flush(); };
  return { window, client, started, tick, warm, tap, end, prep };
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
  assert.match(body, /if \(quiet && window\.ARENA_ROUND_LINE\) window\.ARENA_ROUND_LINE\.take\('tap:' \+ id, !freeGame\);/);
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
    fn(['http://seat']).catch(() => {}); await flush(); const before = asked.length; await p.end('T'); if (!pays) { assert.equal(asked.length, before); p.window.ARENA_ROUND_LINE.up(); await flush(); } return [before, asked.length];
  };
  assert.deepEqual(await run({ pays: true, named: 'fed1x' }), [0, 1], 'the wallet\'s federation is known: the check waits');
  assert.deepEqual(await run({ pays: false, named: null }), [0, 1], 'no stake: the check waits, until the game stands (kanban #7690)');
  assert.deepEqual(await run({ pays: true, named: null }), [1, 1], 'a stake waits for the wallet and no federation is named: the check goes on');
});

// the lobby's own join as the page has it, up to the point where the pages part
function lobbyJoin({ next = false, stakeSats = 100, waiting = false, closedIn = 600000 } = {}) {
  const i = PAGE.indexOf('join(id, { holdUntilMs = 0, next = false, link = false, leave = false'), j = PAGE.indexOf('          const back = from ?? location.search;', i);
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
    ['Next Block\'s files', 'const files = filesOf(fitRow, ', 'window.ARENA_ROUND_LINE.take(fit.id, Number(stakeSats) > 0)'],
    ['the loading screen\'s way back', 'back: () => {', 'window.ARENA_ROUND_LINE.drop()'],
  ]) {
    const at = PAGE.indexOf(near); assert.ok(at > 0, what); assert.ok(PAGE.slice(Math.max(0, at - 700), at + 700).includes(before), what);
  }
});

// kanban #7690, measured 2026-12-26 on one line of 500 KB/s (Orange Pill Run, tap to playable 17 to 22 s): a free round's opening shared the line with the wallet's
// guardians, the federations' check and the next draws, and its join stood 12 s for a federation record it has no use for
test('a free round keeps the line until its game stands; a staked one until its committee is drawn', async () => {
  const p = page(); p.tap('T', false); p.warm('C'); await flush();
  await p.end('T'); assert.deepEqual(p.started, ['T'], 'drawn, not open yet');
  p.window.ARENA_JOIN = { round: 'T', state: 'joined' }; await p.tick(500); assert.deepEqual(p.started, ['T'], 'entered, not open yet');
  p.window.ARENA_ROUND_LINE.up(); await flush(); assert.deepEqual(p.started, ['T', 'C']);
  const again = page(); again.tap('T', false); await again.end('T'); again.window.ARENA_ROUND_LINE.up(); again.window.ARENA_ROUND_LINE.take('T', false); again.warm('C'); await flush();
  assert.deepEqual(again.started, ['T'], 'a drawn free round tapped again still goes first');
  again.window.ARENA_JOIN = { round: 'T', state: 'refused' }; await again.tick(250); assert.deepEqual(again.started, ['T', 'C'], 'refused: the line is free');
  const never = page(); never.tap('T', false); await never.end('T'); never.warm('C'); await never.tick(19750); assert.deepEqual(never.started, ['T']);
  await never.tick(250); assert.deepEqual(never.started, ['T', 'C'], 'a game that never stands holds it 20 s at the most');
  const paid = page(); paid.tap('T', true); paid.window.ARENA_ROUND_LINE.up(); paid.warm('C'); await flush(); assert.deepEqual(paid.started, ['T'], 'another game\'s frame ends no staked round\'s turn');
});

test('the play frame says that the game stands', () => {
  assert.match(PAGE, /loaded = true; watch\.loaded\(\); setTimeout\(\(\) => \{ if \(window\.ARENA_ROUND_LINE\) window\.ARENA_ROUND_LINE\.up\(\); \}, 1500\); \}\);/);
});

test('no wallet opens while a free round opens, also one whose code was loading at the tap; a staked tap lets it go on at once', async () => {
  const src = between('  const freeOpens = () => {', '\n  (function () {');
  const run = () => { const p = page(); let code; const opened = []; vm.runInNewContext(src, { document: { body: { classList: { contains: () => false } } }, setTimeout, window: p.window, lockWasm: () => new Promise((ok) => { code = () => ok('code'); }) });
    return { p, code: () => code(), opened, open: () => p.window.ARENA_LOCK_WASM().then((m) => opened.push(m)) }; };
  const a = run(); a.open(); await flush(); a.p.tap('T', false); a.code(); await flush(); assert.deepEqual(a.opened, [], 'the tap came while the code loaded');
  await a.p.end('T'); assert.deepEqual(a.opened, []); a.p.window.ARENA_ROUND_LINE.up(); await flush(); assert.deepEqual(a.opened, ['code']);
  const b = run(); b.p.tap('T', false); b.open(); await flush(); b.p.tap('P', true); await flush(); b.code(); await flush(); assert.deepEqual(b.opened, ['code'], 'the staked round\'s wallet waits for nothing');
  const c = run(); c.p.tap('P', true); c.open(); await flush(); c.code(); await flush(); assert.deepEqual(c.opened, ['code']);
});

test('a free round\'s committee does not wait for the federation\'s record, which is read once its game stands; a staked round waits for it', async () => {
  const run = async (pays, inside = false) => {
    const p = page(); let asked = 0; const c = p.client; c.handoffEntersInGame = () => inside; p.window.ARENA_GAME_CHOSEN = { manifest: {} }; c.roundPays = () => pays; c.checkedCensusFor = () => []; c.toHex = (x) => x; c.FEDERATION_ALLOWS = { unverified: { join: true } };
    c.federationStatuses = () => { asked += 1; return new Promise(() => {}); }; p.window.ARENA_FED_KEYS_OF = () => null;
    p.window.ARENA_ROUND_LINE.take('T', pays); let done = false; p.prep('T', { federationId: [1], entryCloseMs: 9e12 }, []).signer.then(() => { done = true; }, () => { done = 'failed'; });
    await p.end('T'); const drawn = [done, asked]; p.window.ARENA_ROUND_LINE.up(); await flush(); return [...drawn, asked];
  };
  assert.deepEqual(await run(false), [true, 0, 1]);
  assert.deepEqual(await run(true), [false, 1, 1]);
  assert.deepEqual(await run(true, true), [false, 0, 1], 'a stake made inside the game: its committee still waits for the check, which begins when the game stands');
});

test('the join of a round that stakes nothing does not wait for the federation\'s record; a staked one does, 12 s at the most', async () => {
  const body = between('          const loaded = () => (window.ARENA_FED_LOADS', '          const st = loaded();');
  for (const pays of [false, true]) {
    let prepared = 0, over = false; const waits = [];
    const fn = vm.runInNewContext('(async (named, fid) => {' + body + '})', { window: {}, ARENACLIENT: { roundPays: () => pays }, console: { log() {} }, Promise, setTimeout: (f, ms) => waits.push([f, ms]),
      prepRound: () => { prepared += 1; return { signer: new Promise(() => {}) }; } });
    fn({ nodes: ['n'], round: {}, roundIdHex: 'T' }, 'f'.repeat(64)).then(() => { over = true; }); await flush();
    assert.equal(prepared, 1, 'its preparation is begun'); assert.equal(over, !pays);
    if (pays) { assert.deepEqual(waits.map((w) => w[1]), [12000]); waits[0][0](); await flush(); assert.equal(over, true); }
  }
});

// the tile's own tap, run from the page: what it says to the line, then whether a wallet opens and a warm-up starts
async function tileTap(manifest) {
  const p = page(), src = between('  const freeOpens = () => {', '\n  (function () {'); let opened = false;
  vm.runInNewContext(src, { document: { body: { classList: { contains: () => false } } }, setTimeout, window: p.window, lockWasm: async () => 'code' });
  vm.runInNewContext(between('      const tapStakes = !(', '      const onTile = '), { window: p.window, ARENACLIENT: { tileTapFree, dayGameOf }, game: { manifest }, quiet: true, id: 'g' });
  p.window.ARENA_LOCK_WASM().then(() => { opened = true; }); p.warm('C'); await flush();
  return { p, opened: () => opened };
}

test('a tap on a tile that can cost a stake is no free tap: the wallet its join waits for is not held by it', async () => {
  for (const [game, resultType] of [['Rock Paper Scissors', 3], ['Up or Down', 2], ['Next Block', 1]]) {
    const t = await tileTap({ resultType });
    assert.equal(t.opened(), true, game + ': the wallet opens'); assert.equal(t.p.window.ARENA_ROUND_LINE.free(), false, game);
  }
});

test('a free Orange Pill Run tap still goes first: no wallet opens and no warm-up starts until its game stands', async () => {
  const t = await tileTap({ resultType: 1, duty: [{ kind: 4 }] });
  assert.equal(t.p.window.ARENA_ROUND_LINE.free(), true); assert.equal(t.opened(), false); assert.deepEqual(t.p.started, []);
  t.p.tap('T', false); await t.p.end('T'); assert.equal(t.opened(), false, 'drawn, not open yet'); assert.deepEqual(t.p.started, ['T']);
  t.p.window.ARENA_ROUND_LINE.up(); await flush(); assert.equal(t.opened(), true); assert.deepEqual(t.p.started, ['T', 'C']);
});

test('#7690 a game whose stake is made inside it keeps the line until it stands and the wallet\'s code is asked for then; a wallet being restored, or a stake made with the tap, asks at once', async () => {
  const go = ({ inside = true, restoring = false } = {}) => { const p = page(), asked = []; p.client.handoffEntersInGame = () => inside;
    Object.assign(p.window, { ARENA_GAME_CHOSEN: { manifest: {} }, ARENA_WALLET_RESTORING: () => (restoring ? { words: 'x' } : null), ARENA_WALLET_GO: (s) => asked.push(!!s) }); p.tap('T', true); p.warm('C'); return { p, asked }; };
  const a = go(); await flush(); await a.p.end('T'); a.p.window.ARENA_JOIN = { round: 'T', state: 'hosted' }; await a.p.tick(500); assert.deepEqual(a.p.started, ['T'], 'drawn and handed over, not open yet'); assert.deepEqual(a.asked, []);
  assert.equal(a.p.window.ARENA_ROUND_LINE.free(), false, 'it is no free round'); assert.equal(a.p.window.ARENA_ROUND_LINE.stakes(), false);
  a.p.window.ARENA_ROUND_LINE.up(); await flush(); assert.deepEqual(a.p.started, ['T', 'C']); assert.deepEqual(a.asked, [false]);
  const r = go({ restoring: true }); assert.equal(r.asked[0], true); await flush(); await r.p.end('T'); assert.deepEqual(r.p.started, ['T', 'C'], 'as before');
  const n = go({ inside: false }); assert.equal(n.asked[0], true); assert.equal(n.p.window.ARENA_ROUND_LINE.stakes(), true); await flush(); await n.p.end('T'); assert.deepEqual(n.p.started, ['T', 'C']);
  const never = go(); await flush(); await never.p.end('T'); await never.p.tick(20000); assert.deepEqual(never.p.started, ['T', 'C'], '20 s at the most');
});
