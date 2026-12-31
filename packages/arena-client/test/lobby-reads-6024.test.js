// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN OPEN LOBBY READS WHAT CAN HAVE CHANGED, AND SHOWS WHAT IT SHOWED (kanban #6024, measured live 2026-12-22: 565 MB of GET /rounds in 41 minutes for two browsers).
// 14 seats that serve as a real seat does - a list signed for a 45 s window, a joined count signed again one second after it is asked - read by a lobby painted every
// second on a clock the test turns; bytes are counted as the seats gzip them, with 1.2 KB of headers (measured) for each answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchLobby, forgetSkippedNodes } from '../src/lobby.js';
import { lobbyAskNow, lobbySeatHint, lobbyReadsNow, gameParts } from '../src/lobby-reads.js';
import { keepRoundContract, postHandout, handoutRefusalWords } from '../src/join.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const T0 = 1_800_000_000_000, HEADERS = 1200;
const b32 = (n) => new Uint8Array(32).fill(n), GAME = toHex(b32(0xa1)), OTHER = toHex(b32(0xa2));
const secrets = Array.from({ length: 14 }, (_, i) => b32(0x31 + i)), keys = secrets.map((s) => schnorr.getPublicKey(s));
const nodes = secrets.map((_, i) => `https://h.example/s${i + 1}`);
const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
// a signature is made once for each word, for the test's time alone
const SIGS = new Map();
const sign = (i, w) => { const k = JSON.stringify([i, w]); if (!SIGS.has(k)) SIGS.set(k, toHex(schnorr.sign(lobbyListingId({ ...w, roundId: fromHex(w.roundId), nodePubkey: keys[i], nowMs: BigInt(w.nowMs) }), secrets[i]))); return SIGS.get(k); };

let serial = 0;
/** Rounds of `series` series, one a minute each, 7 seats on every committee; the contracts are put where the lobby finds them. */
function grid({ series = 3, perSeries = 8, first = 90000, game = GAME, from = 0 } = {}) {
  const out = [];
  for (let s = 0; s < series; s++) { const sid = b32(++serial);
    for (let i = 0; i < perSeries; i++) {
      const close = T0 + first + i * 60000, id = toHex(sid.map((x, k) => (k < 4 ? x ^ (i + 1) : x ^ 0x55)));
      keepRoundContract(id, { seriesId: sid, roundIndex: i, gameId: fromHex(game), nodes: keys.slice(from, from + 7), gameVerifySlots: 7, settlementSlots: 7, simCoreHash: b32(1), networkId: b32(2),
        committeeTimeMs: BigInt(T0 - 3600000), startTimeMs: BigInt(close), entryCloseMs: BigInt(close), blockTicks: 900, stakeMsat: 0n, protocolVersion: 41 }, nodes[0]);
      out.push({ id, sid: toHex(sid), close, game, joined: 0, gone: false, from: -Infinity });
    } }
  return out;
}
/** The 14 seats, and the page's lobby over them. `serve(i, rows, atMs)` may answer something else for a seat. */
function world(t, rounds, { late = 30, games = [GAME] } = {}) {
  forgetSkippedNodes();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: T0 });
  const w = { rounds, bytes: 0, asks: [], down: new Set(), silent: new Set(), serve: null, rows: [], got: null, late };
  const windows = nodes.map((_, i) => T0 - 45000 + i * 3000);   // each seat's own window
  const signed = nodes.map(() => new Map()), dirtyAt = nodes.map(() => new Map());
  w.fetch = (u, o = {}) => new Promise((ok, no) => {
    const url = new URL(u), i = Number(url.pathname.split('/')[1].slice(1)) - 1;
    w.asks.push({ i, u, at: Date.now() });
    if (o.signal) o.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    if (w.silent.has(i)) return;
    setTimeout(() => {
      if (w.down.has(i)) { no(new TypeError('Load failed')); return; }
      const now = Date.now();
      while (now >= windows[i] + 45000) { windows[i] += 45000; signed[i].clear(); }
      const at = windows[i], next = Number(url.searchParams.get('next')), want = url.searchParams.get('games'), only = want ? new Set(want.split(',')) : null, count = new Map();
      const rows = w.rounds.filter((r) => !r.gone && at >= r.from && r.close + 60000 > now && (!only || only.has(r.game))).filter((r) => {
        const n = count.get(r.sid) || 0; if (n >= next && !(r.close <= now + 120000)) return false; count.set(r.sid, n + 1); return true; }).map((r) => {
        const kept = signed[i].get(r.id), d = dirtyAt[i].get(r.id);
        if (!kept) signed[i].set(r.id, r.joined);
        else if (kept !== r.joined || kept === undefined) { if (d && now - d >= 1000) { signed[i].set(r.id, r.joined); dirtyAt[i].delete(r.id); } else if (!d) dirtyAt[i].set(r.id, now); }
        const word = { phase: 'open', assignedHere: true, joined: signed[i].get(r.id), playing: 0 };
        return { id: r.id, ...word, entryOpen: true, game: { id: r.game, name: 'rock-paper-scissors' }, committee: { drawn: true, seated: { game: true, settlement: true } }, committeeTimeMs: String(T0 - 3600000),
          startTimeMs: String(r.close), entryCloseMs: String(r.close), stakeMsat: '0', free: true, names: [], warnings: [], sig: sign(i, { roundId: r.id, nowMs: at, ...word }) };
      });
      const said = w.serve ? w.serve(i, rows, at) : rows;
      const body = JSON.stringify({ node: toHex(keys[i]), nowMs: String(at), rounds: said });
      w.bytes += gzipSync(body).length + HEADERS;
      ok(new Response(body));
    }, w.late);
  });
  w.paint = async () => { const g = await fetchLobby({ nodes, skipFailed: true, preferGames: games, rereadMs: 5000, steady: true, fetcher: w.fetch, verify }); w.got = g; w.rows = g.rows; return g; };
  // the page's paint: every second, one at a time; `each` looks at the lobby after every second
  w.run = async (seconds, each = null) => {
    for (let s = 0; s < seconds; s++) {
      if (!w.painting && !w.stopped) w.painting = w.paint().finally(() => { w.painting = null; });
      for (let k = 0; k < 20; k++) { await settle(); t.mock.timers.tick(50); }
      await settle();
      if (each && await each(s + 1)) return s + 1;
    }
    return null;
  };
  w.row = (id) => w.rows.find((r) => r.id === id);
  return w;
}
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((go) => setImmediate(go)); };

