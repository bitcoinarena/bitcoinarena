// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5412 (decision (a1), 2026-12-18): the page with the pocket on by default (#5152) was tried against the live protocol-41 seats before
// the 42 roll. Every paid entry was refused: Up or Down "the pocket ticket is signed by 0 of the round's seats, 5 are needed", Rock Paper
// Scissors "4 of the 5 seats needed to open this stake took the handout". Seats below 42 sign no pocket ticket, and a tab in pocket mode holds
// no seed and no money of its own, so it cannot pay an older round. The fix: the login page hands over the pocket only to a node that offers
// rounds of 42 or later (pocketForNode), else it hands over the seed as before. The lobby's pocket does not ask the frame for an older round
// (pocketPaysRound) and says why.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as verifyPocket from '../src/verify-pocket.js';
const { pocketForNode, handoverWallet, POCKET_ROUNDS_READ, POCKET_ROUNDS_MOST = 64, POCKET_SOON_MS } = verifyPocket;   // POCKET_ROUNDS_MOST: kanban #6065
import { pocketLobby, pocketPaysRound } from '../src/pocket-lobby.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { POCKET_VERSION } from '../../arena-protocol/src/constants.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const SEATS = ['11', '22', '33', '44', '55'].map((b) => new Uint8Array(32).fill(parseInt(b, 16)));
// a round that starts in ten minutes, as a seat lists it
const contractAt = (protocolVersion, n = 0, inMs = 600000) => { const c = { ...contractFor(SEATS, 600000n + BigInt(n), ['http://x']), protocolVersion, stakeMsat: 100_000n }, by = BigInt(Date.now() + inMs + n) - BigInt(c.startTimeMs);
  for (const k of ['committeeTimeMs', 'startTimeMs']) c[k] = BigInt(c[k]) + by; c.entryCloseMs = c.startTimeMs + 45000n; return c; };
const rowOf = (c, name) => ({ id: toHex(roundId(c)), bytes: encodeRoundContract(c), ...(name ? { name } : {}) });

/** A node as the login page reads it: GET /rounds lists ids, GET /round?id= answers the contract bytes. */
function node(rows, { list = null } = {}) {
  const asked = [];
  const byId = new Map(rows.map((r) => [r.id, r.bytes]));
  return {
    asked,
    readJson: async (u) => { asked.push(u); return list || { rounds: rows.map((r) => ({ id: r.id, ...(r.name ? { game: { name: r.name } } : {}) })) }; },
    readBytes: async (u) => { asked.push(u); const id = new URL(u).searchParams.get('id'); return byId.get(id) || null; },
  };
}

test('#5412 a node of protocol-41 rounds only: no pocket pays there', async () => {
  const n = node([rowOf(contractAt(41, 1)), rowOf(contractAt(41, 2))]);
  const pf = await pocketForNode({ base: 'https://seat.example', ...n });
  assert.equal(pf.on, false);
  assert.match(pf.why, /protocol 41/);
  assert.ok(n.asked[0].startsWith('https://seat.example/rounds?next=1&ahead='), 'the node\'s own list is read');
});

test('#5412 a node whose rounds all run 42: the pocket', async () => {
  const r42 = rowOf(contractAt(POCKET_VERSION, 3));
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([r42, rowOf(contractAt(POCKET_VERSION, 4))]) });
  assert.equal(pf.on, true);
  assert.equal(pf.round, r42.id);
  assert.equal(pf.protocol, POCKET_VERSION);
  assert.deepEqual(handoverWallet({ on: pf.on, seedHex: 'ab'.repeat(32) }), { pocket: 1 }, 'no seed goes to the node');
});

