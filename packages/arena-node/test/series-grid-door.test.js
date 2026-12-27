// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POST /series (2026-10-12: "Replace the 450 round posts with one post per table"): a seat takes a grid
// series line - funded by its series id, held to the grid rule - writes its rounds as any series', keeps the line beside its
// store and holds it again after a restart. Not a day series, not a grid short of its 45 min lead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { seriesLineOf, parseSeriesLine } from '../src/series-line.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const START = BigInt(NOW) + 3600000n + 123n;
const gridOf = (nodes, over = {}) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS, randomnessRule: 'bitcoin-block-hash',
  startTimeMs: START, entryCloseMs: START + 80000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 100000n,
  bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
  seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 225, ...over,
});

test('a grid series line is taken once per table, funded by its id, written, kept and held again after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-door-'));
  const db = join(dir, 'node.db'), gridFile = join(dir, 'node.db.grid-series');
  const named = new Set();
  const funded = ({ kind, contract }) => (kind === 'series' ? named.has(toHex(contract.seriesIdBytes)) : true);
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const t = gridOf(nodes), line = seriesLineOf(t, encodeRoundContract);
  assert.match(line, / grid period=8000 count=225$/);
  assert.equal(toHex(seriesId(parseSeriesLine(line))), toHex(seriesId(t)), 'the line reads back as the same series');
  let blind = null, daylong = null;
  const s = await serve(openStore(db), { plugins: HOSTED, port: 0, funded, roundClock: () => NOW, gridSeriesFile: gridFile });
  try {
    const url = `http://127.0.0.1:${s.port}`;
    const post = (body) => fetch(`${url}/series`, { method: 'POST', body });
    // NOT FUNDED: nobody named its id
    const r0 = await post(line);
    assert.equal(r0.status, 402);
    assert.match(await r0.text(), /series nobody has funded/);
    named.add(toHex(seriesId(t)));
    const r1 = await post(line);
    assert.equal(r1.status, 200, await r1.clone().text());
    assert.deepEqual(await r1.json(), { ok: true, series: toHex(seriesId(t)), rounds: 225, held: false });
    const r2 = await post(line);
    assert.equal((await r2.json()).held, true, 'the same line again: held, not taken twice');
    // NOT A DAY SERIES, NOT A GRID SHORT OF ITS LEAD, NOT A LINE
    const day = await post(seriesLineOf({ ...t, seriesGrid: undefined }, encodeRoundContract));
    assert.equal(day.status, 400);
    const short = gridOf(nodes, { committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS + 1n });
    named.add(toHex(seriesId(short)));
    const r3 = await post(seriesLineOf(short, encodeRoundContract));
    assert.equal(r3.status, 409);
    assert.match(await r3.text(), /a grid needs 2700000 ms \(45 min\)/);
    assert.equal((await post('zz')).status, 400);
    // ITS ROUNDS ARE WRITTEN BY THE SERIES WRITER: the derived ids, listed
    await new Promise((r) => setTimeout(r, 300));
    const rows = (await (await fetch(`${url}/rounds?ahead=${2 * 3600000}`)).json()).rounds;
    const listed = new Set(rows.map((r) => r.id));
    assert.ok(listed.has(toHex(roundId(seriesRound(t, 0)))), 'round 0 listed');
    // round 224 is past the bounded listing window since #2790 (per series the next 72); it is written and kept (#2915)
    assert.ok(s.round.get(Buffer.from(roundId(seriesRound(t, 224)))), 'round 224 written');
    // AND WHAT A PLAYER IS WARNED OF: nothing for these rules; nextblock's own "exposure ignored" for a grid whose
    // exposure reference is 0 - the game's plugin's word, beside the signed row
    assert.deepEqual(rows.find((r) => r.id === toHex(roundId(seriesRound(t, 0)))).warnings, []);
    blind = gridOf(nodes, { exposureReference: 0, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS - 7n });
    named.add(toHex(seriesId(blind)));
    assert.equal((await post(seriesLineOf(blind, encodeRoundContract))).status, 200);
    // A 24 h GRID (2026-10-12): 10,800 slots taken, its rounds written 3 h ahead, not all 10,800
    daylong = gridOf(nodes, { seriesCount: 10800, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS - 9n });
    named.add(toHex(seriesId(daylong)));
    { const r = await post(seriesLineOf(daylong, encodeRoundContract)); assert.equal(r.status, 200, await r.clone().text()); }
    let dayWritten = 0;
    for (let i = 0; i < 40 && dayWritten < 1; i++) { await new Promise((r) => setTimeout(r, 250));
      dayWritten = ((await (await fetch(`${url}/series`)).json()).series.find((x) => x.series === toHex(seriesId(daylong))) || {}).written || 0; }
    // NOW is START - 1 h - 123 ms: the 3 h ahead reach just short of 2 h into the grid - slots 0 .. 899
    assert.equal(dayWritten, 900, 'written 3 h ahead');
    // the second grid is written and kept; its rows come with the next listing window (#2790), which this test's frozen clock never
    // reaches - so the store is read, not the listing (#2915)
    let row2 = null;
    for (let i = 0; i < 40 && !row2; i++) { await new Promise((r) => setTimeout(r, 250)); row2 = s.round.get(Buffer.from(roundId(seriesRound(blind, 0)))); }
    assert.ok(row2, 'the second grid\'s round 0 written');
    // AND A POSTED ROUND OF IT PASSES THE SERIES CHECK AS DERIVED (this seat reaches no federation, so a paying round stops
    // there - after the series check), and is refused by it moved
    const ok = await fetch(`${url}/round`, { method: 'POST', body: encodeRoundContract(seriesRound(t, 3)) });
    assert.doesNotMatch(await ok.text(), /series round refused/);
    const moved = await fetch(`${url}/round`, { method: 'POST', body: encodeRoundContract({ ...seriesRound(t, 3), entryCloseMs: seriesRound(t, 3).entryCloseMs + 1n }) });
    assert.equal(moved.status, 409);
    assert.match(await moved.text(), /series round refused: round 3 of series .* opens and closes its entry/);
    assert.equal(readFileSync(gridFile, 'utf8'), line + '\n' + seriesLineOf(blind, encodeRoundContract) + '\n' + seriesLineOf(daylong, encodeRoundContract) + '\n', 'each kept once beside the store');
  } finally { await s.close(); }
  // A RESTART HOLDS IT AGAIN from the grid file
  const again = await serve(openStore(db), { plugins: HOSTED, port: 0, funded, roundClock: () => NOW, gridSeriesFile: gridFile });
  try {
    const held = (await (await fetch(`http://127.0.0.1:${again.port}/series`)).json()).series.map((x) => x.series);
    assert.deepEqual(held, [toHex(seriesId(t)), toHex(seriesId(blind)), toHex(seriesId(daylong))]);
    // ITS TEMPLATE, AS ITS LINE: what a page checks a series round with - the line hashes back to the id asked
    const tpl = await fetch(`http://127.0.0.1:${again.port}/series-template?id=${toHex(seriesId(t))}`);
    assert.equal(tpl.status, 200);
    const got = await tpl.text();
    assert.equal(got, line);
    assert.equal(toHex(seriesId(parseSeriesLine(got))), toHex(seriesId(t)));
    assert.equal((await fetch(`http://127.0.0.1:${again.port}/series-template?id=${'ab'.repeat(32)}`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${again.port}/series-template?id=zz`)).status, 400);
  } finally { await again.close(); }
});

// #1067: every seat that restarted a day after a grid's last entry refused its rounds at the settlement doors, with their locks standing
test('a grid past its day is not held after a restart, and its rounds still reach the settlement doors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-past-'));
  const db = join(dir, 'node.db'), gridFile = join(dir, 'node.db.grid-series');
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const t = gridOf(nodes), off = gridOf(nodes, { committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS - 11n });
  const held = toHex(roundId(seriesRound(t, 0))), dropped = toHex(roundId(seriesRound(off, 0)));
  const s = await serve(openStore(db), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: gridFile });
  try {
    const url = `http://127.0.0.1:${s.port}`;
    for (const x of [t, off]) assert.equal((await fetch(`${url}/series`, { method: 'POST', body: seriesLineOf(x, encodeRoundContract) })).status, 200);
    let ids = new Set();
    for (let i = 0; i < 40 && !(ids.has(held) && ids.has(dropped)); i++) {
      await new Promise((r) => setTimeout(r, 250));
      ids = new Set((await (await fetch(`${url}/rounds?ahead=${2 * 3600000}`)).json()).rounds.map((r) => r.id));
    }
    assert.ok(ids.has(held) && ids.has(dropped), 'round 0 of both written');
  } finally { await s.close(); }
  // A SERIES DROPPED AS OFF THE CHAIN IS NOT BROUGHT BACK BY THIS
  writeFileSync(`${gridFile}.off-chain`, `${toHex(seriesId(off))} dup\n`);
  const late = Number(START + 80000n + 224n * 8000n) + 2 * 86400000;
  const again = await serve(openStore(db), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => late, gridSeriesFile: gridFile });
  try {
    const url = `http://127.0.0.1:${again.port}`;
    assert.deepEqual((await (await fetch(`${url}/series`)).json()).series, [], 'not held');
    for (const door of [`settle-commit?round=${held}`, `settle-sends?round=${held}`]) {
      const r = await fetch(`${url}/${door}`, { method: 'POST', body: '[]' });
      assert.doesNotMatch(await r.text(), /no such series/, door);
    }
    assert.doesNotMatch(await (await fetch(`${url}/settle-sends?round=${held}`)).text(), /no such series/);
    assert.match(await (await fetch(`${url}/settle-commit?round=${dropped}`, { method: 'POST' })).text(), /settlement refused: that round names series .* no such series/);
    // NO OTHER DOOR: a round of it takes nothing
    const posted = await fetch(`${url}/round`, { method: 'POST', body: encodeRoundContract(seriesRound(t, 3)) });
    assert.equal(posted.status, 409);
    assert.match(await posted.text(), /no such series/);
  } finally { await again.close(); }
});

