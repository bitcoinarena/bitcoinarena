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
import { wordToJson, wordFromJson, combine } from '../../arena-attestor/src/attestor.js';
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
    if (i >= SIGNING || !/^[0-9a-f]{64}$/.test(rid || '')) { res.writeHead(404); return res.end('this seat holds no word on that round\n'); }
    const body = { roundId: fromHex(rid), outcome: 0, observedAtMs: BigInt(testNow()) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(wordToJson({ body, key: OTHERS[i], signature: toHex(schnorr.sign(attestationBodyId(body), secretOf(i))) })));
  });
}

const duty = { status: () => ({ ok: true, days: [] }), attach() {}, stop() {} };
const noWord = () => new Response('this seat holds no word on that round\n', { status: 404 });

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
  const final = { ...c, ...contractFor([b32(0x33), b32(0x34)], 600000n), gameId: c.gameId, simCoreHash: c.simCoreHash, configHash: c.configHash, stakeMsat: 0n,
    committeeTimeMs: c.committeeTimeMs, startTimeMs: c.startTimeMs, entryCloseMs: close };   // a second round of the window, attested
  for (const r of [c, final]) db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(roundId(r), encodeRoundContract(r), now);
  const serveOpts = { plugins: [...HOSTED, DRAWN], port: 0, ...opts };
  let seat = await serve(db, { ...serveOpts, duty });
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${seat.port}${p}`); return { status: r.status, text: await r.text() }; };
  const listed = async () => JSON.parse((await get('/duty')).text).attestShortfalls;
  const aPassAfter = async () => { const n = passes; while (passes < n + 2) await new Promise((ok) => setTimeout(ok, 250)); };
  try {
    self = toHex(new Uint8Array(await (await fetch(`http://127.0.0.1:${seat.port}/identity`)).arrayBuffer()));
    skipTo(Number(close) + 10000);
    const body = { roundId: roundId(final), outcome: 0, observedAtMs: close };
    const words = [0, 1, 2, 3, 4].map((i) => ({ body, key: OTHERS[i], signature: toHex(schnorr.sign(attestationBodyId(body), secretOf(i))) }));
    const verify = (sg, m, k) => schnorr.verify(sg, m, k);
    const posted = await fetch(`http://127.0.0.1:${seat.port}/outcome?round=${toHex(roundId(final))}`, { method: 'POST', body: combine(words, { attestors: OTHERS, threshold: 5, verify }).bytes });
    assert.equal(posted.status, 201, await posted.text());
    // a seat that heard no word asks this one what it holds: the real GET /outcome answer proves the round was not short
    const lines = [];
    let clock = Number(close) - 1000;
    const other = new DrawnAttestor({ selfKey: OTHERS[5], sign: () => null, verify, attestorsFor: () => [self, ...OTHERS], peersFor: () => [], peerOf: () => `http://127.0.0.1:${seat.port}`,
      due: () => [], hold: async () => false, unattested: () => true, now: () => clock, log: (l) => lines.push(l) });
    other.awaitEnd({ roundId: roundId(final), game: 'shortfall-updown', endMs: Number(close), judgeAtMs: Number(close) });
    clock = Number(close);
    await other.pass();
    await other.judging;
    assert.deepEqual([other.shortfalls, lines], [[], [`[attest] ${toHex(roundId(final)).slice(0, 16)}: not short: a seat of the round holds its attestation`]]);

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
// VOID was looked up, `at.fetched` the seats asked for a word, `at.checked` those asked what they hold of the round: `holds[i]` seat i's
function observer({ words = [], down = new Set(), holds = [], bad = new Set(), isVoid = true, born = ENDED - 1000, store = null, sourced = false, ...over } = {}) {
  const at = { ms: born, asked: 0, fetched: [], checked: [] };
  const seat = new DrawnAttestor({ selfKey: KEYS[0], verify: (sg, m, k) => schnorr.verify(sg, m, k), sign: () => { throw new Error('no window read'); },
    attestorsFor: () => KEYS, peersFor: () => KEYS.slice(1).map((_, i) => `http://seat${i + 1}`), due: () => [], hold: async () => false, now: () => at.ms, store,
    peerOf: (_, key) => `http://seat${KEYS.indexOf(key)}`,
    unattested: () => { at.asked++; return isVoid; },
    fetcher: async (u) => { const i = Number(/seat(\d)/.exec(u)[1]), rid = fromHex(u.split('round=')[1]);
      (u.includes('/outcome?') ? at.checked : at.fetched).push(i);
      if (down.has(i)) throw new Error('connection refused');
      if (bad.has(i)) return new Response('bad gateway', { status: 502 });
      if (u.includes('/outcome?')) return new Response(JSON.stringify(holds[i] ? { state: 'ATTESTED', attestation: holds[i] } : { state: 'VOID' }));
      return words[i] === undefined ? noWord() : new Response(JSON.stringify(wordOf(i, rid, words[i]))); }, ...over });
  const look = async (ms) => { at.ms = ms; await seat.pass(); await seat.judging; };
  const judge = async (rid = RID, endMs = ENDED) => { seat.awaitEnd({ roundId: rid, game: 'g', endMs, judgeAtMs: endMs + 660000, sourced }); await look(endMs + 660000); };
  return { seat, at, judge, look };
}
const FIRST = ENDED + 660000, MIN = 60000;
const own = (seat, rid = RID) => seat.words.set(toHex(rid), wordFromJson(wordOf(0, rid)));
const brief = (seat) => seat.shortfalls.map((e) => ({ held: e.held, owed: e.owed.map((k) => KEYS.indexOf(k)), unknown: e.unknown.map((k) => KEYS.indexOf(k)) }));

