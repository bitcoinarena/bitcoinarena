// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5941: an entry imported from a peer (round.importEntry) passes the stake rule of the door (round.enter). It checked id, proof and
// identity only, so a positive-stake order was kept in a free round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { UPDOWN } from './plugins/updown/index.js';
import { encodeRoundContract, roundId, encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { MAX_ORDER_MSAT, MIN_ORDER_MSAT } from '../../arena-protocol/src/order-book.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const roundOf = (stakeMsat) => ({
  networkId: NETWORK_ID_REGTEST, gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), blockTicks: 0, censusConfirmations: 6,
  gameVerifySlots: 7, settlementSlots: 7, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 1900, publicationRelays: [], donationSetId: b32(0xd0), censusHeight: 900, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat, bondMinSats: 100000n, exposureReference: 12451840, corridorHalfWidth: 3014656,
  spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], startTimeMs: 60500n,
  entryCloseMs: 900000n,
});
const FREE = roundOf(0n), PAID = roundOf(10_000_000n);
const none = { txid: new Uint8Array(32), outIdx: 0n };
const entryOf = (round, stakeMsat, more = {}) => encodeEntryContract({
  roundId: roundId(round), playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: b32(7),
  stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33),
  feePreimage: new Uint8Array(32), stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: new Uint8Array(32), ...more,
});
const order = { pick: 0, limitPrice: 50000 };
const idOf = (bytes) => toHex(entryId(decodeEntryContract(bytes)));

const seatAndPeer = async (entries) => {
  const store = openStore();
  for (const r of [FREE, PAID]) store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(r), encodeRoundContract(r));
  const seat = await serve(store, { plugins: [UPDOWN.registration], port: 0, funded: () => true });
  const served = new Map(entries.map((b) => [idOf(b), b]));
  const peer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://peer');
    if (url.pathname === '/order-locks') return res.end('{}');
    const bytes = url.pathname === '/entry' ? served.get(url.searchParams.get('id')) : null;
    if (!bytes) { res.writeHead(404); return res.end(); }
    res.end(Buffer.from(bytes));
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const peerUrl = `http://127.0.0.1:${peer.address().port}`;
  return {
    seat,
    replay: (bytes, round) => seat.orderBook.replayOrder(idOf(bytes), peerUrl, toHex(roundId(round))),
    held: (bytes) => seat.round.entry(entryId(decodeEntryContract(bytes))),
    close: async () => { peer.closeAllConnections(); peer.close(); await seat.close(); },
  };
};

const refused = async (round, bytes, why) => {
  const w = await seatAndPeer([bytes]);
  try {
    const got = await w.replay(bytes, round);
    assert.equal(got.ok, false, 'the order replayed from a peer is refused');
    assert.match(got.why, why);
    assert.throws(() => w.seat.round.importEntry(bytes, idOf(bytes)), why);
    assert.equal(w.held(bytes), null, 'and not kept');
  } finally { await w.close(); }
};

test('a positive-stake order is not imported into a free round', () =>
  refused(FREE, entryOf(FREE, 10_000_000n, order), /that round asks a stake of 0 msat and that entry names 10000000/));

test('a market order staking more than an order may is not imported', () =>
  refused(PAID, entryOf(PAID, MAX_ORDER_MSAT + 1n, order), /an order stakes \d+ to \d+ msat/));

test('a market order staking less than an order may is not imported', () =>
  refused(PAID, entryOf(PAID, MIN_ORDER_MSAT - 1n, order), /an order stakes \d+ to \d+ msat/));

test('a plain pick staking other than the round asks is not imported', async () => {
  const bytes = entryOf(PAID, 4_900_000n, { pick: 0 });
  const w = await seatAndPeer([]);
  try {
    assert.throws(() => w.seat.round.importEntry(bytes, idOf(bytes)), /that round asks a stake of 10000000 msat and that entry names 4900000/);
    assert.equal(w.held(bytes), null);
  } finally { await w.close(); }
});

for (const [what, round, stakeMsat] of [
  ['a paid order at the round\'s stake', PAID, 10_000_000n],
  ['a paid market order staking its own amount', PAID, 4_900_000n],
  ['a free order into a free round', FREE, 0n],
]) {
  test(`${what} is imported`, async () => {
    const bytes = entryOf(round, stakeMsat, order);
    const w = await seatAndPeer([bytes]);
    try {
      assert.deepEqual(await w.replay(bytes, round), { ok: true });
      assert.deepEqual(w.held(bytes), bytes);
    } finally { await w.close(); }
  });
}