test('#6024 an idle lobby: bytes a minute, and every round it lists stays joinable', async (t) => {
  const w = world(t, grid({ series: 10, perSeries: 40 }));
  await w.run(5);
  const b0 = w.bytes, a0 = w.asks.length; let short = 0;
  // (the eighth round of a series, seven minutes ahead, is listed by each seat from its own moment on; the rounds of the next six minutes are what a player joins)
  await w.run(180, () => { const now = Date.now(); if (w.rounds.some((r) => r.close > now + 1000 && r.close < now + 360000 && !(w.row(r.id) || {}).joinable)) short += 1; });
  const kbs = (w.bytes - b0) / 180 / 1000;
  console.log(`  FACTS idle, one game of 10 series: ${Math.round((w.bytes - b0) / 3000)} KB a minute, ${kbs.toFixed(1)} KB/s, ${((w.asks.length - a0) / 3).toFixed(0)} requests a minute; ${short} s of 180 with a round missing or not joinable`);
  assert.ok(kbs <= 10, `${kbs.toFixed(1)} KB/s`);
  assert.equal(short, 0);
});

test('#6024 a game of 33 versions is asked in parts of 16, never without its games', async (t) => {
  const games = Array.from({ length: 33 }, (_, i) => (i === 20 ? GAME : toHex(b32(i + 1))));
  assert.deepEqual(gameParts(games).map((q) => q.split(',').length), [16, 16, 1]);
  const w = world(t, [...grid(), ...grid({ game: OTHER })], { games });
  await w.run(3);
  assert.ok(w.asks.every((x) => /&games=/.test(x.u)), 'a list was asked without its games');
  assert.equal(w.rows.length, 24); assert.ok(w.rows.every((r) => r.joinable));
});