test('#5412 a round counts only by contract bytes that hash to its listed id; nothing listed or nothing readable: no pocket', async () => {
  const real41 = rowOf(contractAt(41, 1)), fake42 = rowOf(contractAt(POCKET_VERSION, 9));
  // a node that lists a 41 round's id but answers a 42 contract for it
  const lying = await pocketForNode({ base: 'https://seat.example', ...node([{ id: real41.id, bytes: fake42.bytes }]) });
  assert.equal(lying.on, false);
  assert.equal(lying.why, 'no round of the node read');
  assert.equal((await pocketForNode({ base: 'https://seat.example', ...node([]) })).on, false);
  const broken = { readJson: async () => { throw new Error('offline'); }, readBytes: async () => null };
  assert.deepEqual(await pocketForNode({ base: 'https://seat.example', ...broken }), { on: false, why: 'the node lists no round' });
  const notHex = await pocketForNode({ base: 'https://seat.example', ...node([], { list: { rounds: [{ id: 'nope' }] } }) });
  assert.equal(notHex.on, false);
});

test('#5412 #5414 every listed round is read, at most POCKET_ROUNDS_READ at a time', async () => {
  const rows = Array.from({ length: POCKET_ROUNDS_READ + 4 }, (_, i) => rowOf(contractAt(41, i))), n = node(rows); let now = 0, most = 0;
  await pocketForNode({ base: 'https://seat.example', ...n, readBytes: async (u) => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 2)); now--; return n.readBytes(u); } });
  assert.equal(n.asked.filter((u) => u.includes('/round?id=')).length, rows.length); assert.equal(most, POCKET_ROUNDS_READ);
});

test('#6065 #6586 a pocket pays wherever one game for sats has a round for it: a game at 41 behind it keeps nobody out, and one behind eight at 41 is found', async () => {
  // the lists of 2026-12-23: Next Block and Rock Paper Scissors at 42 come first, Up or Down (41) and Orange Pill Run stand behind them
  const front = Array.from({ length: POCKET_ROUNDS_READ }, (_, i) => rowOf(contractAt(POCKET_VERSION, i)));
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([...front, rowOf(contractAt(41, 90), 'btc-updown-15m')]) });
  assert.equal(pf.on, true);
  const late = await pocketForNode({ base: 'https://seat.example', ...node([...Array.from({ length: POCKET_ROUNDS_READ }, (_, i) => rowOf(contractAt(41, i))), rowOf(contractAt(POCKET_VERSION, 90), 'nextblock')]) }); assert.equal(late.on, true);
  // and three full reads of 42 rounds alone are the pocket
  const all42 = await pocketForNode({ base: 'https://seat.example', ...node(Array.from({ length: 3 * POCKET_ROUNDS_READ }, (_, i) => rowOf(contractAt(POCKET_VERSION, i)))) });
  assert.equal(all42.on, true);
});

test('#6065 of a node that lists very many rounds only so many are read', async () => {
  const n = node([...Array.from({ length: POCKET_ROUNDS_MOST }, (_, i) => rowOf(contractAt(41, i))), rowOf(contractAt(POCKET_VERSION, 1))]);
  assert.equal((await pocketForNode({ base: 'https://seat.example', ...n })).on, false); assert.equal(n.asked.filter((u) => u.includes('/round?id=')).length, POCKET_ROUNDS_MOST);
});

test('#5412 the lobby\'s pocket does not ask the frame for a round below 42, and says why', async () => {
  const c41 = contractAt(41, 1), c42 = contractAt(POCKET_VERSION, 2);
  assert.equal(decodeRoundContract(encodeRoundContract(c41)).protocolVersion, 41);
  const p41 = pocketPaysRound(toHex(encodeRoundContract(c41)));
  assert.equal(p41.ok, false);
  assert.match(p41.why, /protocol 41/);
  assert.match(p41.why, /Nothing was paid/);
  assert.deepEqual(pocketPaysRound(toHex(encodeRoundContract(c42))), { ok: true, why: null });
  assert.equal(pocketPaysRound('zz').ok, false);

  const calls = [];
  const client = {
    hello: async () => { calls.push('hello'); return { ok: false, why: 'test frame' }; },
    fund: async () => { calls.push('fund'); return { ok: false, why: 'test frame' }; },
  };
  const curve = { pointX: (k) => k.slice(0, 32) };
  const lobby = pocketLobby({ client, sessionSeedHex: '01'.repeat(32), curve, verify: () => true });
  const r41 = await lobby.fund({ contractHex: toHex(encodeRoundContract(c41)), needMsat: 100_000n, receive: async () => ({}) });
  assert.equal(r41.ok, false);
  assert.match(r41.why, /protocol 41/);
  assert.deepEqual(calls, [], 'the frame is not asked for an older round');
  const r42 = await lobby.fund({ contractHex: toHex(encodeRoundContract(c42)), needMsat: 100_000n, receive: async () => ({}) });
  assert.equal(r42.ok, false);
  assert.match(r42.why, /the wallet is not ready: test frame/);
  assert.deepEqual(calls, ['hello'], 'a 42 round goes to the frame as before');
});

