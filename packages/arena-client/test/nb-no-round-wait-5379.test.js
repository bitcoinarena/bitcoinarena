// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5379 (daily play test 2026-12-17 22:58Z, RPS paid on the live page): Play found no round of the 100 sat kind open and the card said
// "No round of this kind is open right now - try again in a moment"; new rounds opened every minute after, the player stayed on Play. Now the tap
// waits for the next round of that kind - the bounded wait of #5369 (3 min, its line on the card, "Waiting…") - joins it once, and keeps its card
// while no round of the kind is listed. Every hosted game: nothing here asks which game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const lobby = () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  return PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
};

// THE LOBBY'S JOIN AND THE HEAD OF ITS PAINT in a sandbox (as nb-first-play-retry-5369): rows, pick, readiness and clock are the test's
function lobbySandbox({ ready = () => ({ go: true, why: '' }), rows = [] } = {}) {
  const b = lobby();
  const a0 = b.indexOf('      const retryMissed = '), a1 = b.indexOf('      window.ARENA_HOSTED_PLAY = join;');
  assert.ok(a0 > 0 && a1 > a0, 'retryMissed and join are in the hosted lobby');
  const p0 = b.indexOf('      const paint = () => {\n'), p1 = b.indexOf('        const open = openRows();', p0);
  assert.ok(p0 > 0 && p1 > p0, 'paint looks at the join first');
  const head = b.slice(p0 + '      const paint = () => {\n'.length, p1);
  const box = { clock: 1797534720000, joined: [], rows, notes: new Map(), entersInGame: false, ARENACLIENT: { loadsFirst: null }, stakeLead: () => 0, Number, String, Math, console: { log() {}, warn() {} } };
  box.Date = { now: () => box.clock };
  box.window = {
    ARENA_JOIN: null, ARENA_HOSTED_TAPPED: null,
    ARENA_PAID_PICK: (id) => ({ id, why: '' }), ARENA_HOSTED_READY: (fit, row) => ready(fit, row, box),
    ARENA_LOBBY_ACT: { join: (id) => { box.joined.push(id); return true; } },
  };
  box.openRows = () => box.rows;
  box.pickOf = (rs, stakeSats) => rs.find((r) => r.stakeSats === stakeSats) || null;
  vm.createContext(box);
  vm.runInContext('var tapped = null;\nvar quiet = false, tapStakes = false, market = false, freeOffered = false, autoDone = false, gaveUp = "", left = new Set(), tapOld = () => false, clockStops = () => false;\n' + b.slice(a0, a1)
    + '\nthis.join = join; this.tick = () => {\n' + head + '};\nthis.state = () => ({ wait });'
    + '\nthis.keepWaited = typeof keepWaited === "function" ? keepWaited : null;', box);
  return box;
}
const row = (id, stakeSats = 100) => ({ id, stakeSats, entryCloseMs: 0, contract: {} });

test('#5379 a tap with no round of its kind open waits, says so, and joins the next round of that kind once', () => {
  const box = lobbySandbox({ rows: [row('f2f2f2f2', 1000)] });
  box.join(100);
  assert.deepEqual(box.joined, [], 'nothing open of 100 sat: nothing joined');
  assert.ok(box.state().wait, 'the tap waits (22:58Z: it stayed on Play)');
  assert.equal(box.state().wait.after, false);
  assert.match(box.notes.get(100), /waiting for the next one/);
  assert.doesNotMatch(box.notes.get(100), /try again in a moment/);
  for (let i = 0; i < 60; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, [], 'a round of another kind is not joined');
  box.rows = [row('f2f2f2f2', 1000), row('619af3e3')];
  box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['619af3e3'], 'the next 100 sat round, as soon as it opens');
  assert.equal(box.state().wait, null);
  for (let i = 0; i < 5; i++) { box.clock += 1000; box.tick(); }
  assert.deepEqual(box.joined, ['619af3e3'], 'joined once');
});

test('#5379 the wait is bounded: after 3 minutes with no round of the kind the card says there is none', () => {
  const box = lobbySandbox();
  box.join(100);
  for (let i = 0; i < 179; i++) { box.clock += 1000; box.tick(); }
  assert.ok(box.state().wait, 'still waiting at 179 s');
  box.clock += 2000; box.tick();
  assert.equal(box.state().wait, null, 'the wait ends');
  assert.match(box.notes.get(100), /No round of this kind is open right now - try again in a moment/);
  box.rows = [row('21986dcf')]; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, [], 'nothing joined after the wait ended');
});

test('#5379 a round that opens but cannot be made yet keeps the #5369 wait (readiness) before it is joined', () => {
  let ok = false;
  const box = lobbySandbox({ ready: () => ({ go: ok, why: 'Your sats are still arriving.' }) });
  box.join(100);
  box.rows = [row('619af3e3')]; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, []);
  assert.equal(box.state().wait.why, 'Your sats are still arriving.');
  ok = true; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['619af3e3']);
});

test('#5379 a free kind waits the same way (every hosted game, every kind)', () => {
  const box = lobbySandbox();
  box.join(0);
  assert.ok(box.state().wait);
  box.rows = [row('0f0f0f0f', 0)]; box.clock += 1000; box.tick();
  assert.deepEqual(box.joined, ['0f0f0f0f']);
});

test('#5379 the waited kind keeps its card while no round of it is listed', () => {
  const box = lobbySandbox();
  assert.equal(typeof box.keepWaited, 'function', 'keepWaited is in the hosted lobby');
  const kw = (bx, kinds) => JSON.parse(JSON.stringify(bx.keepWaited(kinds)));   // the sandbox's arrays are of another realm
  assert.deepEqual(kw(box, [{ stakeSats: 1000 }]), [{ stakeSats: 1000 }], 'no wait: the kinds as listed');
  box.join(100);
  assert.deepEqual(kw(box, []), [{ stakeSats: 100 }]);
  assert.deepEqual(kw(box, [{ stakeSats: 1000 }]), [{ stakeSats: 100 }, { stakeSats: 1000 }]);
  assert.deepEqual(kw(box, [{ stakeSats: 100 }]), [{ stakeSats: 100 }]);
  assert.match(lobby(), /const kinds = keepWaited\(ARENACLIENT\.hostedKinds\(open\)\)/, 'paint draws the cards from it');
});
