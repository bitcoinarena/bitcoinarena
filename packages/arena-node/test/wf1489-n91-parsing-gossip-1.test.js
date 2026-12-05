// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 n91-parsing-gossip-1: the reserve peer pass (server.js reservePeerPass) asks whether this seat already holds a listed
// outpoint with the peer's own SPELLING of the output index (`round.donationOutputAt({ outIdx: '00' })` -> key "<txid>:00"), while
// verifyPeerReserveRow reads that index as BigInt('00') = 0n and putDonationOutputs keeps the row under "<txid>:0" with INSERT OR REPLACE.
// So one seat listing a row this seat ALREADY KEPT itself, under the index spelled "00", passes the "held already" check, verifies with the
// federation (it is the same output), and REPLACES this seat's own row: the peer's round id, entry id and `peer: true` overwrite the seat's
// own record. A row relabelled to another network's round is then dropped from this network's reserves (reserveRowsOfNetwork), and a
// payout-change row marked `peer` is never picked again (kanban #3844).
// SAFE: a row this seat holds is never replaced by a peer's listing of the same outpoint, however its index is spelled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };
const b32 = (n) => new Uint8Array(32).fill(n);
const FED = toHex(b32(0x33));
const KEY = Uint8Array.of(0x02, ...b32(0xc3));
const idOf = (f) => [f.paymentImage.kind, toHex(f.paymentImage.bytes), f.amountMsat, toHex(f.claimPk), toHex(f.refundPk), f.expiration].join('|');

test('n91-parsing-gossip-1: a peer re-spelling an outpoint index ("00") replaces the seat\'s own reserve row', async () => {
  process.env.ARENA_RESERVE_DKG = '0';
  const TX = toHex(b32(0x10));
  const OWN_ROUND = b32(0x77), OWN_ENTRY = b32(0x78);
  const contract = idOf(donationContractFields({ recipientPk: KEY, amountMsat: 5_000_000n }));
  // the federation holds the reserve output at TX:0
  const port = {
    async status(o) { return { blockCount: 1, stored: toHex(o.txid) === TX && BigInt(o.outIdx) === 0n ? { contractId: contract, blocksLeft: 0 } : null }; },
    async contractId(f) { return idOf(f); },
  };
  // the lying seat lists that same output, index spelled "00", under a round and entry of its choosing
  const forged = { outpoint: `${TX}:00`, roundId: 'ab'.repeat(32), entryId: 'cd'.repeat(32), amountMsat: '5000000', image: null, item: 'not yours' };
  const peer = createServer((req, res) => res.end(JSON.stringify({ federations: [{ federationId: FED, paidIn: [forged] }] })));
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve });
  try {
    // this seat's OWN row at TX:0, verified here (not a peer's word)
    node.round.putDonationOutputs([{ outpoint: { txid: b32(0x10), outIdx: 0n }, entryId: OWN_ENTRY, roundId: OWN_ROUND, federationId: b32(0x33),
      recipientPk: KEY, amountMsat: 5_000_000n, contractId: contract, senderOnContract: false, image: null }]);
    const before = node.round.donationsFor(toHex(KEY));
    assert.equal(before.length, 1);
    assert.equal(before[0].roundId, toHex(OWN_ROUND));
    assert.equal(before[0].peer, undefined, 'control: the seat\'s own row is not a peer\'s');

    const guardians = { [FED]: { members: [], peers: [`http://127.0.0.1:${peer.address().port}`] } };
    await node.reserves.peerRound({ guardians, keyFor: async () => KEY, portOf: async () => port, now: () => 0 });

    const after = node.round.donationsFor(toHex(KEY));
    assert.equal(after.length, 1);
    assert.equal(after[0].roundId, toHex(OWN_ROUND),
      `the seat's own reserve row at ${TX.slice(0, 8)}…:0 was replaced by one peer's listing of "${TX.slice(0, 8)}…:00": round ${after[0].roundId.slice(0, 8)}…, entry ${after[0].entryId.slice(0, 8)}…, peer=${after[0].peer}, item=${after[0].item}`);
    assert.equal(after[0].entryId, toHex(OWN_ENTRY));
    assert.equal(after[0].peer, undefined, 'the seat\'s own row is now marked as only a peer\'s word');
  } finally { await node.close(); peer.close(); delete process.env.ARENA_RESERVE_DKG; }
});
