// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91 longrun-client-1: A BROWSER THAT PLAYS FOR WEEKS. Every round this browser stakes in leaves a collect record
// (arena.collect.<round>.<seed16>: the whole round contract, the invite, the seat list, the lock) and it is never removed -
// not when it is done (collected, wallet read empty, hours old), not by tidyStorage under pressure (it frees wallet
// databases only). After enough rounds the 5,000,000 characters a browser gives are full of done records; the page's own
// storage-full handler (ARENA_TIDY_STORAGE(800000), wired through onStorageFull) frees nothing, and the next stake's
// collect record is refused: its stake is locked in the federation while the page keeps nothing to collect it with.
// SAFE BEHAVIOUR: done records of long-finished rounds go (or are compacted) when room is needed, so a new round's record
// is kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const QUOTA = 5000000;
function quotaStorage() {
  const m = new Map(); let used = 0, keys = null;
  return {
    get length() { return m.size; }, key: (i) => (keys ??= [...m.keys()])[i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, v) { v = String(v); const was = m.has(k) ? k.length + m.get(k).length : 0; const now = k.length + v.length;
      if (used - was + now > QUOTA) { const e = new Error("Setting the value of '" + k + "' exceeded the quota."); e.name = 'QuotaExceededError'; throw e; }
      if (!m.has(k)) keys = null; m.set(k, v); used += now - was; },
    removeItem(k) { if (m.has(k)) { used -= k.length + m.get(k).length; m.delete(k); keys = null; } },
    get used() { return used; },
  };
}
const b32 = (n) => new Uint8Array(32).fill(n);
const t0 = BigInt(Date.now());
const roundN = (i) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: t0 + MIN_ENTRY_WINDOW_MS + BigInt(i) * 900000n, entryCloseMs: t0 + MIN_ENTRY_WINDOW_MS + BigInt(i) * 900000n + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://relay.example/arena'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: t0 - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: Array.from({ length: 7 }, (_, k) => b32(0x31 + k)),
});
const INVITE = 'fed11qgqzc2nhwden5te0vejkg6tdd9h8gepwvejkg6tdd9h8garhduhx6at5d9h8jmn9wshxxmmd9uqqzgxg6s3evnr6m9zdxr6hxkdkukexpcs3mn7mj3g5pc5dfh63l4tj6g9zk4er';
const NODES = Array.from({ length: 16 }, (_, k) => `https://seats.example.net/arena-seat-${k + 1}`);
const seed = b32(0x51);

test('q91-1 done collect records of rounds weeks old are never pruned: the storage fills and a new stake\'s collect record is refused', () => {
  const st = quotaStorage();
  const later = Date.now() + 7 * 86400000;   // a week on: every record below is done and old
  // the page's own storage-full relief (index.html: onStorageFull(() => ARENA_TIDY_STORAGE(800000)))
  PL.onStorageFull(() => { PL.packWallets(st); PL.tidyStorage(st, { seeds: [toHex(seed)], current: toHex(seed), federations: [toHex(TEST_FEDERATION_ID)], now: () => later, pressureChars: 800000, archive: () => {} }); });
  let played = 0, perRecord = 0;
  for (let i = 0; i < 20000; i++) {
    const r = roundN(i); const rid = toHex(roundId(r));
    const before = st.used;
    if (!PL.saveCollect(st, { roundIdHex: rid, round: r, invite: INVITE, nodes: NODES, seed })) break;
    PL.markCollectDone(st, rid, { tabMsat: '0', paidMsat: '0' }, seed);
    if (!perRecord) perRecord = st.used - before;
    played++;
  }
  // the next round, after all those finished ones were collected long ago
  const fresh = roundN(99999);
  const kept = PL.saveCollect(st, { roundIdHex: toHex(roundId(fresh)), round: fresh, invite: INVITE, nodes: NODES, seed });
  const doneLeft = [...Array(st.length).keys()].map((i) => st.key(i)).filter((k) => k.startsWith('arena.collect.')).length;
  console.log('  FACTS q91-1:', JSON.stringify({ charsPerRecord: perRecord, roundsUntilFull: played, daysAt96PerDay: +(played / 96).toFixed(1), doneRecordsLeft: doneLeft, used: st.used, newRecordKept: kept }));
  PL.onStorageFull(null);
  assert.equal(kept, true, `after ${played} finished rounds (~${(played / 96).toFixed(1)} days of 15-min windows) the done records fill the browser; tidy frees none and a new stake's collect record is refused`);
});