test('#6095 no look while words can still count', async () => {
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
});

const late = (held) => ({ round: toHex(RID), game: 'g', held, needed: 5, endedAtMs: ENDED, owed: [], unknown: [], late: true });

test('#6169 five words that agree on a VOID round are listed as late, naming nobody', async () => {
  const lines = [], db = new DatabaseSync(':memory:');
  const { seat, judge } = observer({ words: [undefined, 0, 0, 0, 0, 0], store: drawnStoreOf(db), log: (l) => lines.push(l) });
  await judge();
  assert.deepEqual(seat.shortfalls, [late(5)]);
  assert.deepEqual(drawnStoreOf(db).shortfalls(), [late(5)]);
  assert.deepEqual(lines, [`[attest] ${toHex(RID).slice(0, 16)}: VOID here, yet 5 words agree on one body now: signed late, or not gathered in time`]);
});

test('#6169 `held` counts the words over the agreed body, this seat\'s own with them', async () => {
  const { seat, judge } = observer({ words: [undefined, 0, 0, 0, 0, 1] });
  own(seat);
  await judge();
  assert.deepEqual(seat.shortfalls, [late(5)]);
});

test('#6169 five words and no seat that answers what it holds: asked again, listed once one does', async () => {
  const lines = [], holds = new Set([1, 2, 3, 4, 5, 6]);
  const words = [undefined, 0, 0, 0, 0, 0];
  const answer = observer({ words }).seat.fetcher;
  let checked = 0;
  const { seat, judge, look } = observer({ log: (l) => lines.push(l), verify: (sg, m, k) => { checked++; return schnorr.verify(sg, m, k); },
    fetcher: async (u) => (u.includes('/outcome?') && holds.has(Number(/seat(\d)/.exec(u)[1])) ? new Response('bad gateway', { status: 502 }) : answer(u)) });
  await judge();
  assert.deepEqual([seat.shortfalls, lines], [[], []]);
  const atFirst = checked;
  await look(FIRST + MIN);
  assert.equal(checked, atFirst, 'the words are not checked again');
  holds.clear();
  await look(FIRST + 2 * MIN);
  assert.deepEqual(seat.shortfalls, [late(5)]);
});