test('#5412 the login page gates the hand-over on the node\'s rounds (both the redirect and the framed path)', () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  const go = src.slice(src.indexOf('const goNodeSite = async'), src.indexOf('const signed = async'));
  assert.ok(go.indexOf('pocketForNode(') > 0 && go.indexOf('pocketForNode(') < go.indexOf('handoverWallet({ on: pocketOn'), 'decided before the hand-over is made');
  assert.ok(go.includes('...(pocket && pocketOn ? pocket.handover() : {})'), 'no frame fields without the pocket');
  // the framed boot (kanban #5414): a framed lobby cannot run a pocket, so a wallet that runs on one is stopped before any frame is booted; the cases are in app-frame-4406.test.js
  const framed = src.indexOf('chromium: false, says:'), boot = src.indexOf("l.boot({ t: 'boot'");
  assert.ok(framed > 0 && framed < boot && src.slice(framed, boot).includes('if (stop) { progress(null); stateBad(stop); return; }'), 'the framed path asks about the wallet before its boot');
});

test('#5414 #6586 one paid round of the pocket rule soon is enough; an older line, a game without a round now, or a free round beside it changes nothing', async () => {
  const at = Date.now(), c = (v, n, o = {}) => ({ ...contractAt(v, n), ...o }), ask = (rows, x = {}) => pocketForNode({ base: 'https://seat.example', nowMs: at, ...node(rows), ...x });
  const nb = rowOf(c(POCKET_VERSION, 1), 'nextblock'), old = rowOf(c(41, 2), 'btc-updown-15m'), fresh = rowOf(c(POCKET_VERSION, 3), 'btc-updown-15m'), free = rowOf(c(40, 4, { stakeMsat: 0n }), 'orange-pill-run');
  assert.equal((await ask([nb, old])).on, true, 'Up or Down is refused by the lobby alone'); assert.equal((await ask([old])).on, false);
  assert.equal((await ask([nb, old, fresh])).on, true, 'its new line stands beside the day grid of the old one');
  assert.equal((await ask([nb, old, fresh, free])).on, true, 'a free round needs no pocket'); assert.equal((await ask([free])).on, false);
  // tomorrow's grid is not today's: a player would find no round of the game for hours
  assert.equal((await ask([old, rowOf(contractAt(POCKET_VERSION, 5, POCKET_SOON_MS + 60000), 'btc-updown-15m')])).on, false);
  // nor is a round that is over (its entry closed more than two minutes ago)
  assert.equal((await ask([old, rowOf(contractAt(POCKET_VERSION, 6, -240000), 'btc-updown-15m')])).on, false);
  // a read that fails once is asked again and does not hand the seed over
  const n1 = node([nb, fresh]), tried = new Map(); assert.equal((await pocketForNode({ base: 'https://seat.example', nowMs: at, ...n1, readBytes: async (u) => { const k = (tried.get(u) || 0) + 1; tried.set(u, k); if (k === 1) throw new Error('8 s over'); return n1.readBytes(u); } })).on, true);
  // one round that does not read is no word about another that does
  assert.equal((await ask([nb], { readJson: async () => ({ rounds: [{ id: nb.id, game: { name: 'nextblock' } }, { id: 'ab'.repeat(32), game: { name: 'btc-updown-15m' } }] }) })).on, true);
});

