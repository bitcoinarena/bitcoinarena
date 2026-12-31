// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: a Rock Paper Scissors move that is staked and still hidden is opened from what the seats hold and the session key - by the game at any hoster, and by the
// lobby when the player left the table. Here: the stake asked for, watched and settled by the page's own confirmation code, two wallets, and leaving for another game.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fetchRound, forgetRounds } from '../src/join.js';
import { revealMove } from '../src/head-to-head.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hostedEntryLead, handoffSignedResult, frameSpeaks, confirmCheck, CONFIRM_REQUEST } from '../src/handoff.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../arena-protocol/src/result.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { rpsTable, WAYS } from './rps-table-6083.js';
import { fastClock } from './fast-clock.js';

fastClock();

// KEPT_MOVE=<file beside kept-move.js>: the same tests against a changed copy (the wait for the certificate taken out must turn the last one red)
const K = await import(process.env.KEPT_MOVE || '../src/kept-move.js');
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const until = async (f, ms, what) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`${what} not within ${ms} ms`); await new Promise((ok) => setTimeout(ok, 20)); } };
const timed = async (p) => { const t0 = Date.now(); const x = await p; return [x, Date.now() - t0]; };

// THE CONFIRMATION'S OWN CODE (index.html: hiddenStake, watchMove, settleStake, act, keepEntry), run against the stand-in seats: the stake goes out, and what is said to the game
const confirming = (t, { f, shared = { rec: null }, how = 'act' }) => {
  const a = PAGE.indexOf('      const openingMoves = new Map();'), b = PAGE.indexOf('      window.ARENA_HOSTED_MOVE_ON = moveOn;', a), c = PAGE.indexOf('        const hiddenStake = (req) =>'), d = PAGE.indexOf('        const onRequest = async (event) => {', c), e = PAGE.indexOf('          const keepEntry = (out) => {'), g = PAGE.indexOf('          // THE ENTRY THE PLAYER STARTED', e);
  assert.ok(a > 0 && c > 0 && d > c && e > 0 && g > e, 'the page watches over the stake it was asked for');
  shared.rec = shared.rec || { round: t.handoff.round, session: t.session, entry: null, stake: 100, drawn: t.handoff.committee.map((x) => x.node), sent: [], hosters: [] };
  let pending = [{ handoff: t.handoff, clients: [], threshold: 5 }]; const cards = [], shown = [], drawn = [], line = {};
  const C = { ...K, frameSpeaks, handoffReturned: () => 'ee'.repeat(32), confirmRoundOf: () => null, handoffSignedResult: async () => ({ ok: false }), handoffPendingAll: () => pending, handoffPendingOf: () => pending[0] || null, handoffPendingDone: () => { pending = []; }, handoffRecordOf: (_, r) => (r === shared.rec.round ? shared.rec : null), handoffRemember: (_, r) => { shared.rec = r; } };
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_GAMES_FULL: [{ id: t.handoff.game, title: 'Rock Paper Scissors' }], ARENA_CONFIRM_ACTS: { stake: f }, ARENA_STAKE_MADE: {}, ARENA_PLAY_FRAME_AT: { round: t.handoff.round } };
  const ctx = { C, window, emb: {}, rid: t.handoff.round, rec: shared.rec, verify: t.verify, tab: () => ({}), store: () => ({}), rebuilt: async () => null, fetch: t.fetch, card: (...x) => { cards.push(x[0]); drawn.push(x); return { isConnected: true, querySelector: (q) => (q === '#arena-move-first' ? line : null) }; }, location: { search: '' }, returned: async () => {}, confirmPage() {}, close() {}, setInterval, clearInterval, setTimeout, document: { addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {}, append() {}, remove() {} }), body: { appendChild: (x) => shown.push(x) } },
    console: { log() {}, warn() {}, error(x) { throw new Error(x); } }, Date, Set, Map, String, Math, Number, Promise, Array, Object, crypto };
  vm.runInNewContext('let offered = null;\n' + PAGE.slice(a, b) + PAGE.slice(c, d) + 'const req = window.req = { kind: "stake", session: "' + t.session + '", commit: "ab".repeat(32), stake: 100 };\n' + PAGE.slice(e, g) + '\nwindow.stake = async () => { const out = await settleStake(req, await act(req)); keepEntry(out); return out; }; window.moveOn = moveOn; window.watching = () => openingMoves.size; window.openKeptMove = openKeptMove; window.START = () => {' + PAGE.slice(PAGE.indexOf('      const start = () => {') + 28, PAGE.indexOf("      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start")).replace(/};\s*$/, '') + '};', ctx);
  return { window, cards, shared, shown, drawn, line };
};
// the stake as the page sends it: named in the record as it goes out, the seats took the entry and no seat has said yes to the lock in 45 s (here: at once)
const unconfirmed = (t, shared) => async () => { const row = { entries: [t.mine], maybe: true, held: false }; shared.window.ARENA_STAKE_MADE[t.handoff.round] = row; shared.rec = { ...shared.rec, entry: t.mine }; return { ok: false, why: 'the seats refused the entry: no seat took it' }; };
const plain = (x) => JSON.parse(JSON.stringify(x));
test('#6083 the entry taken and its lock not confirmed in time, then it is: said as not confirmed yet, the move revealed by itself, and then entered', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800 }), shared = { rec: null }, p = confirming(t, { shared, f: (...x) => unconfirmed(t, shared)(...x) }); shared.window = p.window;
  const out = await p.window.stake(); assert.deepEqual(plain(out), { ok: true, result: { entry: t.mine } }); assert.deepEqual(p.cards, ['Not confirmed yet']); assert.ok(t.revealed.size >= 4); assert.equal(shared.rec.entry, t.mine); t.close();
});
test('#6083 the lock confirmed later but before the close: entered at once, not only at the close', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 4000 }), shared = { rec: null }, p = confirming(t, { shared, f: (...x) => unconfirmed(t, shared)(...x) }); shared.window = p.window;
  setTimeout(() => { p.window.ARENA_STAKE_MADE[t.handoff.round].held = true; }, 500); const [out, ms] = await timed(p.window.stake()); assert.equal(out.ok, true); assert.ok(ms < 1500, `${ms} ms`); assert.equal(t.bodies.length, 0);
  await until(() => t.revealed.size === 7, 11000, 'the reveal by itself'); t.close();
});
for (const [name, o] of [['the certified set names others only', { inSet: false }], ['the round is VOID', { certifies: false }]]) test(`#6083 the lock never comes (${name}): no reveal and no false "entered"; "not entered" is said when it is certain`, async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800, ...o }), shared = { rec: null }, p = confirming(t, { shared, f: (...x) => unconfirmed(t, shared)(...x) }); shared.window = p.window; let early = null;
  const run = p.window.stake().then((x) => { early = early || Date.now(); return x; }), out = await run; assert.equal(out.ok, false); assert.match(out.why, /not confirmed before the table closed/); assert.ok(early >= t.closeMs, 'said only when certain'); assert.equal(t.bodies.length, 0); assert.equal(shared.rec.entry, null); t.close();
});
test('#6083 a reload while the stake is not confirmed: the next load knows the entry and opens its move', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 1500 }), shared = { rec: null }; const p = confirming(t, { shared, f: () => new Promise(() => {}) }); p.window.stake(); shared.rec = { ...shared.rec, entry: t.mine };
  const dead = t.fetch; await new Promise((ok) => setTimeout(ok, 100));
  const q = confirming({ ...t, fetch: dead }, { shared }); await q.window.moveOn(); await until(() => t.revealed.size === 7, 9000, 'the reveal after the reload'); assert.equal(new Set(t.bodies.map((b) => b.body)).size, 1); t.close();
});
test('#6083 two tabs: with an entry out, no second stake is taken from the other tab, and both open the same move', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800 }), shared = { rec: null }, p = confirming(t, { shared, f: (...x) => unconfirmed(t, shared)(...x) }); shared.window = p.window; const run = p.window.stake(); await new Promise((ok) => setTimeout(ok, 50));
  const h = t.handoff, opener = {}, ask = { type: CONFIRM_REQUEST, v: 1, id: 'r1', round: h.round, kind: 'stake', game: h.game, stake: 100, session: 'aa'.repeat(32), commit: 'cd'.repeat(32) }, rec = { ...shared.rec, game: h.game, session: 'aa'.repeat(32), sent: [{ origin: 'https://seat1.example' }], expires: h.expires };
  const check = (r) => confirmCheck({ event: { source: opener, origin: 'https://seat1.example', data: ask }, opener, record: r, round: h.round });
  assert.equal(check({ ...rec, entry: null }).ok, true, check({ ...rec, entry: null }).why); assert.match(check(rec).why, /entry is already made/);
  const q = confirming(t, { shared }); q.window.moveOn(); assert.equal((await run).ok, true); await until(() => t.revealed.size === 7, 2500, 'all'); assert.equal(new Set(t.bodies.map((b) => b.body)).size, 1); t.close();
});
test('#6083 what may still count: an entry some seat took, or a silent seat; certain only when every seat said no', () => {
  const m = (entries, lockSaid) => K.keptStakeMaybe({ entries, lockSaid }), e = (node, status) => ({ node, status });
  assert.equal(m([e('a', 201), e('b', 409)], [{ node: 'a', status: 409, why: 'the lock is not accepted yet' }]), true); assert.equal(m([e('a', 201)], [{ node: 'a', status: 409, why: 'that round already seats its 2 players' }]), false);
  assert.equal(m([e('a', 409), e('b', 0)]), true); assert.equal(m([e('a', 409), e('b', 502)]), true); assert.equal(m([e('a', 409), e('b', 400)]), false); assert.equal(m([]), false);
  const full = (n) => ({ node: n, status: 409, why: 'that round already seats its 2 players' }); assert.equal(m([full('a'), full('b'), full('c'), full('d'), full('e'), full('f'), e('g', 0)]), false, 'a full table with one silent seat: said at once');
  assert.equal(m([full('a'), full('b'), e('c', 201), e('d', 201), e('e', 201), e('f', 201), e('g', 201)]), true);
});
test('#6083 the entry is named in the record as it goes out, and a refusal certain at once is said at once', async () => {
  const a = PAGE.indexOf('window.ARENA_STAKE_MADE = window.ARENA_STAKE_MADE || {}'), send = PAGE.indexOf('sent = await seatsSaid(await ARENACLIENT.submitPick({ entry, stakeLock: lockFor', a); assert.ok(a > 0 && send > a); assert.match(PAGE.slice(a, send), /handoffRemember\(store, \{ \.\.\.rec, entry: ARENACLIENT\.toHex\(ARENACLIENT\.entryId\(entry\)\) \}\)/); assert.ok(PAGE.slice(a, send).indexOf('maybe: true') > PAGE.slice(a, send).indexOf('ARENA_ASKED_STAKE_PROOF'), 'nothing went out before its proof');
  const t = await rpsTable({ closeInMs: 3000 }), p = confirming(t, { f: async () => ({ ok: false, why: 'the player declined' }) }); const [out, ms] = await timed(p.window.stake()); assert.equal(out.why, 'the player declined'); assert.ok(ms < 500); assert.equal(p.cards.length, 0); t.close();
});
test('#6083 only seats that say VOID are left, too few to count: one seat\'s word never ends the wait, and nothing is sent', async () => {
  let clock = Date.now(), stop = false; const from = clock, t = await rpsTable({ closeInMs: -6000, certifies: false, dead: { 0: 'refused', 1: 'refused', 2: 'refused', 3: 'refused', 4: 'refused', 5: 'refused' } });
  let ended = false;
  K.keptMoveReveal({ ...t.revealArgs(), fetcher: (u, i) => (stop ? new Promise(() => {}) : t.fetch(u, i)), now: () => clock, mono: () => clock, sleep: async (ms) => { if (stop) await new Promise(() => {}); clock += ms * 50; await new Promise((ok) => setTimeout(ok, 1)); } }).then(() => { ended = true; });
  // (half an hour of the page's time: an hour after the close every wait ends, saying that no certificate was seen)
  while (clock - from < 1_800_000) await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(ended, false, 'called VOID on one seat\'s word'); assert.equal(t.bodies.length, 0); stop = true; t.close();
});
// WHY THE WAIT MUST STAY: the lobby and the game may both post the same move, at any time after the certificate - never before it. While stakes are still open one
// dishonest seat that is sent the move reads it, and its friend at the table answers it. The watching begins with the stake request; the posting does not
test('#6083 watched from the stake request on, but no seat is sent the move or its salt before the certificate was read', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 3500, certifyMs: 900, lie: { 0: 'notNeeded', 1: 'earlyClose' } }), shared = { rec: null };
  const p = confirming(t, { shared, f: async () => { shared.rec = { ...shared.rec, entry: t.mine }; return { ok: true, result: { entry: t.mine } }; } });
  assert.equal((await p.window.stake()).ok, true); assert.equal(p.window.watching(), 1, 'watched already');
  await new Promise((ok) => setTimeout(ok, 1500)); assert.ok(t.asked.length > 0 && Date.now() < t.closeMs); assert.equal(t.bodies.length, 0, 'posted while stakes are open'); assert.ok(!t.sent.some((x) => x.includes(toHex(t.salt))));
  await until(() => t.revealed.size >= 5, 11000, 'the reveal'); assert.ok(t.certReadAt >= t.closeMs && t.bodies.every((b) => b.atMs >= t.certReadAt), 'posted before the certificate was read'); t.close();
});
test('#6083 the round opened again, after a reload or from a second tab: its entry stands, no second stake is taken', () => {
  const was = { round: 'r', entry: 'ab'.repeat(32), session: 'cd'.repeat(32) }, now = { session: 'cd'.repeat(32), resultType: 3 };
  assert.equal(K.keptStakeEntry(was, now), was.entry); assert.equal(K.keptStakeEntry(was, { ...now, resultType: 2 }), null, 'a market takes more than one'); assert.equal(K.keptStakeEntry(was, { ...now, session: 'ee'.repeat(32) }), null); assert.equal(K.keptStakeEntry(null, now), null); assert.equal(K.keptStakeEntry({ ...was, entry: null }, now), null, 'certainly refused: free to stake again');
  const a = PAGE.indexOf('window.ARENA_HANDOFF = async (o) => {'), body = PAGE.slice(a, PAGE.indexOf('if (o.moved) {', a)); assert.match(body, /if \(stands && !o\.entryIdHex\) return/); assert.match(body, /handoffRemember\(store\(\), \{ round: o\.roundIdHex, game: h\.game, entry: h\.entry/);
});
test('#6083 the entry known is not at the table but another one of the same session key is: that one is opened', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 500 }), old = t.fetch, gone = t.second; assert.ok(gone);
  const got = await K.keptMoveOpen({ handoff: t.handoff, entryHex: gone, verify: t.verify, nodes: t.seats, fetcher: old }); assert.deepEqual([got.ok, got.entry], [true, t.mine]); t.close();
});
test('#6083 the player is at another table when the first one is settled: no card is drawn over it', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800, inSet: false }), shared = { rec: null }, p = confirming(t, { shared, f: (...x) => unconfirmed(t, shared)(...x) }); shared.window = p.window; p.window.ARENA_PLAY_FRAME_AT = { round: 'ff'.repeat(32) };
  assert.equal((await p.window.stake()).ok, false); assert.equal(p.cards.length, 0); assert.equal((PAGE.match(/done\(result\(out\)\); if \(!onScreen\(\)\) return;/g) || []).length, 3); t.close();
});
// TWO WALLETS IN TWO TABS OF ONE BROWSER AT THE SAME TABLE: the round's record is shared, and the other wallet's entry is written over this one's
const theirs = (t, over = {}) => ({ round: t.handoff.round, session: t.oppSession, entry: t.opp, stake: 100, drawn: t.handoff.committee.map((x) => x.node), sent: [], hosters: [], ...over });
test('#6083 two wallets at one table: after a reload the record names the other one\'s entry, and this one\'s move is opened all the same', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800 }), shared = { rec: theirs(t) }, p = confirming(t, { shared });
  await p.window.moveOn(); await until(() => t.revealed.size >= 5, 11000, 'the reveal'); assert.ok([...t.revealed.values()].every((r) => r.entry === t.mine && r.move === t.move));
  await until(() => p.window.watching() === 0, 3000, 'the end of the watch'); await new Promise((ok) => setTimeout(ok, 50)); assert.equal(shared.rec.returned, undefined, 'the other wallet has not come back'); t.close();
});
test('#6083 two wallets at one table: a stake of this one that never counted leaves the other one\'s entry in the record', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 800, inSet: false }), shared = { rec: null };
  const p = confirming(t, { shared, f: async () => { p.window.ARENA_STAKE_MADE[t.handoff.round] = { entries: [t.mine], maybe: true, held: false }; shared.rec = theirs(t); return { ok: false, why: 'no seat took it' }; } });
  const out = await p.window.stake(); assert.match(out.why, /not confirmed before the table closed/); assert.equal(shared.rec.entry, t.opp); t.close();
});
// A GAME PLAYED AT A NODE'S OWN ADDRESS TAKES THIS PAGE AWAY, and with it the one that was to open the move
test('#6083 back from another game (?returned names that round): the move hidden at the table is opened by this load too', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 500 }), p = confirming(t, { shared: { rec: null } });
  p.window.START(); await until(() => t.revealed.size >= 5, 11000, 'the reveal'); t.close();
});
test('#6083 leaving for Next Block with a move hidden: asked before, to stay is the first choice, the time counts down; a framed game and the same table ask nothing', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: 2000 }), p = confirming(t, { shared: { rec: null } }), nb = { round: 'dd'.repeat(32), game: { name: 'nextblock', version: 16 } }; let went = 0; const first = (o) => p.window.ARENA_MOVE_FIRST({ go: () => { went += 1; }, ...o });
  assert.equal(first(nb), null, 'nothing staked'); await p.window.moveOn(); await until(() => t.asked.some((x) => /entry/.test(x)), 9000, 'the entry seen'); await new Promise((ok) => setTimeout(ok, 100));
  assert.match(first(nb), /choice is opened first - nothing was entered/); const [title, lines, buttons] = p.drawn.at(-1);
  assert.equal(title, 'Your choice is not open yet'); assert.match(lines[0].text, /^Your Rock Paper Scissors choice is opened in (0:0\d|a moment)\. Leave now and you may lose your stake\.$/);
  assert.deepEqual(plain(buttons.map((b) => [b.label, !!b.go])), [['Stay until it is open', true], ['Leave now', false]]); assert.equal(went, 0); buttons[1].onclick(); assert.equal(went, 1);
  assert.equal(first({ round: t.handoff.round, game: null }), null, 'the same table'); assert.equal(first({ round: 'dd'.repeat(32), game: { name: 'rock-paper-scissors', version: 20 } }), null, 'played inside this page');
  first(nb); await until(() => p.window.watching() === 0, 12000, 'the move open'); await new Promise((ok) => setTimeout(ok, 400)); assert.equal(p.line.textContent, 'Your Rock Paper Scissors choice is open now. You can go on.'); assert.equal(first(nb), null, 'open: free to go'); t.close();
});
test('#6083 a reload with the entry out, and no seat has answered yet: another game started by its tile asks first all the same; an order in a market asks nothing', async () => {
  const nb = { round: 'dd'.repeat(32), game: { name: 'nextblock', version: 16 }, go() {} }, silent = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((i) => [i, 'silent']));
  for (const [resultType, asks] of [[3, true], [2, false]]) { forgetRounds(); const t = await rpsTable({ closeInMs: 1500, dead: { ...silent } }), p = confirming(t, { shared: { rec: null } });
    p.window.ARENA_GAMES_FULL[0].manifest = { resultType }; p.shared.rec = { ...p.shared.rec, game: t.handoff.game, entry: t.mine }; p.window.moveOn(); await until(() => p.window.ARENA_AT_TABLE(t.handoff.round), 1000, 'the entry in the record');
    const said = p.window.ARENA_MOVE_FIRST(nb); if (asks) assert.match(String(said), /choice is opened first - nothing was entered/); else assert.equal(said, null);
    for (const i of Object.keys(t.dead)) delete t.dead[i]; t.close(); }   // the seats answer again, so the page's own loop ends and the file with it
});
test('#6083 the tap on another game asks before anything of it is entered', () => {
  const a = PAGE.indexOf('join(id, { holdUntilMs = 0, next = false, link = false, leave = false'), ask = PAGE.indexOf('window.ARENA_MOVE_FIRST({ round: id', a); assert.ok(a > 0 && ask > a);
  for (const x of ['window.ARENA_HOSTED_LOOK(id, c)', 'window.ARENA_HOSTED_GO(id)', "'&play=1'"]) assert.ok(PAGE.indexOf(x, a) > ask, x); assert.match(PAGE.slice(ask, ask + 400), /leave: true \}\)/);
});
// "Go on" was pressed minutes after the tile had looked at the time (found by the critic): the join itself asks for the tile's time again
test('#6083 gone on with after the wait: a paid round that closes within the tile\'s 45 s is not joined, one with time left and a free one are', () => {
  const i = PAGE.indexOf('join(id, { holdUntilMs = 0, next = false, link = false, leave = false'), j = PAGE.indexOf('          const back = from ?? location.search;', i); assert.ok(i > 0 && j > i);
  for (const [leftMs, stakeSats, joined] of [[60000, 100, true], [44000, 100, false], [10000, 100, false], [10000, 0, true], [2000, 0, false]]) {
    const id = 'dd'.repeat(32), row = { id, joinable: true, free: !stakeSats, entryCloseMs: Date.now() + leftMs, contract: { gameId: 'n' } }, asked = [];
    const window = { ARENA_LOBBY: [{ id, join: '?x', stakeSats, raw: row }], ARENA_LOBBY_ROWS: [row], ARENA_GAMES_FULL: [{ id: 'n', manifest: { gameName: 'nextblock', version: 16, resultType: 1 } }], ARENA_MOVE_FIRST: ({ go }) => { asked.push(go); return 'opened first'; } };
    vm.runInNewContext('window.ARENA_LOBBY_ACT = { ' + PAGE.slice(i, j) + '\n return "JOINS"; } };', { window, ARENACLIENT: { toHex: (x) => x, handoffHostedRound: () => true, handoffEntersInGame: () => false, hostedEntryLead }, ORDER_CUTOFF_MS: 3000, pickFor: () => null, notJoinableWhy: () => 'x',
      console: { log() {}, warn() {}, error() {} }, Date, Number, String, Object, Promise, Math, setTimeout });
    window.ARENA_LOBBY_ACT.join(id); if (leftMs < 3000) { assert.equal(asked.length, 0); continue; }
    const got = asked[0](); if (joined) assert.equal(got, 'JOINS', leftMs + ' ms, ' + stakeSats + ' sat'); else { assert.notEqual(got, 'JOINS', leftMs + ' ms'); assert.match(window.ARENA_JOIN.why, /too late for this round - tap again for the next one/); }
  }
});
test('#6083 a page without the handoff still says only what is certain: the lock set is read, nothing is opened', async () => {
  for (const [o, certified] of [[{}, true], [{ inSet: false }, false], [{ certifies: false }, false]]) { forgetRounds(); const t = await rpsTable({ closeInMs: 700, seed: certified ? 41 : o.inSet === false ? 42 : 43, ...o });
    const got = await K.keptStakeWatch({ round: t.handoff.round, entry: t.mine, nodes: t.seats, drawn: t.handoff.committee.map((x) => x.node), verify: t.verify, fetcher: t.fetch }); assert.equal(got.certified, certified); assert.ok(Date.now() >= t.closeMs); assert.equal(t.bodies.length, 0); t.close(); }
});
