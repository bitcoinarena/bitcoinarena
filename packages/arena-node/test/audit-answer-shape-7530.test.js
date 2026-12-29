// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7530: a seat's GET /audit-run was held to a size only, then parsed whole. The one reader of the three (auditRunFetch) now judges
// the bytes before they are parsed. The limits are written out here, not imported, so that on the code before the change this file fails by
// what a reader does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as arbiter from '../src/arbiter.js';
import { auditRunFetch, auditorNet } from '../src/round-auditor.js';
import { h2hAuditorNet, h2hCheckAsync } from '../src/h2h-auditor.js';
import { runId } from '../src/verdict.js';
import { inItsTurn, onePlace, smallRead } from '../src/slash-turn.js';
import { entriesAsRead } from '../src/slash-held-run.js';
import * as answers from '../../arena-protocol/src/audit-answers.js';
import { decodeEntryContract, encodeEntryContract, entryFederation, entryId } from '../../arena-protocol/src/contracts.js';
import { headToHeadCommit, VERDICT } from '../../arena-protocol/src/head-to-head.js';
import { decodePlayerResult, encodePlayerResult, joinSignedResult, resultId, splitSignedResult } from '../../arena-protocol/src/result.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { AUDIT_CONTRADICTED, FORFEIT_OF_LOST_ENTRY, OFF_TABLE_CLAIM, REPLAY_CONTRADICTS } from '../../arena-protocol/src/slash.js';
import { DELIVERED, FAILED } from '../../arena-protocol/src/payout.js';
import { transcriptBytesHash } from '../../arena-protocol/src/posting.js';
import { fromHex, toHex, taggedHash } from '../../arena-protocol/src/hash.js';

// an honest row of committee 7 holds 38 of `[ { , :` and a comma; a reader takes four times 4,096 such rows
const LIMIT = 4 * 4096 * 39, KEY_BYTES = 64;
const enc = new TextEncoder();

const answering = (chunks) => new Response(new ReadableStream({
  start(ctl) { for (const c of chunks) ctl.enqueue(typeof c === 'string' ? enc.encode(c) : c); ctl.close(); },
}));
/** What the shared reader of a round of `committee` makes of one seat's answer sent in `chunks`: { j }, or { code, why } when it is not read. */
async function readAt(committee, chunks) {
  const reader = auditRunFetch(async () => answering(chunks), committee);
  try { return { j: await (await reader('https://seat.example/audit-run')).json() }; }
  catch (e) { return { code: e.code, why: e.message }; }
}
const read = (...chunks) => readAt(7, chunks);
const refused = async (what, ...chunks) => assert.equal((await read(...chunks)).code, 'ANSWER_TOO_LARGE', `${what}: not parsed`);
const taken = async (what, ...chunks) => { const got = await read(...chunks); assert.equal(got.why, undefined, `${what}: parsed`); return got.j; };
// every way of sending `text` in two pieces
const cuts = (text) => Array.from({ length: text.length - 1 }, (_, i) => [text.slice(0, i + 1), text.slice(i + 1)]);

const hex = (n) => 'ab'.repeat(n / 2);
const honestRow = (i, committee, size) => ({ id: i.toString(16).padStart(64, '0'), entry: hex(size), results: Array(committee).fill(hex(8)),
  reruns: Array(committee).fill(hex(8)), finals: Array(2 * committee).fill(hex(8)) });
const honest = (rows, committee = 7, size = 8) => JSON.stringify({ round: hex(64), entries: Array.from({ length: rows }, (_, i) => honestRow(i, committee, size)) });
// an answer of no rows with the further `members`
const doc = (members) => `{"entries":[],${members}}`;
// one with `n` of `[ { , :`
const counted = (n) => doc(`"x":[${'0,'.repeat(n - 6)}0]`);

test('kanban #7530: 4,096 rows of committees 1, 7, 9 and 14, and rows with the widest honest entry, are read', async () => {
  for (const committee of [1, 7, 9, 14]) assert.equal((await readAt(committee, [honest(4096, committee)])).j?.entries.length, 4096, `4,096 rows of committee ${committee}`);
  const widest = 2 * answers.entryMaxBytes();
  assert.equal((await taken('256 rows of the widest entry, a value far longer than a key may be', honest(4, 9, widest))).entries[0].entry.length, widest);
});

test('kanban #7530: an answer is parsed with up to four times the honest count of [ { , : and no more', async () => {
  assert.equal(answers.auditRunMaxStructural?.(7), LIMIT);
  await taken('at the limit', counted(LIMIT));
  await refused('one past the limit', counted(LIMIT + 1));
  await refused('nested arrays', doc(`"x":${'['.repeat(LIMIT)}${']'.repeat(LIMIT)}`));
});

test('kanban #7530: rows with empty lists are read up to 45,640 of committee 7, though their bytes are far under the ceiling', async () => {
  const bare = (rows) => `{"round":"","entries":[${Array(rows).fill('{"id":"","entry":"","results":[],"reruns":[],"finals":[]}').join(',')}]}`;
  assert.ok(bare(45_641).length < answers.auditRunMaxBytes(7) / 10);
  assert.equal((await taken('45,640 rows', bare(45_640))).entries.length, 45_640);
  await refused('45,641 rows', bare(45_641));
});

test('kanban #7530: [ { , : inside a string are not counted, escaped quotes or not', async () => {
  const many = '[{,:'.repeat(LIMIT / 4 + 1);
  await taken('in a string', doc(`"x":"${many}"`));
  await taken('after an escaped quote, still in the string', doc(`"x":"\\"${many}\\\\\\"${many}"`));
  await refused('after a string that ends in a backslash, outside it', doc(`"x":"\\\\","y":${counted(LIMIT)}`));
});

test('kanban #7530: a key is at most 64 bytes and starts with a letter', async () => {
  const long = (n) => `k${'a'.repeat(n - 1)}`;
  await taken('a key of 64 bytes', doc(`"${long(KEY_BYTES)}":0`));
  await taken('a capital first', doc('"Later":0'));
  await refused('a key of 65 bytes', doc(`"${long(KEY_BYTES + 1)}" :0`));
  await refused('keys far too long', doc(`"x":[{"${long(17000)}":0},{"${long(16999)}b":0}]`));
  for (const key of ['', '0', '7a', '_a', '\\u0030', ' a', 'é']) await refused(`the key "${key}"`, doc(`"x":{"${key}":0}`));
});

test('kanban #7530: the answer is judged the same however its bytes are cut', async () => {
  for (const [what, bad] of [['a long key', doc(`"a":"b","${'k'.repeat(KEY_BYTES + 1)}":0`)], ['a number key', doc('"a\\"":"\\\\","12":0')]]) {
    for (const chunks of cuts(bad)) await refused(`${what} cut at ${chunks[0].length}`, ...chunks);
    await refused(`${what} a byte at a time`, ...bad);
  }
  const good = doc('"a\\"b":"\\\\ \\" 9:[","c":[1,{"d":"9"}]');
  for (const chunks of cuts(good)) await taken(`cut at ${chunks[0].length}`, ...chunks);
  await taken('a byte at a time', ...good);
});

test('kanban #7530: neither a string of many escapes nor many short strings take a search each', async (t) => {
  const searched = t.mock.method(Buffer.prototype, 'indexOf'), text = doc(`"x":"${'\\na'.repeat(1 << 17)}"`);
  await taken('many escapes in one chunk', text);
  assert.ok(searched.mock.callCount() < 100, `${searched.mock.callCount()} searches for ${1 << 17} escapes`);
  searched.mock.resetCalls();
  await read('"a"'.repeat(10_000));
  assert.ok(searched.mock.callCount() < 100, `${searched.mock.callCount()} searches for 10,000 strings`);
});

