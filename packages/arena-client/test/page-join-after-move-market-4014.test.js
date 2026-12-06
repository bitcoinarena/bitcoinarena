// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET ROUND NEVER FALLS THROUGH TO THE NEXT WINDOW AFTER ITS SATS MOVE (kanban #4014):
// #2909 joinAfterMove moved the stake from another federation (~20 s) and then joined "the tapped
// round while its lead holds, else the soonest round of the same game, stake and federation". For a
// prediction market (e.g. BTC Up or Down), the next round is a different window with a different
// price to beat. If the tapped window closed while the sats moved, joinAfterMove must refuse cleanly
// without joining the next window; non-market games keep #2909's fall-through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const FED_A = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const FED_B = '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98';
const GAME_MKT = '11'.repeat(32);
const GAME_RPS = 'ab'.repeat(32);
const GAME_NB = 'cd'.repeat(32);
const hexToBytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

const helperSrc = (() => {
  const a = PAGE.indexOf('      const JOIN_MOVE_WAIT_MS = ');
  const b = PAGE.indexOf('      window.ARENA_LOBBY_ACT = {', a);
  assert.ok(a > 0 && b > a, 'index.html has the #2909 joinAfterMove helper before ARENA_LOBBY_ACT');
  return PAGE.slice(a, b);
})();

function makeRow({ id, fed = FED_A, gameHex, stakeMsat = 50000n, closeAtMs, market = null, marketLike = false, simCoreHash = null }) {
  return {
    id,
    joinable: true,
    free: false,
    entryCloseMs: closeAtMs,
    market,
    marketLike,
    contract: {
      federationId: hexToBytes(fed),
      stakeMsat,
      gameId: hexToBytes(gameHex),
      simCoreHash: simCoreHash || (market || marketLike ? new Uint8Array(32) : hexToBytes('ee'.repeat(32))),
    },
  };
}

function runScenario({
  rows,
  tappedRow,
  tappedId = 'r1',
  needMsat = 50000n,
  arriveAfterMs = 2000,
  pickChosen = null,
  hiddenChosen = null,
  marketForRound = null,
  dropTappedOnArrival = false,
} = {}) {
  let clock = 1_000_000;
  let arrived = false;
  const Date_ = { now: () => clock };
  const setTimeout_ = (fn, ms) => {
    clock += ms || 0;
    if (!arrived && clock >= 1_000_000 + arriveAfterMs) {
      arrived = true;
      win.ARENA_WALLET_BALANCE = { parts: [{ federation: FED_A, sats: 100 }, { federation: FED_B, sats: 2900 }] };
      if (dropTappedOnArrival) win.ARENA_LOBBY_ROWS = win.ARENA_LOBBY_ROWS.filter((x) => x.id !== tappedId);
    }
    setImmediate(fn);
    return 0;
  };
  const answers = [];
  const answer = (ok, why, more) => { answers.push({ ok, why, more }); return ok; };
  const win = {
    ARENA_WALLET_BALANCE: { parts: [{ federation: FED_A, sats: 0 }, { federation: FED_B, sats: 3000 }] },
    ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: class {} }),
    ARENA_BROWSER_STORE: () => ({}),
    ARENA_ROW_NODES: () => [],
    ARENA_H2H_LEAD_MS: () => 4000,
    ARENA_SEAT_AHEAD_MS: 0,
    ARENA_PICK_CHOSEN: pickChosen,
    ARENA_HIDDEN_CHOSEN: hiddenChosen,
    ARENA_LOBBY_ROWS: rows,
    ARENA_EXCHANGE_INTO: async (o) => (o.resumeOnly ? { ok: false, why: 'resumed only' } : { ok: true, from: FED_B, msat: Number(needMsat), ms: arriveAfterMs }),
    ARENA_SUM_BALANCES: () => {},
    joins: [],
  };
  win.ARENA_LOBBY_ACT = { join: (id, o) => { win.joins.push({ id, ...o }); return true; } };
  const ARENACLIENT = {
    toHex,
    ECASH_EXCHANGE_PREFIX: 'arena.ecash.exchange.',
    joinFundingPlan: ({ parts, roundFederation }) => {
      const here = parts.find((p) => p.federation === roundFederation);
      return { coveredBy: here && here.sats >= Number(needMsat / 1000n) ? 'here' : 'swap' };
    },
    tabSeed: () => new Uint8Array(32),
    rememberedInvite: () => 'fed1invite',
    presenceProofFor: () => null,
    ...(marketForRound ? { marketForRound } : {}),
  };
  const { joinAfterMove } = new Function('window', 'ARENACLIENT', 'ORDER_CUTOFF_MS', 'Date', 'setTimeout', 'crypto', 'fetch', 'console', `${helperSrc}\nreturn { joinAfterMove };`)(
    win, ARENACLIENT, 3000, Date_, setTimeout_, { getRandomValues: (x) => x }, async () => ({}), { log() {}, warn() {} },
  );
  const ok = joinAfterMove({
    id: tappedId,
    r: { raw: tappedRow, stakeSats: Number(needMsat / 1000n) },
    fedHex: FED_A,
    needMsat,
    plan: { coveredBy: 'swap', ownHere: 0 },
    holdUntilMs: 0,
    link: false,
    answer,
  });
  const moving = win.ARENA_JOIN;
  const done = async () => {
    for (let i = 0; i < 400 && moving.moving !== false && !win.joins.length; i++) {
      await new Promise((r) => setImmediate(r));
    }
  };
  return { ok, win, moving, answers, done };
}