test('#6024 a joined count and a new grid are shown as soon as before', async (t) => {
  const rounds = grid(), w = world(t, rounds), first = rounds[0];
  await w.run(20);
  first.joined = 3;
  const lag = await w.run(60, () => { const m = /(\d+) joined/.exec(w.row(first.id).said.map((c) => `${c.joined} joined`).join(';')); return m && m[1] === '3'; });
  console.log(`  FACTS joined shown after ${lag} s`);
  assert.ok(lag && lag <= 11, `${lag} s`);
  // a grid whose rounds the seats hold from now on: each seat lists it with its next window
  const fresh = grid({ series: 1, first: 400000 }).map((r) => ({ ...r, from: Date.now() })); w.rounds.push(...fresh);
  const seen = await w.run(90, () => { const r = w.row(fresh[0].id); return !!r && r.joinable; });
  console.log(`  FACTS a new round joinable after ${seen} s (its fifth seat signs it after at most 45 s)`);
  assert.ok(seen && seen <= 52, `${seen} s`);
});

test('#6024 a round voided before its close is gone from the lobby', async (t) => {
  const rounds = grid(), w = world(t, rounds);
  await w.run(20);
  const next = rounds.filter((r) => r.close > Date.now() + 40000).sort((a, b) => a.close - b.close)[0];
  next.gone = true;
  const lag = await w.run(60, () => { const r = w.row(next.id); return !r || !r.joinable; });
  console.log(`  FACTS a voided next round not joinable after ${lag} s`);
  assert.ok(lag && lag <= 8, `${lag} s`);
});

test('#6024 seats that die: known within the bound, at once after a hint or a tap, and back soon', async (t) => {
  const rounds = grid(), w = world(t, rounds);
  await w.run(20);
  const dead = () => { const r = w.rows.find((x) => x.entryCloseMs > Date.now() + 5000); return !!r && r.signerNodesAgree <= 4 && !r.joinable; };
  for (const i of [2, 4, 6]) w.down.add(i);
  const lag = await w.run(60, dead);
  console.log(`  FACTS three of seven seats refuse: no round joinable after ${lag} s`);
  assert.ok(lag && lag <= 28, `${lag} s`);
  w.down.clear();
  const back = await w.run(90, () => w.rows.some((r) => r.joinable));
  console.log(`  FACTS back up: joinable after ${back} s`);
  assert.ok(back && back <= 20, `${back} s`);
  await w.run(15);
  for (const i of [2, 4, 6]) w.down.add(i);
  lobbySeatHint(nodes[4]);
  const hinted = await w.run(30, dead);
  console.log(`  FACTS after another request of the page failed at one of them: ${hinted} s`);
  assert.ok(hinted && hinted <= 5, `${hinted} s`);
  w.down.clear(); await w.run(60);
  for (const i of [2, 4, 6]) w.down.add(i);
  lobbyAskNow(nodes.slice(0, 7), { fetcher: w.fetch });
  const tapped = await w.run(30, dead);
  console.log(`  FACTS after a tap: ${tapped} s`);
  assert.ok(tapped && tapped <= 3, `${tapped} s`);
});

test('#6024 seats that say nothing any more', async (t) => {
  const w = world(t, grid());
  await w.run(20);
  for (const i of [2, 4, 6]) w.silent.add(i);
  const lag = await w.run(80, () => { const r = w.rows.find((x) => x.entryCloseMs > Date.now() + 5000); return !!r && !r.joinable; });
  console.log(`  FACTS three of seven seats silent: no round joinable after ${lag} s`);
  assert.ok(lag && lag <= 40, `${lag} s`);
});

test('#6024 a seat that lies: its words do not count for another\'s, hide no round, and cost no storm of reads', async (t) => {
  const rounds = grid({ from: 1 }), w = world(t, rounds);
  // seat 1, the one read most often: no signer of these rounds, it drops the next round, forges the counts and says every list is a new window
  w.serve = (i, rows, at) => (i !== 0 ? rows : rows.slice(1).map((r) => ({ ...r, joined: 99, id: r.id })));
  await w.run(10);
  const b0 = w.bytes; let short = 0;
  await w.run(120, () => { if (w.rows.some((r) => (!r.joinable || r.signerNodesAgree !== 7) && r.entryCloseMs > Date.now() + 1000)) short += 1; });
  console.log(`  FACTS beside a lying seat: ${((w.bytes - b0) / 120000).toFixed(1)} KB/s for 3 series`);
  assert.equal(short, 0);
  assert.ok((w.bytes - b0) / 120000 <= 10);
});

test('#6024 a list older than 60 s never counts, also when no new one comes', async (t) => {
  const w = world(t, grid());
  await w.run(5);
  for (let i = 0; i < 14; i++) w.silent.add(i);
  await w.run(75);
  assert.ok(!w.rows.some((r) => r.joinable), 'a round was joinable on words past their 60 s');
});