test('kanban #7530: a byte over 0x7F is read as one character, and does not put the seat out', async () => {
  assert.equal((await taken('UTF-8 past U+00FF', doc('"note":"\u0100"'))).note, '\u00c4\u0080');
  assert.equal((await taken('no UTF-8', '{"entries":[],"note":"', Uint8Array.of(0xff), '"}')).note, '\u00ff');
});

test('kanban #7530: answers that end together are put together, made text, parsed and judged in a turn of the loop each', async (t) => {
  let turns = 0, counting = true;
  const count = () => { turns++; if (counting) setImmediate(count); };
  const { concat } = Buffer, { toString } = Buffer.prototype, { parse } = JSON, worked = [];
  t.mock.method(Buffer, 'concat', (...args) => { worked.push(turns); return concat(...args); });
  t.mock.method(Buffer.prototype, 'toString', function (...args) { if (args[0] === 'latin1') worked.push(turns); return toString.apply(this, args); });
  t.mock.method(JSON, 'parse', (...args) => { worked.push(turns); return parse(...args); });
  setImmediate(count);
  const text = honest(1);
  worked.push(...await Promise.all([1, 2, 3].map(async () => { await taken('one of three', text); return turns; })));
  counting = false;
  assert.equal(worked.length, 12);
  assert.equal(new Set(worked).size, 12, `at turns ${worked.join(', ')}`);
});

// THE THREE READERS. A seat whose answer is junk is left out, and the others decide. The junk is a member no reader looks at, with a number for a key.
const junked = (answer) => `${JSON.stringify(answer).slice(0, -1)},"x":{"0":0}}`;

test('kanban #7530: the round auditor leaves a seat with a junk answer out, logs it, and decides with the others', async () => {
  const roundId = new Uint8Array(32).fill(0x31), id = new Uint8Array(32).fill(0x41), run = new Uint8Array(32).fill(0x51);
  const answer = { entries: [{ id: toHex(id), entry: toHex(roundId) + toHex(id), results: [toHex(run)] }] };
  const logs = [], asked = [];
  const net = auditorNet({
    seatsFor: () => ['https://junk.example', 'https://one.example', 'https://two.example'], committeeFor: () => [new Uint8Array(32).fill(9)],
    contractOf: () => ({ protocolVersion: 40 }), check: async () => null, secret: new Uint8Array(32).fill(1), buildBundle: async () => null,
    decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: new Uint8Array(32) }), entryIdOf: (e) => e.id,
    agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((x) => ({ entryId: x.entryId, runId: x.results[0] })) }),
    decodeResult: (b) => ({ result: {}, runId: b }), log: (m) => logs.push(m),
    fetcher: async (url) => { asked.push(new URL(url).host); return new Response(url.startsWith('https://junk.') ? junked(answer) : JSON.stringify(answer)); } });
  const got = await net.entriesFor(roundId);
  assert.deepEqual(got?.map((r) => toHex(r.runId)), [toHex(run)]);
  assert.ok(asked.includes('junk.example'), 'the junk seat was asked');
  assert.equal(logs.filter((m) => m.includes('https://junk.example /audit-run') && m.includes('no answer')).length, 1, 'one line says the seat gave no answer');
});

test('kanban #7530: the head-to-head auditor takes the next seat after one with a junk answer', async () => {
  const seats = Array.from({ length: 7 }, (_, i) => { const secret = taggedHash('test/7530-seat', Uint8Array.of(i)); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
  const rid = taggedHash('test/7530-round', Uint8Array.of(1)), close = 1_000_000n;
  const mk = (n, move, outcome, score) => {
    const entryKey = taggedHash('test/7530-key', Uint8Array.of(n)), salt = taggedHash('test/7530-salt', Uint8Array.of(n)), id = taggedHash('test/7530-entry', Uint8Array.of(n));
    const results = seats.slice(0, 5).map((s) => { const r = { roundId: rid, playerPubkey: entryKey, outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...id, 0xff)),
      simCoreHash: new Uint8Array(32).fill(7), nodePubkey: s.pubkey };
      return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
    return { id, entryKey, commit: headToHeadCommit({ roundId: rid, entryKey, move, salt }), salt, move, results };
  };
  const entries = [mk(1, 1, DELIVERED, 2), mk(2, 0, FAILED, 0)];
  const run = { entries: entries.map((e) => ({ id: toHex(e.id), entry: toHex(e.id), results: e.results })) };
  const reveals = { reveals: entries.map((e) => ({ entry: toHex(e.id), move: e.move, salt: toHex(e.salt), receivedMs: Number(close + 500n) })) };
  const asked = [];
  const net = h2hAuditorNet({
    seatsFor: () => ['https://junk.example', 'https://good.example'], committeeFor: () => seats.map((s) => s.pubkey), contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: close }),
    decodeEntry: (bytes) => { const e = entries.find((x) => toHex(x.id) === toHex(bytes)); return { sessionPubkey: e.entryKey, commit: e.commit, playerPubkey: e.entryKey }; },
    entryIdOf: (_e, bytes) => bytes, revealWindowOf: () => 10_000n,
    decideFor: () => ({ decide: ([x, y]) => ({ [x.key]: x.move > y.move ? VERDICT.WIN : VERDICT.LOSS, [y.key]: x.move > y.move ? VERDICT.LOSS : VERDICT.WIN }), config: null, moveCount: 3, players: 2 }),
    fetcher: async (url) => {
      if (!url.includes('/audit-run')) return new Response(JSON.stringify(reveals));
      asked.push(new URL(url).host);
      return new Response(url.startsWith('https://junk.') ? junked(run) : JSON.stringify(run));
    } });
  const data = await net.dataFor(rid);
  assert.ok(asked.includes('junk.example'), 'the junk seat was asked');
  assert.equal(data?.seat, 1, 'the data is the second seat\'s');
});

// a round's entry rows, and server.js's settledRunOf over three seats of it that answer through `fetcher`
const b32 = (n) => new Uint8Array(32).fill(n), round = b32(1), keys = [1, 2, 3].map((n) => toHex(b32(n)));
const entryRow = (over) => {
  const e = { roundId: round, sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: 1_000_000n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), ...over };
  return { id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)), results: [], reruns: [], finals: [] };
};
const row = (player) => { const playerPubkey = b32(player & 0xff); playerPubkey[0] = player >> 8; return entryRow({ playerPubkey }); };
const settledRunOver = (fetcher, logs, reading = smallRead()) => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const cut = src.slice(src.indexOf('const notHeld = (contract)'), src.indexOf("  // OFFENCE (b)'S ROUND"));
  const settledRunOf = new Function('toHex', 'readAuditRun', 'joinAuditRuns', 'roundSeatKeys', 'auditRunFetch', 'fetch', 'round', 'urlOfSeat', 'auditEntries', 'console', 'judgeProofBytes', `${cut}\nreturn settledRunOf;`)(
    toHex, arbiter.readAuditRun, arbiter.joinAuditRuns, () => keys, auditRunFetch, fetcher, { pubkey: b32(77), get: () => null }, (k) => `http://seat${keys.indexOf(k)}`, () => [], { log: (m) => logs.push(m) }, { waits: () => false });
  return (contract, rid) => settledRunOf(contract, rid, reading);
};

test('kanban #7530: settledRunOf counts a seat with a junk answer as silent, logs it, and reads the round from the others', async () => {
  const mine = row(0x0a), madeUp = row(0x0c), logs = [], reading = smallRead();
  const fetcher = async (u) => new Response(u.startsWith('http://seat0') ? junked({ entries: [mine, madeUp] }) : JSON.stringify({ entries: [mine] }));
  const got = await settledRunOver(fetcher, logs, reading)({}, round);
  assert.deepEqual(got.entries.map((e) => e.id), [mine.id], 'what only the junk seat lists is not read');
  assert.deepEqual(got.seats.silent, [keys[0]]);
  assert.equal(logs.filter((m) => m.includes('http://seat0 /audit-run') && m.includes('no answer')).length, 1);
});

