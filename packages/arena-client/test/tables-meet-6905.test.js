// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TWO PLAYERS WHO TAP A PAID ROCK PAPER SCISSORS TOGETHER SIT AT ONE TABLE (kanban #6905: in 8 of 40 play tests they sat at two, each alone, both rounds void). The page's own lobby of a hosted
// game is run here, once per player, over a small document; the clock is the test's. Tables of 100 sat close every minute, two in the same second, as the live grids post them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as H from '../src/handoff.js';
const W = await import('../src/table-waits.js').catch(() => ({}));   // (not on the page before)

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = PAGE.indexOf(a); assert.ok(i > 0, a); return PAGE.slice(i, PAGE.indexOf(b, i)); };
const RPS = '22'.repeat(32), FED = 'b1'.repeat(32), U8 = (h) => Uint8Array.from(Buffer.from(h, 'hex')), T0 = 1800000000000, NEED = 90000;
const NODES = Array.from({ length: 7 }, (_, i) => String(i + 1).repeat(64).slice(0, 64));
export const id = (n) => n.toString(16).padStart(2, '0').repeat(32);
export const READY = { parts: [{ federation: FED, sats: 3000 }] }, ARRIVING = { arriving: 3000, parts: [{ federation: FED, sats: 3000, arriving: 3000 }] };

function el(tag = 'div') {
  const e = { tag, children: [], dataset: {}, style: {}, on: {}, _t: '', classes: new Set(), setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
    classList: { add: (c) => e.classes.add(c), remove: (c) => e.classes.delete(c), contains: (c) => e.classes.has(c), toggle: (c, on) => { (on === undefined ? !e.classes.has(c) : on) ? e.classes.add(c) : e.classes.delete(c); } },
    set className(v) { e.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }, get className() { return [...e.classes].join(' '); },
    get textContent() { return e._t + e.children.map((c) => c.textContent).join(''); }, set textContent(v) { e._t = String(v); e.children = []; },
    get firstChild() { return e.children[0]; }, get lastChild() { return e.children.at(-1); }, appendChild: (x) => e.append(x), append: (...xs) => { for (const x of xs) { x.parent = e; e.children.push(x); } }, remove: () => { if (e.parent) e.parent.children = e.parent.children.filter((x) => x !== e); },
    all: () => e.children.flatMap((c) => [c, ...c.all()]), querySelector: (q) => e.querySelectorAll(q)[0] || null, closest: () => (e.classes.has('tile') ? e : null), addEventListener: (k, f) => { (e.on[k] ||= []).push(f); },
    querySelectorAll: (q) => e.all().filter((x) => q.split(' ').at(-1).split('.').every((p, i) => (i === 0 ? !p || x.tag === p : x.classes.has(p)))) };
  return e;
}
/** One player's page on the shared clock `t` ({ now }): `rows()` what its lobby lists, `bal` its wallet, `ready(row)` whether its join can be made. */
export function player(t, { rows, bal = READY, ready = () => ({ go: true, why: '' }) }) {
  const games = el(), list = el(); list.className = 'list'; const why = el(); why.className = 'why'; games.append(el('h2'), list, why);
  const tile = el('button'); tile.className = 'tile game'; tile.dataset.game = RPS; tile.dataset.stake = '100'; list.append(tile);
  const p = { sat: null, ticks: [], tile, log: [], bal };
  const document = { getElementById: (x) => (x === 'arena-games' ? games : null), createElement: el, querySelectorAll: () => [tile], body: el(), addEventListener() {}, removeEventListener() {} };
  const ARENACLIENT = { ...H, ...W, toHex: (u) => Buffer.from(u).toString('hex'), loadsFirst: null, roundTakesStake: null, handoffReturned: () => false,
    hostedPick: (rs, o) => H.hostedPick(rs, { nowMs: t.now, ...o }), hostedKinds: (rs) => H.hostedKinds(rs, { nowMs: t.now }) };   // the test's clock
  const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_HOSTED_QUIET: RPS, ARENA_GAME_FAMILY: [], ARENA_LOBBY_ROWS: [], ARENA_JOIN: null, get ARENA_WALLET_BALANCE() { return p.bal; }, ARENA_HOSTED_READY: (f, r) => ready(r), ARENA_PAID_PICK: (x) => ({ id: x, why: '' }),
    ARENA_LOBBY_ACT: { join: (x) => { p.sat = x; window.ARENA_JOIN = { round: x, state: 'joining', stage: '' }; } }, ArenaText: { say: (e, s) => { if (e) e.textContent = s; } }, addEventListener() {} };
  const box = { window, document, ARENACLIENT, rowHosted: () => true, console: { log: (s) => p.log.push(String(s)), warn() {} }, Date: { now: () => t.now }, setInterval: (f) => { p.ticks.push(f); return 1; }, clearInterval() {}, setTimeout: (f) => f(), URLSearchParams, Promise, Uint8Array, BigInt, AbortSignal: { timeout: () => null },
    fetch: async () => { throw new Error('no net'); }, location: { search: '?game=x', pathname: '/site/', origin: 'https://s', hash: '', reload() {} }, history: { replaceState() {}, state: null }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  box.globalThis = box; vm.createContext(box);
  vm.runInContext(cut('    function tileOf(game) {', '    function hostedGameLobby(game) {') + cut('    function hostedGameLobby(game) {', '    window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;') + '\nthis.go = hostedGameLobby;', box);
  const set = () => { window.ARENA_LOBBY_ROWS = rows(); };
  p.tap = () => { set(); box.go({ id: RPS, name: 'rock-paper-scissors', title: 'Rock Paper Scissors', versions: [RPS], manifest: { requiredProtocolVersion: 40, resultType: 3 } }); p.step(); };
  p.step = () => { set(); for (const f of p.ticks) f(); }; p.window = window;
  return p;
}
/** A table of `n` closing `left` ms from T0; `o` overrides what this page knows of it. */
export const table = (n, left, o = {}) => ({ id: id(n), joinable: true, free: false, stakeMsat: '100000', entryCloseMs: T0 + left, startTimeMs: T0 + left, signerNodesAgree: 7, needed: 5, said: [], contract: { gameId: U8(RPS), federationId: U8(FED), stakeMsat: 100000n, protocolVersion: 42, gameVerifySlots: 7, nodes: NODES.map(U8) }, raw: {}, ...o });
export const GRID = () => [table(9, 74000), table(4, 134000), table(8, 134000), table(3, 194000), table(7, 194000), table(2, 254000)];
export const run = (t, ps, seconds) => { for (let i = 0; i < seconds; i++) { t.now += 1000; for (const p of ps) p.step(); } };

