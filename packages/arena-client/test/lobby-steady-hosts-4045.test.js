// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4045 (feedback #541): the lobby tiles' node counts swung between reads (14 / 1 / 11 / 15; measured on UI 769: 14, 12, 12, 11, 13, 13 over six
// fresh loads) - each read counted the seats that answered GET /games before the three quarters + 500 ms cut. The page's own steadyHosts, fed three
// reads where one hosting seat misses the second: the count stays. Plus the Orange Pill Run tile: no nodes chip, and its title says why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('    const HOSTS_KEEP_MS = '); assert.ok(a > 0, 'index.html holds steadyHosts');
const end = HTML.indexOf('    window.ARENA_STEADY_HOSTS = steadyHosts;', a); assert.ok(end > a);
const steadyHosts = new Function(`${HTML.slice(a, end)}\nreturn steadyHosts;`)();

const L = ['https://s/1', 'https://s/2', 'https://s/3', 'https://s/4'];
const V1 = 'a1'.repeat(32), V2 = 'a2'.repeat(32), RPS = 'b1'.repeat(32);
const tiles = [{ id: V2, name: 'nextblock', devKey: 'dd', versions: [V2, V1] }, { id: RPS, name: 'rock-paper-scissors', devKey: 'dd', versions: [RPS] }];
// a read: the games each answering seat listed (the newest Next Block only on seats 1 and 2, the old one on 3 and 4 - one game, four hosts)
const read = (answering) => [
  { id: V2, nodes: answering.filter((n) => n === L[0] || n === L[1]) },
  { id: V1, nodes: answering.filter((n) => n === L[2] || n === L[3]) },
  { id: RPS, nodes: answering.slice() },
].filter((g) => g.nodes.length);
const count = (r) => tiles.map((t) => r.hosts.get(t.id).length);

test('three reads, one hosting seat misses the second: every tile keeps its count', () => {
  let kept = {}; const t0 = 1_800_000_000_000; const seen = [];
  for (const [i, answering] of [L, [L[0], L[1], L[3]], L].entries()) {
    const r = steadyHosts({ tiles, games: read(answering), lobby: L, kept, nowMs: t0 + i * 60000 });
    kept = JSON.parse(JSON.stringify(r.kept)); seen.push(count(r));
  }
  assert.deepEqual(seen, [[4, 4], [4, 4], [4, 4]]);
});

test('the count is of every version: a seat on the older version still hosts the game (the "1 node" of a roll)', () => {
  const r = steadyHosts({ tiles, games: read(L), lobby: L, kept: {}, nowMs: 1 });
  assert.deepEqual(r.hosts.get(V2), L);
});

test('a seat that answered without the game, one gone from the lobby, one unseen for 30 min: dropped', () => {
  const t0 = 1_800_000_000_000;
  const kept = steadyHosts({ tiles, games: read(L), lobby: L, kept: {}, nowMs: t0 }).kept;
  // seat 2 answers listing only Rock Paper Scissors; seat 3 left the lobby; seat 4 does not answer
  const games = [{ id: V2, nodes: [L[0]] }, { id: RPS, nodes: [L[0], L[1]] }];
  const r = steadyHosts({ tiles, games, lobby: [L[0], L[1], L[3]], kept, nowMs: t0 + 60000 });
  assert.deepEqual(r.hosts.get(V2), [L[0], L[3]]);
  assert.deepEqual(r.hosts.get(RPS), [L[0], L[1], L[3]]);
  const late = steadyHosts({ tiles, games, lobby: [L[0], L[1], L[3]], kept: r.kept, nowMs: t0 + 31 * 60000 });
  assert.deepEqual(late.hosts.get(V2), [L[0]], 'seat 4, unseen since t0, is gone after 30 min');
});

test('a made-up record is no host: future or junk times, addresses outside the lobby', () => {
  const key = 'dd:nextblock';
  const r = steadyHosts({ tiles, games: [], lobby: L, kept: { [key]: { [L[0]]: 9e15, [L[1]]: 'x', 'https://evil': 5, [L[2]]: 5 } }, nowMs: 10 });
  assert.deepEqual(r.hosts.get(V2), [L[2]]);
});

test('the Orange Pill Run tile: no nodes chip, and its title says no node hosts it', () => {
  const at = HTML.indexOf("t.dataset.game = 'orange-pill-run';"); assert.ok(at > 0);
  const tail = HTML.slice(at, HTML.indexOf('grid.appendChild(t);', at));
  assert.match(tail, /t\.title = 'Orange Pill Run is not hosted by nodes: its daily round is run by bitcoinarena\.io itself, so this tile has no node count\.'/);
  assert.match(tail, /if \(chips\[0\]\) chips\[0\]\.remove\(\)/, 'the nodes chip (the first) is not cloned');
});

test('the lobby wires it: every read keeps the hosts, the seats past the cut are asked again and the tiles redrawn', () => {
  assert.match(HTML, /try \{ keepHosts\(tiles, got\.games, nodes\); \}/);
  assert.match(HTML, /ARENACLIENT\.fetchGames\(\{ nodes: late, answerMs: 8000 \}\)[\s\S]{0,300}keepHosts\(tiles, more\.games, nodes\)[\s\S]{0,300}drawn\.redraw\(\)/);
  assert.match(HTML, /const nodes = steady \? g\.hostNodes : \(g\.nodes \|\| \[\]\);/, 'the nodes chip list lists the same hosts');
});