test('kanban #7530: settledRunOf reads and joins a seat\'s rows with turns of the loop between them', async (t) => {
  const rows = Array.from({ length: 640 }, (_, i) => row(10 + i)), answer = { entries: rows };
  const settledRunOf = settledRunOver(async (u) => new Response(JSON.stringify(u.startsWith('http://seat0') ? answer : { entries: [] })), []);
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 60));   // each step has used up its piece
  let turns = 0, counting = true;
  const count = () => { turns++; if (counting) setImmediate(count); };
  setImmediate(count);
  const got = await settledRunOf({}, round);
  counting = false;
  assert.equal(got.entries.length, 640);
  // three passes over the rows (read, join, copy out), a turn at least every 64 of them
  assert.ok(turns >= 3 * 640 / 64, `${turns} turns for 640 rows read, joined and copied out`);
  assert.deepEqual(await arbiter.readAuditRun(answer, round, true), arbiter.readAuditRun(answer, round), 'the same answer as read at once');
  assert.equal(await arbiter.readAuditRun({ entries: [null] }, round, true), null);
});

test('kanban #7530: of one seat\'s row the join takes a result and two re-runs and FINALs for each seat drawn, none longer than four widest records', async () => {
  // the widest record written is a re-run of 285 bytes, 570 in hex
  const list = (n, length) => Array.from({ length: n }, (_, i) => 'ab'.repeat(length / 2 - 4) + i.toString(16).padStart(8, '0'));
  const lists = (results, reruns, finals, length) => ({ results: list(results, length), reruns: list(reruns, length), finals: list(finals, length) });
  const mine = row(0x0a), counts = (e) => [e.results.length, e.reruns.length, e.finals.length];
  const settled = async (sent) => (await settledRunOver(async (u) => new Response(JSON.stringify({ entries: [u.startsWith('http://seat0') ? { ...mine, ...sent } : mine] })), [])({}, round)).entries[0];
  assert.deepEqual(counts(await settled(lists(5, 100, 100, 570))), [3, 6, 6], 'three seats drawn');
  assert.deepEqual(counts(await settled(lists(3, 6, 6, 4 * 570))), [3, 6, 6], 'four times the widest record is taken');
  assert.deepEqual(counts(await settled(lists(3, 6, 6, 4 * 570 + 2))), [0, 0, 0], 'a longer one is not');
  assert.deepEqual(counts(await settled(lists(3, 6, 6, 17_000))), [0, 0, 0]);
  // a caller that names no number of seats takes every record
  const read = arbiter.readAuditRun({ entries: [{ ...mine, ...lists(5, 100, 100, 570) }] }, round);
  assert.deepEqual(counts(arbiter.joinAuditRuns({ answers: new Map([['a', read]]), seats: 1, roundId: round }).entries[0]), [5, 100, 100]);
});

// where a reader looks a row holds strings and lists of strings
const NOT_TEXT = [['a nested list', [['ab']]], ['an object', { a: 'ab' }]];
const FIELDS = ['entry', 'id', 'results', 'reruns', 'finals'];

test('kanban #7530: an answer is rows whose id and entry are strings and whose lists hold strings, and any further field', async () => {
  const mine = { id: 'ab', entry: 'cd', results: ['ef'], reruns: [], finals: [] };
  const answer = (...entries) => JSON.stringify({ entries });
  for (const field of FIELDS) for (const [what, value] of NOT_TEXT) await refused(`${field}: ${what}`, answer(mine, { ...mine, [field]: value }));
  for (const field of ['results', 'reruns', 'finals']) for (const value of [[{ a: 'ab' }], ['ab', 7], [null], 'ab', null]) await refused(`${field}: ${JSON.stringify(value)}`, answer({ ...mine, [field]: value }));
  for (const bad of [null, 7, 'ab', [], { entry: 'cd' }, { id: 'ab' }]) await refused(`the row ${JSON.stringify(bad)}`, answer(mine, bad));
  for (const text of ['{}', '[]', 'null', '7', '{"entries":{}}', '{"entries":"ab"}', '{"entries":null}']) await refused(text, text);
  assert.equal((await taken('lists left out', answer({ id: 'ab', entry: 'cd' }))).entries.length, 1);
  await taken('further fields, whatever they hold', JSON.stringify({ round: 5, note: [[{}]], entries: [{ ...mine, later: [[null, { a: 1 }]], more: null }] }));
});

test('kanban #7530: the round auditor takes no seat whose row holds anything but strings where it or another reader looks', async () => {
  const roundId = b32(0x31), id = b32(0x41), run = b32(0x51);
  const mine = { id: toHex(id), entry: toHex(roundId) + toHex(id), results: [toHex(run)], reruns: [], finals: [] };
  const sent = FIELDS.flatMap((field) => NOT_TEXT.map(([, value]) => ({ ...mine, [field]: value })));
  // a list around the right text is not the text
  sent.push({ ...mine, entry: [[mine.entry]] }, { ...mine, results: [[mine.results]] });
  const logs = [];
  const net = auditorNet({
    seatsFor: () => [...sent.map((_, i) => `https://seat${i}.example`), 'https://one.example', 'https://two.example'], committeeFor: () => [b32(9)],
    contractOf: () => ({ protocolVersion: 40 }), check: async () => null, secret: b32(1), buildBundle: async () => null,
    decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: new Uint8Array(32) }), entryIdOf: (e) => e.id,
    agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((x) => ({ entryId: x.entryId, runId: x.results[0] })) }),
    decodeResult: (b) => ({ result: {}, runId: b }), log: (m) => logs.push(m),
    fetcher: async (url) => new Response(JSON.stringify({ entries: [sent[Number(/seat(\d+)/.exec(url)?.[1])] ?? mine] })) });
  await net.entriesFor(roundId);
  assert.equal(logs.filter((m) => /https:\/\/seat\d+\.example \/audit-run: .*no answer/.test(m)).length, sent.length);
});

// THE WORK ON THE ROWS AFTER THE READ. Their number is no reason to refuse an answer: a seat can hold thousands of entries without a lock
test('kanban #7530: no id or entry is longer than one can be, and a record too long to be one is left out unread', async (t) => {
  const mine = row(0x0a), one = (over) => JSON.stringify({ entries: [{ ...mine, ...over }] });
  await refused('an id of 65 characters', one({ id: 'a'.repeat(65) }));
  await taken('an entry of 2 ** n bytes, the widest one rounded up', one({ entry: hex(2 * answers.entryReadBytes()) }));
  await refused('a longer one', one({ entry: hex(2 * answers.entryReadBytes() + 2) }));
  const long = 'ab'.repeat(1 << 20), scanned = t.mock.method(RegExp.prototype, 'test');
  const got = arbiter.readAuditRun({ entries: [{ ...mine, results: [long], reruns: [long], finals: [long] }] }, round);
  assert.equal(got.entries.length, 1);
  assert.ok(scanned.mock.callCount() > 0, 'the id and the entry are gone through');
  assert.equal(scanned.mock.calls.filter((c) => String(c.arguments[0]).length > 1 << 20).length, 0);
});

/** `work` run with every piece used up at its first step: the turns of the loop it took. Each step past a pause is a turn, so rows gone through in one go are missing. */
const turnsOf = async (t, work) => {
  let clock = 0, turns = 0, counting = true;
  const now = t.mock.method(performance, 'now', () => (clock += 60));
  const count = () => { turns++; if (counting) setImmediate(count); };
  setImmediate(count);
  try { return { got: await work(), turns }; } finally { counting = false; now.mock.restore(); }
};

