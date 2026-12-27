// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7562, 2026-12-24: a seat that answered 429 to the list of a game's files was asked again every second for every game, about 3 requests a second
// against its 60 a minute for one address; two players behind one address waited 3 minutes for Next Block's files. Requests are counted, the clock is handed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameScripts } from '../src/game-scripts.js';
import { loadGame } from '../src/game-prefetch.js';

const H = (c) => c.repeat(64), HERE = 'https://here.net.x.org', A = 'https://a.net.x.org', GAMES = ['1', '2', '3'].map(H);
const HTML = `<script src="/asset/${H('a')}"></script>`;
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const busy = (retryAfter = null) => ({ ok: false, status: 429, headers: { get: (h) => (h === 'retry-after' ? retryAfter : null) }, text: async () => 'at most 60 in 1 min from one address\n' });
const wants = GAMES.map((gameId, i) => ({ name: 'g' + i, gameId, origin: A, soon: true }));

/** The lobby's beat, once a second for `seconds`; answers the second of each request for a list. */
async function beat(seconds, answer) {
  let t = 0;
  const asked = [];
  const s = gameScripts({ here: HERE, shares: () => true, now: () => t, doors: new Map(), store: () => null,
    fetcher: async (url, o = {}) => { asked.push({ s: t / 1000, url, cache: o.cache }); return answer(url); } });
  for (let i = 0; i < seconds; i++) { t = i * 1000; s.ahead({ ready: true, wants }); await settle(); }
  return asked;
}
const secondsOf = (asked, game) => asked.filter((x) => x.url.endsWith(game)).map((x) => x.s);

test('#7562 a seat that answers 429 to the lists is asked once in 30 s for each game, not every second', async () => {
  const asked = await beat(90, () => busy());
  assert.equal(asked.length, 9, `${asked.length} requests in 90 s`);
  for (const g of GAMES) assert.deepEqual(secondsOf(asked, g), [0, 30, 60]);
  assert.deepEqual(asked.map((x) => x.cache).slice(0, 6), ['force-cache', 'force-cache', 'force-cache', 'reload', 'reload', 'reload'], 'not the refusal the browser may have kept');
});

test('#7562 its Retry-After is kept to, at most 60 s', async () => {
  assert.deepEqual(secondsOf(await beat(100, () => busy('45')), GAMES[0]), [0, 45, 90]);
  assert.deepEqual(secondsOf(await beat(130, () => busy('600')), GAMES[0]), [0, 60, 120]);
});

test('#7562 the files\' loader waits the same, and two loads of one game at one seat ask once', async () => {
  let t = 0;
  const loads = new Map(), pauses = [], waiting = [];
  let lists = 0;
  const fetcher = async (url) => {
    if (url.includes('/hosting/client')) { lists += 1; return lists === 1 ? busy() : new Response(HTML); }
    return new Response(new Uint8Array(4));
  };
  const o = { gameId: GAMES[0], listFrom: HERE, loads, fetcher, retryMs: 1, sizes: false, now: () => t, pause: (ms) => new Promise((ok) => { pauses.push(ms); waiting.push(ok); }) };
  const one = loadGame({ right: null, ...o, seat: A }), two = loadGame({ right: null, ...o, seat: 'https://b.net.x.org' });
  await settle();
  assert.equal(lists, 1, 'one request at a time'); assert.deepEqual(pauses, [30000, 30000]);
  const three = loadGame({ right: null, ...o, seat: 'https://c.net.x.org' }); await settle();
  assert.equal(lists, 1, 'nothing goes out within the wait'); assert.deepEqual(pauses, [30000, 30000, 30000]);
  t = 30000; for (const go of waiting.splice(0)) go();
  await Promise.all([one.promise, two.promise, three.promise]);
  assert.equal(lists, 2); assert.ok(one.ready && two.ready && three.ready);
});

test('#7562 the lobby\'s scripts and the files\' loader share the wait for one game and seat', async () => {
  let t = 0, lists = 0;
  const doors = new Map(), fetcher = async () => { lists += 1; return busy(); };
  const s = gameScripts({ here: HERE, shares: () => true, now: () => t, doors, fetcher });
  assert.equal(await s.tap({ name: 'x', gameId: GAMES[0], origin: A }), false);
  const pauses = [];
  loadGame({ right: null, seat: A, gameId: GAMES[0], listFrom: HERE, loads: new Map(), doors, fetcher, now: () => t, pause: (ms) => new Promise(() => { pauses.push(ms); }) });
  await settle();
  assert.equal(lists, 1); assert.deepEqual(pauses, [30000]);
});
