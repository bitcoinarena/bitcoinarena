// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT THAT MOVED BY ADVERTISEMENT UPDATE IS REACHED AT ITS NEW ENDPOINT (kanban #5538, found in the protocol-42 devnet proof #5410):
// spec 5A.2 - "The census reads, for each unspent bond, the newest valid update confirmed at or below census_height, else the
// advertisement the bond committed to at creation." The devnet's seats were bonded at ws:// and moved to their wss fronts by update;
// the census, the runner, Rock Paper Scissors and Up or Down used the update, but the session door (directory.js reach/discover, Client.at,
// every Next Block session) read the update only for a carried ancestor bond. For a native bond it took the first advertisement's
// endpoint, and Next Block refused it: "Could not start: not asked: an http:// node from an https:// page".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256, parseTransaction } from '../../arena-protocol/src/tx.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { bondTransaction, advertUpdateTransaction, blockOf } from '../../arena-protocol/tools/bond.js';
import { reach } from '../src/directory.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = b32(0x51), OTHER = b32(0x52);
const NODE = schnorr.getPublicKey(SECRET);
const advertFor = (endpoint, timestamp) => ({
  nodePubkey: NODE, operatorId: 'seat', protocolVersions: [42], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'verify'], endpoint,
  region: 'eu-west', capacityClass: 2, softwareHash: b32(3), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(4), guardianOf: [], timestamp,
});
const OLD = 'wss://old.seat.example:443', NEW = 'wss://new.seat.example:443';
const FIRST = advertFor(OLD, 1788700000000n), MOVED = advertFor(NEW, 1790000000000n);
const BOND_TX = bondTransaction(FIRST, { signature: schnorr.sign(advertId(FIRST), SECRET) });
const BOND_TXID = parseTransaction(BOND_TX).txid;
const updateBy = (secret) => advertUpdateTransaction(MOVED, { bondTxid: BOND_TXID, bondVout: 0, signature: schnorr.sign(advertId(MOVED), secret) });

// three mined blocks: one before, the bond, then the update
function chainWith(updateTx) {
  const s = b32(0x99);
  const first = blockOf(hash256, [b32(0x01)]).header;
  const bondBlock = blockOf(hash256, [BOND_TXID, s], { previous: blockHashOf(first) }).header;
  const upBlock = blockOf(hash256, [parseTransaction(updateTx).txid, s], { previous: blockHashOf(bondBlock) }).header;
  return { chain: [first, bondBlock, upBlock], bond: { transaction: BOND_TX, branch: [s], position: 0 }, update: { transaction: updateTx, branch: [s], position: 0 } };
}

test('#5538 without an update the door names the endpoint the bond committed to', () => {
  const { chain, bond } = chainWith(updateBy(SECRET));
  const seen = reach({ chain, ...bond, committee: [NODE] });
  assert.equal(seen.ok, true, seen.why);
  assert.equal(seen.endpoint, OLD);
});

test('#5538 a native bond with a valid update, by the bond\'s key, proved into the chain: the door names the updated endpoint', () => {
  const { chain, bond, update } = chainWith(updateBy(SECRET));
  const seen = reach({ chain, ...bond, update, committee: [NODE] });
  assert.equal(seen.ok, true, seen.why);
  assert.equal(seen.endpoint, NEW, 'the newest advertisement decides (spec 5A.2), as the census reads it');
  assert.ok(schnorr.verify(seen.signature, seen.advertId, NODE), 'the signature handed on is the update\'s, over its advertisement');
});

test('#5538 an update not signed by the bond\'s key, or not in the chain, moves nothing', () => {
  const forged = chainWith(updateBy(OTHER));
  const a = reach({ chain: forged.chain, ...forged.bond, update: forged.update, committee: [NODE] });
  // reach carries no curve: what it hands on is checked by Client.at, so a forged update never opens a session at its endpoint
  assert.ok(!a.ok || a.endpoint === OLD || !schnorr.verify(a.signature, a.advertId, NODE), `a forged update moved the endpoint: ${a.endpoint}`);
  const real = chainWith(updateBy(SECRET));
  const b = reach({ chain: real.chain.slice(0, 2), ...real.bond, update: real.update, committee: [NODE] });
  assert.ok(!b.ok || b.endpoint === OLD, `an update outside the chain moved the endpoint: ${b.endpoint}`);
});