test('#6905 b) both tap in the same second, one wallet opens 16 s later, past the minute\'s edge: one table', () => {
  const t = { now: T0 }, A = player(t, { rows: GRID }), B = player(t, { rows: GRID, bal: null, ready: () => ({ go: t.now - T0 >= 16000, why: 'Your wallet is still opening - you join as soon as it is ready.' }) });
  A.tap(); B.tap(); run(t, [A, B], 10); B.bal = READY; run(t, [A, B], 8);
  assert.equal(A.sat, id(4)); assert.equal(B.sat, id(4), 'the waiting page picked another table');
});
test('#6905 b) the table of the tap has not the time a stake needs any more: the next one, and the page says so', () => {
  for (const [bal, wait] of [[READY, 50], [ARRIVING, 16]]) {   // ready sats: kept to 90 s; sats still on their way: to 120 s, as any tap
    const t = { now: T0 }, B = player(t, { rows: GRID, bal, ready: () => ({ go: t.now - T0 >= wait * 1000, why: 'Your wallet is still opening - you join as soon as it is ready.' }) });
    B.tap(); run(t, [B], wait + 1); assert.equal(B.sat, id(3)); assert.match(B.tile.textContent, /The table you tapped closes too soon now, so you join the next one\./);
  }
});
test('#6905 b) the table of the tap closed or gone while the page waits is never joined late', () => {
  let gone = false; const t = { now: T0 }, B = player(t, { rows: () => GRID().filter((r) => !(gone && r.id === id(4))), ready: () => ({ go: t.now - T0 >= 10000, why: 'Loading the wallet' }) });
  B.tap(); run(t, [B], 5); gone = true; run(t, [B], 6); assert.equal(B.sat, id(8)); assert.match(B.tile.textContent, /is not open any more, so you join another one/);
});

