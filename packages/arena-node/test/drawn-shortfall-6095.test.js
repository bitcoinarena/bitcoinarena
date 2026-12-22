// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6095: a drawn round that ended VOID with fewer words than it needs is listed in GET /duty (attestShortfalls), written only
// once no word can count any more, and still listed after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { Roster } from '../src/roster.js';
import { DrawnAttestor, drawnStoreOf, drawnTimers, READ_MS, SHORTFALLS_KEPT, STORE_KEEP_MS } from '../src/drawn-attestor.js';
import { DatabaseSync } from 'node:sqlite';
import { contractFor, b32, opts } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { HOSTED } from './plugins/hosted.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { attestationBodyId } from '../../arena-protocol/src/attested.js';
import { wordToJson, wordFromJson } from '../../arena-attestor/src/attestor.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PERIOD = 900000n;
const DEADLINE = 600000;
const dev = testDevKey('shortfall drawn updown');
const donationSet = testDonationSet('shortfall drawn updown');
const manifest = signManifest({
  gameName: 'shortfall-updown', gameDevPubkey: dev.pubkey, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
  cores: [], runTicksMax: 0, roundPeriodMs: PERIOD, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
  clients: [], gameDonationSetId: donationSetId(donationSet), outcomes: ['Up', 'Down'], attestors: [], attestThreshold: 0,
  attestDraw: { count: 7, threshold: 5 },
  marketTerms: { nodeFeeBps: 40, donationBps: 60, question: 'Up or down?', resolveAfterCloseMs: 0n, deadlineAfterResolveMs: BigInt(DEADLINE), sourceRule: 'median' },
}, dev);
const DRAWN = Object.freeze({ name: 'shortfall-updown', manifest, gameId: gameIdOf(manifest), cores: new Map(), donationSet });
const secretOf = (i) => { const s = new Uint8Array(32); s[31] = i + 1; return s; };
const OTHERS = Array.from({ length: 6 }, (_, i) => toHex(schnorr.getPublicKey(secretOf(i))));
const SIGNING = 3;   // the first three of the others serve a word
let offline = false;   // this seat's own network is out: every ask of the others fails

// one of the other six drawn seats: its signed word, or 404
function drawnSeat(i) {
  return createServer((req, res) => {
    if (offline) return req.socket.destroy();
    const rid = new URL(req.url, 'http://x').searchParams.get('round');
    if (i >= SIGNING || !/^[0-9a-f]{64}$/.test(rid || '')) { res.writeHead(404); return res.end(); }
    const body = { roundId: fromHex(rid), outcome: 0, observedAtMs: BigInt(testNow()) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(wordToJson({ body, key: OTHERS[i], signature: toHex(schnorr.sign(attestationBodyId(body), secretOf(i))) })));
  });
}

const duty = { status: () => ({ ok: true, days: [] }), attach() {}, stop() {} };