const seated = Array.from({ length: 9 }, (_, i) => { const secret = b32(0x40 + i); return { secret, pubkey: schnorr.getPublicKey(secret) }; });
const CONTRACT = { protocolVersion: 39, gameVerifySlots: 7, settlementSlots: 7, federationId: b32(8), stakeMsat: 1_000_000n, minScore: 0 };
const stranger = (seat, i, stakeMsat = 1_000_000n) => entryRow({ playerPubkey: Uint8Array.of(0xee, seat, i >> 8, i & 0xff, ...new Uint8Array(28)), stakeMsat });
// three entries of the round, settled: C's run was false
const settledRow = (n, score, rid = round) => {
  const mine = entryRow({ playerPubkey: b32(n), roundId: rid }), bodyOf = (s) => ({ roundId: rid, playerPubkey: b32(n), outcome: DELIVERED, score, transcriptHash: b32(0x70 + n), simCoreHash: b32(0x73), nodePubkey: s.pubkey });
  const run = runId(bodyOf(seated[0]));
  return { ...mine, run: toHex(run), results: seated.slice(0, 7).map((s) => toHex(joinSignedResult(encodePlayerResult(bodyOf(s)), schnorr.sign(resultId(bodyOf(s)), s.secret)))),
    finals: seated.slice(0, 5).map((s) => toHex(signFinalSig({ roundId: rid, entryId: fromHex(mine.id), runId: run, signerPubkey: s.pubkey, signedAtMs: 2000n }, (m) => schnorr.sign(m, s.secret)))) };
};
const honestOf = (rid) => [settledRow(1, 20, rid), settledRow(2, 10, rid), settledRow(3, 30, rid)];
// the run of player `n` of `rows` was false
const verdictOf = (rows, n = 3, score = 30) => ({ offence: REPLAY_CONTRADICTS, playerPubkey: b32(n), signed: { outcome: DELIVERED, score }, replayed: { outcome: FAILED, score: 0 }, contradictedRunId: rows[n - 1].run });
const HONEST = honestOf(round), VERDICT_C = verdictOf(HONEST);
/** inItsTurn with places of its own, for an asker at the door that asks again once its round's turn has ended; the pass (no `asked`) waits for it anyway. */
const toTheAnswer = () => {
  const at = onePlace(), ended = new Map();
  const take = (round, job, work) => { const end = Promise.withResolvers(); ended.set(round, end.promise); at.take(round, job, (reading) => Promise.resolve(reading).then(work).finally(() => setImmediate(end.resolve))); };
  return async (round, asked, work) => { for (;;) { const got = await inItsTurn(round, asked, work, { ...at, take }); if (!/has its place/.test(got?.why)) return got; await ended.get(round); } };
};
/** server.js's slashLossesFor, the arbiter's whole reading, over seven seats and two reserves; `tables` gets the length of each list a table is made of. With `closing`, those entries' slashLossesOver, asked at the door as a seat asks another for its signature (`at.atDoor` false: by the seat's own pass). It is asked `at` a tip and a cap, or with none. */
const slashOver = (answerOf, tables, held = VERDICT_C, over = {}, closing = null, rid = round) => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), seatKeys = seated.map((s) => toHex(s.pubkey));
  const env = { ...arbiter, inItsTurn: toTheAnswer(), entriesAsRead, slashLosses: (...x) => { const owed = arbiter.slashLosses(...x); assert.ok(owed instanceof Promise, 'in pieces'); tables.push(x[0].entries.length); return owed; }, toHex, fromHex, auditRunFetch, slotsForRole, decodeEntryContract, decodePlayerResult, splitSignedResult, entryFederation,
    AUDIT_CONTRADICTED, FORFEIT_OF_LOST_ENTRY, OFF_TABLE_CLAIM, runIdOf: runId, hosted: new Map(), urlOfSeat: (k) => `http://seat${seatKeys.indexOf(k)}`, console: { log() {} },
    roster: { committeeFor: () => ({ ok: true, drawn: seated, committee: seated.slice(0, 7) }) }, round: { pubkey: b32(77), get: () => null }, auditEntries: () => [], windowsOf: () => ({ finalAfterMs: 1000n }),
    judgeProofBytes: { waits: () => false }, payoutRuleOfRound: () => ({ ok: true, payoutShares: null }), fetch: async (u) => new Response(JSON.stringify({ entries: answerOf(Number(/seat(\d)/.exec(u)[1])) })), ...over };
  const cut = src.slice(src.indexOf('  const roundSeatKeys = ('), src.indexOf('  // A FEDERATION WHOSE GUARDIAN SEATS STAND HAS A RESERVE KEY'));
  const lossesOf = new Function(...Object.keys(env), `${cut}\nreturn ${closing ? 'slashLossesOver' : 'slashLossesFor'};`)(...Object.values(env));
  return async (at = {}) => { const r = await lossesOf({ contract: CONTRACT, rid, held, ...(closing && { entries: closing, shown: [], settled: true, atDoor: true }), ...at }); return r.ok ? { losses: [...r.losses], ids: [...r.entryIds].map(([k, v]) => [k, toHex(v)]) } : { why: r.why }; };
};

test('kanban #7530: junk rows of one, two and seven seats go to the end of the slash\'s table with a turn of the loop between any two, and change no honest one', async (t) => {
  const each = 150, honestAnswer = (i) => (i < 7 ? HONEST : []);
  const want = await slashOver(honestAnswer, [])();
  assert.deepEqual(want.losses, [[toHex(b32(1)), 1_000_000n]], 'the best honest player is owed the false winner\'s take');
  for (const liars of [1, 2, 7]) {
    // seven list the same rows, which count then; one or two their own, and the round beside them
    const own = Array.from({ length: liars === 7 ? 1 : liars }, (_, seat) => Array.from({ length: each }, (_x, i) => stranger(seat, i, i % 2 ? 1_000_000n : 0n)));
    const tables = [], rows = own.length * each, sent = liars === 7 ? each * 7 : rows;
    const { got, turns } = await turnsOf(t, slashOver((i) => (i < liars ? [...(own[i] || own[0]), ...HONEST] : honestAnswer(i)), tables));
    assert.deepEqual(got.losses, want.losses, `${liars} seats: the losses`);
    // each row sent: read and joined. Each of the round: copied out and counted twice, then the table's passes (the next test); half of them have no stake
    assert.ok(turns >= 2 * sent + (3 + (liars === 7 ? 9 : 16)) * rows, `${liars} seats: ${turns} turns for ${sent} rows sent, ${rows} of the round`);
    assert.ok(tables.length >= 1 && Math.max(...tables) <= HONEST.length + 4, `${liars} seats: a table is made of ${tables.join(', ')} entries`);
  }
});

// more than a small reading takes, in rows of another round: 7.6 MiB from one seat
const MANY = Array.from({ length: 9000 }, (_, i) => stranger(0, i, i % 2 ? 1_000_000n : 0n));
const AGAIN = { why: 'this round is a long reading and has its place: ask again' };
/** The seats of `slashOver` that count how often each was asked: seat 0 sends `extra` before its rows. */
const askedSeats = (rows, extra = []) => {
  const asked = Array(9).fill(0);
  return { asked, fetch: async (u) => { const i = Number(/seat(\d)/.exec(u)[1]); asked[i]++; return new Response(JSON.stringify({ entries: [...(i === 0 ? extra : []), ...rows(i)] })); } };
};

