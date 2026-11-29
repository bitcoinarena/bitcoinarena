// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEAT READS A FAMILY'S DAY ITEM AS A DUTY POSTING FROM 40 (ruling 12041 on kanban #3970): presence-book.js dutyOf resolves a round's
// publication marker against the round's own game's family (its manifest: a hosted one, or one a claim handed over), and below 40 or for
// another family's item it is no duty posting. A 40 round whose manifest is held nowhere here is not judged yet (null).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { presenceBook } from '../src/presence-book.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { publicationOutput } from '../../arena-protocol/src/publication.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { dutyMarkerOutput, dutyDrawOrder, daySlotOf, familyItemBase } from '../../arena-protocol/src/duty.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const GAME = b32(0x9a), DEV = b32(0xd1);
const MANIFEST = { gameName: 'Orbit Run', gameDevPubkey: DEV, duty: [{}] };
const ITEM = `${familyItemBase('Orbit Run', toHex(DEV))}-day`;
const keys = Array.from({ length: 10 }, (_, i) => schnorr.getPublicKey(b32(i + 1)));
// 8 of 10 nodes host the game: listed (7 nodes, 80 % of the capital)
const entries = keys.map((k, i) => ({ pubkey: k, txid: b32(0x60 + i), vout: i, bondSats: 1_000_000n, hostedGames: i < 8 ? [GAME] : [] }));
const START = BigInt(Date.UTC(2026, 10, 30, 9, 15));
const SLOT = daySlotOf(Number(START)) - 1;
const order = dutyDrawOrder({ networkId: NETWORK_ID_REGTEST, slot: SLOT, entries, sw: null });

const contractAt = (v) => decodeRoundContract(encodeRoundContract({
  protocolVersion: v, networkId: NETWORK_ID_REGTEST, configHash: b32(0x31), censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3,
  gameId: GAME, simCoreHash: b32(0x32), startTimeMs: START, entryCloseMs: START + 140000n, objectionWindowMs: 600000n,
  custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: 30, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], creatorPubkey: order[0],
}));

function seat({ version, item = ITEM, manifest = MANIFEST }) {
  const c = contractAt(version);
  const rid = roundId(c);
  const raw = serializeSpend({ inputs: [{ txid: b32(7), vout: 0, sequence: 0xffffffff }], outputs: [publicationOutput(rid), dutyMarkerOutput(SLOT, item)], witnesses: [[new Uint8Array(64)]] });
  const view = { firstHeight: 900001, blocks: [{ transactions: [raw] }] };
  const bytes = encodeRoundContract(c);
  const round = { db: openStore(), get: (r) => (toHex(r) === toHex(rid) ? { contract: bytes } : null), now: () => Number(START) };
  const roster = { chainFor: () => view, censusFor: () => ({ ok: true, entries }) };
  const book = presenceBook({ round, roster, verify: () => true, manifestOf: (gid) => (manifest && gid === toHex(GAME) ? manifest : null) });
  return { book, rid: toHex(rid) };
}

test('a family\'s day item at 40 is a duty posting at the seat; below 40, another family\'s item, or with no manifest held it is not (yet)', () => {
  const at40 = seat({ version: 40 });
  const got = at40.book.dutyOf(at40.rid);
  assert.equal(got && got.ok, true, got && got.why);
  assert.equal(got.marker.item, ITEM);
  assert.deepEqual([...got.named].sort(), keys.slice(0, 8).map(toHex).sort(), 'it names the nodes hosting the game');
  const below = seat({ version: 38 });
  assert.match(below.book.dutyOf(below.rid).why, /no duty marker/, 'below 40 a family item is no duty item');
  const other = seat({ version: 40, item: `${familyItemBase('Orbit Run', toHex(b32(0xd2)))}-day` });
  assert.match(other.book.dutyOf(other.rid).why, /no duty marker/, 'another family\'s item does not mark this game\'s round');
  const unheld = seat({ version: 40, manifest: null });
  assert.equal(unheld.book.dutyOf(unheld.rid), null, 'not judged while the manifest is held nowhere here');
  assert.equal(unheld.book.takeManifest(toHex(GAME), 'abcd'), false, 'a manifest is taken only by its own id');
});