test('#6095 a drawn round VOID with 3 of 5 words: listed in GET /duty once no word can count, and after a restart', { timeout: 150000 }, async () => {
  const fakes = OTHERS.map((_, i) => drawnSeat(i));
  for (const s of fakes) await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  let self = null, passes = 0;
  const orig = { attestorsFor: Roster.prototype.attestorsFor, readSample: DrawnAttestor.prototype.readSample, pass: DrawnAttestor.prototype.pass };
  DrawnAttestor.prototype.readSample = async function () { return { ok: true, from: 'read' }; };
  DrawnAttestor.prototype.pass = async function () { const got = await orig.pass.call(this); passes++; return got; };
  Roster.prototype.attestorsFor = () => ({ ok: true, attestors: [
    { pubkey: fromHex(self), advert: null },
    ...OTHERS.map((k, i) => ({ pubkey: fromHex(k), advert: { endpoint: `http://127.0.0.1:${fakes[i].address().port}` } })),
  ] });
  const path = join(mkdtempSync(join(process.env.TMPDIR || '.', 'shortfall-6095-')), 'node.db');
  const db = openStore(path);
  const now = testNow();
  const close = BigInt(now + 20000) - (BigInt(now + 20000) % PERIOD) + PERIOD;   // the window's end, while the seat runs
  const c = { ...contractFor([b32(0x31), b32(0x32)], 600000n), gameId: DRAWN.gameId, simCoreHash: b32(0), configHash: b32(0), stakeMsat: 0n,
    committeeTimeMs: close - PERIOD - 600000n, startTimeMs: close - PERIOD, entryCloseMs: close };
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(roundId(c), encodeRoundContract(c), now);
  const serveOpts = { plugins: [...HOSTED, DRAWN], port: 0, ...opts };
  let seat = await serve(db, { ...serveOpts, duty });
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${seat.port}${p}`); return { status: r.status, text: await r.text() }; };
  const listed = async () => JSON.parse((await get('/duty')).text).attestShortfalls;
  const aPassAfter = async () => { const n = passes; while (passes < n + 2) await new Promise((ok) => setTimeout(ok, 250)); };
  try {
    self = toHex(new Uint8Array(await (await fetch(`http://127.0.0.1:${seat.port}/identity`)).arrayBuffer()));
    skipTo(Number(close) + DEADLINE + 5000);
    await aPassAfter();
    assert.deepEqual(await listed(), [], 'inside the hand-on grace a word can still count: nothing is written');

    offline = true;
    skipTo(Number(close) + DEADLINE + 61000);
    await aPassAfter();
    assert.deepEqual(await listed(), [], 'no other seat was reached: nothing says the round is short');

    offline = false;
    skipTo(Number(close) + DEADLINE + 125000);
    await aPassAfter();
    const entry = { round: toHex(roundId(c)), game: 'shortfall-updown', held: SIGNING, needed: 5, endedAtMs: Number(close), owed: [self, ...OTHERS.slice(SIGNING)], unknown: [] };
    assert.deepEqual(await listed(), [entry]);
    assert.equal(JSON.parse((await get('/duty')).text).attestMarketsWithoutWord, 0);
    assert.equal(JSON.parse((await get(`/outcome?round=${toHex(roundId(c))}`)).text).state, 'VOID');

    await seat.close();
    seat = await serve(openStore(path), { ...serveOpts, duty });
    assert.deepEqual(await listed(), [entry], 'still listed after a restart');

    await seat.close();
    seat = await serve(openStore(path), serveOpts);
    assert.deepEqual(await get('/duty'), { status: 404, text: JSON.stringify({ ok: false, why: 'this node runs no round poster' }) });
  } finally {
    Roster.prototype.attestorsFor = orig.attestorsFor;
    DrawnAttestor.prototype.readSample = orig.readSample;
    DrawnAttestor.prototype.pass = orig.pass;
    await seat.close();
    for (const s of fakes) { s.closeAllConnections(); s.close(); }
  }
});

const ENDED = 1_797_721_200_000;
const KEYS = Array.from({ length: 7 }, (_, i) => toHex(schnorr.getPublicKey(secretOf(i))));
const RID = new Uint8Array(32).fill(0x21);
const wordOf = (i, rid, outcome = 0) => {
  const body = { roundId: rid, outcome, observedAtMs: BigInt(ENDED) };
  return wordToJson({ body, key: KEYS[i], signature: toHex(schnorr.sign(attestationBodyId(body), secretOf(i))) });
};

// seat 0 of the 7, its clock in `at.ms`; `words[i]` what seat i serves, `down` the seats that do not answer, `at.asked` the rounds whose
// VOID was looked up, `at.fetched` the seats asked for a word
function observer({ words = [], down = new Set(), isVoid = true, born = ENDED - 1000, store = null, sourced = false, ...over } = {}) {
  const at = { ms: born, asked: 0, fetched: [] };
  const seat = new DrawnAttestor({ selfKey: KEYS[0], verify: (sg, m, k) => schnorr.verify(sg, m, k), sign: () => { throw new Error('no window read'); },
    attestorsFor: () => KEYS, peersFor: () => KEYS.slice(1).map((_, i) => `http://seat${i + 1}`), due: () => [], hold: async () => false, now: () => at.ms, store,
    peerOf: (_, key) => `http://seat${KEYS.indexOf(key)}`,
    unattested: () => { at.asked++; return isVoid; },
    fetcher: async (u) => { const i = Number(/seat(\d)/.exec(u)[1]), rid = fromHex(u.split('round=')[1]);
      at.fetched.push(i);
      if (down.has(i)) throw new Error('connection refused');
      return words[i] === undefined ? new Response('', { status: 404 }) : new Response(JSON.stringify(wordOf(i, rid, words[i]))); }, ...over });
  const look = async (ms) => { at.ms = ms; await seat.pass(); await seat.judging; };
  const judge = async (rid = RID, endMs = ENDED) => { seat.awaitEnd({ roundId: rid, game: 'g', endMs, judgeAtMs: endMs + 660000, sourced }); await look(endMs + 660000); };
  return { seat, at, judge, look };
}
const FIRST = ENDED + 660000, MIN = 60000;
const own = (seat, rid = RID) => seat.words.set(toHex(rid), wordFromJson(wordOf(0, rid)));
const brief = (seat) => seat.shortfalls.map((e) => ({ held: e.held, owed: e.owed.map((k) => KEYS.indexOf(k)), unknown: e.unknown.map((k) => KEYS.indexOf(k)) }));

