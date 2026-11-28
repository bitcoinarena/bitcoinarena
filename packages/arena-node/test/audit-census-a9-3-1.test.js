// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit census a9-3-1 (gap in #1970, reached through the #3147 /served draw): the roster keeps a SERIES round's census under
// `series:<series id>:<view start>:<census height>` only - #1970 left bond_min, protocol and depth out of that key because "a series id
// hashes its whole template". It does for a round the seat holds (seriesRoundCheck), but a POSTED contract (drawnOfServed, GET /served of
// one network seat) is checked only against its round id, and a series round's id is H(series_id || i): any contract naming series X and
// an index the seat does not hold passes, whatever bond_min it names. Derived first, its census (root matching its own invented
// census_root) is kept under the series key, and the memory hit skips the root check for series rounds - so every held round of series X
// is then drawn on the attacker's census.
// Safe behaviour: a held series round's census is the one its own contract (and root) names, whatever a peer's posted contract derived first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { chainOf as minedChain } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { encodeRoundContract, decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { mergeServedRounds } from '../../arena-protocol/src/served-nodes.js';
import { Roster, censusOfView } from '../src/roster.js';
import { keyFor, bondFor } from './curve.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const SECRET = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [19],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: schnorr.getPublicKey(b32(0x30 + n)), guardianOf: [], timestamp: 1000n,
});
const signedBond = (n, value) => {
  const a = advertFor(n);
  return bondTransaction(a, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value, signature: schnorr.sign(advertId(a), SECRET(n)) });
};

test('audit census a9-3-1: one seat\'s /served contract naming a held series with another bond_min does not set that series\' census', () => {
  const honest = [0x11, 0x12, 0x13, 0x14, 0x15];        // 60,000 sat each
  const attacker = [0x21, 0x22, 0x23];                  // one operator's big bonds, 200,000 sat each
  const blocks = [];
  for (let h = HEIGHT - 30; h <= HEIGHT + 2; h++)
    blocks.push({ transactions: h === HEIGHT - 25 ? [...honest.map((n) => signedBond(n, 60000)), ...attacker.map((n) => signedBond(n, 200000))] : [] });
  const view = minedChain(blocks, HEIGHT - 30);

  // SERIES X as the seat holds it: bond_min 50,000 - all eight nodes are its census
  const seriesX = b32(0x5e);
  const base = { ...contractFor([...honest, ...attacker].map(keyFor)), protocolVersion: 19, gameId: NEXTBLOCK_GAME_ID, censusHeight: HEIGHT,
    censusConfirmations: 6, bondMinSats: 50000n, seriesId: seriesX, roundIndex: 7 };
  const real = censusOfView(view, base);
  assert.equal(real.ok, true, real.why);
  assert.equal(real.entries.length, 8);
  const heldContract = { ...base, censusRoot: real.root };
  const heldRid = roundIdOf(heldContract);

  // THE LYING SEAT'S /served ROUND: series X, an index the reader does not hold (its id is H(series_id || 900)), bond_min 150,000 and the
  // census_root that floor gives - only the attacker's three nodes; its committee is bonded keys, no FINAL needed
  const forgedBase = { ...base, roundIndex: 900, bondMinSats: 150000n };
  const forgedCensus = censusOfView(view, forgedBase);
  assert.equal(forgedCensus.ok, true, forgedCensus.why);
  assert.equal(forgedCensus.entries.length, 3);
  const forged = { ...forgedBase, censusRoot: forgedCensus.root };
  const forgedRid = roundIdOf(forged);

  const db = { prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }), all: () => [] }) };
  const round = { contractOf: (rid) => (toHex(rid) === toHex(heldRid) ? heldContract : null), get: () => null, openCount: 1, db };
  const roster = new Roster(round, { chainFor: () => view });

  // server.js drawnOfServed (kanban #3147) as written there: decode, id check, committeeFor posted
  const drawnOfServed = (rid, contractBytes) => {
    if (!(contractBytes instanceof Uint8Array)) return null;
    let c; try { c = decodeRoundContract(contractBytes); } catch { return null; }
    if (toHex(roundIdOf(c)) !== toHex(rid)) return null;
    const out = new Set();
    for (const role of ['game', 'settlement']) {
      const p = roster.committeeFor(rid, role, { posted: c });
      if (!p || !p.ok) return null;
      for (const e of p.drawn || p.committee) out.add(toHex(e.pubkey).toLowerCase());
    }
    return out;
  };
  const bonded = new Set(real.entries.map((e) => toHex(e.pubkey).toLowerCase()));
  const committee = attacker.map(keyFor);
  mergeServedRounds([[], [{ roundId: forgedRid, committee, finals: [], contract: encodeRoundContract(forged) }]], { bonded, drawn: drawnOfServed });

  // THE SEAT'S OWN ROUND OF SERIES X, asked after the merge
  const mine = roster.censusFor(heldRid);
  const got = mine.ok ? mine.entries.map((e) => toHex(e.pubkey)).sort() : [];
  console.log(`  held round of series X after one /served pull: ok=${mine.ok} ${got.length} census entries (its own contract's census has 8), root ${mine.root ? toHex(mine.root).slice(0, 16) : '-'} vs its census_root ${toHex(real.root).slice(0, 16)}`);
  assert.ok(!mine.ok || toHex(mine.root) === toHex(heldContract.censusRoot),
    `the held series round is answered with a census whose root ${mine.root ? toHex(mine.root).slice(0, 16) : '-'} is not its own census_root ${toHex(real.root).slice(0, 16)} (${got.length} of 8 nodes)`);
});
