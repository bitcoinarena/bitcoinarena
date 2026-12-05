// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4237 follow-up, ruling #4430 (comment 13105): a reorg past the beacon draws a round again on another block. A round that
// took entries keeps the seating certified then (seating-agent keepCertOnce, #2083) - and its committee is EVERY member of that
// certificate, not its overlap with the new draw. Before: Roster.#committeeFor filtered the held seated by the new draw - 3 of 7 in
// the audit's test, below threshold: the round could never settle. A member whose bond the reorg took is not in the census and does not
// count (below threshold the round is VOID, as any committee that cannot sign).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Roster } from '../src/roster.js';
import { drawCommittee } from '../../arena-protocol/src/sortition.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const GAME = b32(0x5a);
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7,
  gameId: GAME, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 36,
};
const entry = (n) => ({ pubkey: b32(0x10 + n), txid: b32(0x60 + n), vout: 0, bondSats: 50000n, height: 1, roles: ['game', 'settlement'], hostedGames: [GAME], spent: false, advert: { endpoint: `http://seat-${n}` } });
const ENTRIES = Array.from({ length: 20 }, (_, i) => entry(i + 1));
const SEED_A = b32(0x41), SEED_B = b32(0x42);   // the beacon before and after the reorg
const RID = b32(0x77);

function rosterOver({ entries, seed, seated }) {
  const r = new Roster({ contractOf: () => contract, get: () => null }, { seatedFor: () => seated });
  r.censusFor = () => ({ ok: true, entries, root: b32(3), excluded: [], unchecked: 0 });
  r.seedFor = () => ({ ok: true, seed });
  return r;
}
const keysOf = (list) => list.map((e) => toHex(e.pubkey));
// the seating the old branch's draw certified: its first seven
const heldSeated = keysOf(drawCommittee({ entries: ENTRIES, contract, role: 'settlement', committeeSeed: SEED_A }).slice(0, 7));

test('control: no reorg - the committee is the held seating, in the draw\'s order', () => {
  const c = rosterOver({ entries: ENTRIES, seed: SEED_A, seated: heldSeated }).committeeFor(RID, 'settlement');
  assert.equal(c.ok, true, c.why);
  assert.deepEqual(keysOf(c.committee), heldSeated);
});

test('ruling #4430: after a reorg past the beacon, a round that took entries is settled by the WHOLE held seating, not its overlap with the new draw', () => {
  const drawnB = new Set(keysOf(drawCommittee({ entries: ENTRIES, contract, role: 'settlement', committeeSeed: SEED_B })));
  const overlap = heldSeated.filter((k) => drawnB.has(k)).length;
  assert.ok(overlap < 7, 'the fixture: the new draw differs from the held seating');
  const c = rosterOver({ entries: ENTRIES, seed: SEED_B, seated: heldSeated }).committeeFor(RID, 'settlement');
  console.log(`  FACTS: held seating 7, of them in the new draw ${overlap}; committee ${c.committee && c.committee.length}`);
  assert.equal(c.ok, true, c.why);
  assert.equal(c.committee.length, 7, `the committee is the overlap (${c.committee.length} of 7) - below threshold, the round never settles`);
  assert.deepEqual(new Set(keysOf(c.committee)), new Set(heldSeated), 'every member of the held certificate, nobody else');
  assert.ok(c.committee.every((e) => e.advert && e.advert.endpoint), 'each member with its census entry (its endpoint)');
});

test('ruling #4430 (3): a held member whose bond the reorg took is not in the census and does not count', () => {
  const gone = new Set(heldSeated.slice(0, 4));
  const entries = ENTRIES.filter((e) => !gone.has(toHex(e.pubkey)));
  const c = rosterOver({ entries, seed: SEED_B, seated: heldSeated }).committeeFor(RID, 'settlement');
  assert.equal(c.ok, true, c.why);
  assert.deepEqual(new Set(keysOf(c.committee)), new Set(heldSeated.slice(4)), 'three of seven remain: below threshold (5) - VOID as any committee that cannot sign');
});
