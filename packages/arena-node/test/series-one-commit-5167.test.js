// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE COMMIT FOR A WRITER PASS, NOT ONE PER ROUND (kanban #5167): a seat writes ~14,600 series rounds a day, each its own autocommit
// INSERT. On a fake clock: the same rounds are written per pass as before, in one commit instead of one per round; every round of the
// horizon is still in the store when a pass lands; a pass that does not land is forgotten and written again on the next one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { seriesWriter, writeGuarded, writeInOneCommit, eachSeriesApart } from '../src/series-writer.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesRound, seriesRoundsWithin, seriesIndexAt } from '../../arena-protocol/src/series.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const H = 3600000;
const HORIZON = 3 * H;          // a grid's horizon (GRID_HORIZON_MS): what every live seat writes

const base = (nodes, salt) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000 + salt, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 4920,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

// commits counted on the store's connection: each BEGIN..COMMIT is one, each write run outside a transaction (autocommit) is one
function countCommits(db) {
  const n = { commits: 0 };
  const counted = new WeakSet();
  const exec = db.exec.bind(db), prepare = db.prepare.bind(db);
  db.exec = (sql) => { if (/^\s*COMMIT\b/i.test(sql)) n.commits++; return exec(sql); };
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) || counted.has(st)) return st;   // a statement handed out again is counted once
    counted.add(st);
    const run = st.run.bind(st);
    st.run = (...a) => { const out = run(...a); if (!db.isTransaction && out.changes) n.commits++; return out; };
    return st;
  };
  return n;
}

const setup = () => {
  let clock = NOW;
  const round = new Round(openStore(':memory:'), () => clock, { plugins: HOSTED });
  const k = seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1;
  // four series running now, as a seat holds several grids at once
  const writers = [1, 2, 3, 4].map((j) => seriesWriter(round, seriesTemplate(base([b32(7)], j), k), { horizonMs: BigInt(HORIZON) }));
  return { round, writers, setClock: (t) => { clock = t; } };
};
const pass = (writers, at) => writers.reduce((n, w) => n + writeGuarded(w, at, Infinity), 0);

test('#5167 a pass writes the same rounds as before, in one commit instead of one per round', () => {
  // before: each writer's rounds opened outside any transaction
  const old = setup();
  const oc = countCommits(old.round.db);
  const firstOld = pass(old.writers, NOW);
  const firstOldCommits = oc.commits;
  const tickOld = []; for (let m = 1; m <= 10; m++) { const c0 = oc.commits; tickOld.push([pass(old.writers, NOW + m * 60000), oc.commits - c0]); }
  // after: the same passes inside writeInOneCommit
  const neu = setup();
  const nc = countCommits(neu.round.db);
  const firstNew = writeInOneCommit(neu.round.db, neu.writers, () => pass(neu.writers, NOW));
  const firstNewCommits = nc.commits;
  const tickNew = []; for (let m = 1; m <= 10; m++) { const c0 = nc.commits; tickNew.push([writeInOneCommit(neu.round.db, neu.writers, () => pass(neu.writers, NOW + m * 60000)), nc.commits - c0]); }
  const avgContractBytes = Math.round(neu.round.db.prepare('SELECT AVG(LENGTH(contract)) b FROM rounds').get().b);
  console.log(`  FACTS: ${JSON.stringify({ avgContractBytes, first: { rounds: firstOld, commitsBefore: firstOldCommits, commitsAfter: firstNewCommits },
    perMinute: { roundsBefore: tickOld.map((x) => x[0]), commitsBefore: tickOld.map((x) => x[1]), roundsAfter: tickNew.map((x) => x[0]), commitsAfter: tickNew.map((x) => x[1]) } })}`);
  assert.ok(firstOld > 400, `the first pass opens the 3 h of four series (${firstOld})`);
  assert.equal(firstNew, firstOld, 'the same rounds written');
  assert.equal(firstOldCommits, firstOld, 'before: one commit per round');
  assert.equal(firstNewCommits, 1, 'after: one commit for the pass');
  assert.deepEqual(tickNew.map((x) => x[0]), tickOld.map((x) => x[0]), 'the same rounds each minute');
  for (const [r, c] of tickOld) assert.equal(c, r, 'before: a commit per round each minute');
  for (const [r, c] of tickNew) assert.ok(r ? c === 1 : c <= 1, 'after: one commit a minute (an empty one writes no page)');
  // the stores hold the same rounds
  const ids = (round) => round.db.prepare('SELECT round_id FROM rounds ORDER BY round_id').all().map((r) => Buffer.from(r.round_id).toString('hex'));
  assert.deepEqual(ids(neu.round), ids(old.round));
});