test('#6095 words that come late, but before no word can count, leave no entry', async () => {
  const words = [];
  const { seat, at } = observer({ words });
  seat.awaitEnd({ roundId: RID, game: 'g', endMs: ENDED, judgeAtMs: ENDED + 660000 });
  at.ms = ENDED + 659999;
  await seat.pass();
  assert.equal(at.asked, 0, 'not looked at while words can still arrive');
  for (let i = 1; i <= 5; i++) words[i] = 0;
  at.ms = ENDED + 660000;
  await seat.pass();
  await seat.judging;
  assert.equal(at.asked, 1);
  assert.deepEqual(seat.shortfalls, []);
});

test('#6095 no entry for 5 words that disagree, a round this record does not hold VOID, or one that ended before this seat started', async () => {
  const split = observer({ words: [undefined, 0, 0, 1, 1, 1] });
  await split.judge();
  assert.deepEqual([split.at.asked, split.seat.shortfalls], [1, []]);
  const stands = observer({ isVoid: false });
  await stands.judge();
  assert.deepEqual([stands.at.asked, stands.seat.shortfalls], [1, []]);
  const back = observer({ born: ENDED + 1 });
  await back.judge();
  assert.deepEqual([back.at.asked, back.seat.shortfalls], [0, []]);
});

test('#6095 the newest rounds are kept, in memory and in the store', async () => {
  const db = new DatabaseSync(':memory:');
  const { seat, judge } = observer({ store: drawnStoreOf(db) });
  for (let i = 0; i <= SHORTFALLS_KEPT; i++) await judge(new Uint8Array(32).fill(i + 1), ENDED + i * 900000);
  const ends = Array.from({ length: SHORTFALLS_KEPT }, (_, i) => ENDED + (SHORTFALLS_KEPT - i) * 900000);
  assert.deepEqual(seat.shortfalls.map((e) => e.endedAtMs), ends);
  assert.deepEqual(drawnStoreOf(db).shortfalls(), seat.shortfalls);
});

const until = async (ok, ms = 2000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 5)); };
const silent = () => new Promise(() => {});

test('#6095 seats that never answer about an ended round do not delay the next word this seat signs', async () => {
  const next = new Uint8Array(32).fill(0x22), end = ENDED + 900000;
  let asked = 0, due = [];
  const { seat, at } = observer({ sign: (d) => schnorr.sign(d, secretOf(0)), due: () => due, readPrice: async () => null, fetcher: () => { asked++; return silent(); } });
  for (let t = ENDED - 120000; t <= end; t += READ_MS) seat.samples.push({ atMs: BigInt(t), price: BigInt(4_700_000 + (t - ENDED) / 1000) });
  seat.awaitEnd({ roundId: RID, game: 'g', endMs: ENDED, judgeAtMs: ENDED + 660000 });
  at.ms = end + 6000;
  const timers = drawnTimers(seat, { everyMs: 5 });
  try {
    await until(() => asked > 0);
    assert.equal(asked, 6, 'the six other seats are asked about the ended round');
    due = [{ roundId: next, window: { startMs: BigInt(ENDED), endMs: BigInt(end) } }];
    await until(() => seat.served(next));
    assert.ok(seat.served(next), 'the next window is signed while the silent seats are still being asked');
  } finally { timers.stop(); }
});

test('#6095 rounds that ended together are asked together, at most 8 at a time', async () => {
  let release, asked = new Set();
  const gate = new Promise((ok) => { release = ok; });
  const { seat, at } = observer({ fetcher: (u) => { asked.add(u.split('round=')[1]); return gate.then(() => new Response('', { status: 404 })); } });
  for (let i = 0; i < 10; i++) seat.awaitEnd({ roundId: new Uint8Array(32).fill(i + 1), game: 'g', endMs: ENDED, judgeAtMs: ENDED + 660000 });
  at.ms = ENDED + 660000;
  await seat.pass();
  await seat.pass();
  assert.equal(asked.size, 8);
  release();
  await seat.judging;
  await seat.pass();
  await seat.judging;
  assert.deepEqual([asked.size, seat.shortfalls.length], [10, 10]);
});

test('#6095 a seat closed while it asks writes nothing more', async () => {
  let release, open = true;
  const gate = new Promise((ok) => { release = ok; }), written = [];
  const store = { word: () => null, shortfalls: () => [], keepShortfall: (e) => written.push(e) };
  const { seat, at } = observer({ store, live: () => open, fetcher: () => gate.then(() => new Response('', { status: 404 })) });
  seat.awaitEnd({ roundId: RID, game: 'g', endMs: ENDED, judgeAtMs: ENDED + 660000 });
  at.ms = ENDED + 660000;
  await seat.pass();
  const asking = seat.judging;
  assert.ok(asking, 'the seats are being asked');
  open = false;
  release();
  await asking;
  assert.deepEqual([written, seat.shortfalls], [[], []]);
});