test('#6024 a hidden tab stops, and shows its rounds again when it is seen', async (t) => {
  assert.equal(lobbyReadsNow({ hidden: false, now: T0 }), true);
  assert.equal(lobbyReadsNow({ hidden: true, hiddenAt: T0 - 60000, now: T0 }), true);
  assert.equal(lobbyReadsNow({ hidden: true, hiddenAt: T0 - 121000, now: T0 }), false);
  assert.equal(lobbyReadsNow({ hidden: true, hiddenAt: T0 - 121000, busy: true, now: T0 }), true);
  const w = world(t, grid({ perSeries: 30 }));
  await w.run(10); w.stopped = true; const n = w.asks.length;
  await w.run(300); assert.equal(w.asks.length, n, 'a stopped lobby asked a seat');
  w.stopped = false;
  const lag = await w.run(10, () => w.rows.some((r) => r.joinable && r.entryCloseMs > Date.now() + 1000));
  console.log(`  FACTS seen again: joinable rounds after ${lag} s`);
  assert.ok(lag && lag <= 2, `${lag} s`);
});

// the page's own lines from the handout to the lock (kanban #6891), against the seats of the world above: the lobby still shows the round, and nothing is staked
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
test('#6024 three seats of a committee die while the lobby is idle, a paid tap one second later: no stake, in plain words, for every game', async (t) => {
  const w = world(t, grid());
  await w.run(20);
  for (const i of [2, 4, 6]) w.down.add(i);
  await w.run(1);
  const shown = w.rows.find((r) => r.entryCloseMs > Date.now() + 30000);
  console.log(`  FACTS one second after: the round is ${shown.joinable ? 'still' : 'no longer'} shown joinable, ${shown.signerNodesAgree} of 7 agree`);
  t.mock.timers.reset();
  const a = PAGE.indexOf('        putP = reuse ? '), b = PAGE.indexOf('        // AND A ROUND WHOSE STAKE GOES INTO A FEDERATION LOCK GETS ITS LOCK', a);
  assert.ok(a > 0 && b > a);
  const run = new (Object.getPrototypeOf(async () => {}).constructor)('window', 'ARENACLIENT', 'named', 'stake', 'reuse', 'signerNodes', 'pickFor', 'joinStep', 'console', 'lock', 'moreSeatsBeforeStake', `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; }; const handedOut = {}; let putP;\n${PAGE.slice(a, b)}\nlock();`);
  const seats = async (u) => { const i = Number(new URL(u).pathname.split('/')[1].slice(1)) - 1; if (w.down.has(i)) throw new TypeError('Load failed');
    return u.endsWith('/handout') ? new Response('taken', { status: i < 7 ? 201 : 409 }) : new Response('no', { status: 404 }); };
  const client = { handoutRefusalWords, sharesNeededFor: () => 5, bindsIdentity: () => true, postHandout: (s, n, o) => postHandout(s, n, { ...o, fetcher: seats, waitMs: 1000, keys: keys.slice(0, 7), verify: null }) };
  // an Up or Down order, a Rock Paper Scissors move, a Next Block or Orange Pill Run entry
  for (const pick of [{ limitPrice: 51 }, { pick: 1 }, null]) {
    let locks = 0; const page = {};
    await run(page, client, { roundIdHex: shown.id, nodes, round: { protocolVersion: 41 } }, { body: new Uint8Array([1]) }, null, { signerNodes: [] }, () => pick, (n, f) => f(), { log() {}, error() {} }, () => { locks += 1; }, async () => false /* kanban #7591: no further address to learn */);
    assert.equal(locks, 0, `a stake went out (${JSON.stringify(pick)})`);
    assert.match(page.ARENA_JOIN_REFUSED, /^too few of this round's nodes took your stake just now\. Nothing was locked, your sats stay in your wallet\. Please try again\.$/);
  }
});

test('#6024 the page paints by those rules', () => {
  assert.equal(PAGE.split('steady: true').length - 1, 2, 'the tile\'s and the lobby\'s reads share the lists');
  assert.ok(!/rereadMs: 5000/.test(PAGE));
  assert.match(PAGE, /ARENACLIENT\.lobbyAskNow\(r\.raw\.said\.filter\(\(c\) => c\.counts\)/);
  assert.match(PAGE, /window\.ARENA_HOSTED_WAITS = \(\) => !!wait;/);
});
