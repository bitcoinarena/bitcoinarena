// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5381 (n6 preview 2026-12-18 05:52Z, Orange Pill Run free): two day rounds of 12-18 were open; the page picked 67066f0d, whose seats all
// answer GET /day-board 409 "this seat holds no level of that day yet", and stopped with "Could not start: too few of the round's nodes said its
// day". A free round whose seats hold no day is skipped for the next open round of the kind (each round once), and the #5380 tie-break by id
// does not change the order of free rounds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as handoff from '../src/handoff.js';

const { hostedPick } = handoff;
const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = (id, closeMs, stakeSats) => ({ id, entryCloseMs: closeMs, free: stakeSats === 0, stakeMsat: String(stakeSats * 1000) });
const NOW = 1_797_573_120_000;   // 2026-12-18 05:52Z
const CLOSE = NOW + 18 * 3600000;

test('#5381 free day rounds closing together keep the listing order (no tie-break by id)', () => {
  const a = R('712366b0', CLOSE, 0), b = R('67066f0d', CLOSE, 0);
  assert.equal(hostedPick([a, b], { stakeSats: 0, nowMs: NOW, minLeftMs: 45000 }).id, '712366b0');
  assert.equal(hostedPick([b, a], { stakeSats: 0, nowMs: NOW, minLeftMs: 45000 }).id, '67066f0d');
  // and the fallback (none with the lead): the last listed of the latest close, as before #5380
  const c = R('11', NOW + 30000, 0), d = R('77', NOW + 30000, 0);
  assert.equal(hostedPick([c, d], { stakeSats: 0, nowMs: NOW, minLeftMs: 120000 }).id, '77');
});

test('#5381 a round in skip is not picked while another of the kind is open', () => {
  const a = R('712366b0', CLOSE, 0), b = R('67066f0d', CLOSE, 0);
  assert.equal(hostedPick([b, a], { stakeSats: 0, nowMs: NOW, minLeftMs: 45000, skip: new Set(['67066f0d']) }).id, '712366b0');
  assert.equal(hostedPick([b], { stakeSats: 0, nowMs: NOW, minLeftMs: 45000, skip: new Set(['67066f0d']) }), null);
});

test('#5381 the refusals that mean "its seats hold no day" are known', () => {
  assert.equal(typeof handoff.hostedNoDay, 'function');
  assert.equal(handoff.hostedNoDay('too few of the round\'s nodes said its day: try again in a minute'), true);
  assert.equal(handoff.hostedNoDay('the round\'s nodes do not hold the day\'s level yet: try again in a minute'), true);
  assert.equal(handoff.hostedNoDay('you played all 5 attempts of today\'s round'), false);
  assert.equal(handoff.hostedNoDay('the round\'s entry closed ... before the deposit arrived'), false);
});