test('#5414 a listed round counts until its entry closes, not until it starts, and two minutes more for a clock that is fast; over, it does not', async () => {
  const day = Date.parse('2026-12-22T00:00:00Z'), hms = (t) => { const [h, m, s] = t.split(':').map(Number); return day + ((h * 60 + m) * 60 + s) * 1000; };
  const at = (start, openS, name, o = {}) => rowOf({ ...contractAt(POCKET_VERSION, 1), stakeMsat: 100_000n, committeeTimeMs: BigInt(hms(start) - 3600000), startTimeMs: BigInt(hms(start)), entryCloseMs: BigInt(hms(start) + openS * 1000), ...o }, name);
  const on = async (now, ...rows) => (await pocketForNode({ base: 'https://seat.example', nowMs: hms(now), ...node(rows) })).on;
  const nb = at('22:21:00', 45, 'nextblock');
  assert.equal(await on('22:21:40', nb), true, 'as one seat listed it'); assert.equal(await on('22:21:40', at('22:22:30', 45, 'nextblock')), true, 'as another did at that moment');
  assert.equal(await on('22:23:10', nb), true, 'the same moment on a device whose clock is 90 s fast'); assert.equal(await on('22:23:44', nb), true); assert.equal(await on('22:23:45', nb), false);
  assert.equal(await on('22:24:45', nb), false, 'closed three minutes ago, and still listed');
  assert.equal(await on('22:21:40', nb, at('22:18:00', 80, 'rock-paper-scissors')), true); assert.equal(await on('22:21:40', nb, at('22:21:00', 80, 'rock-paper-scissors')), true);
  // a game entered up to its start, and one of an older protocol whose entry is open
  assert.equal(await on('22:29:59', at('22:30:00', 0, 'btc-updown-15m')), true); assert.equal(await on('22:32:00', at('22:30:00', 0, 'btc-updown-15m')), false); assert.equal(await on('22:21:40', at('22:21:00', 45, 'nextblock', { protocolVersion: 41 })), false);
});
test('#5414 the lobby with a pocket does not offer a paid round of an older protocol; a free one, and any round without a pocket, as before', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), i = page.indexOf('window.ARENA_ROW_ALLOWED = (r) => {');
  const w = { ARENA_POCKET: {}, ARENA_DENIED_GAMES: new Set() }; new Function('window', 'ARENACLIENT', page.slice(i, page.indexOf('has(id); };', i) + 11))(w, { toHex, roundPays: (c) => BigInt(c.stakeMsat) > 0n });
  const row = (v, stakeMsat) => ({ contract: { gameId: new Uint8Array(32), protocolVersion: v, stakeMsat } });
  assert.equal(w.ARENA_ROW_ALLOWED(row(41, 100000n)), false); assert.equal(w.ARENA_ROW_ALLOWED(row(42, 100000n)), true); assert.equal(w.ARENA_ROW_ALLOWED(row(40, 0n)), true);
  w.ARENA_POCKET = null; assert.equal(w.ARENA_ROW_ALLOWED(row(41, 100000n)), true);
});

test('#6026 a node that lists today\'s 41 rounds beside the next day\'s 42 grid: no pocket pays there', async () => {
  const pf = await pocketForNode({ base: 'https://seat.example', ...node([rowOf(contractAt(41, 1), 'btc-updown-15m'), rowOf(contractAt(POCKET_VERSION, 3, 20 * 3600000), 'nextblock')]) });
  assert.equal(pf.on, false, 'a pocket tab could pay none of the 41 rounds');
  assert.match(pf.why, /protocol 41, 42/);
  const r42 = rowOf(contractAt(POCKET_VERSION, 5));
  const half = await pocketForNode({ base: 'https://seat.example', ...node([r42], { list: { rounds: [{ id: r42.id }, { id: 'ab'.repeat(32) }] } }) });
  assert.equal(half.on, true);
});
