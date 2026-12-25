// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE TOP OF A GAME VERSION FOR THE DUTY AND THE SEAT'S FLOOR (kanban #5937, measured 2026-12-19): Rock Paper Scissors v19 is pinned at 40
// (apps.lock protocolMost) and its client reads 41. The duty capped the day grid at min(pin, client) = 40 (duty-poster.js mostOfGame), the
// seat's written-version floor asked the client's most alone (client-reads.js gameMostOf = 41), and with 41 in force every seat refused the
// grid's free line: "round written at version 40, the version in force at its census height is 41". Both sides now read one function
// (game-protocol-most.js mostOfGame, the lower of the two), so a grid the duty writes passes the floor of a seat hosting the same game.
// WHY THE PAID LINE WAS TAKEN: not by the floor - the floor judges both lines alike (test 3). A paid series is funded by its operator's
// naming and taken at its first push, minutes after it is posted, when the seat has not read the census at the grid's new height yet (no
// version known in force: no floor), and a series held keeps its version. A free series is never funded by naming (funding.js) and is taken
// only once its publication is confirmed, when the floor reads the version in force (test 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { hostedPlugins } from '../src/plugins.js';
import { operatorFunding } from '../src/funding.js';
import { seriesLineOf } from '../src/series-line.js';
import { gameMostOf, clientRangeOf } from '../src/client-reads.js';
import { mostOfGame, protocolMostOf } from '../src/game-protocol-most.js';
import { mostOfGame as dutyMostOfGame, raiseToInForce } from '../src/duty-poster.js';
import { writtenVersionRefusal } from '../../arena-protocol/src/version-in-force.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seriesId, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const b32 = (n) => new Uint8Array(32).fill(n);
const lib = (list) => `const PROTOCOL_VERSION = 1;\nconst SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([${list.join(', ')}]);\n`;
const TO41 = ['PROTOCOL_VERSION', 2, 38, 40, 41], TO42 = [...TO41, 42];

/** The hosted games of a test seat with Next Block's entry given a pin (`most`, null: none named) and a pinned client reading `list`. */
function hostedWith({ most, list }) {
  const dir = mkdtempSync(join(tmpdir(), 'game-most-5937-'));
  const s = Buffer.from(lib(list)); writeFileSync(join(dir, 'a.js'), s);
  const html = Buffer.from(`<!doctype html><script src="/asset/${sha(s)}"></script>`); writeFileSync(join(dir, 'client.html'), html);
  const base = hostedPlugins(HOSTED);
  const out = new Map(base);
  const key = toHex(NEXTBLOCK_GAME_ID), e = base.get(key);
  const { maxProtocolVersion: _m, ...manifest } = e.manifest; void _m;
  const entry = { ...e, manifest: { ...manifest, clients: [fromHex(sha(html))], ...(most === null ? {} : { maxProtocolVersion: most }) },
    clientUrls: [pathToFileURL(join(dir, 'client.html')).href], assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js', hash: sha(s) }] };
  out.set(key, entry);
  return { hosted: out, entry };
}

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
const post = async (seat, line) => { const r = await fetch(`http://127.0.0.1:${seat.port}/series`, { method: 'POST', body: line }); return { status: r.status, body: (await r.text()).trim() }; };
const nodesOf = async () => { const probe = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true }); const n = [probe.round.pubkey, b32(8)]; await probe.close(); return n; };
/** The version the duty writes a grid at: its template's, raised to the version in force, never past the game's top (duty-poster.js). */
const dutyWrites = (entry, inForce, template = 40) => raiseToInForce({ written: template, inForce,
  most: dutyMostOfGame(protocolMostOf(entry.manifest), clientRangeOf(entry).most), required: 40 }).version;

test('#5937 one function: the duty\'s cap and the seat\'s top are game-protocol-most.js mostOfGame, the lower of pin and client', () => {
  assert.equal(dutyMostOfGame, mostOfGame, 'duty-poster.js exports the same function');
  const pinBelow = hostedWith({ most: 40, list: TO41 }).entry;
  assert.equal(clientRangeOf(pinBelow).most, 41);
  assert.equal(protocolMostOf(pinBelow.manifest), 40);
  assert.equal(gameMostOf(pinBelow), 40, 'before: 41, the client\'s alone');
  assert.equal(gameMostOf(hostedWith({ most: 40, list: TO42 }).entry), 40);
  assert.equal(gameMostOf(hostedWith({ most: null, list: TO41 }).entry), 41, 'no pin: the client\'s');
  assert.equal(gameMostOf(hostedWith({ most: 42, list: TO41 }).entry), 41, 'a pin above the client: the client\'s');
  assert.equal(gameMostOf({ manifest: { gameName: 'g', version: 1, maxProtocolVersion: 40 } }), 40, 'no client read: the manifest\'s');
  assert.equal(gameMostOf(null), null);
});

