// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5187 (the owner 2026-12-16: a game takes 20-60 s from the lobby tile to the game): what the tap waited for is started earlier - the
// wallet and the federations' records once the tiles are drawn, the committee of the round the tap will take as soon as that round is listed.
// Only the order changes: the same calls, the same checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { hostedKinds, hostedPick } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5187 the wallet and the records start when the tiles are drawn, before the tap', () => {
  const draw = PAGE.indexOf('const drawn = window.ArenaGames.drawTiles(list,');
  const shown = PAGE.indexOf("if (typeof window.ARENA_TILES_SHOWN === 'function')");
  const chosen = PAGE.indexOf('// NO WINDOW FOR A DAY GAME (kanban #5121b');
  assert.ok(draw > 0 && shown > draw && shown < chosen, 'called once the tiles are drawn, inside the wait for the tap');
  const def = PAGE.indexOf('window.ARENA_TILES_SHOWN = (tiles) =>');
  const choose = PAGE.indexOf('const game = await chooseTheGame(');
  const early = PAGE.indexOf('window.ARENA_OPEN_WALLET_EARLY = function openWalletEarly(lobby)');
  assert.ok(early > 0 && early < def && def < choose, 'defined after the wallet opener, before the chooser is awaited');
  const line = PAGE.slice(def, PAGE.indexOf('\n', def));
  assert.match(line, /window\.ARENA_OPEN_WALLET_EARLY\(window\.ARENA_LEDGER_LOBBY\)/, 'the same call the choice makes');
  // the choice still makes it (a page whose chooser shows no tiles: one game, a link naming a game)
  assert.ok(PAGE.indexOf('if (window.ARENA_OPEN_WALLET_EARLY) window.ARENA_OPEN_WALLET_EARLY(window.ARENA_LEDGER_LOBBY);', choose) > choose);
  // and the opener does each thing once (a second call is a no-op)
  const body = PAGE.slice(early, PAGE.indexOf('};', early));
  assert.match(body, /if \(window\.ARENA_WALLET_EARLY \|\| !lobby/);
  assert.match(PAGE, /if \(window\.ARENA_FED_TRIED \|\| window\.ARENA_FED_EARLY \|\| !nodes/);
});

test('#5187 the listed rows are the open rows without the joinable term', () => {
  const a = PAGE.indexOf('const openRows = () => (window.ARENA_LOBBY_ROWS || []).filter(');
  const b = PAGE.indexOf('const listedRows = () => (window.ARENA_LOBBY_ROWS || []).filter(');
  assert.ok(a > 0 && b > a);
  const two = (i) => PAGE.slice(i, PAGE.indexOf('\n', PAGE.indexOf('\n', i) + 1)).replace(/^const \w+ = /, '');
  assert.equal(two(b), two(a).replace('r && r.joinable && r.contract', 'r && r.contract'));
});

// the hosted lobby's warm-up, run as the page has it
const snippet = () => {
  const i = PAGE.indexOf('const listedRows = () =>');
  const j = PAGE.indexOf('window.ARENA_HOSTED_PLAY = join;', i);
  assert.ok(i > 0 && j > i);
  return PAGE.slice(i, j);
};
const hex = (b) => b.toString(16).padStart(2, '0').repeat(32);
const G = hex(0xab), bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const row = (n, { joinable = false, closeIn = 300000, stake = 100 } = {}) => ({ id: hex(n), joinable, free: false, stakeMsat: String(stake * 1000), entryCloseMs: Date.now() + closeIn,
  contract: { gameId: bytes(G), n } });