// KANBAN #4189 / #4419 (2026-12-05): the 12-05 days were published at 11 (Next Block) and 3 (Up/Down) with 33 in force, and every seat already
// held them when the written-version floor was rolled. Ruling #4393 3: a round already held keeps its version - no cut-over height of its own.
// A seat that held the grid before the floor (no version known in force: no floor) holds it again after a restart onto the floor and lists
// its rounds; a seat that never held it refuses it as a new round (#4393 2, 4).
test('#4189 a grid written below the version in force and held before the floor is held again after a restart; a new seat refuses it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-door-4189-'));
  const db = join(dir, 'node.db'), gridFile = join(dir, 'node.db.grid-series');
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const t = gridOf(nodes, { protocolVersion: 11 }), line = seriesLineOf(t, encodeRoundContract);
  const IN_FORCE = 33;
  // BEFORE THE ROLL: no floor (8d40b8f36 had none) - taken and kept
  const before = await serve(openStore(db), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: gridFile, inForceAt: () => null });
  let took;
  try { const r = await fetch(`http://127.0.0.1:${before.port}/series`, { method: 'POST', body: line }); took = { status: r.status, body: await r.text() }; } finally { await before.close(); }
  // AFTER THE ROLL: the floor reads 33 at its census height
  const after = await serve(openStore(db), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: gridFile, inForceAt: () => IN_FORCE });
  let held, round0;
  try {
    held = (await (await fetch(`http://127.0.0.1:${after.port}/series`)).json()).series.map((x) => x.series);
    for (let i = 0; i < 40 && !round0; i++) { await new Promise((r) => setTimeout(r, 250)); round0 = after.round.get(Buffer.from(roundId(seriesRound(t, 0)))); }
  } finally { await after.close(); }
  // A SEAT THAT NEVER HELD IT
  const fresh = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: join(dir, 'fresh.grid-series'), inForceAt: () => IN_FORCE });
  let refused;
  try { const r = await fetch(`http://127.0.0.1:${fresh.port}/series`, { method: 'POST', body: line }); refused = { status: r.status, body: await r.text() }; } finally { await fresh.close(); }
  console.log('  MEASURED #4189 held:', JSON.stringify({ took: took.status, heldAfterRestart: held.includes(toHex(seriesId(t))), round0: !!round0, fresh: refused }));
  assert.equal(took.status, 200, took.body);
  assert.ok(held.includes(toHex(seriesId(t))), 'a grid held before the floor was dropped at the restart onto it');
  assert.ok(round0, 'its rounds are not written after the restart');
  assert.equal(refused.status, 409);
  assert.match(refused.body, /round written at version 11, the version in force at its census height is 33/);
});

