// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5530: the presence book finds a series' first stored round by reading the rounds once. It decoded every one of them in one turn; a
// round whose series is kept already is now known by its bytes, so only the rows that can add a series are decoded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { seriesFirstRounds } from '../src/presence-book.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contract = (over) => encodeRoundContract({
  protocolVersion: 40, networkId: b32(0x4e), gameId: b32(0x21), configHash: b32(0x22), simCoreHash: b32(0x23), startTimeMs: 1000000n, entryCloseMs: 1045000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, slashMinimumServed: 20, slashRemainder: 'SPLIT',
  donationSetId: b32(0x24), censusHeight: 900000, censusConfirmations: 6, censusRoot: b32(0x25), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7, stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 9000,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [], ...over,
});
// the three shapes a series round's end takes: the series alone, with its creator, with its market kind too
const PLAIN = b32(0x61), NAMED = b32(0x62), KINDED = b32(0x63);
const SHAPES = [[PLAIN, {}], [NAMED, { creatorPubkey: b32(0x11) }], [KINDED, { creatorPubkey: b32(0x11), marketKind: 'book' }]];

test('#5530 a series\' first stored round is found, and only rows that can add a series are decoded', () => {
  const db = openStore();
  const ins = db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)');
  let n = 0;
  const add = (bytes) => { const id = new Uint8Array(32); new DataView(id.buffer).setUint32(0, ++n); ins.run(id, bytes); return toHex(id); };
  let decoded = 0;
  const of = seriesFirstRounds(db, { decode: (b) => { decoded++; return decodeRoundContract(b); } });
  const hex = (x) => { const got = of(toHex(x)); return got && toHex(got); };

  add(new Uint8Array([1, 2, 3]));                                          // no round, shorter than any series id's place
  const first = [];
  for (let i = 0; i < 20; i++) SHAPES.forEach(([seriesId, tail], s) => { const id = add(contract({ ...tail, seriesId, roundIndex: i })); if (i === 0) first[s] = id; });
  add(contract({}));                                                       // a round of no series
  assert.equal(hex(b32(0x7f)), null, 'a series not held: the whole table is read');
  assert.deepEqual(SHAPES.map(([sid]) => hex(sid)), first);
  assert.equal(decoded, 5, 'the junk, one round per series, the round of no series');

  // rows stored after that are read by the next ask that needs them; a kept series whose round ends in a new way is decoded and changes nothing
  add(contract({ seriesId: PLAIN, roundIndex: 20, marketKind: 'pool' }));
  const late = add(contract({ seriesId: b32(0x64), roundIndex: 0 }));
  add(contract({ seriesId: b32(0x64), roundIndex: 1 }));
  assert.equal(hex(b32(0x64)), late);
  assert.equal(decoded, 7);
  assert.equal(hex(PLAIN), first[0]);
});