test('#6169 five words and a seat that holds the attestation: not listed', async () => {
  const holds = [];
  holds[6] = attestation([1, 2, 3, 4, 5]);
  const { seat, judge } = observer({ words: [undefined, 0, 0, 0, 0, 0], holds });
  await judge();
  assert.deepEqual(seat.shortfalls, []);
});

test('#6169 a dispute proof is read from a seat\'s answer, attestation or none', async () => {
  for (const proof of [['00', attestation([1, 2, 3, 4, 5])], [attestation([1, 2, 3, 4, 5])]]) {
    const answer = observer({ words: [undefined, 0, 0] }).seat.fetcher;
    const { seat, judge } = observer({ fetcher: async (u) => (u.includes('/outcome?') ? Response.json({ state: 'DISPUTED', proof }) : answer(u)) });
    await judge();
    assert.deepEqual(seat.shortfalls, [], `${proof.length} proofs`);
  }
});

test('#6169 a 404 that is not the seat\'s own is no answer: the seat is not reached, not "no word"', async () => {
  for (const [body, listed] of [
    ['404 page not found\n', [{ held: 2, owed: [0, 3], unknown: [4, 5, 6] }]],
    ['this seat holds no word of its own on that round\n', [{ held: 2, owed: [0, 3, 4, 5, 6], unknown: [] }]],   // an older seat's
  ]) {
    const answer = observer({ words: [undefined, 0, 0] }).seat.fetcher;
    const { seat, judge, look } = observer({ fetcher: async (u) => (/seat[456]\/attestation-word/.test(u) ? new Response(body, { status: 404 }) : answer(u)) });
    await judge();
    await to30(look);
    assert.deepEqual(brief(seat), listed, body);
  }
});

