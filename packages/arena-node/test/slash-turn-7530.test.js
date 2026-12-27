// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7530: one long reading of a slash at a time, a place for each round. The readings themselves are in audit-answer-shape-7530.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { onePlace, inItsTurn, smallRead, SMALL_READ_BYTES, SMALL_READ_SHAPES } from '../src/slash-turn.js';
import { auditRunFetch } from '../src/round-auditor.js';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');

const settle = () => new Promise((r) => setImmediate(r));
/** Work that ends when told to; `log` gets when each began and ended. */
const works = () => {
  const log = [], ends = {};
  const work = (name) => async () => { log.push(`${name} begins`); try { return await new Promise((resolve, reject) => { ends[name] = { resolve, reject }; }); } finally { log.push(`${name} ends`); } };
  return { log, ends, work };
};
/** A reading that is long: it passes a small reading's bound once the asks beside it have begun theirs, and read with no bound it is `full`. */
const long = (full) => async (reading) => { await null; reading.took(SMALL_READ_BYTES + 1); reading.signal.throwIfAborted(); return full(reading); };
const AGAIN = { ok: false, why: 'this round is a long reading and has its place: ask again' };
const lost = (n) => ({ ok: true, losses: new Map(Array.from({ length: n }, (_, i) => [i, 1n])) });
/** `at` after the turn of `job` of `round` has ended with `got`. */
const turned = async (at, round, job, got = lost(1)) => { at.take(round, job, () => got); await settle(); };
/** Whether an answer waits for `job`: asking takes it away. */
const there = (at, round, job) => at.answer(round, job) !== null;
const waits = (ask) => Promise.race([ask, settle().then(() => 'waits')]);

test('kanban #7530: the place takes one round at a time, in the order they came, and is free again after a throw', async () => {
  const at = onePlace(), { log, ends, work } = works();
  for (const k of ['a', 'b', 'c']) at.take(k, k, work(k));
  await settle();
  assert.deepEqual(log, ['a begins']);
  assert.deepEqual([at.has('a'), at.answer('a', 'a')], [true, null], 'no answer while it is read');
  ends.a.reject(new Error('a threw'));
  await settle();
  assert.deepEqual(log, ['a begins', 'a ends', 'b begins']);
  assert.equal(at.has('a'), false);
  assert.throws(() => at.answer('a', 'a')(), /a threw/);
  ends.b.resolve('b\'s');
  await settle();
  ends.c.resolve('c\'s');
  await settle();
  assert.deepEqual(['b', 'c'].map((k) => at.answer(k, k)()), ['b\'s', 'c\'s']);
  assert.deepEqual(log, ['a begins', 'a ends', 'b begins', 'b ends', 'c begins', 'c ends']);
  at.take('d', 'd', () => 'at once');
  await settle();
  assert.equal(at.answer('d', 'd')(), 'at once');
});

test('kanban #7530: what a turn gave waits for the next ask of its job and is handed out once, losses, a refusal and a throw alike: the ask after that reads again', async () => {
  const at = onePlace(), reads = { losses: 0, refused: 0, threw: 0 };
  const turns = { losses: () => lost(1), refused: () => ({ ok: false, why: 'not settled yet' }), threw: () => { throw new Error('threw'); } };
  // the losses an answer names, the reason of a refusal, the message of a throw
  const said = async (round) => { try { const got = await inItsTurn(round, 'job', long(() => { reads[round]++; return turns[round](); }), at); return got.ok ? got.losses.size : got.why; } catch (e) { return e.message; } };
  const all = async () => [await said('losses'), await said('refused'), await said('threw')];
  assert.deepEqual(await all(), Array(3).fill(AGAIN.why));
  await settle();
  assert.deepEqual([await all(), reads], [[1, 'not settled yet', 'threw'], { losses: 1, refused: 1, threw: 1 }]);
  assert.deepEqual(await all(), Array(3).fill(AGAIN.why), 'each was handed out once, and its round has a place again');
  await settle();
  assert.deepEqual([await all(), reads], [[1, 'not settled yet', 'threw'], { losses: 2, refused: 2, threw: 2 }]);
});

