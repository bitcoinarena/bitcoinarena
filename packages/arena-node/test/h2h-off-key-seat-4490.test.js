// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4490 - wf1489 sm1-h2h-1208-2 (state audit, area h2h, rc2 3d60291f0): #4461 x HEAD-TO-HEAD SEATING - A LOCK TO ANOTHER CLAIM KEY THAN THE ROUND'S
// TAKES A SEAT OF A PAID HEAD-TO-HEAD TABLE AND IS PLAYED, WHILE THE SETTLEMENT SAYS IT IS NO ENTRY OF THE ROUND.
// Machines: SM-H2H seating (round.js seatedEntriesOf: the game's `players` lock-backed entries by lowest entry id) x the round's one key (#4461,
// settlement.js roundLockKeyOf / offRoundKey: a lock to another key than the lowest epoch's is "not in the game, not claimed, back at expiry",
// ruling #4472 3). Such a lock does reach a seat's lock set (the ruling's own words: "an old seat's door, or one before it heard of the first
// lock"; two pages that read /claim-key just before and just after key epoch 1 formed). #4461 filters it out of planOf only: seatedEntriesOf,
// #headToHeadClose and the match record still seat and play it. Three entries A (K0), B (K1), C (K0), ids A < B < C: the seats are {A, B} and C,
// a valid K0 player, is VOID; the settlement then leaves B out, so B's verdict (WIN or LOSS) is signed for an entry the round does not settle -
// B wins and is never paid (only his own stake back at expiry), or B loses and his stake is never claimed (a free option).
// Invariant (#1626, ruling #4472 3): an entry is seated and signed DELIVERED / FAILED in a paying head-to-head round only if it is in the settlement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { roundLockKeyOf, offRoundKey } from '../src/settlement.js';
import { hostedPlugins, pluginForRound } from '../src/plugins.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { contractFor } from './window-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { pointKey } from '../../arena-protocol/test/point-key-fixture.js';

const HOSTED_RPS = hostedPlugins([RPS], { log: () => {} });
const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = Date.UTC(2026, 11, 8);
const STAKE = 100000n;
const RID = b32(0x71);
const K0 = Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x33))]);   // key epoch 0
const K1 = Uint8Array.from([2, ...schnorr.getPublicKey(b32(0x34))]);   // key epoch 1 (formed after the round opened)
const NODES = [b32(8), b32(9)];
const fields = (msat, i, k) => ({ paymentImage: { kind: 'hash', bytes: '' }, amountMsat: String(msat), claimPk: toHex(k), refundPk: toHex(pointKey(0x02, 0x10 + i)), expiration: 1000 });
const A = { entryId: b32(0x61), pubkey: b32(0x41), key: K0 };
const B = { entryId: b32(0x62), pubkey: b32(0x42), key: K1 };
const C = { entryId: b32(0x63), pubkey: b32(0x43), key: K0 };
const ALL = [A, B, C];

function seat() {
  const round = new Round(openStore(':memory:'), () => NOW, { plugins: HOSTED_RPS });
  // a paying RPS round, open (its entry close ahead)
  const contract = { ...contractFor(NODES, 3000n, []), gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, stakeMsat: STAKE, nodes: NODES, minScore: 2, blockTicks: 600, startDeadlineTicks: 300,
    committeeTimeMs: BigInt(NOW - 60000), entryCloseMs: BigInt(NOW + 60000), startTimeMs: BigInt(NOW + 90000) };
  const encoded = encodeRoundContract(contract);
  round.get = (rid) => (toHex(rid) === toHex(RID) ? { contract: encoded, state: 0 } : null);
  const idx = (eid) => ALL.findIndex((e) => toHex(e.entryId) === toHex(eid));
  round.entriesOf = () => ALL.map((e) => ({ entryId: e.entryId, entry: { playerPubkey: e.pubkey } }));
  round.stakeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:0`, fields: fields(STAKE, i, ALL[i].key), verifiedMs: NOW - 5000 }; };
  round.feeLock = (eid) => { const i = idx(eid); return i < 0 ? null : { outpoint: `${toHex(b32(0x90 + i))}:1`, fields: fields(1000n, i, ALL[i].key), verifiedMs: NOW - 5000 }; };
  round.stakeSeen = (eid) => (idx(eid) < 0 ? null : { seenMs: NOW - 5000 });
  const dkg = { claimKeyEpoch: (_n, pk) => (toHex(pk) === toHex(K0) ? 0 : toHex(pk) === toHex(K1) ? 1 : null) };
  round.lockKeyOf = (rid) => roundLockKeyOf(round, rid, dkg, NODES);   // as server.js sets it (kanban #4490)
  return { round, dkg };
}

test('#1489 sm1-h2h-1208-2: a paid head-to-head round seats only entries whose locks name the round\'s one key (#4461 x #1626)', () => {
  const { round, dkg } = seat();
  const key = roundLockKeyOf(round, RID, dkg, NODES);
  assert.equal(toHex(key), toHex(K0), 'precondition: the round\'s key is the lowest epoch\'s, K0');
  { const g = pluginForRound(decodeRoundContract(new Uint8Array(round.get(RID).contract)), HOSTED_RPS); assert.ok(g.ok && g.headToHead, `precondition: RPS hosted: ${g.why}`); }
  const seated = round.seatedEntriesOf(RID, STAKE, { played: true });
  const name = (eid) => (toHex(eid) === toHex(A.entryId) ? 'A' : toHex(eid) === toHex(B.entryId) ? 'B' : 'C');
  const facts = seated.map(({ entryId }) => ({ entry: name(entryId), offKey: offRoundKey(round.stakeLock(entryId), key) }));
  console.log('  FACTS sm1-h2h-1208-2:', JSON.stringify({ roundKey: 'K0', seatedAndPlayed: facts }));
  assert.equal(seated.length, 2, 'precondition: two seats');
  assert.deepEqual(seated.map(({ entryId }) => name(entryId)), ['A', 'C'], 'the two K0 entries take the seats');
  assert.deepEqual(round.onKeyEntriesOf(RID).map(({ entryId }) => name(entryId)), ['A', 'C'], 'and only they are in the lock set view');
  for (const f of facts) assert.equal(f.offKey, false, `entry ${f.entry} is seated and played, but its lock names K1 - the settlement leaves it out (ruling #4472 3): its verdict is signed for an entry the round never settles, and the K0 player C is VOID`);
});
