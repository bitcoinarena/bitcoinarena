// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4174, ruling #4395 1: THE PAGE COMPUTES THE WORLD SEED'S RANDOMNESS ITSELF - the hash of the round's beacon block, read from the
// headers it takes from at least two seats as independent sources (the committee read's agreed chain). A seat's GET /randomness is never the
// source then: one seat on its own host answering its own 32 bytes, or every seat answering other bytes, changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainOf, FIRST_TIME, SPACING } from '../../arena-protocol/tools/chainview.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { worldSeedFor } from '../src/join.js';

const FIRST = 1000;
const view = chainOf(Array.from({ length: 40 }, () => ({})), FIRST);
const headers = view.blocks.map((b) => b.header);
const headerBytes = Buffer.concat(headers.map((h) => Buffer.from(h)));
const anchorAt = { hash: blockHashOf(headers[0]), height: FIRST };
const contract = { networkId: NETWORK_ID_REGTEST, committeeTimeMs: BigInt(FIRST_TIME + 15 * SPACING) * 1000n, censusConfirmations: 1, censusHeight: FIRST + 5,
  configHash: new Uint8Array(32), gameId: new Uint8Array(32).fill(0x77), protocolVersion: 39, nodes: [] };
const entry = { playerPubkey: new Uint8Array(32).fill(2), worldSecret: new Uint8Array(32).fill(9), joinTick: 0 };
const HONEST = [1, 2, 3, 4, 5, 6].map((n) => `https://tn4.example/guardian-${n}`);
const LONE = 'https://lone-seat.example';
const beacon = beaconFromChain(contract, { headers, firstHeight: FIRST });

for (const [name, other] of [['one seat on its own host answers its own 32 bytes', (u) => u.startsWith(LONE)], ['every seat answers other bytes', () => true]]) {
  test(`#4395 1: ${name} - the page takes the beacon block's hash from the agreed headers`, async () => {
    assert.ok(beacon.ok, beacon.why);
    const fetcher = async (url) => {
      const u = String(url);
      if (u.endsWith('/headers')) return new Response(headerBytes, { status: 200 });
      if (u.includes('/randomness?')) return new Response(new Uint8Array(32).fill(other(u) ? 0x66 : 0x42), { status: 200, headers: { 'x-height': '1' } });
      return new Response('no', { status: 404 });
    };
    const got = await worldSeedFor({ entry, round: 'ab'.repeat(32), nodes: [...HONEST, LONE], contract, fetcher, anchorAt });
    assert.equal(got.agreed, 'headers');
    assert.equal(Buffer.from(got.randomness).toString('hex'), Buffer.from(beacon.hash).toString('hex'));
    assert.equal(got.height, beacon.height);
  });
}

test('#4395 2 stays the fallback: with no agreed headers the vote of the seats is read', async () => {
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('/randomness?')) return new Response(new Uint8Array(32).fill(0x42), { status: 200, headers: { 'x-height': '7' } });
    return new Response('no', { status: 404 });
  };
  const got = await worldSeedFor({ entry, round: 'ab'.repeat(32), nodes: [...HONEST, LONE], contract: { ...contract, networkId: new Uint8Array(32).fill(0x5a) }, fetcher, anchorAt });   // another network: no chain read kept from the tests above
  assert.notEqual(got.agreed, 'headers');
  assert.equal(Buffer.from(got.randomness).toString('hex'), '42'.repeat(32));
});