test('#4014: market round whose lead closed while sats moved refuses cleanly and NEVER joins the next window', async () => {
  const r1 = makeRow({ id: 'm1', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 4000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const r2 = makeRow({ id: 'm2', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 904_000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: r1,
    tappedId: 'm1',
    arriveAfterMs: 2000, // arrives at +2000 ms -> only 2000 ms left < ORDER_CUTOFF_MS (3000 ms)
    pickChosen: { round: 'm1', pick: 0, limitPrice: 5500, orderIndex: 0 },
    marketForRound: (c) => (toHex(c.gameId) === GAME_MKT ? { name: 'BTC Up or Down' } : null),
  });
  assert.equal(s.ok, true);
  await s.done();
  assert.equal(s.win.joins.length, 0, 'must NOT fall through to the next market window m2');
  assert.equal(s.moving.state, 'refused');
  assert.equal(s.moving.moving, false);
  assert.match(s.moving.why, /window closed while your sats moved/i);
  assert.equal(s.win.ARENA_PICK_CHOSEN, null, 'stale pick for the closed window is cleared');
  assert.ok(s.answers.some((a) => a.ok === false && a.why === 'window-closed-after-move'));
});

test('#4014: unpinned/template market round (marketLike / zero simCoreHash only) also refuses instead of joining next window', async () => {
  const r1 = makeRow({ id: 't1', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 3500, market: null, marketLike: true });
  const r2 = makeRow({ id: 't2', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 903_500, market: null, marketLike: true });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: { contract: r1.contract, marketLike: true },
    tappedId: 't1',
    arriveAfterMs: 1500, // 2000 ms left < 3000 ms cutoff
  });
  await s.done();
  assert.equal(s.win.joins.length, 0, 'unpinned market must NOT fall through to t2');
  assert.equal(s.moving.state, 'refused');
  assert.match(s.moving.why, /window closed while your sats moved/i);
});

