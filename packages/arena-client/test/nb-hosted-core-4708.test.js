// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (live 2026-12-12 02:05Z): a Tick Tock round of the hosted NB v11 (protocol 40) was refused "that round runs core 7d1970426bc7146e...,
// and this page carries no such core" - the join took every nextblock round for an in-page run. A hosted game's round runs no core here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const line = html.split('\n').find((l) => /const ownClient = /.test(l));
const ownClient = (win, named) => vm.runInNewContext(`(() => { ${line.trim()} return ownClient; })()`, { window: win, named, Number });

test('#4708 a hosted (protocol 40) Tick Tock round runs no core in the page; a legacy one still does; another game never does', () => {
  assert.ok(line, 'the join names whether the round plays in its own client');
  assert.equal(ownClient({ ARENA_GAME_CHOSEN: { name: 'nextblock', manifest: { requiredProtocolVersion: 40 } } }, { round: { protocolVersion: 40 } }), true, 'NB v11: hosted');
  assert.equal(ownClient({ ARENA_GAME_CHOSEN: { name: 'nextblock', manifest: { requiredProtocolVersion: 2 } } }, { round: { protocolVersion: 40 } }), true, 'a protocol-40 round, whatever the tile says');
  assert.equal(ownClient({ ARENA_GAME_CHOSEN: { name: 'nextblock', manifest: { requiredProtocolVersion: 11 } } }, { round: { protocolVersion: 22 } }), false, 'NB v9 (legacy): its core here');
  assert.equal(ownClient({ ARENA_GAME_CHOSEN: { name: 'rock-paper-scissors' } }, { round: { protocolVersion: 22 } }), true);
});

// kanban #4708 (live 2026-12-12 06:2xZ): the hosted NB v11 join reached "handing the round to its node" and was refused "no committee in 20 s" -
// this client's committee draw took 20.3 s on the live seats (measured 05:4xZ: "committee built by this client ... (20302 ms)")
test('#4708 the hosted round waits up to 60 s for the committee this client draws', () => {
  const at = html.indexOf('window.ARENA_HOSTED_COMMITTEE = async');
  assert.ok(at > 0);
  const body = html.slice(at, at + 600);
  const ms = Number((/setTimeout\(\(\) => no\(new Error\('no committee in (\d+) s'\)\), (\d+)\)/.exec(body) || [])[2]);
  assert.ok(ms >= 60000, `the hosted committee wait is ${ms} ms`);
});