test('#5381 the hosted lobby skips a free round whose seats hold no day and joins the next, each round once', () => {
  const pick = PAGE.split('\n').find((l) => l.includes('const pickOf = (rows, stakeSats, older = false) =>'));
  assert.ok(pick, 'the lobby has its pickOf');
  const at = PAGE.indexOf('const pickOf = (rows, stakeSats, older = false) =>');
  const body = PAGE.slice(at, at + 1200);
  assert.match(body, /skip/, 'pickOf hands the skipped rounds to hostedPick');
  assert.match(PAGE, /const retryNoDay = \(j, t, tappedId\) =>[^\n]*\n[^\n]*hostedNoDay/, 'a refusal for no day is recognised');
  assert.match(PAGE, /retryNoDay[^;]*;?[\s\S]{0,40}noDay\.has\(String\(tappedId\)\)|!noDay\.has\(String\(tappedId\)\)/, 'each round is skipped once');
  assert.match(PAGE, /if \(retryNoDay\(j0, t0, tapped\)\) \{\s*noDay\.add\(String\(tapped\)\);/, 'paint marks the round and joins the next');
  assert.match(PAGE, /Number\(t\.stakeSats\) === 0 && j\.state === 'refused'/, 'only a free round is retried (no stake is moved again)');
});

// the lobby's join and paint head run in a sandbox (as #5369/#5379 do): a free day round refused for no day -> the next round is joined, once
function lobby({ rows, refusedWhy, stakeSats = 0 }) {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  const b = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  const a0 = b.indexOf('      const retryMissed = '), a1 = b.indexOf('      window.ARENA_HOSTED_PLAY = join;');
  const p0 = b.indexOf('      const paint = () => {\n'), p1 = b.indexOf('        const open = openRows();', p0);
  assert.ok(a0 > 0 && a1 > a0 && p0 > 0 && p1 > p0, 'the hosted lobby\'s join and paint');
  const box = { clock: NOW, joined: [], rows, notes: new Map(), entersInGame: false, Number, String, Math, console: { log() {}, warn() {} },
    ARENACLIENT: { hostedNoDay: handoff.hostedNoDay } };
  box.Date = { now: () => box.clock };
  box.window = {
    ARENA_JOIN: { round: rows[0].id, state: 'refused', why: refusedWhy }, ARENA_HOSTED_TAPPED: { round: rows[0].id, stakeSats },
    ARENA_PAID_PICK: (id) => ({ id, why: '' }), ARENA_HOSTED_READY: () => ({ go: true, why: '' }),
    ARENA_LOBBY_ACT: { join: (id) => { box.joined.push(id); box.window.ARENA_JOIN = { round: id, state: 'joining' }; return true; } },
  };
  box.openRows = () => box.rows;
  vm.createContext(box);
  vm.runInContext('var tapped = ' + JSON.stringify(rows[0].id) + ';\nvar quiet = false, tapStakes = false, market = false, freeOffered = false, autoDone = false, gaveUp = "", left = new Set(), tapOld = () => false, clockStops = () => false;\n'
    + 'const pickOf = (rs, stakeSats) => { const pick = (skip) => this.hostedPick(rs, { stakeSats, nowMs: Date.now(), minLeftMs: 45000, skip }); return pick(noDay) || pick(null); };\n'
    + b.slice(a0, a1) + '\nthis.tick = () => {\n' + b.slice(p0 + '      const paint = () => {\n'.length, p1) + '};', Object.assign(box, { hostedPick }));
  return box;
}

test('#5381 the lobby: a free round refused for no day is left for the next open round, joined by itself once', () => {
  const box = lobby({ rows: [R('67066f0d', CLOSE, 0), R('712366b0', CLOSE, 0)], refusedWhy: 'too few of the round\'s nodes said its day: try again in a minute' });
  box.tick();
  assert.deepEqual(box.joined, ['712366b0']);
  // the next round refused the same way: not joined again and again
  box.window.ARENA_JOIN = { round: '712366b0', state: 'refused', why: 'too few of the round\'s nodes said its day: try again in a minute' };
  box.tick(); box.tick();
  assert.deepEqual(box.joined, ['712366b0']);
});

test('#5381 the lobby: no other round open, another refusal, or a paid kind - nothing is joined by itself', () => {
  const only = lobby({ rows: [R('67066f0d', CLOSE, 0)], refusedWhy: 'too few of the round\'s nodes said its day: try again in a minute' });
  only.tick(); assert.deepEqual(only.joined, []);
  const used = lobby({ rows: [R('67066f0d', CLOSE, 0), R('712366b0', CLOSE, 0)], refusedWhy: 'you played all 5 attempts of today\'s round' });
  used.tick(); assert.deepEqual(used.joined, []);
  const paid = lobby({ rows: [R('67066f0d', CLOSE, 100), R('712366b0', CLOSE, 100)], refusedWhy: 'too few of the round\'s nodes said its day: try again in a minute', stakeSats: 100 });
  paid.tick(); assert.deepEqual(paid.joined, []);
});