const run = (rows, win = {}) => {
  const asked = [];
  const ctx = {
    window: Object.assign({ ARENA_LOBBY_ROWS: rows, ARENA_HOSTED_COMMITTEE: (rid) => { asked.push(rid); return Promise.resolve([]); }, ARENA_NODES: ['https://a'] }, win),
    ARENACLIENT: { toHex: (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join(''), hostedKinds, hostedPick },
    ids: new Set([G]), id: G, rowHosted: () => true, tileFrames: false, framesOf: () => true, freeOffered: false, entersInGame: true, warmed: new Set(),
    pickOf: (rs, stakeSats) => hostedPick(rs, { stakeSats, minLeftMs: 45000 }), Promise, console,
  };
  vm.runInNewContext(snippet() + '; warmAhead(); warmAhead();', ctx);
  return { asked, ctx };
};

test('#5187 a round still waiting for its seats\' agreement is drawn ahead, once', async () => {
  const { asked } = run([row(1, { joinable: false }), row(2, { joinable: false, closeIn: 900000 })]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, [hex(1)], 'the round the 100 sat card will take, before any row is joinable; once for two paints');
});

test('#5187 the round the paid pick moves the tap to is drawn too', async () => {
  const { asked } = run([row(1, { joinable: true }), row(2, { joinable: true, closeIn: 900000 })], { ARENA_PAID_PICK: (wanted) => ({ id: hex(2), why: 'moved' }) });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, [hex(2), hex(1)], 'ARENA_PAID_PICK\'s choice first, the kind\'s pick beside it');
});

test('#5187 nothing is drawn while a join is going, nor without a committee draw', async () => {
  const going = run([row(1)], { ARENA_JOIN: { state: 'joining' } });
  const none = run([row(1)], { ARENA_HOSTED_COMMITTEE: undefined });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(going.asked, []);
  assert.deepEqual(none.asked, []);
});

test('#5187 a closing round, a free row of a paid-only tile and another game are not drawn', async () => {
  const other = Object.assign(row(3), { contract: { gameId: bytes(hex(0xcd)) } });
  const free = Object.assign(row(4), { free: true, stakeMsat: '0' });
  const { asked } = run([row(1, { closeIn: 2000 }), free, other]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, []);
});

test('#5187 every hosted lobby paint warms ahead, the quiet one too', () => {
  const i = PAGE.indexOf('const paint = () => {\n        const open = openRows();');
  assert.ok(i > 0);
  const head = PAGE.slice(i, PAGE.indexOf('if (quiet) {', i));
  assert.match(head, /warmAhead\(\);/, 'before the quiet tile returns');
});

// ------------------------------------------------------------------ the pure parts (launch-ahead.js)
import { aheadPick, aheadClientAssets, aheadGameIds, aheadTiles, aheadLobbyFor, AHEAD_PICK_MS, AHEAD_LOBBY_MS } from '../src/launch-ahead.js';
import { createHash } from 'node:crypto';

test('#5187 a hoster probed before the tap counts only fresh, for the same clients and the rank the tap computed', () => {
  const pick = { ok: true, hoster: { node: 'aa'.repeat(32), origin: 'https://h1.example', rank: 1 }, passed: [] };
  const kept = { pick, clients: ['c2', 'c1'].sort().join(','), at: 1000 };
  const hosters = [{ node: 'aa'.repeat(32), origin: 'https://h1.example', rank: 1 }];
  assert.equal(aheadPick(kept, { hosters, clients: ['C1', 'c2'], nowMs: 1000 + AHEAD_PICK_MS - 1 }), pick);
  assert.equal(aheadPick(kept, { hosters, clients: ['c1', 'c2'], nowMs: 1000 + AHEAD_PICK_MS }), null, 'too old: probed again');
  assert.equal(aheadPick(kept, { hosters, clients: ['c1', 'c2'], nowMs: 999 }), null, 'from the future');
  assert.equal(aheadPick(kept, { hosters, clients: ['c1'], nowMs: 2000 }), null, 'other clients');
  assert.equal(aheadPick(kept, { hosters: [{ ...hosters[0], origin: 'https://other.example' }], clients: ['c1', 'c2'], nowMs: 2000 }), null, 'the rank moved');
  assert.equal(aheadPick(kept, { hosters: [], clients: ['c1', 'c2'], nowMs: 2000 }), null, 'not a rank of this draw');
  assert.equal(aheadPick({ ...kept, pick: { ok: false } }, { hosters, clients: ['c1', 'c2'], nowMs: 2000 }), null);
  assert.equal(aheadPick(null, { hosters, clients: ['c1'], nowMs: 2000 }), null);
});

