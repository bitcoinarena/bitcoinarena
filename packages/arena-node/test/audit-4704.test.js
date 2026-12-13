// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4704 (wf20 c1-game-census #1) (malicious game author): a family's duty item tag is only 4 bytes (duty.js itemTag), and the "day's first
// confirmed posting" rule (presence-book.js dutyOf / earlierStanding, duty.js dutyPostingKey = slot:tag:kind) keys on that tag alone,
// across families. A game author grinds a game name (~2^29 sha256, minutes on one laptop) so one of its own family's day items has the same
// 4-byte tag as another listed family's day item. The honest duty node posts both families' days; when the author's family's posting
// confirms first, the OTHER family's day stops being a duty posting at every seat: none of its rounds proves an absence or a stall that day.
// SAFE: another family's posting never takes the place of this family's day posting (the ruling's "no family can mark another's rounds").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { publicationOutput } from '../../arena-protocol/src/publication.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { dutyMarkerOutput, dutyDrawOrder, daySlotOf, familyDayItems, itemTag } from '../../arena-protocol/src/duty.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SHAPES = Array.from({ length: 8 }, () => ({}));
// the victim: an honest developer's listed family
const GAME_V = b32(0x9a), DEV_V = b32(0xd1);
const MANIFEST_V = { gameName: 'orbit-run-335199', gameDevPubkey: DEV_V, duty: SHAPES };
// the attacker: a game name whose day item shares the victim's 4-byte tag (this pair is a cheap birthday pair for the test; against one fixed
// victim the author grinds 2^32 / (8 x 8) names x 8 items ~ 2^29 sha256 - minutes on a GPU, about an hour on a laptop's cores)
const GAME_A = b32(0x9b), DEV_A = b32(0xd2);
const ATTACKER_NAME = 'rival-9087';
const MANIFEST_A = { gameName: ATTACKER_NAME, gameDevPubkey: DEV_A, duty: SHAPES };
const itemsV = familyDayItems({ name: MANIFEST_V.gameName, devHex: toHex(DEV_V), shapes: 8 });
const itemsA = familyDayItems({ name: ATTACKER_NAME, devHex: toHex(DEV_A), shapes: 8 });
let ITEM_V = null, ITEM_A = null;
for (const a of itemsA) for (const v of itemsV) if (toHex(itemTag(a)) === toHex(itemTag(v))) { ITEM_A = a; ITEM_V = v; }

const keys = Array.from({ length: 10 }, (_, i) => schnorr.getPublicKey(b32(i + 1)));
const entries = keys.map((k, i) => ({ pubkey: k, txid: b32(0x60 + i), vout: i, bondSats: 1_000_000n, hostedGames: i < 8 ? [GAME_V, GAME_A] : [] }));
const START = BigInt(Date.UTC(2026, 10, 30, 9, 15));
const SLOT = daySlotOf(Number(START)) - 1;
const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot: SLOT, entries, sw: null });

const contractOf = (gameId) => decodeRoundContract(encodeRoundContract({
  protocolVersion: 40, networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
  gameId, simCoreHash: b32(0x32), startTimeMs: START, entryCloseMs: START + 140000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 30, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], creatorPubkey: order[0],
}));

test('another family\'s posting with a ground 4-byte item tag does not take the place of this family\'s day posting', () => {
  assert.ok(ITEM_A && ITEM_V, 'the ground name collides');
  assert.notEqual(ITEM_A, ITEM_V, 'two different families\' items');
  const cV = contractOf(GAME_V), cA = contractOf(GAME_A);
  const ridV = roundId(cV), ridA = roundId(cA);
  // the honest duty node (rank 1) posted both families' days; the attacker's family's posting confirmed first in the block
  const rawA = serializeSpend({ inputs: [{ txid: b32(7), vout: 0, sequence: 0xffffffff }], outputs: [publicationOutput(ridA), dutyMarkerOutput(SLOT, ITEM_A)], witnesses: [[new Uint8Array(64)]] });
  const rawV = serializeSpend({ inputs: [{ txid: b32(8), vout: 0, sequence: 0xffffffff }], outputs: [publicationOutput(ridV), dutyMarkerOutput(SLOT, ITEM_V)], witnesses: [[new Uint8Array(64)]] });
  const view = { firstHeight: 900001, blocks: [{ transactions: [rawA, rawV] }] };
  const held = new Map([[toHex(ridV), encodeRoundContract(cV)], [toHex(ridA), encodeRoundContract(cA)]]);
  const round = { db: openStore(), get: (r) => (held.has(toHex(r)) ? { contract: held.get(toHex(r)) } : null), now: () => Number(START) };
  const roster = { chainFor: () => view, censusFor: () => ({ ok: true, entries }) };
  const manifests = new Map([[toHex(GAME_V), MANIFEST_V], [toHex(GAME_A), MANIFEST_A]]);
  const book = presenceBook({ round, roster, verify: () => true, manifestOf: (gid) => manifests.get(gid) || null });
  const a = book.dutyOf(toHex(ridA));
  assert.equal(a && a.ok, true, `the attacker's family's day is a duty posting: ${a && a.why}`);
  const v = book.dutyOf(toHex(ridV));
  assert.equal(v && v.ok, true, `the victim family's day must stay a duty posting, got: ${v && v.why}`);
});