test('kanban #7530: two long slashes and a long closing of three rounds are read in full one after the other: the slashes wait for it, the closing is told to ask again and its repeat gets the answer; a small one ends beside them', async () => {
  const at = onePlace();
  let running = 0, most = 0, full = 0, letGo;
  const gate = new Promise((resolve) => { letGo = resolve; });
  // counted from the first answer of a full reading to the end of its table; the first full reading waits for the small slash
  const long = (n, closes = false) => {
    const rid = b32(0x20 + n), rows = honestOf(rid), held = verdictOf(rows), closing = closes ? rows.map((e) => ({ entryId: e.id, runId: e.run, finalProven: true })) : null, seats = askedSeats((i) => (i < 7 ? rows : []), MANY);
    let asked = 0;
    const fetch = async (u) => {
      if (++asked === 10) { full++; most = Math.max(most, ++running); }
      if (asked > 9) await gate;
      return seats.fetch(u);
    };
    // the last step of a slash's reading, and of a closing's
    const ended = (name) => (...x) => { const got = arbiter[name](...x); Promise.resolve(got).then(() => running--); return got; };
    const over = { fetch, inItsTurn: (...x) => inItsTurn(...x, at), ...(closes ? { chosenOf: ended('chosenOf') } : { tableReading: ended('tableReading') }) };
    return { round: toHex(rid), ask: slashOver(null, [], held, over, closing, rid), asked: () => asked, want: slashOver((i) => (i < 7 ? rows : []), [], held, {}, closing, rid)() };
  };
  const longs = [long(1), long(2, true), long(3)], first = longs.map((l) => l.ask());
  assert.deepEqual(await first[1], AGAIN);
  while (!full) await new Promise((r) => setTimeout(r, 5));
  const beside = await slashOver((i) => (i < 7 ? HONEST : []), [], VERDICT_C, { inItsTurn: (...x) => inItsTurn(...x, at) })();
  assert.deepEqual(beside.losses, [[toHex(b32(1)), 1_000_000n]], 'the small one, beside a full reading that does not end');
  assert.equal(running, 1);
  assert.deepEqual(await longs[1].ask(), AGAIN);
  assert.deepEqual(longs.map((l) => l.asked()).sort((a, b) => a - b), [9, 9, 18], 'one is read in full, and a round that has its place is not asked again');
  letGo();
  assert.deepEqual([await first[0], await first[2]], [await longs[0].want, await longs[2].want], 'the slashes that waited');
  while (at.has(longs[1].round)) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await longs[1].ask(), await longs[1].want);
  assert.deepEqual([most, full, ...longs.map((l) => l.asked())], [1, 3, 18, 18, 18]);
});

test('kanban #7530: an honest round of 95 entries, 5.1 MiB from nine seats, is one small reading, and so is one where a seat adds 4,097 empty rows', async () => {
  const rid = b32(0x31), rows = Array.from({ length: 95 }, (_, i) => settledRow(i + 1, 100 - i, rid)), held = verdictOf(rows, 1, 100), wide = askedSeats(() => rows), alone = () => ({ inItsTurn: (...x) => inItsTurn(...x, onePlace()) });
  const bytes = 9 * JSON.stringify({ entries: rows }).length;
  assert.ok(bytes > 5 * 1048576 && bytes < 5.5 * 1048576, `${bytes} bytes`);
  const got = await slashOver(null, [], held, { fetch: wide.fetch, ...alone() }, null, rid)();
  assert.deepEqual([got.why, got.losses?.length, wide.asked], [undefined, 24, Array(9).fill(1)]);
  const empty = askedSeats((i) => (i < 7 ? HONEST : []), Array.from({ length: 4097 }, () => ({ id: '', entry: '' })));
  const beside = await slashOver(null, [], VERDICT_C, { fetch: empty.fetch, ...alone() })();
  assert.deepEqual([beside.losses, empty.asked], [[[toHex(b32(1)), 1_000_000n]], Array(9).fill(1)]);
});

test('kanban #7530: a slash and seven closings of ONE long round take its place one after the other, whatever entries each names: the slash waits for its answer, and each closing gets its own when it asks again', async () => {
  const at = onePlace(), rid = b32(0x32), rows = honestOf(rid), held = verdictOf(rows), seats = askedSeats((i) => (i < 7 ? rows : []), MANY), over = { fetch: seats.fetch, inItsTurn: (...x) => inItsTurn(...x, at) };
  const named = rows.map((e) => ({ entryId: e.id, runId: e.run, finalProven: true }));
  const asks = [slashOver(null, [], held, over, null, rid), ...[1, 2, 3, 4, 5, 6, 7].map((bits) => slashOver(null, [], held, over, named.filter((_, i) => bits & (1 << i)), rid))];
  const slash = asks[0]();
  for (const ask of asks.slice(1)) assert.deepEqual(await ask(), AGAIN);
  while (at.has(toHex(rid))) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seats.asked, Array(9).fill(10), 'read small by the slash and by the first closing, which asked before the round had its place, and in full once for each of the eight');
  const small = [null, ...[1, 2, 3, 4, 5, 6, 7].map((bits) => named.filter((_, i) => bits & (1 << i)))].map((closing) => slashOver((i) => (i < 7 ? rows : []), [], held, {}, closing, rid));
  assert.deepEqual(await slash, await small[0]());
  for (const [i, ask] of asks.entries()) if (i) assert.deepEqual(await ask(), await small[i](), `ask ${i}`);
  assert.deepEqual(seats.asked, Array(9).fill(10));
});

test('kanban #7530: the seat\'s own closing waits in line for its round\'s place, also where 15 asks of the door wait behind it: it gets its answer and is not told to ask again', async () => {
  const at = onePlace(), rid = b32(0x34), rows = honestOf(rid), held = verdictOf(rows), seats = askedSeats((i) => (i < 7 ? rows : []), MANY), over = { fetch: seats.fetch, inItsTurn: (...x) => inItsTurn(...x, at) };
  const named = (proven) => rows.map((e) => ({ entryId: e.id, runId: e.run, finalProven: proven })), of = (bits, proven = true) => named(proven).filter((_, i) => bits & (1 << i));
  const slash = slashOver(null, [], held, over, null, rid)();
  // sixteen closings other seats ask this one to sign, no two alike: fifteen wait behind the round's place, the sixteenth finds no room
  const door = [...[1, 2, 3, 4, 5, 6, 7].map((bits) => of(bits)), ...[1, 2, 3, 4, 5, 6, 7].map((bits) => of(bits, false)), [of(1)[0], of(2, false)[0]], [of(1, false)[0], of(2)[0]]];
  for (const entries of door) assert.deepEqual(await slashOver(null, [], held, over, entries, rid)(), AGAIN);
  assert.ok(at.has(toHex(rid)), 'the round still has its place');
  // its own closing, of the same entries as one of them
  const own = await slashOver(null, [], held, over, of(7), rid)({ atDoor: false });
  assert.deepEqual(own, await slashOver((i) => (i < 7 ? rows : []), [], held, {}, of(7), rid)());
  await slash;
});

test('kanban #7530: two seats whose answers hold more of [ { , : together than a small reading may are a long reading, however few their bytes; one such seat is not', async () => {
  const odd = (seats) => { const asked = Array(9).fill(0); return { asked, fetch: async (u) => { const i = Number(/seat(\d)/.exec(u)[1]); asked[i]++; return new Response(JSON.stringify({ entries: i < 7 ? HONEST : [], ...(i < seats ? { a: Array(40000).fill({}) } : {}) })); } }; };
  const at = onePlace(), one = odd(1), two = odd(2), loss = [[toHex(b32(1)), 1_000_000n]];
  assert.ok(2 * JSON.stringify({ a: Array(40000).fill({}) }).length < 250000);
  const alone = await slashOver(null, [], VERDICT_C, { fetch: one.fetch, inItsTurn: (...x) => inItsTurn(...x, onePlace()) })();
  assert.deepEqual([alone.losses, one.asked], [loss, Array(9).fill(1)]);
  const ask = slashOver(null, [], VERDICT_C, { fetch: two.fetch, inItsTurn: (...x) => inItsTurn(...x, at) });
  assert.deepEqual([(await ask()).losses, two.asked], [loss, Array(9).fill(2)], 'read small, and in full in its turn');
});