test('#5187 a client\'s files are named only by the manifest\'s own client page', () => {
  const a = 'ab'.repeat(32), b = 'cd'.repeat(32);
  const page = Buffer.from(`<script src="/asset/${a}" integrity="x"></script><script src="/asset/${b}"></script><img src="/asset/${a}">`);
  const h = createHash('sha256').update(page).digest('hex');
  assert.deepEqual(aheadClientAssets(page, h, [h.toUpperCase()]), [a, b]);
  assert.equal(aheadClientAssets(page, h, ['ee'.repeat(32)]), null, 'a page the manifest does not name: nothing fetched');
  const many = Buffer.from(Array.from({ length: 40 }, (_, i) => `/asset/${i.toString(16).padStart(64, '0')}`).join(' '));
  assert.equal(aheadClientAssets(many, 'x', ['x']).length, 16);
});

test('#5187 the ids a tile is read for are its lobby\'s', () => {
  assert.deepEqual(aheadGameIds({ name: 'rock-paper-scissors', id: 'b', versions: ['a', 'b'] }), ['a', 'b']);
  assert.deepEqual(aheadGameIds({ name: 'other', id: 'b', versions: ['a', 'b'] }), ['b']);
  assert.deepEqual(aheadGameIds({ name: 'orange-pill-run', id: 'b' }), ['b']);
  assert.deepEqual(aheadTiles([{ manifest: { requiredProtocolVersion: 41 } }, { manifest: { requiredProtocolVersion: 39 } }, null]).length, 1);
  // as the chooser sets ARENA_GAME_IDS
  assert.match(PAGE, /const everyVersion = game\.name === 'nextblock' \|\| game\.name === 'rock-paper-scissors' \|\| game\.name === 'btc-updown-15m' \|\| game\.name === 'orange-pill-run';/);
});

test('#5187 a read kept for the tap counts for the same games while fresh', () => {
  const got = { rows: [] };
  assert.equal(aheadLobbyFor({ got, at: 0, ids: ['B', 'a'] }, ['a', 'b'], { nowMs: AHEAD_LOBBY_MS - 1 }), got);
  assert.equal(aheadLobbyFor({ got, at: 0, ids: ['a', 'b'] }, ['a', 'b'], { nowMs: AHEAD_LOBBY_MS }), null);
  assert.equal(aheadLobbyFor({ got, at: 0, ids: ['a'] }, ['a', 'b'], { nowMs: 1 }), null);
  assert.equal(aheadLobbyFor({ got: {}, at: 0, ids: ['a'] }, ['a'], { nowMs: 1 }), null);
});