test('#6905 a) two pages whose lists differ: a table short only of seats not heard is the same table', () => {
  const t = { now: T0 }, seen = (o) => () => GRID().map((r) => (r.id === id(4) ? { ...r, ...o } : r));
  const A = player(t, { rows: GRID }), B = player(t, { rows: seen({ joinable: false, short: true, signerNodesAgree: 4 }) }), C = player(t, { rows: seen({ joinable: false, short: false, signerNodesAgree: 4 }) });
  for (const p of [A, B, C]) p.tap(); run(t, [A, B, C], 2);
  assert.equal(A.sat, id(4)); assert.equal(B.sat, id(4), 'the page with fewer answers sat somewhere else');
  assert.equal(C.sat, id(8), 'a table that seats said no to was taken');
  assert.ok(B.log.some((l) => l.endsWith('tables at the tap: 09090909 7/5 74 s, 04040404 4/5 short 134 s, 08080808 7/5 134 s - took 04040404')), B.log.join('\n'));
  assert.ok(B.log.filter((l) => /tables at the tap/.test(l)).every((l) => !/https?:|[0-9a-f]{12}/.test(l)), 'an address or a key in the log line');
});

// the row's word itself, from signed lists
const { fetchLobby, forgetSkippedNodes } = await import('../src/lobby.js');
const { keepRoundContract } = await import('../src/join.js');
const { lobbyListingId } = await import('../../arena-protocol/src/lobby-listing.js');
const { schnorr } = await import('@noble/curves/secp256k1.js');
const secrets = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0x41 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s)), hex = (u) => Buffer.from(u).toString('hex');
const seatsSay = async (words, joined = []) => {   // words[i]: 'yes', 'no' (not assigned), 'none' (does not list it), 'silent', 'forged'
  forgetSkippedNodes(); const now = Date.now(), rid = id(0x5a);
  keepRoundContract(rid, { seriesId: new Uint8Array(32).fill(9), roundIndex: 0, gameId: U8(RPS), nodes: keys, gameVerifySlots: 7, settlementSlots: 7, simCoreHash: new Uint8Array(32).fill(1), networkId: new Uint8Array(32), federationId: U8(FED),
    committeeTimeMs: BigInt(now - 1000), startTimeMs: BigInt(now + 130000), entryCloseMs: BigInt(now + 130000), blockTicks: 900, stakeMsat: 100000n, protocolVersion: 41 }, 'https://s1');
  const fetcher = async (u) => { const i = Number(new URL(u).hostname.split('.')[0].slice(1)) - 1, w = words[i]; if (w === 'silent') throw Object.assign(new Error('late'), { silent: true });
    const f = { phase: 'open', assignedHere: w !== 'no', joined: joined[i] || 0, playing: 0 }, sig = hex(schnorr.sign(lobbyListingId({ roundId: U8(rid), nodePubkey: keys[i], nowMs: BigInt(now), ...f }), secrets[w === 'forged' ? (i + 1) % 7 : i]));
    return new Response(JSON.stringify({ node: hex(keys[i]), nowMs: String(now), rounds: w === 'none' ? [] : [{ id: rid, ...f, free: false, entryCloseMs: String(now + 130000), committee: { drawn: true, seated: { game: true, settlement: true } }, sig }] })); };
  return (await fetchLobby({ nodes: words.map((_, i) => `https://s${i + 1}.example`), fetcher, verify: (s, m, k) => schnorr.verify(s, m, k), nowMs: now })).rows[0];
};
const Y = 'yes', N = 'none', S = 'silent';
test('#6905 a) short: at least three yes, enough not heard to reach five; a seat that is heard and does not say yes is a no', async () => {
  const cases = [[[Y, Y, Y, Y, Y, S, S], true, false], [[Y, Y, Y, Y, S, S, S], false, true], [[Y, Y, Y, S, S, N, N], false, true], [[Y, Y, Y, S, N, N, N], false, false], [[Y, Y, Y, 'no', 'no', 'no', S], false, false],
    [[Y, Y, S, S, S, S, S], false, false], [[Y, Y, Y, N, N, N, N], false, false], [[Y, Y, Y, Y, N, N, N], false, false], [[Y, Y, 'forged', 'forged', 'forged', S, S], false, false]];
  for (const [w, joinable, short] of cases) { const r = await seatsSay(w); assert.deepEqual([r.joinable, r.short], [joinable, short], w.join(' ')); }
});