test('kanban #7530: a slash of a long round is read in full at every ask of the pass, and nothing is kept of it; a closing is read in full once, and its answer waits for its next ask', async () => {
  const at = onePlace(), turn = { inItsTurn: (...x) => inItsTurn(...x, at) }, rid = b32(0x40), rows = honestOf(rid), held = verdictOf(rows), seats = askedSeats((i) => (i < 7 ? rows : []), MANY);
  const named = rows.map((e) => ({ entryId: e.id, runId: e.run, finalProven: true }));
  const slash = slashOver(null, [], held, { fetch: seats.fetch, ...turn }, null, rid), closing = slashOver(null, [], held, { fetch: seats.fetch, ...turn }, named, rid);
  const loss = [[toHex(b32(1)), 1_000_000n]];
  assert.deepEqual([(await slash()).losses, (await slash()).losses, seats.asked], [loss, loss, Array(9).fill(4)], 'small and in full, both times');
  assert.deepEqual(await closing(), AGAIN);
  while (at.has(toHex(rid))) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([await closing(), seats.asked], [await slashOver((i) => (i < 7 ? rows : []), [], held, {}, named, rid)(), Array(9).fill(6)]);
});

test('kanban #7530: a seat that sat in the round counts the bytes of its own rows too', async () => {
  for (const [n, want] of [[100, ['full']], [9000, ['small', 'full']]]) {
    const own = MANY.slice(0, n), byId = new Map(own.map((e) => [e.id, fromHex(e.entry)])), took = [], turn = toTheAnswer();
    const round = { pubkey: seated[0].pubkey, get: () => ({}), entry: (id) => byId.get(toHex(id)), results: () => [], reruns: () => [], entryFinalSigs: () => [] };
    await slashOver((i) => (i < 7 ? HONEST : []), [], VERDICT_C, { round, auditEntries: () => own.map((e) => ({ entryId: fromHex(e.id) })),
      inItsTurn: (rid, asked, work) => turn(rid, asked, (reading) => work(reading).finally(() => took.push(reading.over ? 'small' : 'full'))) })();
    assert.deepEqual(took, want, `${n} rows`);
  }
});

test('kanban #7530: a slash\'s table names one entry of a player with many stakes, and the rows it is read off are let go', async () => {
  const mine = Array.from({ length: 60 }, (_, i) => entryRow({ playerPubkey: b32(3), stakeMsat: 1_000_000n + BigInt(i) })), tables = [], runs = [];
  const settledEntries = async (x, inPieces) => { const got = await arbiter.settledEntries(x, inPieces); runs.push(x.run); return got; };
  const answerOf = (i) => [...(i === 0 ? mine : []), ...(i < 7 ? HONEST : [])];
  assert.deepEqual(await slashOver(answerOf, tables, VERDICT_C, { settledEntries })(), await slashOver((i) => (i < 7 ? HONEST : []), [])());
  assert.ok(Math.max(...tables) <= HONEST.length + 4, `a table is made of ${tables.join(', ')} entries`);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].entries.filter(Boolean).length, runs[0].seats.votes.size], [0, 0]);
});

test('kanban #7530: a run a proof contradicts is read off its entry\'s results where the seats settle none', async () => {
  // two results of C's run and no FINAL: the entry stands with no run
  const open = { ...HONEST[2], results: HONEST[2].results.slice(0, 2), finals: [] }, seen = [];
  const held = { offence: AUDIT_CONTRADICTED, playerPubkey: b32(3), proof: { entryId: fromHex(open.id) }, contradictedRunId: open.run, replayed: { outcome: FAILED, score: 0 } };
  const slashLosses = (x) => { seen.push(x.signed); return arbiter.slashLosses({ ...x, entries: [] }, true); };
  await slashOver((i) => (i < 7 ? [HONEST[0], HONEST[1], open] : []), [], held, { slashLosses })();
  assert.ok(seen.length);
  for (const signed of seen) assert.deepEqual(signed, { outcome: DELIVERED, score: 30 });
});

test('kanban #7530: each step over the rows gives the loop a turn a row, also where several run at once', async (t) => {
  const n = 200, answer = (seat) => ({ entries: Array.from({ length: n }, (_, i) => stranger(seat, i)) });
  const at = async (what, least, work, atOnce) => { const { got, turns } = await turnsOf(t, work); assert.ok(turns >= least, `${what}: ${turns} turns, at least ${least}`); if (atOnce) assert.deepEqual(got, atOnce()); return got; };
  const [a, b, c] = await at('three answers read at once', 3 * n, () => Promise.all([0, 1, 2].map((seat) => arbiter.readAuditRun(answer(seat), round, true))));
  const joined = { answers: new Map([['a', a], ['b', b], ['c', c]]), seats: 3, roundId: round };
  const run = await at('the join', 6 * n, () => arbiter.joinAuditRuns(joined, true), () => arbiter.joinAuditRuns(joined));
  const count = { run, roundId: round, contract: CONTRACT, committee: seated.map((s) => s.pubkey), finalAfterMs: 1000n };
  const read = await at('the count', 6 * n, () => arbiter.settledEntries(count, true), () => arbiter.settledEntries(count));
  assert.ok(read.every((e) => e.unsure), 'one seat of three lists each');
  assert.deepEqual([...new Set(read.map((e) => / - with it (.*); no answer/.exec(e.unsure)[1]))].sort(), ['a; without it b, c', 'b; without it a, c', 'c; without it a, b']);
  const reading = (list, verdict) => () => arbiter.tableReading({ verdict, read: list, owedBy: async () => ({ ok: true, owedOf: () => ({ ok: true, losses: new Map() }) }) });
  // told from those that count twice and whether it moves money; for each of two lists, those added and the list; for the one with them, that list put in
  // order twice, stood for, handed on and named twice
  await at('the table, of entries few seats list', 13 * 2 * n, reading(read.slice(0, 2 * n), VERDICT_C));
  // whether few list it, put in order twice, a player with a stake, one with a run, stood for, handed on, named twice
  await at('the table, of entries that count', 9 * 2 * n, reading(read.slice(0, 2 * n).map((e) => ({ ...e, unsure: null })), VERDICT_C));
  const lists = await at('one row of many records', 3 * n, () => arbiter.readAuditRun({ entries: [{ ...answer(0).entries[0], results: Array(n).fill('ab'), reruns: Array(n).fill('ab'), finals: Array(n).fill('ab') }] }, round, true));
  assert.equal(lists.entries.length, 1);
});

test('kanban #7530: the losses of a table of many entries are read with a turn of the loop between any two, and are the ones read at once', async (t) => {
  // one player's, no two of one stake: each stands in the table
  const n = 200, named = Array.from({ length: n }, (_, i) => stranger(0, 0, BigInt(i + 1))).map((r) => ({ ...r, results: [], reruns: [], finals: [] }));
  const run = arbiter.joinAuditRuns({ answers: new Map([['a', arbiter.readAuditRun({ entries: [...named, ...HONEST] }, round)]]), seats: 1, roundId: round });
  const entries = arbiter.runsFirst(arbiter.settledEntries({ run, roundId: round, contract: CONTRACT, committee: seated.map((s) => s.pubkey), finalAfterMs: 1000n }));
  const one = entries.find((e) => !e.outcome).playerPubkey, claim = { kind: 'claim', lock: { refund_pk: `02${toHex(one)}`, amount_msat: 1_000_000 }, outputs: [] };
  const shown = [{ pubkey: one, outcome: DELIVERED, score: 40 }];
  // the named entry and those harmed found, the named one again, and each harmed one's loss; for a claim also whose locks it claimed, and with rows shown each row.
  // An entry with a run stands first, so the named one is found at once unless the list is turned round
  for (const [what, verdict, passes, list = entries] of [['a false result', VERDICT_C, 2], ['a false result, its entry among the last', VERDICT_C, 4, [...entries].reverse()], ['a forfeit', { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: b32(3) }, 2],
    ['a claim', { offence: OFF_TABLE_CLAIM, spends: [claim], leftMsat: 1_500_001n }, 3], ['a claim, by the rows shown', { offence: OFF_TABLE_CLAIM, spends: [claim], truth: shown }, 4]]) {
    const args = { verdict, entries: list, contract: CONTRACT, roundId: round }, want = arbiter.slashLosses(args), { got, turns } = await turnsOf(t, () => arbiter.slashLosses(args, true));
    assert.ok(want.ok && want.losses.size > 0, `${what}: somebody is owed`);
    assert.deepEqual(got, want, what);
    assert.ok(turns >= passes * n, `${what}: ${turns} turns, at least ${passes * n}`);
  }
});

