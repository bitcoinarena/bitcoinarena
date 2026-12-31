// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083: a Rock Paper Scissors move that is staked and still hidden is opened from what the seats hold and the session key - by the game at any hoster, and by the
// lobby when the player left the table; a dead seat (its proxy answers 502, the connection is refused, the connection is taken and nothing comes) holds nobody up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fetchRound, forgetRounds } from '../src/join.js';
import { revealMove } from '../src/head-to-head.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { handoffSignedResult, frameSpeaks, confirmCheck, CONFIRM_REQUEST } from '../src/handoff.js';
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

for (const way of WAYS) {
  test(`#6083 ${way}: the round is read past two dead seats within 2.5 s`, async () => {
    forgetRounds(); const t = await rpsTable({ dead: { 0: way, 1: way } });
    const [got, ms] = await timed(fetchRound(t.handoff.round, t.seats, { fetcher: t.fetch }));
    assert.equal(got.from, t.seats[2]); assert.ok(ms < 2500, `${ms} ms`);
  });
  test(`#6083 ${way}: the move is found with nothing kept, and with two dead seats`, async () => {
    const t = await rpsTable({ dead: { 0: way, 3: way } });
    const [got, ms] = await timed(K.keptMoveFind({ handoff: t.handoff, nodes: t.seats, fetcher: t.fetch }));
    assert.deepEqual([got.found.entry, got.found.move], [t.mine, t.move]); assert.ok(ms < 1500, `${ms} ms`);
  });
  test(`#6083 ${way}: a dead seat holds nobody up - done as soon as more than half of the seats hold the move, and the dead one is asked behind it`, async () => {
    const t = await rpsTable({ dead: { 2: way }, closeInMs: -4500 });
    const rv = await K.keptMoveReveal(t.revealArgs()), after = Date.now() - t.closeMs;
    assert.ok(rv.seats.filter((x) => x.status === 201).length >= 4); assert.ok(after < 6800, `${after} ms after the close: the older way answered at 28 s`);
    t.dead[2] = null; await until(() => t.revealed.size === 7, 2500, 'the seat that came back got the move too'); t.close();
  });
  test(`#6083 ${way}: the lobby opens the move by itself after a reload, its hosting seat dead`, async () => {
    forgetRounds(); const t = await rpsTable({ dead: { 0: way }, closeInMs: 700 });
    const got = await K.keptMoveOpen({ handoff: t.handoff, verify: t.verify, nodes: t.seats, fetcher: t.fetch });
    assert.equal(got.ok, true, got.why); assert.equal(got.move, t.move); assert.ok([...t.revealed.values()].every((r) => r.move === t.move && r.proofOk), 'signed by the session key'); t.close();
  });
}
test('#6083 every post lost from 4.9 s to 5.9 s after the close: each seat is posted again within a second, long before the door shuts', async () => {
  const t = await rpsTable({ closeInMs: -4000 }); t.lost = [4900, 5900];
  await K.keptMoveReveal(t.revealArgs()); await until(() => t.revealed.size === 7, 2000, 'all seven');
  assert.ok(Math.max(...[...t.revealed.values()].map((r) => r.atMs)) - t.closeMs < 7500); t.close();
});
for (const way of WAYS) test(`#6083 ${way}: the signed result is read past two dead seats, and is final with the other five`, async () => {
  const t = await rpsTable({ dead: { 0: way, 1: way } }), b = (n) => new Uint8Array(32).fill(n), fetcher = async (u, init) => {
    if (!String(u).includes('/results?')) return t.fetch(u, init);
    const i = t.seats.indexOf(new URL(u).origin); if (t.dead[i]) return t.fetch(u, init);
    const r = { roundId: fromHex(t.handoff.round), playerPubkey: b(0x32), outcome: 'DELIVERED', score: 2, transcriptHash: b(3), simCoreHash: b(4), nodePubkey: schnorr.getPublicKey(b(0x31 + i)) };
    return new Response(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), b(0x31 + i))));
  };
  const [got, ms] = await timed(handoffSignedResult({ roundId: t.handoff.round, entryId: t.mine, committee: t.handoff.committee, verify: t.verify, fetcher }));
  assert.deepEqual([got.ok, got.final, got.outcome, got.signers.includes(toHex(schnorr.getPublicKey(b(0x31))))], [true, true, 'DELIVERED', false]); assert.ok(ms < 7000, `${ms} ms`);
});
test('#6083 no seat\'s word is taken: made-up entries, one with the player\'s own public key among them, neither win nor end the search', async () => {
  const find = (t, o = {}) => K.keptMoveFind({ handoff: t.handoff, nodes: t.seats, fetcher: t.fetch, ...o });
  const t = await rpsTable({ lie: { 0: 'theirs', 1: 'junk', 2: 'fake', 3: 'fakeNoMove' } }); assert.equal((await find(t)).found.entry, t.mine);
  assert.equal((await find(t, { entryHex: t.mine })).found.entry, t.mine);
  // the liar answers alone, the honest seats have not listed the entry yet: said as closed by the find, and the lobby asks on
  const early = await rpsTable({ closeInMs: 1500, lie: { 0: 'fake' } }); assert.ok((await find(early)).closed); forgetRounds();
  assert.equal((await K.keptMoveOpen({ handoff: early.handoff, verify: early.verify, nodes: early.seats, fetcher: early.fetch })).entry, early.mine); early.close();
  const free = await rpsTable({ required: false }); assert.deepEqual(await find(free), { none: true });
});
test('#6083 a commitment none of the three moves opens: nothing is sent, and it is said as one only its game can open', async () => {
  forgetRounds(); const t = await rpsTable({ foreignSalt: true });
  const got = await K.keptMoveOpen({ handoff: t.handoff, entryHex: t.mine, verify: t.verify, nodes: t.seats, fetcher: t.fetch });
  assert.deepEqual([got.ok, got.closed, t.bodies.length], [false, t.mine, 0]);
});
// NEVER BEFORE THE CLOSE: whatever the device's clock says and whatever seats say, the first post goes out only after a certificate of the drawn seats
for (const [name, lie, skewMs, honest] of [['the device\'s clock 20 minutes ahead', {}, 1200000, true], ['the device\'s clock 20 minutes behind', {}, -1200000, true], ['seats that name an earlier close', { 0: 'earlyClose', 1: 'earlyClose' }, 0, true],
  ['seats that say no certificate is needed', { 0: 'notNeeded', 1: 'notNeeded' }, 1200000, true], ['no honest seat heard, all others say no certificate is needed', Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((i) => [i, 'notNeeded'])), 1200000, false],
  ['a certificate of other keys (another seating)', { 0: 'otherKeys' }, 1200000, true], ['a certificate signed before the close', { 0: 'beforeClose' }, 1200000, true], ['a certificate of too few seats', { 0: 'tooFew' }, 1200000, true]])
  test(`#6083 never opened early: ${name}`, async () => {
    forgetRounds(); const t = await rpsTable({ closeInMs: 1500, certifyMs: 600, lie }), certAt = t.closeMs + 600;
    // where no honest seat is heard the looking ends after ten minutes of the page's own time, whatever its date: there its waits move its clock on instead of passing
    let jumped = 0;
    const sleep = (ms) => new Promise((ok) => { if (!honest) jumped += ms; setTimeout(ok, honest ? ms : 100); });   // 100: the seats' close + 5 s is past long before ten minutes of the page's time are, so those ten minutes alone say when it ends
    const run = K.keptMoveOpen({ handoff: t.handoff, entryHex: t.mine, verify: t.verify, nodes: t.seats, fetcher: t.fetch, now: () => Date.now() + skewMs + jumped, mono: () => (honest ? Date.now() : 0) + jumped, sleep });
    if (honest) { assert.equal((await run).ok, true); assert.ok(t.bodies[0].atMs >= certAt, `posted ${certAt - t.bodies[0].atMs} ms early`); } else { await new Promise((ok) => setTimeout(ok, 2500)); assert.equal(t.bodies.length, 0); assert.equal((await run).ok, false); assert.ok(jumped >= 600_000, `gave up after ${jumped} ms`); assert.equal(t.bodies.length, 0, 'nothing was posted in the whole looking'); }
    t.close();
  });