test('#6169 a tunnel\'s 404 or page to GET /outcome does not say the seat holds no attestation', async () => {
  for (const [status, body] of [[404, '404 page not found\n'], [200, '<html>sign in</html>']]) {
    const answer = observer({ words: [undefined, 0, 0] }).seat.fetcher;
    const { seat, judge, look } = observer({ fetcher: async (u) => {
      if (u.includes('/outcome?')) return new Response(body, { status });
      if (/seat[456]\//.test(u)) throw new Error('connection refused');
      return answer(u);
    } });
    await judge();
    await to30(look);
    assert.deepEqual(seat.shortfalls, [], `${status}`);
  }
});

test('#6169 of a GET /outcome answer at most 64 KB are read, however much a seat sends', async () => {
  // the text scan's worst case: a run of hex that ends in no quote, again and again
  const piece = Buffer.from(`"attestation":"${'a'.repeat(2048)}g`.repeat(8)).subarray(0, 16384);
  const answer = observer({ words: [undefined, 0, 0] }).seat.fetcher;
  const read = [];
  const endless = () => {
    const at = read.push(0) - 1;
    return new ReadableStream({ pull(c) {
      if (read[at] >= 4 * 1048576) return c.close();
      c.enqueue(read[at] ? piece : Buffer.from('{"state":"VOID",'));
      read[at] += piece.length;
    } }, { highWaterMark: 0 });
  };
  const { seat, judge } = observer({ fetcher: async (u) => (/seat[12]\/outcome/.test(u) ? new Response(endless()) : answer(u)) });
  await judge();
  assert.deepEqual([read.length, seat.shortfalls.length], [2, 1]);
  assert.ok(read.every((n) => n <= 64 * 1024 + piece.length), `read ${read.join(', ')}`);
});

test('#6169 the attestation of a FINAL answer over 4 MB is found: the payout table comes after it', async () => {
  const final = JSON.stringify({ round: toHex(RID), state: 'ATTESTED', outcomes: Array(16).fill('\u0001'.repeat(64)), question: '\u0001'.repeat(280),
    attestation: attestation([1, 2, 3, 4, 5]), table: 'x'.repeat(5 * 1048576) });
  const answer = observer({ words: [undefined, 0, 0] }).seat.fetcher;
  const { seat, judge } = observer({ fetcher: async (u) => (u.includes('seat1/outcome') ? new Response(final) : answer(u)) });
  await judge();
  assert.deepEqual(seat.shortfalls, []);
});

test('#6169 a market with a source of its own: the late entry says so', async () => {
  const lines = [];
  const { seat, judge } = observer({ words: [undefined, 0, 0, 0, 0, 0], sourced: true, log: (l) => lines.push(l) });
  await judge();
  assert.deepEqual(seat.shortfalls, [{ ...late(5), sourced: true }]);
  assert.match(lines[0], /source of its own, which may have answered late$/);
});

test('#6095 no entry for 5 words that disagree, a round this record does not hold VOID, or one that ended before this seat started', async () => {
  const split = observer({ words: [undefined, 0, 0, 1, 1, 1] });
  await split.judge();
  assert.deepEqual([split.at.asked, split.seat.shortfalls], [1, []]);
  const said = [];
  const loud = observer({ words: [undefined, 0, 0, 1, 1, 1], log: (l) => said.push(l) });
  await loud.judge();
  assert.deepEqual(said, [`[attest] ${toHex(RID).slice(0, 16)}: not short: 5 words seen, no 5 of them over one body`]);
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
  const { seat, at } = observer({ fetcher: (u) => { asked.add(u.split('round=')[1]); return gate.then(noWord); } });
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
  const { seat, at } = observer({ store, live: () => open, fetcher: () => gate.then(noWord) });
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
  const six = [1, 2, 3, 4, 5, 6];
  for (const [signers, holds, listed] of [
    [six, [], [{ held: 6, owed: [], unknown: [] }]],   // VOID here with six words that agree: listed as late (kanban #6169)
    [six, [undefined, attestation(six)], []],   // and a seat holds their attestation: not short
    [[1, 2], [], [{ held: 2, owed: [0, 3, 4, 5, 6], unknown: [] }]],
  ]) {
    const words = [], down = new Set(six);
    for (const i of signers) words[i] = 0;
    const { seat, judge, look } = observer({ words, down, holds });
    await judge();
    assert.deepEqual(seat.shortfalls, [], 'no seat reached: none is known to be without a word');
    down.clear();
    await look(FIRST + MIN);
    assert.deepEqual(brief(seat), listed);
  }
});

test('#6095 five signed and one of them down at the look: not "4 of 5", and listed as late once it answers', async () => {
  const down = new Set([4]);
  const { seat, at, judge, look } = observer({ words: [undefined, 0, 0, 0, 0], down });
  own(seat);
  await judge();
  assert.deepEqual(seat.shortfalls, []);
  down.clear();
  at.fetched.length = 0;
  await look(FIRST + MIN);
  assert.deepEqual([at.fetched, seat.shortfalls], [[4], [late(5)]], 'only the seat not heard from is asked again');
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

const to30 = async (look) => { for (let m = 1; m <= 30; m++) await look(FIRST + m * MIN); };
// the round's attestation as a seat holds it: `signers`' words combined
const attestation = (signers, rid = RID) => toHex(combine(signers.map((i) => wordFromJson(wordOf(i, rid, 0))), { attestors: KEYS, threshold: 5,
  verify: (sg, m, k) => schnorr.verify(sg, m, k) }).bytes);

test('#6095 three seats down and four words: listed 30 min after the first look, those three as not reached', async () => {
  const lines = [];
  const { seat, judge, look } = observer({ words: [undefined, 0, 0, 0], down: new Set([4, 5, 6]), log: (l) => lines.push(l) });
  own(seat);
  await judge();
  for (let m = 1; m < 30; m++) await look(FIRST + m * MIN);
  assert.deepEqual([seat.shortfalls, lines], [[], []], 'the seats may still answer');
  await look(FIRST + 30 * MIN);
  assert.deepEqual(brief(seat), [{ held: 4, owed: [], unknown: [4, 5, 6] }]);
  assert.deepEqual(lines, [`[attest] ${toHex(RID).slice(0, 16)}: VOID with 4 of 5 words; not reached ${[4, 5, 6].map((i) => KEYS[i].slice(0, 8)).join(', ')}`]);
});

test('#6095 a heard seat that holds the attestation proves the round was not short: no entry, one line', async () => {
  for (const [name, set, ends] of [
    ['seats down, listed at the end otherwise', { words: [undefined, 0, 0, 0], down: new Set([4, 5, 6]) }, true],
    ['short by the words, listed at once otherwise', { words: [undefined, 0, 0] }, false],
    ['a source market with no word, counted otherwise', { sourced: true }, false],
  ]) {
    const lines = [], holds = [];
    holds[2] = attestation([1, 2, 3, 4, 5]);
    const { seat, judge, look } = observer({ ...set, holds, log: (l) => lines.push(l) });
    await judge();
    if (ends) await to30(look);
    assert.deepEqual([seat.shortfalls, seat.marketsWithoutWord], [[], 0], name);
    assert.deepEqual(lines, [`[attest] ${toHex(RID).slice(0, 16)}: not short: a seat of the round holds its attestation`], name);
  }
});

test('#6095 bytes that carry no 5 drawn signatures of this round prove nothing', async () => {
  const other = new Uint8Array(32).fill(0x33);
  const { seat, judge } = observer({ words: [undefined, 0, 0], holds: [undefined, attestation([1, 2, 3, 4, 5], other), 'ff'.repeat(80)] });
  await judge();
  assert.equal(seat.shortfalls.length, 1);
});

test('#6095 heard at the first look, cut off at the last one: nothing says the round is not FINAL elsewhere', async () => {
  for (const how of ['down', 'bad']) {   // no connection, or an error page from a proxy
    const sets = { down: new Set([4, 5, 6]), bad: new Set() };
    const { seat, judge, look } = observer({ words: [undefined, 0, 0], ...sets });
    await judge();
    for (const i of [1, 2, 3]) sets[how].add(i);
    await to30(look);
    assert.deepEqual(seat.shortfalls, [], how);
  }
});

test('#6095 fewer than half heard: this seat was cut off, no entry; one unsure round asks at most 186 times', async () => {
  for (const [name, set, asks] of [
    ['none reached', { down: new Set([1, 2, 3, 4, 5, 6]) }, 186],
    ['three heard with this one', { words: [undefined, 0, 0], down: new Set([3, 4, 5, 6]) }, 126],
  ]) {
    const lines = [];
    const { seat, at, judge, look } = observer({ ...set, log: (l) => lines.push(l) });
    await judge();
    await to30(look);
    await look(FIRST + 40 * MIN);
    assert.deepEqual([seat.shortfalls, at.fetched.length + at.checked.length, lines.length], [[], asks, 1], name);
    assert.match(lines[0], /shortfall not judged: [02] words seen, [46] drawn seats not reached$/, name);
  }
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

test('#6095 a market with its own source and no word: counted once every drawn seat said so, or after 30 min with more than half heard', async () => {
  const down = new Set([6]);
  const back = observer({ sourced: true, down });
  await back.judge();
  assert.deepEqual([back.seat.marketsWithoutWord, back.seat.shortfalls], [0, []]);
  down.clear();
  await back.look(FIRST + MIN);
  await back.look(FIRST + 2 * MIN);
  assert.deepEqual([back.seat.marketsWithoutWord, back.seat.shortfalls], [1, []]);
  for (const [dead, counted] of [[[6], 1], [[3, 4, 5, 6], 0]]) {
    const one = observer({ sourced: true, down: new Set(dead) });
    await one.judge();
    assert.equal(one.seat.marketsWithoutWord, 0);
    await to30(one.look);
    assert.deepEqual([one.seat.marketsWithoutWord, one.seat.shortfalls], [counted, []], `${dead.length} dead`);
  }
});