test('#6905 a) three seats that invent an open table cost a look at it, never a stake: refused in plain words, and the next tap takes another', async () => {
  // the four honest seats are silent at the tap, then say no
  assert.equal((await seatsSay([Y, Y, Y, S, S, S, S])).short, true); assert.equal((await seatsSay([Y, Y, Y, N, N, N, N])).short, false);
  const rowsOf = (o) => [table(4, 134000, { joinable: false, signerNodesAgree: 3, ...o }), table(3, 194000)], why = cut('      const notJoinableWhy = (id) => {', '      // A BALANCE THAT CANNOT BE PLAYED SAYS SO');
  const find = cut('          let r = (window.ARENA_LOBBY || []).find(', '          { const closeAt = Number(');
  const act = (rows, asked) => { const window = { ARENA_STAKE_WORDS: (_, said) => said, ARENA_LOBBY: [], ARENA_LOBBY_ROWS: rows, ARENA_STAKE_ASKED: asked ? { round: id(4) } : null, ARENA_GAMES_FULL: [{ id: RPS, manifest: { resultType: 3, requiredProtocolVersion: 40 } }] };
    const got = new Function('window', 'id', 'next', 'link', 'holdUntilMs', 'ARENACLIENT', 'rowSearch', 'search', 'ORDER_CUTOFF_MS', 'answer', 'Date', `const checked = false;\n${why}\n${find}\nreturn { row: r };`)(window, id(4), false, false, 0,
      { ...H, toHex: hex, lobbyStakeSats: () => 100, lobbyJoinSearch: () => '?x' }, new Map(), '', 3000, (ok, w, more) => ({ ok, why: (more && more.why) || w }), { now: () => T0 }); return { ...got, window }; };
  assert.equal(act(rowsOf({ short: true }), false).row.id, id(4), 'its game is not opened');
  const refused = act(rowsOf({ short: true }), true); assert.equal(refused.row, undefined, 'a stake went to a table five seats do not know');
  assert.match(refused.why, /too few of this table's nodes answer right now\. Nothing was staked\. Tap again for another table/);
  assert.equal(act(rowsOf({ short: false }), true).row, undefined); assert.equal(act(rowsOf({ short: false }), false).row, undefined);
  const t = { now: T0 }, P = player(t, { rows: () => rowsOf({ short: true }) }); P.window.ARENA_NO_HOME = new Map([[id(4), T0]]); P.tap(); run(t, [P], 1); assert.equal(P.sat, id(3), 'the refused table is offered again at once');
});

const sat = (n, words) => words.map((joined, i) => ({ key: NODES[i], node: `https://s${i + 1}`, joined, counts: true }));   // what each seat of a table says
test('#6905 c) one player waits: the next one, 14 s later and past the edge, sits down with him; a third takes another table', () => {
  let joined = [0, 0, 0, 0, 0, 0, 0]; const t = { now: T0 }, rows = () => GRID().map((r) => (r.id === id(4) ? { ...r, said: sat(4, joined) } : r)), A = player(t, { rows });
  A.tap(); assert.equal(A.sat, id(4)); run(t, [A], 18); joined = [1, 1, 1, 0, 0, 0, 0];
  const B = player(t, { rows }); B.tap(); assert.equal(B.sat, id(4), 'the next player sat alone');
  joined = [2, 2, 2, 1, 1, 1, 1]; const C = player(t, { rows }); C.tap(); assert.equal(C.sat, id(3), 'a third player was sent to a full table');
  joined = [2, 1, 1, 1, 1, 1, 1]; const D = player(t, { rows }); D.tap(); assert.equal(D.sat, id(3), 'a table that may be full was preferred');
  const late = player(t, { rows: () => GRID().map((r) => (r.id === id(4) ? { ...r, said: sat(4, [1, 1, 1, 1, 1, 1, 1]) } : r)), bal: ARRIVING }); late.tap(); assert.equal(late.sat, id(3), 'a stake still on its way was sent to a table it can not reach');
});
test('#6905 c) a waiting player is no reason once too little time is left, and the table is reached to the last second before', () => {
  for (const [left, want] of [[NEED, id(4)], [NEED - 1000, id(3)]]) { const t = { now: T0 + 134000 - left }, B = player(t, { rows: () => GRID().map((r) => (r.id === id(4) ? { ...r, said: sat(4, [1, 1, 1, 1, 1, 1, 1]) } : r)) }); B.tap(); assert.equal(B.sat, want, String(left)); }
});
test('#6905 c) two lying seats neither fill a table nor seat anybody', () => {
  const t = { now: T0 }, page = (words) => { const P = player(t, { rows: () => GRID().map((r) => (r.id === id(3) ? { ...r, said: sat(3, words) } : r.id === id(4) ? { ...r, said: sat(4, words) } : r)) }); P.tap(); return P.sat; };
  assert.equal(page([2, 2, 0, 0, 0, 0, 0]), id(4)); assert.equal(page([1, 1, 0, 0, 0, 0, 0]), id(4));
  assert.deepEqual([[1, 1, 0, 0, 0, 0, 0], [1, 1, 1, 0, 0, 0, 0], [2, 1, 1, 1, 1, 1, 1], [2, 2, 2, 1, 1, 1, 1], []].map((x) => W.tableSits(x)), [0, 1, 0, 2, 0]);
});
test('#6905 c) four players tap in the same second: at most two tables by the page, and a page that sees a full one takes the next', () => {
  const t = { now: T0 }, joined = new Map(), rows = () => GRID().map((r) => ({ ...r, said: sat(0, Array(7).fill(joined.get(r.id) || 0)) })), P = [0, 1, 2, 3].map(() => player(t, { rows }));
  for (const p of P) p.tap(); assert.deepEqual(P.map((p) => p.sat), Array(4).fill(id(4)), 'nobody is known to sit anywhere yet');
  // two of the stakes are taken; the seats refuse the others before a lock (h2hLockRecheck, below), and each taps again
  joined.set(id(4), 2); t.now += 8000; const third = player(t, { rows }), fourth = player(t, { rows }); third.tap(); joined.set(third.sat, 1); fourth.tap(); assert.equal(third.sat, id(8)); assert.equal(fourth.sat, id(8), 'the two that were refused did not meet');
});
test('#6905 c) two going for the last place: the later one is refused before his lock, in the words for a full table', async () => {
  const { h2hLockRecheck } = await import('../src/join.js'), nodes = keys.map((_, i) => `https://s${i + 1}.example`);
  const full = 'handout refused: that table is full - the round already seats game "rock-paper-scissors"\'s 2 players; nothing is locked, tap the next round';
  // a seat outside the round answers first, and its word is not the reason
  const why = await h2hLockRecheck({ stake: { body: new Uint8Array([1]), handout: { needed: 5 } }, nodes: ['https://out.example', ...nodes], needed: 5, entryCloseMs: Date.now() + 60000, leadMs: 5000, waitMs: 1000,
    fetcher: async (u) => new Response(u.startsWith('https://out') ? 'this node is not one of the signer nodes that handout was dealt to' : full, { status: 409 }) });
  const line = cut('                throw new Error(/table is full/', '\n').trim(); let said = null; try { new Function('h2hLate', line)(why); } catch (e) { said = e.message; }
  assert.equal(said, 'that table filled before the lock - nothing was locked, tap the next round');
});
test('#6905 c) the counts are read from few seats, signed and fresh, without a word about the player', async () => {
  const now = Date.now(), rid = id(0x5b), asked = [], row = { id: rid, contract: { gameId: U8(RPS), nodes: keys, gameVerifySlots: 7 }, said: keys.map((k, i) => ({ key: hex(k), node: `https://s${i + 1}.example/` })) };
  const say = (words, at = now) => async (u, o) => { asked.push([u, o && o.method]); const i = Number(new URL(u).hostname.split('.')[0].slice(1)) - 1, w = words[i], f = { phase: 'open', assignedHere: true, joined: Math.abs(w), playing: 0 };
    return new Response(JSON.stringify({ node: hex(keys[i]), nowMs: String(at), rounds: [{ id: rid, ...f, sig: hex(schnorr.sign(lobbyListingId({ roundId: U8(rid), nodePubkey: keys[i], nowMs: BigInt(at), ...f }), secrets[w < 0 ? (i + 1) % 7 : i])) }] })); };
  const read = async (words, o = {}, at) => (await W.readTableSits([row], { fetcher: say(words, at), verify: (s, m, k) => schnorr.verify(s, m, k), ...o })).get(rid) || 0;
  assert.equal(await read([1, 1, 1, 1, 1, 1, 1]), 1); assert.equal(asked.length, 4); assert.ok(asked.every(([u, m]) => !m && /\/rounds\?next=3&compact=1&games=2{64}$/.test(u)), JSON.stringify(asked[0]));
  assert.equal(await read([2, 2, 2, 2, 2, 2, 2], { all: true }), 2); assert.equal(asked.length, 11);
  assert.equal(await read([-1, -1, -1, -1, -1, -1, -1]), 0, 'counts signed by another key'); assert.equal(await read([1, 1, 1, 1, 1, 1, 1], {}, now - 61000), 0, 'counts from an old list');
});

test('#6905 a lobby left open reads the counts 12 times and then not again; a movement or a finger on the tile starts it, a hidden tab never', async () => {
  const src = cut('    const TABLES = { sits: new Map()', '    function tileReadsGoOn(tiles) {'), on = {}, reads = [], t = { now: T0 }; let tick = null, rows = [];
  const document = { hidden: false, addEventListener: (k, f) => { (on[k] ||= []).push(f); } }, fire = (k, e = {}) => (on[k] || []).forEach((f) => f(e));
  const window = { ARENA_GAMES_FULL: [{ id: RPS, manifest: { resultType: 3 } }], ARENA_CURVE: { verify: () => true }, get ARENA_TILE_ROWS() { return rows; } };
  const go = new Function('window', 'document', 'ARENACLIENT', 'Date', 'setInterval', 'setTimeout', 'entryWaits', `${src}\nreturn tablesGoOn;`)(window, document, { ...W, toHex: hex, readTableSits: async (r) => { reads.push({ at: t.now, ids: r.map((x) => x.id) }); return new Map(); } }, { now: () => t.now }, (f) => { tick = f; }, () => {}, () => false);
  const live = () => { const k = Math.floor((t.now - T0) / 60000); return [0, 1, 2, 3, 4, 5, 6].flatMap((i) => [table(2 * (k + i) + 1, 74000 + (k + i) * 60000), table(2 * (k + i) + 2, 74000 + (k + i) * 60000)]); };
  const pass = async (s) => { for (let i = 0; i < s / 2; i++) { t.now += 2000; rows = live(); tick(); await null; await null; await null; } };
  rows = live(); go(); await pass(3600);
  console.log(`  FACTS an idle hour: ${reads.length} reads, the last after ${(reads.at(-1).at - T0) / 1000} s; ${reads.length * 24} KB; tables asked for each time ${Math.min(...reads.map((r) => r.ids.length))} to ${Math.max(...reads.map((r) => r.ids.length))} of 14`);
  assert.ok(reads.length <= 12 && reads.at(-1).at - T0 <= 302000); assert.ok(reads.every((r) => r.ids.length >= 2 && r.ids.length <= 4));
  let n = reads.length; fire('pointerdown', { target: { closest: () => ({}) } }); await pass(2); assert.equal(reads.length, n + 1, 'the finger on the tile');
  await pass(1200); n = reads.length; fire('pointermove'); await pass(4); assert.equal(reads.length, n + 1); document.hidden = true; await pass(60); assert.equal(reads.length, n + 1, 'a hidden tab read');
});
test('#6905 only the tables the next tap could take are asked for', () => {
  const ids = (now) => W.nextTables(GRID(), { nowMs: now }).map((r) => r.id);
  assert.deepEqual(ids(T0 - 10000), [id(4), id(8)]);
  assert.deepEqual(ids(T0), [id(4), id(8), id(3), id(7)], 'just before the edge both minutes');
  assert.deepEqual(ids(T0 + 40000), [id(4), id(8), id(3), id(7)]); assert.deepEqual(ids(T0 + 46000), [id(3), id(7)]);
});
test('#6905 a table too few of the asked seats speak of keeps what its list said', async () => {
  const now = Date.now(), row = { id: id(0x5c), contract: { gameId: U8(RPS), nodes: keys, gameVerifySlots: 7 }, said: keys.map((k, i) => ({ key: hex(k), node: `https://s${i + 1}.example/` })) };
  const got = await W.readTableSits([row], { verify: () => true, fetcher: async (u) => new Response(JSON.stringify({ node: hex(keys[Number(new URL(u).hostname[1]) - 1]), nowMs: String(now), rounds: [] })) }); assert.equal(got.has(row.id), false);
});