test('#6083 the lobby and a game page open it at the same time: one body, byte for byte, and one move at every seat', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: -4500 }), W = {};
  // the game's own way (rps.js, unchanged since v20 in these parts): its salt, its signing
  new Function('window', 'document', readFileSync(new URL('../../../tools/hosted-games/rps.js', import.meta.url), 'utf8'))(W, undefined); const R = W.ARENA_RPS;
  const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', R.saltInput(fromHex, t.handoff.session, t.handoff.round))); assert.equal(toHex(salt), toHex(t.salt));
  const page = revealMove({ roundIdHex: t.handoff.round, entryIdHex: t.mine, move: t.move, salt, nodes: t.seats, fetcher: R.signedRevealFetcher({ subtle: crypto.subtle, pkcs8Hex: t.handoff.session, roundHex: t.handoff.round, fetcher: t.fetch }) });
  const open = () => K.keptMoveOpen({ handoff: t.handoff, verify: t.verify, nodes: t.seats, fetcher: t.fetch }), got = await Promise.all([open(), open(), page]);
  assert.ok(got[0].ok && got[1].ok); assert.equal(new Set(t.bodies.map((b) => b.body)).size, 1, 'every post has the same bytes'); assert.ok(t.bodies.length >= 21); t.close();
});
test('#6083 the session key leaves the page with nothing: no request carries it', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: -4500 }); await K.keptMoveOpen({ handoff: t.handoff, verify: t.verify, nodes: t.seats, fetcher: t.fetch });
  assert.ok(t.sent.length > 10); for (const x of t.sent) assert.ok(!x.includes('5a5a5a5a5a5a')); t.close();
  assert.doesNotMatch(readFileSync(new URL('../src/kept-move.js', import.meta.url), 'utf8'), /localStorage|sessionStorage|setItem|console\./);
});
test('#6083 the round over: nothing is asked for ever', async () => {
  forgetRounds(); const t = await rpsTable({ closeInMs: -60000 }); t.close();
  assert.deepEqual([(await K.keptMoveOpen({ handoff: t.handoff, verify: t.verify, nodes: t.seats, fetcher: t.fetch })).ok, t.revealed.size], [false, 0]);
});

