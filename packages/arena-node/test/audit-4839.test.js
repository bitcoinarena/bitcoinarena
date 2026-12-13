// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4839 (audit wf20 e0-seat-entry-1, malicious seat angle): POST /refused-lock keeps an unentered lock only when EVERY peer answered GET /order-locks
// (kanban #4116). One bonded seat that answers 500 to /order-locks (or never answers) makes every honest seat answer 503 for good, so a
// player whose entry is held but whose lock no seat took gets no immediate return: one seat of three blocks what #3060 promised.
// Safe: a single silent seat - which cannot make the round's threshold on its own - does not hold the return back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const mk = (n) => ({ name: `p${n}`, key: b32(0x70 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));

test('kanban #4839: one seat that answers 500 to GET /order-locks does not hold an unentered lock\'s return at every honest seat', { timeout: 150000 }, async () => {
  const w = await lockRound({ n: 3, serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 60000 });
  const evil = createServer((req, res) => { req.resume(); res.writeHead(500); res.end('no'); });
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    await lockAndPlay(w, mk(1), { hidden: { move: 0, salt: salt() }, noMarks: true });
    // B's entry is held at every seat, its lock verified at none (the hand-over failed): the lock is unentered, owed back at once
    const b = await lockAndPlay(w, mk(2), { hidden: { move: 1, salt: salt() }, noMarks: true, only: [] });
    assert.ok(w.nodes.every((d) => !d.round.stakeLock(b.eid)), 'precondition: no seat took B\'s lock');
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    // seat 2 is the malicious operator: towards seats 0 and 1 it answers every GET /order-locks with 500
    const evilUrl = `http://127.0.0.1:${evil.address().port}`;
    const seat = (i) => `http://127.0.0.1:${w.nodes[i].port}`;
    w.nodes[0].verifier.peers = [seat(1), evilUrl];
    w.nodes[1].verifier.peers = [seat(0), evilUrl];
    const said = [];
    for (const i of [0, 1]) {
      const r = await fetch(`${seat(i)}/refused-lock?round=${toHex(w.rid)}`,
        { method: 'POST', body: JSON.stringify({ outpoint: `${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`, fields: lockFieldsToJson(b.fields) }) });
      said.push([r.status, (await r.text()).slice(0, 200)]);
    }
    console.log('  FACTS:', JSON.stringify(said));
    assert.ok(said.some(([s]) => s === 201 || s === 200),
      `both honest seats refuse to keep the unentered lock for its return because ONE seat answered 500: ${JSON.stringify(said)}`);
  } finally { evil.close(); await w.close(); }
});