test('#6095 a market with a source of its own is not listed when no seat held a word (the source was silent), and listed with one', async () => {
  for (const [words, held] of [[[], []], [[undefined, 0], [1]]]) {
    const { seat, at, judge } = observer({ words, sourced: true });
    await judge();
    assert.equal(at.asked, 1);
    assert.deepEqual(seat.shortfalls.map((e) => e.held), held);
  }
});

test('#6095 this seat cut off from the others writes nothing; reachable again, their words decide', async () => {
  for (const [signers, listed] of [[[1, 2, 3, 4, 5, 6], []], [[1, 2], [{ held: 2, owed: [0, 3, 4, 5, 6], unknown: [] }]]]) {
    const words = [], down = new Set([1, 2, 3, 4, 5, 6]);
    for (const i of signers) words[i] = 0;
    const { seat, judge, look } = observer({ words, down });
    await judge();
    assert.deepEqual(seat.shortfalls, [], 'no seat reached: none is known to be without a word');
    down.clear();
    await look(FIRST + MIN);
    assert.deepEqual(brief(seat), listed);
  }
});

test('#6095 five signed and one of them down at the look: not "4 of 5", and no entry once it answers', async () => {
  const down = new Set([4]);
  const { seat, at, judge, look } = observer({ words: [undefined, 0, 0, 0, 0], down });
  own(seat);
  await judge();
  assert.deepEqual(seat.shortfalls, []);
  down.clear();
  at.fetched.length = 0;
  await look(FIRST + MIN);
  assert.deepEqual([at.fetched, seat.shortfalls], [[4], []], 'only the seat not heard from is asked again');
});

test('#6095 short with seats down when their words could not make 5: listed at once, those seats as unknown', async () => {
  const { seat, judge } = observer({ words: [undefined, 0, 0], down: new Set([3, 4]) });
  await judge();
  assert.deepEqual(brief(seat), [{ held: 2, owed: [0, 5, 6], unknown: [3, 4] }]);
});

test('#6095 what a seat answered at one look stands at the next', async () => {
  const down = new Set([4, 5]);
  const { seat, judge, look } = observer({ words: [undefined, 0, 0, 0], down });
  await judge();
  assert.deepEqual(seat.shortfalls, []);
  for (const i of [1, 2, 3, 6]) down.add(i);
  down.delete(4);
  await look(FIRST + MIN);
  assert.deepEqual(brief(seat), [{ held: 3, owed: [0, 4, 6], unknown: [5] }]);
});

test('#6095 seats not reached for 30 min after the first look: one log line, no entry, no more asking', async () => {
  const lines = [];
  const { seat, at, judge, look } = observer({ words: [undefined, 0, 0, 0], down: new Set([4, 5]), log: (l) => lines.push(l) });
  await judge();
  for (let m = 1; m < 30; m++) await look(FIRST + m * MIN);
  assert.deepEqual(lines, []);
  await look(FIRST + 30 * MIN);
  const fetched = at.fetched.length;
  await look(FIRST + 40 * MIN);
  assert.deepEqual([seat.shortfalls, at.fetched.length - fetched], [[], 0]);
  assert.deepEqual(lines, [`[attest] ${toHex(RID).slice(0, 16)}: shortfall not judged: 3 words seen, 2 drawn seats not reached`]);
});

test('#6095 a draw or a settlement committee not available at the look is looked at again', async () => {
  for (const missing of ['draw', 'settlement']) {
    let there = false;
    const { seat, judge, look } = observer({ ...(missing === 'draw' ? { attestorsFor: () => (there ? KEYS : null) } : { unattested: () => (there ? true : null) }) });
    await judge();
    there = true;
    await look(FIRST + MIN);
    assert.equal(seat.shortfalls.length, 1, missing);
  }
});

test('#6095 a market judged after the seats may have let their words go is not listed', async () => {
  const lines = [];
  const { seat, look } = observer({ sourced: false, log: (l) => lines.push(l) });
  seat.awaitEnd({ roundId: RID, game: 'g', endMs: ENDED, judgeAtMs: ENDED + STORE_KEEP_MS + MIN });
  await look(ENDED + STORE_KEEP_MS + MIN);
  assert.deepEqual([seat.shortfalls, lines.length], [[], 1]);
});

test('#6095 a market with its own source and no word is counted only once every drawn seat has said so', async () => {
  const down = new Set([6]);
  const { seat, judge, look } = observer({ sourced: true, down });
  await judge();
  assert.deepEqual([seat.marketsWithoutWord, seat.shortfalls], [0, []]);
  down.clear();
  await look(FIRST + MIN);
  await look(FIRST + 2 * MIN);
  assert.deepEqual([seat.marketsWithoutWord, seat.shortfalls], [1, []]);
});
