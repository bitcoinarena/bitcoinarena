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

test('one silent seat costs a second, and its read is ended', async (t) => {
  const f = fleet((seat) => (seat === 's0' ? SILENT : BYTES));
  const got = fetchRound(ID, seats(3), { fetcher: f.fetcher });
  await settle(); t.mock.timers.tick(999); await settle();
  assert.deepEqual(f.asked, ['s0/round'], 'a seat has a second to itself');
  t.mock.timers.tick(1);
  assert.equal((await got).from, 'http://s1.test');
  assert.deepEqual(f.ended, ['s0']);
  assert.deepEqual(f.asked, ['s0/round', 's1/round']);
});

test('while seats answer, one is asked at a time, and a refusal is not waited on', async () => {
  const f = fleet((seat) => (seat === 's3' ? BYTES : 404));
  const got = await fetchRound(ID, seats(5), { fetcher: f.fetcher });
  assert.equal(got.from, 'http://s3.test');
  assert.deepEqual(f.asked, ['s0/round', 's1/round', 's2/round', 's3/round']);
  assert.equal(f.most, 1);
  assert.equal(got.refused.length, 3);
});

test('a slow seat still counts while the next ones are asked', async (t) => {
  const f = fleet((seat) => (seat === 's0' ? { after: 1500, body: BYTES } : SILENT));
  const got = fetchRound(ID, seats(3), { fetcher: f.fetcher });
  await settle(); t.mock.timers.tick(1000); await settle(); t.mock.timers.tick(500);
  assert.equal((await got).from, 'http://s0.test');
  assert.deepEqual(f.ended, ['s1']);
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

test('a link that drops for 5 s loses the lobby\'s reads of 10 s too: the round is there in time', async (t) => {
  const f = fleet(() => (performance.now() < 5000 ? SILENT : BYTES)), got = fetchRound(ID, seats(2), { fetcher: answerWithin(f.fetcher) });
  await settle(); await pass(t, 11000);
  assert.equal(toHex(roundId((await got).contract)), ID);
});

test('reads that fail at once while the link is down are asked again while another seat is waited for', async (t) => {
  const f = fleet((seat) => (seat === 's0' ? SILENT : BYTES)), start = performance.now();
  const down = (url, o) => (url.includes('//s0.') || performance.now() - start >= 5000 ? f.fetcher(url, o) : Promise.reject(new TypeError('Failed to fetch')));
  const got = fetchRound(ID, seats(3), { fetcher: down });
  await settle(); await pass(t, 6000);
  assert.notEqual((await got).from, 'http://s0.test');
});

test('a round whose series could not be read while the link was down is asked again', async (t) => {
  const contract = seriesRound(TEMPLATE, 1), start = performance.now();
  const f = fleet((seat, path) => (path === '/series-template' ? seriesLineOf(TEMPLATE) : seat === 's0' ? encodeRoundContract(contract) : SILENT));
  const fetcher = (url, o) => (url.includes('/series-template') && performance.now() - start < 5000 ? Promise.reject(new TypeError('Failed to fetch')) : f.fetcher(url, o));
  let got = null; fetchRound(toHex(roundId(contract)), seats(2), { fetcher }).then((r) => { got = r; });
  await settle(); await pass(t, 7000);
  assert.equal(got?.from, 'http://s0.test');
});

test('a seat that answered is not asked again, and three silent ones at the most are', async (t) => {
  const f = fleet((seat) => (seat === 's0' ? 404 : SILENT)), got = assert.rejects(fetchRound(ID, seats(8), { fetcher: f.fetcher }));
  await settle(); await pass(t, READ_MS + 12000);
  assert.equal(f.asked.filter((x) => x === 's0/round').length, 1);
  assert.equal(f.open, 3);
  await pass(t, 7 * READ_MS); await got;
});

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

test('a seat whose answer is too long has answered: it is not asked again', async (t) => {
  const f = fleet((seat) => (seat === 's0' ? BYTES : SILENT)), got = assert.rejects(fetchRound(ID, seats(2), { fetcher: answerWithin(f.fetcher, 10000, 8) }));
  await settle(); await pass(t, 30000); await got;
  assert.equal(f.asked.filter((x) => x === 's0/round').length, 1);
});

test('reads that fail at once do not end the asking while a lost seat may still be asked again', async (t) => {
  const f = fleet(() => (performance.now() < start + 10000 ? SILENT : BYTES)), start = performance.now();
  const at = () => performance.now() - start, down = () => at() >= 10000 && at() < 15000;
  let from = null; fetchRound(ID, seats(2), { fetcher: answerWithin((url, o) => (down() ? Promise.reject(new TypeError('Failed to fetch')) : f.fetcher(url, o))) }).then((g) => { from = g.from; }, () => { from = 'refused'; });
  await settle(); await pass(t, 17000);
  assert.match(String(from), /^http/);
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

test('the rounds of one series ask for its template once, and a silent seat costs that read a second too', async (t) => {
  const rounds = [1, 2, 3].map((i) => seriesRound(TEMPLATE, i));
  const ids = rounds.map((c) => toHex(roundId(c)));
  const line = seriesLineOf(TEMPLATE);
  const f = fleet((seat, path) => (path === '/series-template' ? (seat === 's0' ? SILENT : line) : null));
  const fetcher = (url, o) => { const at = ids.indexOf(new URL(url).searchParams.get('id')); return at < 0 ? f.fetcher(url, o) : Promise.resolve(new Response(encodeRoundContract(rounds[at]))); };
  const got = Promise.all(ids.map((id, i) => fetchRound(id, i === 1 ? seats(3).reverse() : seats(3), { fetcher })));
  await settle(); t.mock.timers.tick(1000);
  assert.deepEqual((await got).map((g) => toHex(roundId(g.contract))), ids);
  assert.deepEqual(f.asked, ['s0/series-template', 's1/series-template']);
});