test('kanban #7530: the join takes each seat\'s answer once, so that its caller can let go of it', () => {
  const read = [['a', { entries: HONEST }], ['b', null], ['c', { entries: [] }], ['d', { entries: HONEST.slice(1) }]], args = { seats: 4, roundId: round };
  const got = arbiter.joinAuditRuns({ ...args, answers: read[Symbol.iterator]() });
  assert.deepEqual([got.seats.heard, got.seats.silent, got.seats.needed], [['a', 'd'], ['b', 'c'], 3]);
  assert.deepEqual(got, arbiter.joinAuditRuns({ ...args, answers: new Map(read) }));
});

test('kanban #7530: the round\'s rows are put in the order of their ids without a sort of them all at once', async (t) => {
  // more than two short runs, and an odd one
  const ids = Array.from({ length: 3 * 1024 + 17 }, (_, i) => toHex(taggedHash('test/7530-id', Uint8Array.of(i >> 8, i & 0xff))));
  const answers = new Map([['a', { entries: ids.map((id) => ({ id, entry: '', results: [], reruns: [], finals: [] })) }]]), sorted = [];
  // the mock tracker takes no Array.prototype
  const { sort } = Array.prototype;
  t.after(() => { Array.prototype.sort = sort; });
  Array.prototype.sort = function (by) { sorted.push(this.length); return sort.call(this, by); };
  const got = arbiter.joinAuditRuns({ answers, seats: 1, roundId: round }).entries.map((e) => e.id);
  Array.prototype.sort = sort;
  assert.deepEqual(got, [...ids].sort());
  assert.ok(sorted.length > 0 && Math.max(...sorted) <= 1024, `sorted ${sorted.join(', ')} at once`);
  assert.deepEqual(arbiter.joinAuditRuns({ answers: new Map(), seats: 1, roundId: round }).entries, []);
});

test('kanban #7530: what a table is made of gives the losses of the whole list, over random rounds', async () => {
  let state = 7530;   // the high bits of each step: the low ones repeat soon
  const rand = (n) => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 16) % n, players = [1, 2, 3, 4, 5].map(b32);
  let paid = 0, fewer = 0;
  const entryOf = (i, playerPubkey, stakeMsat, run, feeMsat = 0n, donationMsat = 0n) => ({ entryId: toHex(b32(i + 1)), playerPubkey, pubkey: playerPubkey, stakeMsat, feeMsat, donationMsat, activated: stakeMsat > 0n, unsure: null,
    runId: run ? toHex(b32(0x90 + i)) : null, finalProven: !!run, ...run });
  const same = async (what, read, verdict, settled) => {
    const owedOf = (entries) => { fewer += entries.length < read.length; return arbiter.slashLosses({ verdict, entries, contract: CONTRACT, roundId: round, settled }); };
    const got = await arbiter.tableReading({ verdict, read, owedBy: async () => ({ ok: true, owedOf }) }), want = owedOf(arbiter.runsFirst(read));
    assert.deepEqual([got.owed.why, [...(got.owed.losses || [])], got.owed.level], [want.why, [...(want.losses || [])], want.level], `${what}, ${verdict.offence}`);
    paid += (want.losses?.size || 0) > 0;
    return want;
  };
  const feeOf = (p) => ({ kind: 'claim', lock: { refund_pk: `02${toHex(p)}`, amount_msat: 1_000_000, payment_image: { hash: '00' } }, outputs: [] });
  // a player whose fee lock was claimed is owed by the last of its entries that shows a loss, here the third with no run and not the second
  const last = await same('small, large, small', [entryOf(0, players[0], 3_000_000n, { outcome: DELIVERED, score: 30 }), entryOf(1, players[1], 3_000_000n, { outcome: FAILED, score: 0 }), entryOf(2, players[0], 1_000n), entryOf(3, players[0], 1_000_000n), entryOf(4, players[0], 1_000n)],
    { offence: OFF_TABLE_CLAIM, spends: [feeOf(players[0])], truth: [{ pubkey: players[1], outcome: FAILED, score: 0 }] }, true);
  assert.deepEqual([...last.losses.values()], [6_000_000n - 1_000n]);
  // the first and the last of them staked more than there is to win and show none: the one between is read, told apart by its stake alone
  const between = await same('large, small, large', [entryOf(0, players[0], 3_000_000n, { outcome: DELIVERED, score: 30 }), entryOf(1, players[1], 3_000_000n, { outcome: FAILED, score: 0 }), entryOf(2, players[0], 7_000_000n), entryOf(3, players[0], 1_000n), entryOf(4, players[0], 7_000_000n)],
    { offence: OFF_TABLE_CLAIM, spends: [feeOf(players[0])], truth: [{ pubkey: players[1], outcome: FAILED, score: 0 }] }, true);
  assert.deepEqual([...between.losses.values()], [6_000_000n - 1_000n]);
  // and one stake can stand for three nets: the last of them is owed 20,000 more than the second, by the fee and by the donation
  const won = { outcome: DELIVERED, score: 30 }, lost = { outcome: FAILED, score: 0 }, stake = 1_000_000n;
  for (const parts of [[20_000n, 0n], [0n, 20_000n]])
    await same('one stake, two nets', [entryOf(0, players[0], stake, won), entryOf(1, players[0], stake), entryOf(2, players[0], stake, null, ...parts), entryOf(3, players[0], stake)],
      { offence: OFF_TABLE_CLAIM, spends: [feeOf(players[0])], truth: [{ pubkey: b32(9), outcome: DELIVERED, score: 0 }] }, true);
  // a free entry of a player with a run, between two of another player: it takes that player's loss by the forfeit away
  await same('a winner\'s free entry', [entryOf(0, players[2], stake, lost), entryOf(1, players[0], stake, won), entryOf(2, players[1], 0n), entryOf(3, players[0], 0n), entryOf(4, players[1], 0n)],
    { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: players[2] }, true);
  for (let k = 0; k < 1000; k++) {
    const read = Array.from({ length: 3 + rand(12) }, (_, i) =>
      entryOf(i, players[rand(5)], [0n, 1_000n, 1_000_000n, 3_000_000n][rand(4)], rand(3) === 0 ? { outcome: [DELIVERED, FAILED][rand(2)], score: rand(4) * 10 } : null));
    const accused = read[rand(read.length)], claims = players.slice(0, rand(4)).map((p) => { const fee = feeOf(p); return rand(2) ? fee : { ...fee, lock: { ...fee.lock, payment_image: undefined } }; });
    const verdict = [
      { offence: REPLAY_CONTRADICTS, playerPubkey: accused.playerPubkey, signed: { outcome: DELIVERED, score: 30 }, replayed: { outcome: FAILED, score: 0 }, contradictedRunId: accused.runId },
      { offence: FORFEIT_OF_LOST_ENTRY, playerPubkey: accused.playerPubkey },
      { offence: OFF_TABLE_CLAIM, spends: claims, leftMsat: 1_500_001n },
      { offence: OFF_TABLE_CLAIM, spends: claims, truth: players.slice(0, 3).map((pubkey) => ({ pubkey, outcome: DELIVERED, score: 20 })) }][rand(4)];
    for (const settled of [true, false]) await same(`round ${k}`, read, verdict, settled);
  }
  assert.ok(paid > 100 && fewer > 100, `${paid} tables pay, ${fewer} are made of fewer entries`);
});

