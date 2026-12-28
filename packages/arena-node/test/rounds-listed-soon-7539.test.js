// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND THAT STARTS SOON IS LISTED AND STAYS LISTED (kanban #7539): after an answer that was still being built while its missing row was signed, at the turn of a window, and at the
// first look after a quiet spell - and the rows signed beside a window's build do not hold the loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { seriesTemplate, seriesIndexAt } from '../../arena-protocol/src/series.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const base = (nodes) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 4920,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes,
});

import { schnorr } from '@noble/curves/secp256k1.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const pageChecks = (body) => body.rounds.every((x) => schnorr.verify(fromHex(x.sig), lobbyListingId({ roundId: fromHex(x.id),
  nodePubkey: fromHex(body.node), nowMs: BigInt(body.nowMs), phase: x.phase, assignedHere: !!x.assignedHere,
  joined: Number(x.joined), playing: Number(x.playing) }), fromHex(body.node)));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (ms) => { for (const t = performance.now(); performance.now() - t < ms;); };

/** A seat with four series, its clock the test's; `ask(q)` a question nobody asked before, `same(q)` the very question again. */
async function seat(second = '?next=1') {
  const first = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, now: () => NOW });
  const nodes = [first.round.pubkey];
  await first.close();
  const k0 = seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1, series = [0, 1, 2, 3].map((j) => seriesTemplate(base(nodes), k0 + j));
  const w = { clock: NOW }; let others = 0;
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => w.clock, series });
  const same = async (q) => (await fetch(`http://127.0.0.1:${s.port}/rounds${q}&games=${toHex(NEXTBLOCK_GAME_ID)}`)).json();
  const ask = async (q) => (await fetch(`http://127.0.0.1:${s.port}/rounds${q}&games=${toHex(NEXTBLOCK_GAME_ID)},${String(++others).padStart(64, '0')}`)).json();
  const built = async (n) => { for (let i = 0; i < 160 && s.listingWindowsBuilt() < n; i++) await delay(250); assert.ok(s.listingWindowsBuilt() >= n, 'the next window was not built'); };
  // the first window holds every round that starts soon; the second only what the first was asked for: one round a series
  await ask(second);
  w.clock = NOW + 31000; await built(s.listingWindowsBuilt() + 1);
  w.clock = NOW + 45000; await delay(1500);
  return Object.assign(w, { s, ask, same, built, close: () => s.close() });
}
const SOON = '?ahead=840000';

test('#7539 a row signed while the answer without it is still being built is in the next answer to the same question', async () => {
  const w = await seat('?ahead=420000');
  try {
    // the answer takes longer than the tick and the signing: the loop is let go after each of its rows, and it has several
    const names = w.s.round.lobbyNames.bind(w.s.round);
    w.s.round.lobbyNames = (rid) => { busy(700); return names(rid); };
    const n = w.s.listingSignatures(), short = await w.same(SOON);
    assert.ok(w.s.listingSignatures() > n && short.rounds.length >= 4, `the case did not come about: ${w.s.listingSignatures() - n} signed while an answer of ${short.rounds.length} rows was built`);
    w.s.round.lobbyNames = names;
    await delay(1500);
    let next = await w.same(SOON);
    const all = await w.ask(SOON);
    assert.ok(short.rounds.length < all.rounds.length, 'the first answer lacked nothing');
    // a seat that needs over 800 ms to build the answer again hands out the kept one meanwhile and builds behind it, so ask until that is
    // done. Far below the 45 s for which an answer marked as current stands (the fault here)
    for (const stop = Date.now() + 10000; next.rounds.length < all.rounds.length && Date.now() < stop;) { await delay(200); next = await w.same(SOON); }
    assert.equal(next.rounds.length, all.rounds.length, `the short answer was given again: ${next.rounds.length} of ${all.rounds.length} rows`);
  } finally { await w.close(); }
});

test('#7539 rows first asked for after the next window was built are in it when it turns, and signed for its time', async () => {
  const w = await seat();
  try {
    const n = w.s.listingWindowsBuilt();
    await w.ask('?next=1');
    w.clock = NOW + 76000; await w.built(n + 1);
    await w.ask(SOON); await delay(2500);
    const before = await w.ask(SOON);
    w.clock = NOW + 90000; await delay(1100);
    const after = await w.ask('?ahead=825000');   // the same end as before
    assert.equal(after.nowMs, String(NOW + 90000), 'the window did not turn');
    const had = new Set(after.rounds.map((x) => x.id));
    assert.deepEqual(before.rounds.filter((x) => Number(x.endTimeMs ?? Date.parse(x.endTime)) > w.clock && !had.has(x.id)).map((x) => x.startTime), [], 'rows are gone at the turn');
    assert.ok(pageChecks(after), 'a row given to the built window does not check the page\'s way');
  } finally { await w.close(); }
});

test('#7539 and a row asked for right before the turn is signed after it without being asked for again', async () => {
  const w = await seat();
  try {
    const n = w.s.listingWindowsBuilt();
    await w.ask('?next=1');
    w.clock = NOW + 76000; await w.built(n + 1);
    const asking = w.ask(SOON); await asking; w.clock = NOW + 90000;
    await delay(3000);
    const after = await w.ask('?ahead=825000'); await delay(2500);
    const later = await w.ask('?ahead=825000');
    assert.equal(after.rounds.length, later.rounds.length, `at the first look ${after.rounds.length}, then ${later.rounds.length}`);
  } finally { await w.close(); }
});

test('#7539 the first look after a quiet spell shows every round that starts soon', async () => {
  const w = await seat();
  try {
    await w.ask('?next=1');
    w.clock = NOW + 600000;
    const look = await w.ask(SOON); await delay(2500);
    const later = await w.ask(SOON);
    assert.ok(later.rounds.length > 4);
    assert.equal(look.rounds.length, later.rounds.length, `at the first look ${look.rounds.length}, then ${later.rounds.length}`);
  } finally { await w.close(); }
});

test('#7539 rows that one question brings are prepared a few at a time: the loop is let go between them', async () => {
  const w = await seat();
  try {
    const players = w.s.round.playersOf.bind(w.s.round);
    await w.ask(SOON);                       // marks them; the tick prepares them, each row 25 ms here
    w.s.round.playersOf = (rid) => { busy(25); return players(rid); };
    let worst = 0, at = performance.now(), on = true;
    const watch = (async () => { while (on) { await new Promise((r) => setImmediate(r)); const now = performance.now(); worst = Math.max(worst, now - at); at = now; } })();
    const n = w.s.listingSignatures();
    for (let i = 0; i < 60 && w.s.listingSignatures() === n; i++) await delay(50);
    await delay(300); on = false; await watch;
    const rows = w.s.listingSignatures() - n;
    assert.ok(rows >= 8, `only ${rows} rows were signed: the case did not come about`);
    assert.ok(worst < 25 * rows / 2, `the loop stood ${Math.round(worst)} ms for ${rows} rows of 25 ms`);
  } finally { await w.close(); }
});