test('kanban #7530: the seat\'s own pass is not told to ask again: it waits behind the rounds that were in line when it came, and each of its asks is a reading of its own', async () => {
  const at = onePlace(), { log, ends, work } = works();
  let read = 0;
  const pass = (round) => inItsTurn(round, null, long(() => lost(++read)), at);
  at.take('one', 'x', work('one'));
  at.take('two', 'y', work('two'));
  await settle();
  const mine = pass('three');
  assert.equal(await waits(mine), 'waits');
  ends.one.resolve(lost(1));
  await settle();
  assert.equal(await waits(mine), 'waits', 'two rounds were in line');
  at.take('four', 'z', work('four'));
  ends.two.resolve(lost(1));
  assert.deepEqual([(await mine).losses.size, read], [1, 1]);
  await settle();
  assert.deepEqual(log, ['one begins', 'one ends', 'two begins', 'two ends', 'four begins'], 'the round that came after it is read after it');
  const next = pass('three');
  assert.equal(await waits(next), 'waits', 'nothing was kept for it');
  ends.four.resolve(lost(1));
  assert.deepEqual([(await next).losses.size, read], [2, 2]);
  await assert.rejects(inItsTurn('five', null, long(() => { throw new Error('threw'); }), at), /threw/, 'what its turn throws is thrown to it');
  assert.equal((await inItsTurn('six', null, () => lost(3), at)).losses.size, 3, 'a small reading is not in line');
});

test('kanban #7530: where its own round has a place, the pass goes before the jobs of the door that wait behind it, and the round\'s next place is at the end of the line', async () => {
  const at = onePlace(), { log, ends, work } = works();
  const door = (round, name) => inItsTurn(round, [name], long(work(name)), at);
  const begun = () => log.filter((l) => l.endsWith('begins')).map((l) => l.split(' ')[0]);
  assert.deepEqual([await door('one', 'a'), await door('one', 'b'), await door('one', 'c'), await door('two', 'other')], Array(4).fill(AGAIN));
  const mine = inItsTurn('one', null, long(work('pass')), at);
  await settle();
  ends.a.resolve(lost(1));
  await settle();
  assert.deepEqual(begun(), ['a', 'other'], 'the other round was in line before the round\'s next place');
  ends.other.resolve(lost(1));
  await settle();
  assert.deepEqual(begun(), ['a', 'other', 'pass'], 'before b and c, which asked first');
  ends.pass.resolve(lost(7));
  assert.equal((await mine).losses.size, 7);
  for (const name of ['b', 'c']) { await settle(); assert.equal(begun().at(-1), name, 'the door\'s jobs in the order they asked'); ends[name].resolve(lost(1)); }
});

test('kanban #7530: 64 answers wait for their asker, 16 of one round: a new one pushes the oldest out, and one pushed out is let go', async () => {
  const all = onePlace();
  for (let i = 0; i < 64; i++) await turned(all, `r${i}`, 'job');
  await turned(all, 'r64', 'job');
  assert.deepEqual(['r0', 'r1', 'r64', 'r1'].map((r) => there(all, r, 'job')), [false, true, true, false], 'the oldest was pushed out, and one that was asked for is gone');
  const one = onePlace();
  await turned(one, 'b', 'job');
  for (let j = 0; j < 16; j++) await turned(one, 'a', `j${j}`);
  await turned(one, 'a', 'j16');
  assert.deepEqual([there(one, 'a', 'j0'), there(one, 'a', 'j1'), there(one, 'a', 'j16'), there(one, 'b', 'job')], [false, true, true, true], 'another round keeps its own');
  const full = onePlace();
  for (let j = 0; j < 16; j++) await turned(full, 'a', `j${j}`);
  assert.equal(there(full, 'a', 'j0'), true, 'sixteen of one round do wait');
  const kept = onePlace({ kept: 1 });
  let answer;
  kept.take('b', 'job', () => { const rows = lost(1); answer = new WeakRef(rows); return rows; });
  await settle(); gc(); await settle();
  assert.ok(answer.deref(), 'held until then');
  await turned(kept, 'c', 'job');
  await settle(); gc(); await settle();
  assert.equal(answer.deref(), undefined);
});