/** A head-to-head round of two players at seven seats; `sent(i, run)` what seat i answers to /audit-run in place of the honest `run`. */
const tableOver = (sent, { lockSet = () => {}, ...over } = {}) => {
  const committee = seated.slice(0, 7), close = 1_000_000n;
  const mk = (n, move, outcome, score) => {
    const e = decodeEntryContract(fromHex(entryRow({ playerPubkey: b32(n) }).entry)), salt = b32(0x20 + n);
    Object.assign(e, { sessionPubkey: b32(n), commit: headToHeadCommit({ roundId: round, entryKey: b32(n), move, salt }) });
    const id = entryId(e), results = committee.map((s) => { const r = { roundId: round, playerPubkey: b32(n), outcome, score, transcriptHash: transcriptBytesHash(Uint8Array.of(...id, move, ...salt)), simCoreHash: b32(7), nodePubkey: s.pubkey };
      return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); });
    return { row: { id: toHex(id), entry: toHex(encodeEntryContract(e)), results }, reveal: { entry: toHex(id), move, salt: toHex(salt), receivedMs: Number(close + 500n) } };
  };
  const both = [mk(1, 1, DELIVERED, 2), mk(2, 0, FAILED, 0)], run = { entries: both.map((x) => x.row) };
  return h2hAuditorNet({ seatsFor: () => committee.map((_, i) => `https://seat${i}.example`), committeeFor: () => committee.map((s) => s.pubkey), contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: close }),
    decodeEntry: decodeEntryContract, entryIdOf: entryId, revealWindowOf: () => 10_000n,
    decideFor: () => ({ decide: ([x, y]) => ({ [x.key]: x.move > y.move ? VERDICT.WIN : VERDICT.LOSS, [y.key]: x.move > y.move ? VERDICT.LOSS : VERDICT.WIN }), config: null, moveCount: 3, players: 2 }),
    fetcher: async (url) => url.includes('/lock-set') ? (lockSet(Number(/seat(\d)/.exec(url)[1])), new Response('{}')) : new Response(url.includes('/audit-run') ? JSON.stringify(sent(Number(/seat(\d)/.exec(url)[1]), run)) : JSON.stringify({ reveals: both.map((x) => x.reveal) })), ...over });
};

test('kanban #7530: junk rows of one and two seats go through the head-to-head auditor in pieces, to the verdict without them; of seven to none', async (t) => {
  const each = 150;
  for (const liars of [0, 1, 2, 7]) {
    const { got: data, turns } = await turnsOf(t, () => tableOver((i, run) => (i < liars ? { entries: Array.from({ length: each }, (_, k) => stranger(i, k)) } : run)).dataFor(round));
    assert.ok(turns >= liars * each, `${liars} seats: ${turns} turns`);
    if (liars === 7) { assert.equal(data, null); continue; }
    assert.equal(data.seat, liars, 'the first honest seat\'s');
    assert.equal(toHex((await h2hCheckAsync(data.check)).resultsHash), toHex(data.agreedHash), `${liars} seats: the audit agrees`);
  }
});

test('kanban #7530: a head-to-head answer with an entry that is not agreed gives no check wherever that entry stands, and one that names an entry twice none', async () => {
  // the entry's results, agreed once more as those of an entry that never revealed
  const unrevealed = (row) => ({ ...row, results: seated.slice(0, 7).map((s) => { const r = { roundId: round, playerPubkey: decodeEntryContract(fromHex(row.entry)).playerPubkey, outcome: FAILED, score: 0, transcriptHash: transcriptBytesHash(Uint8Array.of(...fromHex(row.id), 0xff)), simCoreHash: b32(7), nodePubkey: s.pubkey };
    return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.secret))); }) });
  for (const make of [(run) => [run.entries[0], unrevealed(run.entries[0])], (run) => [stranger(9, 1), ...run.entries], (run) => [run.entries[0], stranger(9, 1), run.entries[1]], (run) => [...run.entries, run.entries[0]], (run) => [run.entries[0], run.entries[0]], () => []]) {
    const data = await tableOver((i, run) => (i === 0 ? { entries: make(run) } : run)).dataFor(round);
    assert.equal(data?.seat, 1);
    assert.equal(data.check.entries.length, 2);
  }
});

test('kanban #7530: a head-to-head answer with two entries agreed on one record is given up at once, and the next seat\'s taken', async () => {
  const locks = [], stands = { contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: 1_000_000n, protocolVersion: 39, stakeMsat: 1_000_000n }), verify: () => false };
  // the first player's results at another entry of theirs, beside their own or in its place; the certificate is read of a seat whose rows are kept
  const again = (run) => { const e = { ...decodeEntryContract(fromHex(run.entries[0].entry)), joinTick: 9 }; return { id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)), results: run.entries[0].results }; };
  for (const [make, kept] of [[(run) => [...run.entries, again(run)], false], [(run) => [again(run), ...run.entries], false], [(run) => [again(run), run.entries[1]], true]]) {
    const net = tableOver((i, run) => (i === 0 ? { entries: make(run) } : run), { ...stands, lockSet: (seat) => locks.push(seat) });
    const data = await net.dataFor(round);
    assert.equal(data?.seat, 1);
    assert.equal(locks.splice(0).includes(0), kept);
  }
});

test('kanban #7530: two seats\' junk rows do not fill the head-to-head auditor\'s heap', async () => {
  // 2 x 20,000 rows: about 40 MB as sent, 180 MB with every entry kept decoded
  const src = `const { parentPort } = require('node:worker_threads');
    (async () => {
      const [{ h2hAuditorNet }, { encodeEntryContract, decodeEntryContract, entryId }, { toHex }] = await Promise.all(${JSON.stringify(['../src/h2h-auditor.js', '../../arena-protocol/src/contracts.js', '../../arena-protocol/src/hash.js'].map((p) => new URL(p, import.meta.url).href))}.map((u) => import(u)));
      const b32 = (n) => new Uint8Array(32).fill(n), round = b32(1), base = decodeEntryContract(Buffer.from('${stranger(1, 1).entry}', 'hex'));
      const bodies = [0, 1].map((seat) => Buffer.from('{"entries":[' + Array.from({ length: 20000 }, (_, i) => { const e = { ...base, joinTick: seat * 20000 + i }; return JSON.stringify({ id: toHex(entryId(e)), entry: toHex(encodeEntryContract(e)) }); }).join() + ']}'));
      const asked = new Set();
      const net = h2hAuditorNet({ seatsFor: () => ['http://seat0', 'http://seat1'], committeeFor: () => [1, 2, 3, 4, 5, 6, 7].map(b32), contractOf: () => ({ gameVerifySlots: 7, entryCloseMs: 1000n }), decodeEntry: decodeEntryContract, entryIdOf: entryId, revealWindowOf: () => 1000n,
        decideFor: () => ({ decide: () => ({}), config: null, moveCount: 3, players: 2 }), fetcher: async (u) => { asked.add(u); return new Response(u.includes('/reveals') ? '{"reveals":[]}' : bodies[Number(u.at(11))]); } });
      parentPort.postMessage({ data: await net.dataFor(round), asked: asked.size });
    })();`;
  const said = await new Promise((resolve) => {
    const w = new Worker(src, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 110 } });
    w.on('message', resolve); w.on('error', (e) => resolve(e.code)); w.on('exit', (code) => resolve(`exit ${code}`));
  });
  assert.deepEqual(said, { data: null, asked: 4 });
});