test('#5187 the handoff takes a kept probe only for a first way to the round, and probes otherwise', () => {
  const i = PAGE.indexOf('window.ARENA_HANDOFF = async (o) => {');
  const body = PAGE.slice(i, PAGE.indexOf('if (!pick.ok) {', i));
  assert.match(body, /const hosters = hostersOf\(o\);/);
  assert.match(body, /const ahead = o\.moved \|\| \(o\.skip && o\.skip\.length\) \|\| o\.dayEntryHex \? null : C\.aheadPick\(aheadPicks\.get\(o\.roundIdHex\), \{ hosters, clients, nowMs: Date\.now\(\) \}\);/);
  assert.match(body, /const pick = o\.moved \? await C\.handoffWayBack\(\{ \.\.\.probes, from: o\.moved\.from \}\) : \(ahead \|\| await C\.handoffPickHoster\(probes\)\);/);
  // the probes ahead are the handoff's own
  const a = PAGE.slice(PAGE.indexOf('window.ARENA_HOSTER_AHEAD = async'), PAGE.indexOf('window.ARENA_HANDOFF = async (o) => {'));
  assert.match(a, /C\.handoffPickHoster\(\{ hosters, skip: \[\], prove: \(origin\) => C\.handoffProveAt\(origin, \{ verify, fetcher/);
  assert.match(a, /C\.handoffReadyAt\(x\.origin, \{ round: roundIdHex, node: x\.node, clients: cl, verify, fetcher/);
  // the files only into the cache, by hash, under the hoster's own integrity
  const pre = PAGE.slice(PAGE.indexOf('const prefetchClientAt = async'), PAGE.indexOf('window.ARENA_HOSTER_AHEAD = async'));
  assert.ok(pre.includes("+ '/asset/' + h, { mode: 'no-cors', credentials: 'include', priority: 'low' })"));
  assert.ok(pre.includes('C.aheadClientAssets(bytes,'), 'only the files the manifest\'s own client page names');
});

test('#5187 the walk ahead stops at the tap and the lobby draws its read once', () => {
  const choose = PAGE.indexOf('const game = await chooseTheGame(');
  assert.equal(PAGE.slice(choose, PAGE.indexOf('\n', PAGE.indexOf('\n', choose) + 1)).trim().split('\n')[1].trim(), 'AHEAD.tapped = Date.now();');
  const p = PAGE.indexOf('let aheadDrawn = false;');
  assert.ok(p > 0 && PAGE.indexOf('const paint = async () => {', p) - p < 60);
  assert.match(PAGE.slice(p, p + 900), /ARENACLIENT\.aheadLobbyFor\(k, window\.ARENA_GAME_IDS \|\| \[window\.ARENA_GAME_ID\]\)/);
});

// ------------------------------------------------------------------ the walk while the tiles are shown, run as the page has it
import { aheadGameIds as gameIdsOf, aheadTiles as tilesOf } from '../src/launch-ahead.js';
const walk = ({ rows, rows2 = null, wallet = { arriving: 0, pending: 0 }, day = false, tileId = G, paidPick = null }) => {
  const i = PAGE.indexOf('const AHEAD = window.ARENA_AHEAD = ');
  const j = PAGE.indexOf('// kanban #5187: the wallet and the federations\' records start once the tiles are drawn');
  assert.ok(i > 0 && j > i);
  const drawn = [], probed = [], read = [];
  let ctx;
  const done = new Promise((ok) => {
    ctx = {
      named: { nodes: ['https://mine'] }, testnet: rows2 ? { named: { nodes: ['https://theirs'] } } : null, Date, Promise, Set, Map, console: { log: () => {} },
      setTimeout: (f) => { ctx.window.ARENA_AHEAD.tapped = 1; ok(); return 0; },   // one walk, then the tap
      document: { visibilityState: 'visible' },
      window: { ARENA_WALLET_BALANCE: wallet, ARENA_GAMES_FULL: [{ id: G, manifest: { clients: ['cc'] } }],
        ARENA_HOSTED_COMMITTEE: (rid, c, nodes) => { drawn.push([rid, nodes[0]]); return Promise.resolve([{ node: 'n' }]); },
        ARENA_HOSTER_AHEAD: (o) => { probed.push(o.roundIdHex); return Promise.resolve({ hoster: { rank: 1 } }); },
        ARENA_PAID_PICK: paidPick },
      ARENACLIENT: { toHex: (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join(''), hostedKinds, hostedPick, aheadTiles: tilesOf, aheadGameIds: gameIdsOf,
        AHEAD_FOR_MS: 600000, AHEAD_EVERY_MS: 8000, handoffHostedRound: () => true, handoffEntersInGame: () => true, dayGameOf: () => day,
        fetchLobby: (o) => { read.push([o.nodes[0], o.preferGames]); return Promise.resolve({ rows: o.nodes[0] === 'https://mine' ? rows : rows2 }); } },
    };
    vm.runInNewContext(PAGE.slice(i, j) + '; launchAhead([{ id: "' + tileId + '", name: "rock-paper-scissors", versions: ["' + tileId + '"], manifest: { requiredProtocolVersion: 41 } }, { id: "x", name: "old", manifest: { requiredProtocolVersion: 39 } }]);', ctx);
  });
  return done.then(() => ({ drawn, probed, read, ahead: ctx.window.ARENA_AHEAD }));
};
const paid = (n, closeIn, gid = G) => ({ ...row(n, { closeIn }), contract: { gameId: bytes(gid), n } });

test('#5187 before the tap: each hosted tile read from both sides, its card\'s round drawn and its hoster probed', async () => {
  const { drawn, probed, read, ahead } = await walk({ rows: [paid(1, 200000)], rows2: [paid(2, 100000)] });
  assert.equal(JSON.stringify(read), JSON.stringify([['https://mine', [G]], ['https://theirs', [G]]]), 'the tile below protocol 40 is not read');
  // money is not arriving: the soonest round with the tile's lead (45 s); each is drawn from the nodes its side was read from
  assert.deepEqual(drawn, [[hex(2), 'https://theirs']]);
  assert.deepEqual(probed, [hex(2)]);
  assert.equal(ahead.lobby.get(G).got.rows.length, 1);
  assert.equal(ahead.lobby.get(G).got2.rows.length, 1);
});

test('#5187 before the tap: the round is the one the card would take (money arriving: 2 minutes left; the paid pick\'s move)', async () => {
  const arriving = await walk({ rows: [paid(1, 100000), paid(2, 200000)], wallet: { arriving: 80, pending: 0 } });
  assert.deepEqual(arriving.drawn.map((x) => x[0]), [hex(2)], 'with money arriving a paid round needs 2 minutes left, as pickOf');
  const moved = await walk({ rows: [paid(1, 100000), paid(3, 300000)], paidPick: () => ({ id: hex(3), why: 'next table' }) });
  assert.deepEqual(moved.drawn.map((x) => x[0]), [hex(3)]);
  const other = hex(0xcd);
  const own = await walk({ rows: [paid(4, 100000, other), paid(5, 200000)], tileId: G });
  assert.deepEqual(own.drawn.map((x) => x[0]), [hex(5)], 'the tile\'s own version first');
});

test('#5187 before the tap: a day round is drawn but its hoster is not probed (its order needs the entry); free rows of a paid tile are not', async () => {
  const d = await walk({ rows: [paid(6, 200000)], day: true });
  assert.deepEqual(d.drawn.map((x) => x[0]), [hex(6)]);
  assert.deepEqual(d.probed, []);
  const f = await walk({ rows: [{ ...paid(7, 200000), free: true, stakeMsat: '0' }] });
  assert.deepEqual(f.drawn, []);
});

test('#5187 before the tap: a day round is drawn after the other tiles\' rounds', async () => {
  const i = PAGE.indexOf('const AHEAD = window.ARENA_AHEAD = ');
  const j = PAGE.indexOf('// kanban #5187: the wallet and the federations\' records start once the tiles are drawn');
  const drawn = [];
  let ctx;
  await new Promise((ok) => {
    ctx = {
      named: { nodes: ['https://mine'] }, testnet: null, Date, Promise, Set, Map, console: { log: () => {} },
      setTimeout: () => { ctx.window.ARENA_AHEAD.tapped = 1; ok(); return 0; }, document: { visibilityState: 'visible' },
      window: { ARENA_WALLET_BALANCE: { arriving: 0, pending: 0 }, ARENA_GAMES_FULL: [],
        ARENA_HOSTED_COMMITTEE: (rid) => { drawn.push(rid); return Promise.resolve([{ node: 'n' }]); } },
      ARENACLIENT: { toHex: (u) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join(''), hostedKinds, hostedPick, aheadTiles: tilesOf, aheadGameIds: gameIdsOf,
        AHEAD_FOR_MS: 600000, AHEAD_EVERY_MS: 8000, handoffHostedRound: () => true, handoffEntersInGame: () => false, dayGameOf: (m) => !!m.day,
        fetchLobby: (o) => Promise.resolve({ rows: o.preferGames[0] === hex(1) ? [paid(11, 200000, hex(1))] : [paid(12, 200000, hex(2))] }) },
    };
    vm.runInNewContext(PAGE.slice(i, j) + `; launchAhead([{ id: "${hex(1)}", name: "day", manifest: { requiredProtocolVersion: 41, day: true } }, { id: "${hex(2)}", name: "other", manifest: { requiredProtocolVersion: 41 } }]);`, ctx);
  });
  assert.equal(JSON.stringify(drawn), JSON.stringify([hex(12), hex(11)]));
});