test('#5167 every round starting within the horizon is in the store when the pass lands, at any minute of the day', () => {
  const { round, writers } = setup();
  for (const at of [NOW, NOW + 17 * 60000, NOW + 2 * H + 30000, NOW + 5 * H]) {
    writeInOneCommit(round.db, writers, () => pass(writers, at));
    for (const w of writers) {
      const want = seriesRoundsWithin(w.template, BigInt(at), BigInt(at) + BigInt(HORIZON));
      assert.ok(want.length > 100);
      for (const i of want) assert.ok(round.has(roundIdOf(seriesRound(w.template, i))), `round ${i} within the horizon at +${(at - NOW) / 60000} min is stored`);
    }
  }
});

test('#5167 a pass that does not land is forgotten: nothing is taken for written, and the next pass writes it', () => {
  const { round, writers } = setup();
  const said = [];
  // the commit refused after every round was opened (a full disk, a busy store)
  const out = writeInOneCommit(round.db, writers, () => { const n = pass(writers, NOW); assert.ok(n > 0); throw new Error('database or disk is full'); }, (l) => said.push(l));
  assert.equal(out, null);
  assert.match(said[0], /^\[series\] the writer's pass was not kept \(asked again next pass\): database or disk is full/);
  assert.equal(round.db.prepare('SELECT COUNT(*) n FROM rounds').get().n, 0, 'nothing of the pass is in the store');
  assert.ok(writers.every((w) => w.summary(NOW).written === 0), 'and no writer remembers a round as written');
  const again = writeInOneCommit(round.db, writers, () => pass(writers, NOW));
  assert.ok(again > 400);
  assert.equal(round.db.prepare('SELECT COUNT(*) n FROM rounds').get().n, again, 'the next pass writes every round');
});

test('#5167 a pass inside a caller\'s open transaction joins it', () => {
  const { round, writers } = setup();
  round.db.exec('BEGIN');
  const n = writeInOneCommit(round.db, writers, () => pass(writers, NOW));
  assert.ok(round.db.isTransaction, 'the caller\'s transaction is still open');
  round.db.exec('COMMIT');
  assert.equal(round.db.prepare('SELECT COUNT(*) n FROM rounds').get().n, n);
});

test('#5167 review: the 2nd of 3 series throws after writing - its rows of the pass are undone, the others land in the one commit', () => {
  const { round, writers } = setup();
  const three = writers.slice(0, 3);
  const nc = countCommits(round.db);
  const said = [];
  const count = () => round.db.prepare('SELECT COUNT(*) n FROM rounds').get().n;
  const written = new Map();
  const out = writeInOneCommit(round.db, three, () => eachSeriesApart(round.db, three, (w) => {
    const n = writeGuarded(w, NOW, Infinity);
    written.set(w, n);
    // its assignment half done: one more row of it (as a write-in's UPDATE/INSERT would be), then a throw
    if (w === three[1]) { round.db.prepare('UPDATE rounds SET state = state WHERE round_id = ?').run(roundIdOf(seriesRound(w.template, seriesRoundsWithin(w.template, BigInt(NOW), BigInt(NOW) + BigInt(HORIZON))[0]))); throw new Error('assignment failed half-way'); }
  }, (l) => said.push(l)));
  assert.equal(out, 1, 'one series threw');
  assert.equal(nc.commits, 1, 'the pass is still one commit');
  assert.match(said[0], /: this pass undone for it \(asked again next pass\): assignment failed half-way/);
  const ids = (w) => seriesRoundsWithin(w.template, BigInt(NOW), BigInt(NOW) + BigInt(HORIZON)).map((i) => roundIdOf(seriesRound(w.template, i)));
  assert.ok(written.get(three[1]) > 100, 'the 2nd series wrote rows before it threw');
  assert.ok(ids(three[1]).every((id) => !round.has(id)), 'none of the 2nd series\' rows is in the store');
  assert.equal(three[1].summary(NOW).written, 0, 'and its writer remembers none as written');
  for (const w of [three[0], three[2]]) assert.ok(ids(w).every((id) => round.has(id)), 'the 1st and 3rd series\' rows landed');
  assert.equal(count(), written.get(three[0]) + written.get(three[2]));
  // the next pass writes the 2nd series' rounds
  writeInOneCommit(round.db, three, () => eachSeriesApart(round.db, three, (w) => writeGuarded(w, NOW, Infinity)));
  assert.ok(ids(three[1]).every((id) => round.has(id)), 'the next pass writes them');
});
