// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOOK FOR THE ROUNDS OF A PLAYER'S OTHER BROWSERS (kanban #6892, frame-earlier.js and findOwedRounds): in slices and only while the lobby is idle, never on one seat's word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { frameEarlier, leastSeats, EARLIER_AGAIN_MS, EARLIER_ALLOW_MS, EARLIER_ROWS } from '../src/frame-earlier.js';
import { findOwedRounds, forgetOwedRounds, OWED_SLICE_MS } from '../src/page-lock.js';
import { startPocketLobby, POCKET_SEED_FROM } from '../src/pocket-lobby.js';
import { WALLET_FRAME_KEY, WALLET_LOGIN_KEY } from '../src/wallet-frame.js';
import { pageCurve } from '../src/page-curve.js';
import { playerSecretFor } from '../../arena-protocol/src/player-key.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { contractFor } from '../../arena-node/test/window-fixture.js';

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), DAY = 86_400_000, SEED = new Uint8Array(32).fill(9);
const storageOf = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk), hex: toHex(schnorr.getPublicKey(sk)), at: `https://seat${n}.example` }; });
const roundOf = (i) => ({ ...contractFor(SEATS.map((s) => s.pk), 600000n, ['http://x']), protocolVersion: 42, stakeMsat: 100_000n, entryCloseMs: BigInt(1_800_000_000_000 + i) });
const keyOf = (rid, order = 0) => toHex(refundKeyOf(pageCurve.pointX(playerSecretFor(SEED, rid, order))));
/** the seats' doors: `lists[i]` what seat i says it settled */
const doors = (lists, contracts) => { const asked = { settled: 0, round: 0 }; return { asked, fetcher: async (url) => {
  const u = new URL(String(url)), i = SEATS.findIndex((s) => s.at === u.origin);
  if (u.pathname === '/settled') { asked.settled++; const since = u.searchParams.get('since'), rounds = lists[i] || []; return new Response(JSON.stringify({ node: SEATS[i].hex, since, rounds, sig: toHex(schnorr.sign(settledListDigest({ node: SEATS[i].hex, since, rounds }), SEATS[i].sk)) })); }
  asked.round++; const c = contracts.get(u.searchParams.get('id')); return c ? new Response(encodeRoundContract(c)) : new Response('no', { status: 404 }); } }; };
const find = (d, o = {}) => findOwedRounds({ seed: SEED, curve: pageCurve, nodes: SEATS.map((s) => s.at), bonded: SEATS.map((s) => s.hex), fetcher: d.fetcher, sinceMs: Date.now() - 7 * DAY, least: leastSeats(7), most: EARLIER_ROWS, ...o });
const row = (c, i = 0, how = 'refunds', key = null) => ({ id: toHex(roundId(c)), state: 'NONE', madeMs: String(Date.now() - DAY - i), payouts: [], refunds: [], [how]: [key || keyOf(roundId(c))] });

test('one seat lists 1,000 rounds nobody else knows, all naming the player: none of them is a row, no contract of theirs is read, and his real round is found', async () => {
  forgetOwedRounds(); const mine = roundOf(1), fakes = Array.from({ length: 1000 }, (_, i) => roundOf(1000 + i)), contracts = new Map([mine, ...fakes].map((c) => [toHex(roundId(c)), c]));
  for (const n of [1000, 499]) {   // over a seat's own limit, and just within it
    const list = [...fakes.slice(0, n).map((c, i) => row(c, i)), row(mine)], d = doors([list, ...Array(6).fill([row(mine)])], contracts);
    const got = await find(d); assert.deepEqual(got.map((f) => [f.roundIdHex, f.order, f.lock]), [[toHex(roundId(mine)), 0, true]], `${n} made up`); assert.ok(d.asked.round <= 1, `${d.asked.round} contracts read`);
  }
  // two seats together are still not enough; three are more than may be wrong of seven, and then forty rows are the most
  const two = fakes.slice(0, 60).map((c, i) => row(c, i)); assert.deepEqual((await find(doors([two, two, [], [], [], [], []], contracts))).length, 0);
  const got = await find(doors([[...two, row(mine)], [...two, row(mine)], [...two, row(mine)], ...Array(4).fill([row(mine)])], contracts)); assert.equal(got.length, EARLIER_ROWS); assert.ok(got.some((f) => f.roundIdHex === toHex(roundId(mine))), 'the round most seats list goes first');
});
test('a week of 500 rounds is looked through in slices: the thread is free again after a few ms each time, and it stands still while the lobby is busy', async () => {
  forgetOwedRounds(); const many = Array.from({ length: 500 }, (_, i) => roundOf(5000 + i)), list = many.map((c, i) => row(c, i, 'refunds', '02' + 'ac'.repeat(32))); list[499] = row(many[499], 499); const d = doors(Array(7).fill(list), new Map(many.map((c) => [toHex(roundId(c)), c])));
  let slices = 0, busy = false, during = 0; const longest = []; let last = performance.now();
  const got = await find(d, { pause: async () => { longest.push(performance.now() - last); slices++; if (slices === 20) { busy = true; const at = slices; await wait(120); during = slices - at; busy = false; } await wait(0); last = performance.now(); } });
  assert.equal(got.length, 1); assert.equal(during, 0); assert.ok(slices > 50, `${slices} slices`); longest.sort((a, b) => a - b); const p95 = longest[Math.floor(longest.length * 0.95)]; assert.ok(p95 < OWED_SLICE_MS * 5, `95 of 100 slices within ${p95.toFixed(1)} ms`);
});