test('kanban #7530: 6 MiB and 131,072 of [ { , : in a round\'s answers together are a small reading, one more of either is not', async () => {
  const rows = (n) => JSON.stringify({ entries: Array.from({ length: n }, () => ({ id: '', entry: '' })) });
  const padded = (bytes) => { const text = JSON.stringify({ entries: [], pad: '' }); return `${text.slice(0, -2)}${'x'.repeat(bytes - text.length)}"}`; };
  // an answer with `n` of [ { , : in it
  const shaped = (n) => `{"entries":[],"a":[${Array((n - 5) / 2).fill('{}').join(',')}]}`;
  // each answer comes in pieces of 16 KiB
  const pieces = (text) => new Response(new ReadableStream({ start(c) { const bytes = new TextEncoder().encode(text); for (let i = 0; i < bytes.length; i += 16384) c.enqueue(bytes.subarray(i, i + 16384)); c.close(); } }));
  const readAll = async (texts) => {
    const small = smallRead(), said = [];
    for (const text of texts) { try { await (await auditRunFetch(async () => pieces(text), 9, undefined, small)('https://seat.example/audit-run')).json(); said.push(true); } catch (e) { said.push(e.code); } }
    return [small.over, ...said];
  };
  const half = 3 * 1048576;
  assert.deepEqual(await readAll([padded(half), padded(half)]), [false, true, true]);
  assert.deepEqual(await readAll([padded(half), padded(half + 1)]), [true, true, 'ANSWER_TOO_LARGE']);
  assert.deepEqual(await readAll([`{"entries":[],"${'k'.repeat(65)}":0}`]), [false, 'ANSWER_TOO_LARGE'], 'a junk answer is one here too');
  assert.equal(SMALL_READ_SHAPES, 131072);
  assert.ok(2 * shaped(65537).length < 400000, 'far under the bytes');
  assert.deepEqual(await readAll([shaped(65535), shaped(65537)]), [false, true, true]);
  assert.deepEqual(await readAll([shaped(65537), shaped(65537)]), [true, true, 'ANSWER_TOO_LARGE']);
  assert.deepEqual(await readAll([shaped(9), '{"entries":[],"a":"[{,:[{,:"}', shaped(131057)]), [false, true, true, true], 'none inside a string');
  // an honest row with every record has 24 of them in more than 5,000 bytes; 4,097 empty ones are a small reading, 40,000 are not
  assert.deepEqual(await readAll([rows(4000), rows(4097)]), [false, true, true]);
  assert.deepEqual(await readAll([rows(4000), rows(40000)]), [true, true, 'ANSWER_TOO_LARGE']);
});

test('kanban #7530: an asker at the door is told at once to ask again where the reading is long, the turn runs with nobody waiting, and the repeat gets its answer', async () => {
  const at = onePlace(), { log, ends, work } = works(), reads = [];
  const ask = (round, name = round) => inItsTurn(round, [name], (reading) => long(work(name))(reading).finally(() => reads.push(`${name} ${reading.over ? 'small' : 'full'}`)), at);
  // told before the loop turns once, while the first is read and the others wait
  assert.deepEqual(await Promise.race([Promise.all([ask('one'), ask('two'), ask('three')]), settle().then(() => 'waits at the door')]), [AGAIN, AGAIN, AGAIN]);
  assert.deepEqual(log, ['one begins']);
  // a repeat is told the same, and no seat is asked again for a round that has its place
  assert.deepEqual(await Promise.all([ask('three'), ask('one'), ask('two')]), [AGAIN, AGAIN, AGAIN]);
  assert.deepEqual(reads, ['one small', 'two small', 'three small']);
  ends.one.resolve({ ok: true, of: 'one' });
  await settle();
  assert.deepEqual(log, ['one begins', 'one ends', 'two begins'], 'in the order the rounds came, whoever asked last');
  assert.deepEqual(await ask('one'), { ok: true, of: 'one' });
  ends.two.reject(new Error('two threw'));
  await settle();
  await assert.rejects(ask('two'), /two threw/);
  ends.three.resolve({ ok: true, of: 'three' });
  await settle();
  assert.deepEqual(reads, ['one small', 'two small', 'three small', 'one full', 'two full', 'three full'], 'each read small once and in full once');
  assert.deepEqual([await ask('three'), await ask('three')], [{ ok: true, of: 'three' }, AGAIN], 'the answer is handed out once: the next ask reads again');
});

