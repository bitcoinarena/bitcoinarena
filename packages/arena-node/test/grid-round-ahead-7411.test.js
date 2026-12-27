// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7411 at protocol 42: a seat writes a grid's rounds 3 h ahead (series-writer.js GRID_HORIZON_MS), and its door takes a grid's round no further
// ahead than that and 10 min for clocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { assumeAssigned } from './assignment.js';
import { bondedChainFor } from './lock-fixture.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { seriesLineOf } from '../src/series-line.js';
import { seriesId, seriesRound, seriesPublicationOutput, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { serializeUnsigned } from '../src/fund-at-rate.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
process.env.ARENA_DONATION_NETWORK = 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const HOUR = 3600000, ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: 600, startDeadlineTicks: 300, protocolVersion: 28 };
test('#7411 a grid round further ahead than the seats write rounds is taken by no seat, and by every seat once it is not', { timeout: 110000 }, async () => {
  const first = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + Number(msForTicks(1200).ms) + 40000 });
  try {
    const start = BigInt(testNow() + HOUR), nodes = first.nodes;
    const draft = { ...first.c, startTimeMs: start, entryCloseMs: start + 80000n, committeeTimeMs: start - GRID_SERIES_LEAD_MIN_MS - 1000n, seriesGrid: true, seriesPeriodMs: 60000n, seriesCount: 1440 };
    const bonded = bondedChainFor(draft.nodes, draft, first.slot, { endpoints: nodes.map((d) => `ws://127.0.0.1:${d.port}`), hostedGames: first.hostedGames, signers: nodes.map((d) => d.round.identity.secret), protocolVersions: Array.from({ length: 28 }, (_, i) => i + 1) });
    const t = { ...draft, censusRoot: bonded.censusRoot, committeeTimeMs: bonded.committeeTimeMs };
    const o = seriesPublicationOutput(seriesId(t)), le = Buffer.alloc(8); le.writeBigUInt64LE(BigInt(o.value));
    first.slot.extra = { 899982: [fromHex(serializeUnsigned([{ txid: 'ab'.repeat(32), vout: 0 }], [Buffer.concat([le, Buffer.from([o.script.length]), Buffer.from(o.script)])], null))] };
    first.slot.views.clear();
    const say = async (d, path, body) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}`, { method: 'POST', body }); return `${r.status} ${(await r.text()).slice(0, 160)}`; };
    for (const d of nodes) assert.match(await say(d, '/series', seriesLineOf(t, encodeRoundContract)), /^20[01]/);
    skipTo(Number(t.committeeTimeMs) + 2000);
    const MIN = 60000, at = (aheadMs) => { const n = Math.floor((testNow() + aheadMs - Number(t.startTimeMs)) / MIN); return seriesRound(t, n); };
    const post = async (c) => Promise.all(nodes.map((d) => say(d, '/round', encodeRoundContract(c))));
    const held = (c) => nodes.map((d) => !!d.round.get(roundId(c)));
    const far = at(22.8 * HOUR), four = at(4 * HOUR), edge = at(3 * HOUR + 5 * MIN), soon = at(2 * HOUR);
    for (const [c, what] of [[far, '22.8 h ahead'], [four, '4 h ahead']]) {
      for (const said of await post(c)) assert.match(said, /^409 .*further ahead/, what);
      assert.deepEqual(held(c), [false, false], `${what}: nothing stored`);
    }
    for (const [c, what] of [[edge, '3 h 5 min ahead'], [soon, '2 h ahead']]) for (const said of await post(c)) assert.match(said, /^201/, what);
    // one that stands in a store from before the door looked: no entry into it
    for (const d of nodes) { d.round.open(far); assumeAssigned(d.round, roundId(far), far.nodes); }
    const enter = (c) => lockAndPlay({ ...first, c, rid: roundId(c) }, { name: 'p', key: b32(0x51), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] },
      { hidden: { move: 0, salt: new Uint8Array(randomBytes(32)) }, noMarks: true, address: true, expirySpan: 144 });
    await assert.rejects(enter(far), /further ahead/);
    // the same round an hour later is inside the 3 h
    skipTo(testNow() + HOUR);
    for (const said of await post(four)) assert.match(said, /^201/, '4 h ahead, an hour later');
  } finally { await first.close(); }
});