const looks = (o = {}) => { const calls = [], kept = [], st = o.storage || storageOf(); let t = o.at || 1_800_000_000_000; const clock = { add: (ms) => { t += ms; } };
  const E = frameEarlier({ storage: st, player: 'aa', nodes: 7, now: () => t, sleep: () => wait(1), ours: (r) => r.ours !== false, keep: (f) => { kept.push(f); return true; }, rows: () => kept.map((f) => ({ rid: f.roundIdHex, order: f.order, found: true })), went: () => calls.push('went'),
    find: async (q) => { calls.push(q); if (q.report) q.report(o.report || { answered: 7, missed: 0 }); if (o.find) return o.find(q, clock); return [{ roundIdHex: '11'.repeat(32), order: 0, round: {} }]; } }); return { E, calls, kept, st, clock }; };
test('it looks once in six hours, a wallet made a moment ago not at all, and never again for a round that is over', async () => {
  const n = looks(); n.E.fresh(); n.E.ask(); await wait(10); assert.deepEqual(n.calls, [], 'a new wallet has no earlier round'); n.clock.add(EARLIER_AGAIN_MS + 1); n.E.ask(); await wait(10); assert.equal(n.calls.length, 2, 'six hours later as any other');
  const l = looks(); assert.equal(l.E.ask().done, false); await wait(10); assert.equal(l.E.ask().done, true); assert.equal(l.kept.length, 1); assert.equal(l.calls.length, 2); l.E.fresh(); l.clock.add(EARLIER_AGAIN_MS - 1); l.E.ask(); await wait(10); assert.equal(l.calls.length, 2);
  assert.equal(l.E.looked('11'.repeat(32), 0, { final: true, paid: null }), true); l.clock.add(2); l.E.ask(); await wait(10); assert.deepEqual(l.calls[2].known, [`${'11'.repeat(32)}:0`, `${'11'.repeat(32)}:0`]); assert.equal(l.calls[2].most, EARLIER_ROWS - 1);
  const other = looks({ find: async () => [{ roundIdHex: '22'.repeat(32), order: 0, round: { ours: false } }] }); other.E.ask(); await wait(10); assert.equal(other.kept.length, 0, 'a round of another network or federation');
});
test('it goes on only while the lobby says that it is idle', async () => {
  let steps = 0; const l = looks({ find: async ({ pause }, clock) => { for (let i = 0; i < 40; i++) { await pause(); steps++; clock.add(100); } return []; } });
  l.E.ask(); await wait(150); const stood = steps; assert.ok(stood >= 20 && stood <= EARLIER_ALLOW_MS / 100 + 1, `${stood} steps on one word`); await wait(60); assert.equal(steps, stood, 'a game began: nothing more'); l.E.ask(); await wait(150); assert.equal(steps, 40);
});
test('what a look at a found round says: on its way, waiting with its block, or nothing at all', () => {
  const l = looks(), rid = '11'.repeat(32), back = { msat: '90000', block: 1831, now: 1690, blockSecs: 600 }, paid = (p, r = '0') => ({ payoutMsat: p, stakeMsat: '0', refundMsat: r });
  assert.equal(l.E.looked(rid, 0, { paid: paid('0'), back }), false); assert.deepEqual(l.E.ask().found, [{ round: rid, order: 0, state: 'waiting', msat: '90000', back }]);
  assert.equal(l.E.looked(rid, 0, { collected: true, creditedMsat: 90000n, paid: paid('0', '90000') }), false); assert.deepEqual(l.E.ask().found.map((f) => [f.state, f.msat]), [['coming', '90000']]); assert.equal(l.E.looked(rid, 0, { final: true, paid: paid('0') }), true); assert.equal(l.E.ask().found.length, 1, 'said until this page is gone');
  for (const got of [{ elsewhere: { what: 'payout', msat: '5' }, paid: paid('5') }, { lost: true, final: true, paid: paid('0') }]) { const n = looks(); assert.equal(n.E.looked(rid, 0, got), true); assert.deepEqual(n.E.ask().found, []); }
});
test('the lobby asks only while it is idle, tells the page once what was found, and leaves an older frame alone', async () => {
  let quiet = false, asked = 0, answer = { ok: true, done: false, found: [] }; const told = [], good = { round: 'ab'.repeat(32), order: 0, state: 'coming', msat: '190000', back: null };
  const mount = () => ({ state: { paired: true }, ready: Promise.resolve(), client: { balance: async () => ({ ok: true, mainMsat: '1' }), hello: async () => ({ ok: false }), earlier: async () => { asked++; return answer; } } });
  const start = () => startPocketLobby({ win: {}, doc: {}, session: storageOf({ 'arena.player.seed': '05'.repeat(32), 'arena.player.seed.from': POCKET_SEED_FROM }), local: storageOf({ [WALLET_FRAME_KEY]: 'https://arena-verify.github.io/wallet.html', [WALLET_LOGIN_KEY]: 'https://arena-verify.github.io/verify.html' }), mount, idle: () => quiet, onEarlier: (f) => told.push(f), everyMs: 3_600_000, quietMs: 5 });
  const P = start(); await wait(60); assert.equal(asked, 0, 'busy'); quiet = true; await wait(60); assert.ok(asked >= 3, `${asked}`);
  answer = { ok: true, done: true, found: [good, { ...good, msat: '-1' }, { ...good, round: 'x' }, { ...good, state: 'waiting', back: null }, null] }; await wait(40); const n = asked; await wait(60); assert.equal(asked, n, 'then once a minute'); assert.deepEqual(told.at(-1), [good], 'a made-up row is not shown'); P.stop();
  answer = { ok: false, why: 'no such ask: earlier' }; asked = 0; const old = start(); await wait(80); assert.equal(asked, 1); old.stop();
});
test('a look too few nodes answered, or with a contract missing, does not count: again after 5 minutes, then 10, never more often', async () => {
  for (const report of [{ answered: 4, missed: 0 }, { answered: 7, missed: 1 }]) { const l = looks({ report, find: async () => [] }), n = () => l.calls.length; l.E.ask(); await wait(10); assert.equal(n(), 1);
    l.clock.add(4 * 60_000); l.E.ask(); await wait(10); assert.equal(n(), 1); l.clock.add(60_000); l.E.ask(); await wait(10); assert.equal(n(), 2); l.clock.add(5 * 60_000); l.E.ask(); await wait(10); assert.equal(n(), 2); l.clock.add(5 * 60_000); l.E.ask(); await wait(10); assert.equal(n(), 3); }
  const five = looks({ report: { answered: 5, missed: 0 }, find: async () => [] }); five.E.ask(); await wait(10); five.clock.add(3_600_000); five.E.ask(); await wait(10); assert.equal(five.calls.length, 1, 'two seats down of seven: it counts');
});
test('#6586 a pocket that stakes nothing: no stake and no key is asked of the frame, the player reads one sentence, and the balance, a collect and a deposit go on', async () => {
  const { POCKET_FREE_WORDS } = await import('../src/pocket-lobby.js'), asked = [], say = (n, r = {}) => async () => { asked.push(n); return { ok: true, ...r }; };
  const mount = () => ({ state: { paired: true }, ready: Promise.resolve(), client: { balance: say('balance', { mainMsat: '1' }), hello: say('hello', { player: 'ab'.repeat(32) }), fund: say('fund'), key: say('key'), collect: say('collect'), deposit: say('deposit') } });
  for (const word of [...Object.keys(POCKET_FREE_WORDS), 'constructor', '']) {
    const session = storageOf({ 'arena.player.seed': '05'.repeat(32), 'arena.player.seed.from': POCKET_SEED_FROM, 'arena.pocket.free': word });
    const P = startPocketLobby({ win: {}, doc: {}, session, local: storageOf({ [WALLET_FRAME_KEY]: 'https://arena-verify.github.io/wallet.html', [WALLET_LOGIN_KEY]: 'https://arena-verify.github.io/verify.html' }), mount, everyMs: 3_600_000, quietMs: 3_600_000 }); const words = Object.hasOwn(POCKET_FREE_WORDS, word) ? POCKET_FREE_WORDS[word] : null; assert.equal(P.free(), words);
    if (words) { assert.deepEqual([await P.fund({}), await P.key('00')], [{ ok: false, why: words }, { ok: false, why: words }]); assert.ok(!asked.includes('fund') && !asked.includes('key')); } else { await P.key('00'); assert.ok(asked.includes('key')); }
    await P.collect('00'); await P.deposit(5n); assert.ok(asked.includes('collect') && asked.includes('deposit')); P.stop();
  }
  // `norounds` is of the moment he signed in: a round a pocket can pay ends it, `paused` stays
  const session = storageOf({ 'arena.player.seed': '05'.repeat(32), 'arena.player.seed.from': POCKET_SEED_FROM, 'arena.pocket.free': 'norounds' }), P = startPocketLobby({ win: {}, doc: {}, session, local: storageOf({ [WALLET_FRAME_KEY]: 'https://arena-verify.github.io/wallet.html', [WALLET_LOGIN_KEY]: 'https://arena-verify.github.io/verify.html' }), mount, everyMs: 3_600_000, quietMs: 3_600_000 });
  assert.ok(P.free({ protocolVersion: 41 })); assert.equal(P.free({ protocolVersion: 42 }), null); assert.equal(P.free(), null); session.setItem('arena.pocket.free', 'paused'); assert.ok(P.free({ protocolVersion: 42 })); P.stop();
});
