// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4198 (ruling #4444): a done collect record of a round past 72 h shrinks to a tombstone with a history summary; one a kept lock,
// an orphan lock or a lock wallet still names stays whole; a tombstone is done for every reader and never collected again.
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

function mem() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, m };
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
const seed = b32(0x51);
const later = () => Date.now() + 4 * 86400000;
const keep = (st, i, done = { payout: 'collected 978000 msat', stake: null, tabMsat: '0' }) => {
  const r = roundN(i); const rid = toHex(roundId(r));
  assert.equal(PL.saveCollect(st, { roundIdHex: rid, round: r, invite: 'fed11x', nodes: ['https://s.example'], seed }), true);
  if (done) PL.markCollectDone(st, rid, done, seed);
  return { rid, key: `arena.collect.${rid}.${toHex(seed).slice(0, 16)}` };
};

test('#4198 a done record past 72 h becomes a small tombstone, done for every reader, never collected again', () => {
  const st = mem();
  const a = keep(st, 1), open = keep(st, 2, null);
  const big = st.getItem(a.key).length;
  // inside the 72 h: kept whole
  assert.equal(PL.compactDoneCollects(st, { now: () => Date.now() + 3600000 }).compacted, 0);
  PL.tidyStorage(st, { seeds: [toHex(seed)], current: toHex(seed), federations: [toHex(TEST_FEDERATION_ID)], now: later });
  const t = JSON.parse(st.getItem(a.key));
  assert.equal(t.t, 1); assert.ok(st.getItem(a.key).length < 200 && big > 1000, `${st.getItem(a.key).length} < 200, was ${big}`);
  assert.deepEqual(t.s, { g: toHex(NEXTBLOCK_GAME_ID).slice(0, 16), st: '100000', e: Number(roundN(1).entryCloseMs), o: 'collected', p: '978000' });
  assert.equal(JSON.parse(st.getItem(open.key)).t, undefined, 'an open record is never compacted');
  const saved = PL.savedCollects(st, { seed });
  const tomb = saved.find((r) => r.roundIdHex === a.rid);
  assert.ok(tomb && tomb.tomb && tomb.done && tomb.done.tabMsat === '0' && tomb.summary.p === '978000');
  assert.equal(PL.savedCollects(st, { seed: b32(0x52) }).length, 0, 'another seed\'s query does not see it');
  const { collectable } = PL.recordsToCollect(st, { tabSeed: seed });
  assert.deepEqual(collectable.map((r) => r.roundIdHex), [open.rid], 'a tombstone is not collected');
  assert.equal(PL.reopenUncheckedDone(st), 0, 'a tombstone is not opened again');
  // a later save of the same round (the 24 h scan) keeps it done
  PL.saveCollect(st, { roundIdHex: a.rid, round: roundN(1), invite: 'fed11x', nodes: [], seed });
  assert.equal(JSON.parse(st.getItem(a.key)).done.tabMsat, '0');
});

test('#4198 a kept lock, an orphan lock or a lock wallet keeps the record whole; a committed lock re-read after done goes with it', () => {
  const st = mem();
  const a = keep(st, 1), b = keep(st, 2), c = keep(st, 3);
  st.setItem(`arena.lock.orphan.${a.rid}.0011223344556677.5`, '{}');
  st.setItem(`arena.lock.saved.${b.rid}.0011223344556677`, JSON.stringify({ v: 2, state: 'committed' }));
  st.setItem(`arena.lock.saved.${c.rid}.0011223344556677`, JSON.stringify({ v: 2, state: 'accepted' }));
  PL.compactDoneCollects(st, { now: later });
  for (const x of [a, b, c]) assert.equal(JSON.parse(st.getItem(x.key)).t, undefined);
  // b read again after its kept locks (#2451): its committed lock goes, then the record shrinks
  st.setItem(b.key, JSON.stringify({ ...JSON.parse(st.getItem(b.key)), doneKeptRechecked: Date.now() }));
  st.setItem(c.key, JSON.stringify({ ...JSON.parse(st.getItem(c.key)), doneKeptRechecked: Date.now() }));
  PL.compactDoneCollects(st, { now: later });
  assert.equal(st.getItem(`arena.lock.saved.${b.rid}.0011223344556677`), null);
  assert.equal(JSON.parse(st.getItem(b.key)).t, 1);
  assert.notEqual(st.getItem(`arena.lock.saved.${c.rid}.0011223344556677`), null, 'a lock not committed stays');
  assert.equal(JSON.parse(st.getItem(c.key)).t, undefined);
});
