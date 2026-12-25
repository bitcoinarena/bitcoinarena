// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5942: the decoder refuses what the encoder never writes of an entry's items - more than ENTRY_ITEMS_MAX of them, or an id outside the
// encoder's form - so entryMaxBytes() bounds an entry on the paths that only decode (a peer's copy for the lock set, a stored row). Before it
// decodeEntryContract read an entry with 1,900 items, 247,403 bytes against an entryMaxBytes() of 165,592.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { lockSetEntryCheck } from '../src/lock-set-entry-check.js';
import { HOSTED } from './plugins/hosted.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import {
  encodeRoundContract, roundId, encodeEntryContract, decodeEntryContract, ENTRY_ITEMS_MAX, ENTRY_DONATION_OUTPOINTS_MAX, ITEMS_ENTRY_MARKER,
} from '../../arena-protocol/src/contracts.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryMaxBytes, entryReadBytes } from '../../arena-protocol/src/audit-answers.js';
import { TAG } from '../../arena-protocol/src/constants.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const roundOf = (stakeMsat) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
});
const FREE = roundOf(0n), PAID = roundOf(100000n);
const none = { txid: new Uint8Array(32), outIdx: 0n };
const entryOf = (round, more = {}) => ({
  roundId: roundId(round), playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: b32(7),
  stakeMsat: round.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
  stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: new Uint8Array(32), ...more,
});
const idOf = (bytes) => taggedHash(TAG.entryContract, bytes);
const itemsOf = (n, idBytes = 32) => Array.from({ length: n }, (_, i) => ({ itemId: `i${String(i).padStart(4, '0')}`.padEnd(idBytes, 'z'), purchaseId: b32(1), ownerSig: new Uint8Array(64) }));

// THE BYTES THE ENCODER NEVER WRITES, as a client outside the rule would send them: the entry's own bytes with its item list replaced by one
// of `items` - the marker, a u16 count, then each item's id (a u16 length and its bytes), purchase and owner's signature.
const listOf = (items) => {
  const out = [ITEMS_ENTRY_MARKER, items.length >> 8, items.length & 255];
  for (const it of items) out.push(it.itemId.length >> 8, it.itemId.length & 255, ...Buffer.from(it.itemId), ...it.purchaseId, ...it.ownerSig);
  return Uint8Array.from(out);
};
const withItems = (entry, items) => {
  const one = itemsOf(1), bytes = Buffer.from(encodeEntryContract({ ...entry, items: one })), at = bytes.indexOf(Buffer.from(listOf(one)));
  return new Uint8Array(Buffer.concat([bytes.subarray(0, at), listOf(items), bytes.subarray(at + listOf(one).length)]));
};
const atBound = encodeEntryContract(entryOf(FREE, { items: itemsOf(ENTRY_ITEMS_MAX) }));
const pastBound = withItems(entryOf(FREE), itemsOf(ENTRY_ITEMS_MAX + 1));
const NO_MORE = new RegExp(`an entry plays with 1 to ${ENTRY_ITEMS_MAX} items, this one ${ENTRY_ITEMS_MAX + 1}`);

const peerServing = async (entries) => {
  const peer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://peer'), bytes = url.pathname === '/entry' ? entries.get(url.searchParams.get('id')) : null;
    if (!bytes) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(Buffer.from(bytes));
  });
  await new Promise((r) => peer.listen(0, 'localhost', r));
  return { url: `http://localhost:${peer.address().port}`, close: () => { peer.closeAllConnections(); peer.close(); } };
};

test('the bytes under test are the encoder\'s own up to the bound, and one item more past it', () => {
  assert.deepEqual(withItems(entryOf(FREE, { sessionPubkey: b32(6) }), itemsOf(ENTRY_ITEMS_MAX)), encodeEntryContract(entryOf(FREE, { sessionPubkey: b32(6), items: itemsOf(ENTRY_ITEMS_MAX) })));
  assert.equal(pastBound.length, atBound.length + listOf(itemsOf(1)).length - 3);
});

test('an entry with one item past the bound is no entry at decode, in any place its list stands, and the bound itself decodes', () => {
  assert.equal(decodeEntryContract(atBound).items.length, ENTRY_ITEMS_MAX);
  assert.throws(() => decodeEntryContract(pastBound), NO_MORE);
  const countOnly = new Uint8Array([...encodeEntryContract(entryOf(FREE)), ITEMS_ENTRY_MARKER, 0, ENTRY_ITEMS_MAX + 1]);
  assert.throws(() => decodeEntryContract(countOnly), NO_MORE, 'the count alone must be enough to refuse the list');
  const tails = { federationId: b32(1), reserveOutpoint: none, attempt: 0, copiedRunRule: b32(1), identityPubkey: b32(1), identitySig: new Uint8Array(64), bot: true };
  assert.throws(() => decodeEntryContract(withItems(entryOf(PAID, { ...tails, pick: 0, limitPrice: 50 }), itemsOf(ENTRY_ITEMS_MAX + 1))), NO_MORE);
});