test('#5937 a grid the duty writes for pin 40 / client 41 passes the seat\'s floor with 41 and with 42 in force', () => {
  for (const list of [TO41, TO42]) {
    const { entry } = hostedWith({ most: 40, list });
    for (const inForce of [41, 42]) {
      const written = dutyWrites(entry, inForce);
      assert.equal(written, 40, `the duty holds the grid at the game's top with ${inForce} in force`);
      for (const series of [true, false])
        assert.equal(writtenVersionRefusal({ written, inForce, series, inForceBefore: series ? inForce : null, gameMost: gameMostOf(entry) }), null, `in force ${inForce}, series ${series}`);
      // before the fix the floor's top was the client's most alone
      const before = writtenVersionRefusal({ written, inForce, series: true, inForceBefore: inForce, gameMost: clientRangeOf(entry).most });
      if (clientRangeOf(entry).most >= inForce) assert.match(before, /round written at version 40, the version in force at its census height is 4[12]/);
    }
  }
  // and the floor still holds a round under the game's top
  const { entry } = hostedWith({ most: 40, list: TO41 });
  assert.match(writtenVersionRefusal({ written: 39, inForce: 41, gameMost: gameMostOf(entry) }), /round written at version 39/);
});

test('#5937 at the seat\'s door: the duty\'s free and paid grid lines for pin 40 / client 41 are both taken with 41 and 42 in force', async () => {
  const nodes = await nodesOf();
  for (const inForce of [41, 42]) {
    const { hosted, entry } = hostedWith({ most: 40, list: TO41 });
    const v = dutyWrites(entry, inForce);
    const seat = await serve(openStore(':memory:'), { plugins: hosted, port: 0, funded: () => true, roundClock: () => NOW, inForceAt: () => inForce });
    let free, paid, under;
    try {
      free = await post(seat, seriesLineOf(gridOf(nodes, { protocolVersion: v, stakeMsat: 0n }), encodeRoundContract));
      paid = await post(seat, seriesLineOf(gridOf(nodes, { protocolVersion: v }), encodeRoundContract));
      under = await post(seat, seriesLineOf(gridOf(nodes, { protocolVersion: 39, censusRoot: b32(3) }), encodeRoundContract));
    } finally { await seat.close(); }
    console.log(`  MEASURED #5937 in force ${inForce}, written ${v}:`, JSON.stringify({ free: free.status, paid: paid.status, under: under.status }));
    assert.equal(free.status, 200, free.body);
    assert.equal(paid.status, 200, paid.body);
    assert.equal(under.status, 409, 'a grid under the game\'s top is still refused');
    assert.match(under.body, /round written at version 39, the version in force at its census height is 4[12]/);
  }
});

test('#5937 the floor does not tell a free line from a paid one: with the client\'s most alone as the top (41) both are refused alike', async () => {
  const nodes = await nodesOf();
  const { hosted } = hostedWith({ most: null, list: TO41 });   // no pin: the top is the client's 41, as the seat's floor read it before the fix
  const seat = await serve(openStore(':memory:'), { plugins: hosted, port: 0, funded: () => true, roundClock: () => NOW, inForceAt: () => 41 });
  let free, paid;
  try {
    free = await post(seat, seriesLineOf(gridOf(nodes, { protocolVersion: 40, stakeMsat: 0n }), encodeRoundContract));
    paid = await post(seat, seriesLineOf(gridOf(nodes, { protocolVersion: 40 }), encodeRoundContract));
  } finally { await seat.close(); }
  for (const r of [free, paid]) { assert.equal(r.status, 409, r.body); assert.match(r.body, /round written at version 40, the version in force at its census height is 41/); }
});

test('#5937 why the paid line was taken live: named funded and pushed before the seat knows the version in force, it is held; the free line is not', async () => {
  const nodes = await nodesOf();
  const { hosted } = hostedWith({ most: null, list: TO41 });   // the top as the floor read it before the fix: 41
  const freeT = gridOf(nodes, { protocolVersion: 40, stakeMsat: 0n }), paidT = gridOf(nodes, { protocolVersion: 40 });
  const freeLine = seriesLineOf(freeT, encodeRoundContract), paidLine = seriesLineOf(paidT, encodeRoundContract);
  let known = null;   // the version in force at the grid's census height, as this seat reads it: not yet, then 41
  const seat = await serve(openStore(':memory:'), { plugins: hosted, port: 0, roundClock: () => NOW, inForceAt: () => known,
    funded: operatorFunding({ named: () => [toHex(seriesId(paidT))] }) });
  let first, later;
  try {
    first = { free: await post(seat, freeLine), paid: await post(seat, paidLine) };
    known = 41;
    later = { free: await post(seat, freeLine), paid: await post(seat, paidLine) };
  } finally { await seat.close(); }
  console.log('  MEASURED #5937 first push / later push:', JSON.stringify({ first: { free: first.free.status, paid: first.paid.status }, later: { free: later.free.status, paid: later.paid.status } }));
  assert.equal(first.paid.status, 200, first.paid.body);
  assert.equal(first.free.status, 402, 'a free series is not funded by naming: it waits for its confirmed publication');
  assert.equal(later.paid.status, 200, 'held: a series held keeps its version');
  assert.match(later.paid.body, /"held":true/);
  assert.equal(later.free.status, 409, later.free.body);
  assert.match(later.free.body, /round written at version 40, the version in force at its census height is 41/);
});