// kanban #7173: every time of a series is a date (at most 8.64e15 ms), checked before it is held or kept; a line of the grid file that is
// not taken is left where it is and the others are held
test('#7173 a grid whose times are no date is refused and kept nowhere; such a line on disk is passed over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-nodate-'));
  const db = join(dir, 'node.db'), gridFile = join(dir, 'node.db.grid-series');
  const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  const nodes = [probe.round.pubkey, b32(8)]; await probe.close();
  const FAR = 9000000000000000n;
  const honest = gridOf(nodes);
  const farStart = gridOf(nodes, { startTimeMs: FAR, entryCloseMs: FAR + 80000n });
  const farClose = gridOf(nodes, { entryCloseMs: FAR });
  const lineOf = (t) => seriesLineOf(t, encodeRoundContract);
  const opts = { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, gridSeriesFile: gridFile };
  const held = async (s) => (await (await fetch(`http://127.0.0.1:${s.port}/series`)).json()).series.map((x) => x.series);
  const s = await serve(openStore(db), opts);
  try {
    const post = (t) => fetch(`http://127.0.0.1:${s.port}/series`, { method: 'POST', body: lineOf(t) });
    for (const t of [farStart, farClose]) {
      const r = await post(t);
      assert.equal(r.status, 409);
      assert.match(await r.text(), /after the last instant a date holds/);
    }
    assert.equal((await post(honest)).status, 200);
    assert.deepEqual(await held(s), [toHex(seriesId(honest))], 'only the honest grid is held');
  } finally { await s.close(); }
  assert.equal(readFileSync(gridFile, 'utf8').trim().split('\n').length, 1, 'only the honest line is kept on disk');
  // what an earlier node kept, and a line the read-back cannot reckon with (no round count)
  const day = seriesLineOf({ ...honest, seriesGrid: undefined, seriesPeriodMs: undefined, seriesCount: undefined }, encodeRoundContract);
  const before = `${lineOf(farStart)}\n${day}\n${lineOf(farClose)}\n${readFileSync(gridFile, 'utf8')}`;
  writeFileSync(gridFile, before);
  const again = await serve(openStore(db), opts);
  try {
    assert.deepEqual(await held(again), [toHex(seriesId(honest))], 'the honest grid is held again');
  } finally { await again.close(); }
  assert.equal(readFileSync(gridFile, 'utf8'), before, 'the lines stay in the file');
});
