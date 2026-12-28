// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A round's contract proves itself: it hashes to the round's id. So a seat that hangs is not waited for before the next one is asked. Asked
// one after another, one silent seat at the head of the list held an opened round for 30 s, two for 60 s.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchRound, forgetRounds } from '../src/join.js';
import { READ_MS } from '../src/reread.js';
import { answerWithin, fetchLobby } from '../src/lobby.js';
import { seriesRound } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { decodeRoundContract, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const BYTES = fromHex(readFileSync(new URL('./page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1]);
const ROUND = decodeRoundContract(BYTES);
const ID = toHex(roundId(ROUND));
const PERIOD = 900000n, START = 1788201000000n - (1788201000000n % PERIOD);
const TEMPLATE = { ...ROUND, startTimeMs: START, entryCloseMs: START, committeeTimeMs: 500n, nodes: [], seriesPeriodMs: PERIOD, seriesCount: 96 };

const SILENT = Symbol('takes the read and never answers');
const seats = (n) => Array.from({ length: n }, (_, i) => `http://s${i}.test`);
/** A fetch over scripted seats: `said(seat, path)` gives bytes or text, a status, SILENT, or { after, body }. */
function fleet(said) {
  const f = { asked: [], ended: [], open: 0, most: 0 };
  f.fetcher = (url, { signal } = {}) => new Promise((resolve, reject) => {
    const u = new URL(url), seat = u.host.split('.')[0], answer = said(seat, u.pathname);
    f.asked.push(seat + u.pathname);
    f.most = Math.max(f.most, ++f.open);
    signal.addEventListener('abort', () => { f.open--; f.ended.push(seat); reject(signal.reason); }, { once: true });
    if (answer === SILENT) return;
    const give = () => { if (signal.aborted) return; f.open--; resolve(typeof answer === 'number' ? new Response('no', { status: answer }) : new Response(answer.body ?? answer)); };
    if (answer.after) setTimeout(give, answer.after); else give();
  });
  return f;
}
/** Lets `ms` go by in steps of half a second. */
const pass = async (t, ms) => { for (let at = 0; at < ms; at += 500) { t.mock.timers.tick(500); await settle(); } };
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); await new Promise(setImmediate); };

beforeEach((t) => { forgetRounds(); t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }); t.mock.method(performance, 'now', () => Date.now()); });

test('while seats answer, one is asked at a time, and a refusal is not waited on', async () => {
  const f = fleet((seat) => (seat === 's3' ? BYTES : 404));
  const got = await fetchRound(ID, seats(5), { fetcher: f.fetcher });
  assert.equal(got.from, 'http://s3.test');
  assert.deepEqual(f.asked, ['s0/round', 's1/round', 's2/round', 's3/round']);
  assert.equal(f.most, 1);
  assert.equal(got.refused.length, 3);
});

test('another round from the next seat is refused, and the one after it is asked at once', async (t) => {
  const other = encodeRoundContract({ ...ROUND, startTimeMs: ROUND.startTimeMs + 1000n });
  const f = fleet((seat) => ({ s0: SILENT, s1: other, s2: BYTES })[seat]);
  const got = fetchRound(ID, seats(3), { fetcher: f.fetcher });
  await settle(); t.mock.timers.tick(1000);
  const { from, refused } = await got;
  assert.equal(from, 'http://s2.test');
  assert.match(refused.join(), /^http:\/\/s1\.test: answered with round/);
});

test('when no seat ever answers, the read ends with every seat named', async (t) => {
  const f = fleet(() => SILENT);
  const got = assert.rejects(fetchRound(ID, seats(3), { fetcher: f.fetcher }), /no node holds the round.*s0\.test.*s1\.test.*s2\.test/);
  await settle();
  await pass(t, 3 * READ_MS + 3000);
  await got;
  assert.equal(f.open, 0);
  assert.ok(f.most <= 3, 'one read of a seat at a time');
});

for (const [backAt, by] of [[10, 30], [40, 60], [70, 90]]) {
  test(`a link that is down for ${backAt} s and loses the reads sent meanwhile: the round is there after ${by} s, as when the seats were asked in turn`, async (t) => {
    const f = fleet(() => (performance.now() < backAt * 1000 ? SILENT : BYTES)), got = fetchRound(ID, seats(4), { fetcher: f.fetcher });
    let at = null; got.then(() => { at = performance.now(); }, () => { at = Infinity; });
    await settle(); await pass(t, 4 * READ_MS);
    assert.ok(at <= by * 1000, `after ${at} ms`);
  });
}

test('when every seat fails at once the read ends at once', async () => {
  let asks = 0; const start = performance.now();
  await assert.rejects(fetchRound(ID, seats(7), { fetcher: () => { asks += 1; return Promise.reject(new TypeError('Failed to fetch')); } }), /no node holds the round/);
  assert.deepEqual([asks, performance.now() - start], [7, 0]);
});

test('the lobby\'s reads that lost are ended too', async (t) => {
  const f = fleet((seat, path) => (path === '/rounds' ? JSON.stringify({ node: 'c0'.repeat(32), nowMs: String(Date.now()), rounds: [{ id: ID }] }) : seat === 's0' ? SILENT : BYTES));
  const got = fetchLobby({ nodes: seats(2), fetcher: f.fetcher, verify: () => true });
  await settle(); await pass(t, 1000);
  assert.equal((await got).why.contracts, 1); await settle();
  assert.deepEqual([f.ended, f.asked.slice(2)], [['s0'], ['s0/round', 's1/round']]);
});

test('a seat named twice is asked once', async () => {
  const f = fleet(() => 500);
  await assert.rejects(fetchRound(ID, ['http://s0.test', 'http://S0.test/', 'http://s1.test'], { fetcher: f.fetcher }));
  assert.deepEqual(f.asked, ['s0/round', 's1/round']);
});

test('a template asked of a silent seat by one caller does not hold up another caller\'s seats', async () => {
  const contract = seriesRound(TEMPLATE, 1), id = toHex(roundId(contract)), line = seriesLineOf(TEMPLATE);
  const f = fleet((seat, path) => (seat === 's0' && path === '/series-template' ? SILENT : path === '/round' ? encodeRoundContract(contract) : line));
  const other = seriesRound(TEMPLATE, 2);
  const slow = fetchRound(toHex(roundId(other)), ['http://s0.test'], { fetcher: (u, o) => (u.includes('/round') ? Promise.resolve(new Response(encodeRoundContract(other))) : f.fetcher(u, o)) });
  slow.catch(() => {}); await settle();
  assert.equal((await fetchRound(id, ['http://s1.test'], { fetcher: f.fetcher })).from, 'http://s1.test');
});

test('a read its caller ends is ended at the seat too, through the lobby\'s limit as well', async () => {
  const f = fleet(() => SILENT), stop = new AbortController(), got = answerWithin(f.fetcher)('http://s0.test/series-template', { signal: stop.signal });
  await settle(); stop.abort(new Error('not needed any more'));
  await assert.rejects(got, /not needed any more/);
  assert.deepEqual(f.ended, ['s0']);
});