test('no entry the decoder reads is wider than entryMaxBytes(): 1,900 items, or 8 items with long ids, are refused', () => {
  const many = withItems(entryOf(FREE), itemsOf(1900));
  assert.ok(many.length > entryMaxBytes() && many.length <= entryReadBytes(), `${many.length} bytes pass the read cap of ${entryReadBytes()}`);
  assert.throws(() => decodeEntryContract(many), /1 to 8 items, this one 1900/);
  const longIds = withItems(entryOf(FREE), itemsOf(ENTRY_ITEMS_MAX, 30000));
  assert.ok(longIds.length > entryMaxBytes() && longIds.length <= entryReadBytes());
  assert.throws(() => decodeEntryContract(longIds), /an id of 1 to 32/);
  assert.throws(() => decodeEntryContract(withItems(entryOf(FREE), itemsOf(1, 33))), /an id of 1 to 32/);
  assert.throws(() => decodeEntryContract(withItems(entryOf(FREE), [{ ...itemsOf(1)[0], itemId: 'Big' }])), /an id of 1 to 32/);
});

test('the widest entry of every kind decodes, reads back to its bytes and is at most entryMaxBytes()', () => {
  const outpoints = Array.from({ length: ENTRY_DONATION_OUTPOINTS_MAX }, (_, i) => ({ txid: b32(i % 251), outIdx: BigInt(i) }));
  const tails = {
    federationId: b32(1), operatorId: b32(1), frontendPk: fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
    items: itemsOf(ENTRY_ITEMS_MAX), attempt: 0, copiedRunRule: b32(1), identityPubkey: b32(1), identitySig: new Uint8Array(64), bot: true,
  };
  const kinds = [
    ['free', entryOf(FREE, { ...tails, commit: b32(1) })],
    ['paid, gifts in the fee lock', entryOf(PAID, { ...tails, commit: b32(1) })],
    ['paid, with a reserve lock and every donation outpoint', entryOf(PAID, { ...tails, commit: b32(1), reserveOutpoint: none, donationOutpoints: outpoints })],
    ['a market order', entryOf(PAID, { ...tails, pick: 0, limitPrice: 50, orderExpiryMs: 1n, donationOutpoints: outpoints })],
    ['one item and nothing else', entryOf(FREE, { items: itemsOf(1, 1) })],
    ['no items', entryOf(FREE)],
  ];
  for (const [kind, entry] of kinds) {
    const bytes = encodeEntryContract(entry);
    assert.ok(bytes.length <= entryMaxBytes(), `${kind}: ${bytes.length} bytes of ${entryMaxBytes()}`);
    assert.deepEqual(encodeEntryContract(decodeEntryContract(bytes)), bytes, `${kind}: reads back`);
  }
  assert.equal(encodeEntryContract(kinds[2][1]).length, entryMaxBytes(), 'the widest kind, at both bounds, is the maximum itself');
});

// the check's own id of a peer's copy re-encodes it, so a copy past the bound was never this round's entry: what changed is that its items are not read
test('a peer\'s copy read over HTTP for the lock set is this round\'s entry at the bound, and past it no item is read', async () => {
  const peer = await peerServing(new Map([atBound, pastBound].map((b) => [toHex(idOf(b)), b])));
  let read = null;
  const check = lockSetEntryCheck({ round: { entry: () => null }, peersOf: () => [peer.url], portOf: async () => null,
    decode: (b) => { const e = decodeEntryContract(b); read = e.items.length; return e; } });
  try {
    assert.equal(await check(roundId(FREE), FREE, toHex(idOf(atBound))), true);
    assert.equal(read, ENTRY_ITEMS_MAX);
    read = null;
    assert.equal(await check(roundId(FREE), FREE, toHex(idOf(pastBound))), null, 'no entry reached');
    assert.equal(read, null);
  } finally { peer.close(); }
});

test('a stored row past the bound is left out of its round, and the rows beside it are read', async () => {
  const store = openStore();
  store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(FREE), encodeRoundContract(FREE));
  for (const bytes of [atBound, pastBound]) store.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 1)').run(idOf(bytes), roundId(FREE), bytes);
  const seat = await serve(store, { plugins: HOSTED, port: 0, funded: () => true });
  try {
    assert.deepEqual(seat.round.entriesOf(roundId(FREE)).map((r) => toHex(r.entryId)), [toHex(idOf(atBound))]);
  } finally { await seat.close(); }
});