test('kanban #7530: the jobs of ONE round take its place one after the other in the order they asked, each behind the other rounds; a kept answer holds no place', async () => {
  const at = onePlace(), { log, ends, work } = works();
  const ask = (round, name) => inItsTurn(round, [name], long(work(name)), at);
  const begun = () => log.filter((l) => l.endsWith('begins')).map((l) => l.split(' ')[0]);
  assert.deepEqual(await Promise.all(Array.from({ length: 17 }, (_, i) => ask('one', `one/${i}`))), Array(17).fill(AGAIN));
  assert.deepEqual(await ask('two', 'two'), AGAIN);
  ends['one/0'].resolve({ ok: true, of: 0 });
  await settle();
  assert.deepEqual(begun(), ['one/0', 'two'], 'one place for the round: the other round is next');
  assert.deepEqual([await ask('one', 'one/0'), await ask('one', 'one/1')], [{ ok: true, of: 0 }, AGAIN]);
  ends.two.resolve({ ok: true });
  await settle();
  assert.deepEqual(begun(), ['one/0', 'two', 'one/1'], 'the first job that was told to wait');
  assert.deepEqual(await ask('two', 'again'), AGAIN, 'behind the round that waits');
  for (const name of ['one/1', 'again', ...Array.from({ length: 14 }, (_, i) => `one/${i + 2}`)]) { assert.equal(begun().at(-1), name, 'the next that was told to wait'); ends[name].resolve({ ok: true, of: Number(name.slice(4)) }); await settle(); }
  assert.deepEqual(begun(), ['one/0', 'two', 'one/1', 'again', ...Array.from({ length: 14 }, (_, i) => `one/${i + 2}`)], 'sixteen of the round, the seventeenth found no room behind them');
  assert.equal(at.has('one'), false);
  assert.deepEqual(await Promise.all([3, 15].map((i) => ask('one', `one/${i}`))), [{ ok: true, of: 3 }, { ok: true, of: 15 }]);
  // an answer that is kept does not hold the round: the job that was left out takes a place at once
  assert.deepEqual([await ask('one', 'one/16'), at.has('one')], [AGAIN, true]);
});

test('kanban #7530: a number and a text, a list and its map are two asks; what fails for another reason than its length is not read again', async () => {
  let runs = 0;
  await assert.rejects(inItsTurn('x', ['x'], async () => { runs++; throw new Error('of its own'); }, onePlace()), /of its own/);
  assert.equal(runs, 1);
  const things = [1n, '1', 1, new Map([['a', 1]]), new Map([['a', 2]]), new Set(['a']), { a: 1 }, new Uint8Array([1])];
  for (const [i, v] of things.entries()) {
    const at = onePlace();
    assert.deepEqual(await inItsTurn('r', ['k', v], long(() => i), at), AGAIN);
    await settle();
    for (const [j, w] of things.entries()) assert.deepEqual(await inItsTurn('r', ['k', w], () => 'another', at), j === i ? i : 'another', `${i} asked, ${j} answered`);
  }
  // a small reading has no place and leaves none
  const at = onePlace();
  assert.equal(await inItsTurn('s', ['s'], (small) => (small.took(SMALL_READ_BYTES, SMALL_READ_SHAPES), 'small'), at), 'small');
  assert.deepEqual([at.has('s'), at.answer('s', '["s"]')], [false, null]);
});