test('#4014: market round that disappeared from lobby rows while sats moved refuses and NEVER joins next window', async () => {
  const r1 = makeRow({ id: 'm1', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 60_000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const r2 = makeRow({ id: 'm2', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 960_000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: r1,
    tappedId: 'm1',
    arriveAfterMs: 1500,
    pickChosen: { round: 'm1', pick: 1, limitPrice: 5200, orderIndex: 0 },
    dropTappedOnArrival: true,
  });
  await s.done();
  assert.equal(s.win.joins.length, 0, 'must NOT fall through to m2 when m1 left the lobby');
  assert.equal(s.moving.state, 'refused');
  assert.match(s.moving.why, /window closed while your sats moved/i);
});

test('#4014: market round whose lead STILL holds after sats move still joins the tapped window', async () => {
  const r1 = makeRow({ id: 'm1', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 60_000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const r2 = makeRow({ id: 'm2', gameHex: GAME_MKT, closeAtMs: 1_000_000 + 960_000, market: { name: 'BTC Up or Down' }, marketLike: true });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: r1,
    tappedId: 'm1',
    arriveAfterMs: 2000, // 58 s still left >= 3000 ms cutoff
    pickChosen: { round: 'm1', pick: 0, limitPrice: 5500, orderIndex: 0 },
  });
  await s.done();
  assert.equal(s.win.joins.length, 1);
  assert.equal(s.win.joins[0].id, 'm1');
  assert.equal(s.win.joins[0].moved, true);
  assert.deepEqual(s.win.ARENA_PICK_CHOSEN, { round: 'm1', pick: 0, limitPrice: 5500, orderIndex: 0 });
});

test('#4014: non-market H2H game (RPS) whose lead closed while sats moved still falls through to next round (#2909 preserved)', async () => {
  const r1 = makeRow({ id: 'rps1', gameHex: GAME_RPS, stakeMsat: 100000n, closeAtMs: 1_000_000 + 4000 });
  const r2 = makeRow({ id: 'rps2', gameHex: GAME_RPS, stakeMsat: 100000n, closeAtMs: 1_000_000 + 20_000 });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: r1,
    tappedId: 'rps1',
    needMsat: 100000n,
    arriveAfterMs: 1000, // H2H lead is 5500 ms -> rps1 closed, rps2 still open
    hiddenChosen: { round: 'rps1', move: 2 },
  });
  await s.done();
  assert.equal(s.win.joins.length, 1);
  assert.equal(s.win.joins[0].id, 'rps2');
  assert.deepEqual(s.win.ARENA_HIDDEN_CHOSEN, { round: 'rps2', move: 2 });
});

test('#4014: non-market series game (Next Block) whose lead closed while sats moved still falls through to next round (#2909 preserved)', async () => {
  const r1 = makeRow({ id: 'nb1', gameHex: GAME_NB, stakeMsat: 100000n, closeAtMs: 1_000_000 + 3500 });
  const r2 = makeRow({ id: 'nb2', gameHex: GAME_NB, stakeMsat: 100000n, closeAtMs: 1_000_000 + 93_500 });
  const s = runScenario({
    rows: [r1, r2],
    tappedRow: r1,
    tappedId: 'nb1',
    needMsat: 100000n,
    arriveAfterMs: 1500, // 2000 ms left < 3000 ms cutoff -> falls through to nb2
  });
  await s.done();
  assert.equal(s.win.joins.length, 1);
  assert.equal(s.win.joins[0].id, 'nb2');
  assert.equal(s.win.joins[0].moved, true);
});

test('#4014: missed-close retry (moveOnIfMissed / thisJoin.missed) also never retargets a market round, and refusedWords keeps the message', () => {
  assert.match(PAGE, /thisJoin\.missed = !h2hHere && !marketMissed;/, 'joinTheRoundIfOneWasNamed never sets missed=true for a market round');
  const mAt = PAGE.indexOf('const moveOnIfMissed = () => {');
  assert.ok(mAt > 0);
  const mBlock = PAGE.slice(mAt, PAGE.indexOf('};', mAt) + 2);
  assert.match(mBlock, /r\.raw && \(r\.raw\.market \|\| r\.raw\.marketLike\)/, 'moveOnIfMissed refuses to retarget market rows');
  const rAt = PAGE.indexOf('const refusedWords = (why) => {');
  assert.ok(rAt > 0);
  const rBlock = PAGE.slice(rAt, PAGE.indexOf('window.ARENA_ORDER_WORDS = refusedWords;', rAt));
  assert.match(rBlock, /the window closed /i, 'refusedWords passes the window-closed message through verbatim');
});