const lobby = async ({ open, stake = 100, how = 'moveOn', frame = false, entry = '34'.repeat(32), session = 'aa', stakesOn = null }) => {
  const a = PAGE.indexOf('      const openingMoves = new Map();'), b = PAGE.indexOf('      window.ARENA_HOSTED_MOVE_ON = moveOn;', a), c = PAGE.indexOf('      const returnedSearch = ', b), d = PAGE.indexOf('      // THE CONFIRMATION PAGE', c);
  assert.ok(a > 0 && b > a && c > b && d > c, 'the lobby opens a kept move'); const did = [], shown = [];
  const el = () => ({ style: {}, setAttribute() {}, append(...x) { this.kids = x; }, remove() { did.push('line gone'); } });
  const h = { round: 'ab'.repeat(32), hoster: 'cd'.repeat(32), session: 'ef'.repeat(48), entry: null, committee: [{ node: '01', endpoint: 'https://seat1.example' }], client: '12'.repeat(32), expires: Date.now() + 600000 };
  let rec = { round: h.round, session, entry, stake, drawn: ['0a'], sent: [], hosters: [] }, pending = [{ handoff: h, clients: [], threshold: 5 }];
  const C = { handoffPendingOf: () => pending[0] || null, handoffPendingAll: () => pending, handoffRecordOf: (_, r) => (r === h.round ? rec : null), handoffPendingDone: () => { if (pending.length) did.push('dropped'); pending = []; }, handoffRemember: (_, r) => { rec = r; if (r.returned) did.push('returned'); },
    keptMoveSession: async () => 'aa', keptMoveOpen: async (o) => { did.push(['open', o.handoff.round.slice(0, 4), String(o.entryHex()).slice(0, 4), o.drawn]); return typeof open === 'function' ? open() : open; }, handoffSignedResult: async () => ({ ok: false, why: 'not yet' }), handoffReturned: () => null, handoffReturnedVia: () => [],
    handoffRanksOf: () => [], handoffWayBack: async () => ({ ok: true, hoster: { origin: 'https://seat2.example', node: '99'.repeat(32), rank: 2 } }), handoffPendingKeep: () => did.push('kept'), handoffPlayUrl: (o) => o + '/play' };
  const window = { ARENA_PLAY_FRAME_AT: frame ? { round: h.round } : null, ...(stakesOn ? { ARENA_STAKES_ON: () => stakesOn(did) } : {}) }, ctx = { C, window, verify() {}, tab: () => ({}), store: () => ({}), rebuilt: async () => null, goHosted: (u) => did.push(['go', u]), fetch() {}, setInterval, clearInterval, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 30)), URLSearchParams,
    location: { search: '', pathname: '/' }, history: { replaceState() {} }, document: { addEventListener() {}, createElement: el, body: { appendChild: (x) => shown.push(x) } }, console: { log() {}, warn() {}, error(x) { throw new Error(x); } }, Date, Set, Map, String, Math, Number, Promise };
  vm.runInNewContext('let offered = null;\n' + PAGE.slice(a, b) + PAGE.slice(c, d) + '\nwindow.moveOn = moveOn; window.returned = returned; window.openKeptMove = openKeptMove;', ctx);
  await (how === 'returned' ? window.returned(h.round) : window.moveOn()); await new Promise((ok) => setTimeout(ok, 20)); return { did: JSON.parse(JSON.stringify(did)), live: did, shown, window };
};
const OPEN = ['open', 'abab', '3434', ['0a']];
for (const how of ['moveOn', 'returned']) test(`#6083 back in the lobby (${how}): the move is opened from here, nothing is shown and nobody is sent back into the game`, async () => {
  const { did, shown } = await lobby({ how, open: { ok: true, seats: 7, entry: '34'.repeat(32), doorMs: Date.now() + 5000 } });
  assert.deepEqual(did.slice(0, 1), [OPEN]); assert.ok(!did.some((x) => x[0] === 'go')); assert.equal(shown.length, 0); assert.ok(did.includes('dropped') && did.includes('returned'));
});
test('#6083 the round is let go only once the move is open: a second reload before the close finds it again', async () => {
  let ok; for (const how of ['moveOn', 'returned']) { const r = await lobby({ how, open: () => new Promise((x) => { ok = x; }) }); assert.deepEqual(r.did, [OPEN], how); ok({ ok: false, none: true }); await new Promise((x) => setTimeout(x, 10)); assert.ok(r.live.includes('dropped') && r.live.includes('returned')); }
});
test('#7814 a stake the reload left goes in before its move is looked for, and while it may still be found the round is not let go', async () => {
  const open = { ok: true, seats: 7, entry: '34'.repeat(32), doorMs: Date.now() + 5000 }; let go;
  const r = await lobby({ open, stakesOn: () => new Promise((ok) => { go = ok; }) }); assert.deepEqual(r.did, []); assert.equal(r.window.ARENA_AT_TABLE('ab'.repeat(32)), true, 'its tile takes another round meanwhile');
  go(false); await new Promise((ok) => setTimeout(ok, 40)); assert.deepEqual(r.live.slice(0, 1), [OPEN]); assert.ok(r.live.includes('dropped'));
  const still = await lobby({ open, stakesOn: async () => true }); assert.deepEqual(still.did, []); assert.equal(still.window.ARENA_AT_TABLE('ab'.repeat(32)), false);
});
test('#6083 the game is on the screen: the lobby opens the move beside it and shows nothing', async () => {
  const { shown } = await lobby({ frame: true, open: { ok: true, seats: 7, entry: '34'.repeat(32), doorMs: Date.now() } }); assert.equal(shown.length, 0);
});
test('#6083 he looked at a table and staked nothing: nothing is asked of the seats when he comes back', async () => { assert.deepEqual((await lobby({ how: 'returned', entry: null, open: {} })).did.filter((x) => x[0] === 'open'), []); });
test('#6083 a move only its game can open: one line with the time left and a button back to the table; none for a free round or a closed door', async () => {
  const open = { ok: false, closed: '34'.repeat(32), why: 'x', doorMs: Date.now() + 23500 };
  const { live, shown } = await lobby({ open }); assert.ok(!live.includes('dropped'), 'kept until the door shuts');
  assert.equal(shown.length, 1); assert.match(shown[0].kids[0].textContent, /^Your choice is not opened yet\. Go back to the table, 0:2[34] left, or you lose this round\.$/);
  await shown[0].kids[1].onclick(); assert.deepEqual(JSON.parse(JSON.stringify(live.slice(-3))), ['line gone', 'kept', ['go', 'https://seat2.example/play']]);
  assert.equal((await lobby({ open, stake: 0 })).shown.length, 0); assert.equal((await lobby({ open: { ...open, doorMs: Date.now() - 1 } })).shown.length, 0);
});

test('#6083 two wallets at one table: the way back looks for this one\'s entry though the record is the other one\'s', async () => {
  const { did } = await lobby({ how: 'returned', entry: null, session: 'bb', open: { ok: true, seats: 7, entry: '34'.repeat(32), doorMs: Date.now() } });
  assert.deepEqual(did[0], ['open', 'abab', 'null', ['0a']]); assert.ok(!did.includes('returned'), 'the other wallet has not come back');
});
