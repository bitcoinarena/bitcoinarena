// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SETTING OF THE RESERVE'S MOVES (kanban #6976): a seat holds them unless ARENA_RESERVE_MOVES=1, says which at GET /reserve-payouts,
// and a mainnet or unnamed-network seat refuses the setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve, checkRuleSwitches } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';

test('the reserve\'s moves open only by the setting, and a seat says which (kanban #6976)', async () => {
  const was = { dkg: process.env.ARENA_RESERVE_DKG, moves: process.env.ARENA_RESERVE_MOVES };
  process.env.ARENA_RESERVE_DKG = '0';
  const said = async (setting) => {
    if (setting === undefined) delete process.env.ARENA_RESERVE_MOVES; else process.env.ARENA_RESERVE_MOVES = setting;
    const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
    try { return (await (await fetch(`http://127.0.0.1:${node.port}/reserve-payouts`)).json()).movesOpen; }
    finally { await node.close(); }
  };
  try {
    assert.equal(await said(undefined), false, 'off by default');
    assert.equal(await said('0'), false);
    assert.equal(await said('1'), true);
  } finally {
    for (const [name, v] of [['ARENA_RESERVE_DKG', was.dkg], ['ARENA_RESERVE_MOVES', was.moves]]) { if (v === undefined) delete process.env[name]; else process.env[name] = v; }
  }
  assert.doesNotThrow(() => checkRuleSwitches({ ARENA_RESERVE_MOVES: '1' }, 'bitcoin-testnet4'));
  assert.throws(() => checkRuleSwitches({ ARENA_RESERVE_MOVES: '1' }, 'bitcoin-mainnet'), /ARENA_RESERVE_MOVES/);
  assert.throws(() => checkRuleSwitches({ ARENA_RESERVE_MOVES: '1' }, null), /ARENA_RESERVE_MOVES/);
});
