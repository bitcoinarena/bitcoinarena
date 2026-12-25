// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A round's contract proves itself: it hashes to the round's id. So a seat that hangs is not waited for before the next one is asked. Asked
// one after another, one silent seat at the head of the list held an opened round for 30 s, two for 60 s.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchRound, forgetRounds } from '../src/join.js';
import { READ_MS } from '../src/reread.js';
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
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); await new Promise(setImmediate); };

beforeEach((t) => { forgetRounds(); t.mock.timers.enable({ apis: ['setTimeout'] }); });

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
  for (let ms = 0; ms < READ_MS + 2000; ms += 500) { t.mock.timers.tick(500); await settle(); }
  await got;
  assert.equal(f.open, 0);
});

test('the rounds of one series ask for its template once, and a silent seat costs that read a second too', async (t) => {
  const rounds = [1, 2, 3].map((i) => seriesRound(TEMPLATE, i));
  const ids = rounds.map((c) => toHex(roundId(c)));
  const line = seriesLineOf(TEMPLATE);
  const f = fleet((seat, path) => (path === '/series-template' ? (seat === 's0' ? SILENT : line) : null));
  const fetcher = (url, o) => { const at = ids.indexOf(new URL(url).searchParams.get('id')); return at < 0 ? f.fetcher(url, o) : Promise.resolve(new Response(encodeRoundContract(rounds[at]))); };
  const got = Promise.all(ids.map((id) => fetchRound(id, seats(3), { fetcher })));
  await settle(); t.mock.timers.tick(1000);
  assert.deepEqual((await got).map((g) => toHex(roundId(g.contract))), ids);
  assert.deepEqual(f.asked, ['s0/series-template', 's1/series-template']);
});
