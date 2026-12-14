// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STRANGER'S UNSIGNED BOND COPYING THE VICTIM'S OPERATOR ID MUST NOT INHERIT nodeSigned (kanban #3806, bypass of #3743 / #3801).
//
// deriveCensus groups bond outputs by pubkey|operatorId (nodeKeyOf) and lets the group's newest signed body (newestPerNode) decide
// advert fields for every output in the group. Setting nodeSigned from the decider (or unconditionally true when a decider's advert
// update applies) marked a stranger's unsigned bond copying the victim's public operatorId as nodeSigned: true. That let the stranger's
// lower outpoint and weight bypass sortition's SIGNED_DRAW_VERSION (protocol 34) filter and enter guardiansOf(signedOnly: true) (#3801).
//
// Fix: nodeSigned reflects ONLY whether the output's OWN creation body was signed by its node key (signedOwn.has(rawKey)); the decider
// still supplies advert fields so census leaves/roots and pre-34 draws are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '../../arena-node/node_modules/@noble/curves/secp256k1.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { advertId } from '../src/advert.js';
import { parseTransaction } from '../src/tx.js';
import { deriveCensus } from '../src/census.js';
import { selectCommittee, SIGNED_DRAW_VERSION } from '../src/sortition.js';
import { toHex } from '../src/hash.js';
import { chainOf as minedChain } from '../tools/chainview.js';
import { bondTransaction, advertUpdateTransaction } from '../tools/bond.js';
import { BOND, keyFor, bondFor } from '../../arena-node/test/curve.js';
import { guardiansOf } from '../../arena-node/src/federation-records.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secretOf = (n) => b32(n);
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
const lower = (a, b) => { for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

const FED = b32(0x37);
const VICTIM = 0x11;
const HEIGHT = 900000;
const gKeyFor = (n) => Uint8Array.from([2, ...b32(0x60 + n)]);

const advertFor = (n, over = {}) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [19, SIGNED_DRAW_VERSION],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'verify', 'settlement'],
  endpoint: `https://node-${n}.example`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: schnorr.getPublicKey(b32(0x40 + n)),
  guardianOf: [{ federationId: FED, guardianKey: gKeyFor(n) }],
  guardianCapable: true,
  guardianEndpoint: `wss://g-${n}.example`,
  timestamp: 1000n, ...over,
});

const signedBond = (n, over = {}, opts = {}) => {
  const a = advertFor(n, over);
  return bondTransaction(a, {
    previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value: 100000,
    signature: schnorr.sign(advertId(a), secretOf(n)), ...opts,
  });
};

// 8 honest bonded nodes (0x11..0x18), each with its own signed 100k-sat bond
const NODES = [0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18];
const honestTxs = NODES.map((n) => signedBond(n));
const victimTx = honestTxs[0];
const victimTxid = parseTransaction(victimTx).txid;
const gKeys = NODES.map(gKeyFor);

// Stranger's unsigned bond to victim's bond key, COPYING victim's public operatorId,
// with 10x weight (1,000,000 sats) and ground to sort BEFORE victim's txid
function grindStrangerBond(operatorId, salt) {
  for (let i = 0; i < 4096; i++) {
    const prev = b32(salt); prev[0] = i & 0xff; prev[1] = i >> 8;
    const tx = bondTransaction(
      advertFor(VICTIM, { operatorId, endpoint: 'https://stranger.example', guardianEndpoint: 'wss://stranger-g.example', timestamp: 2000n }),
      { previousTxid: prev, previousVout: 0, outputKey: bondFor(keyFor(VICTIM)), value: 1000000 },
    );
    if (lower(parseTransaction(tx).txid, victimTxid)) return tx;
  }
  throw new Error('failed to grind a lower txid than victim');
}

const strangerSameOpTx = grindStrangerBond(`op-${VICTIM}`, 0xee);
const strangerSameOpTxid = parseTransaction(strangerSameOpTx).txid;
const strangerDiffOpTx = grindStrangerBond('op-stranger', 0xef);

// Victim's own legitimate advert update on its bond (bumps timestamp & endpoint)
const updatedAdvert = advertFor(VICTIM, { endpoint: 'https://node-updated.example', timestamp: 5000n });
const victimUpdateTx = advertUpdateTransaction(updatedAdvert, {
  bondTxid: victimTxid, bondVout: 0, signature: schnorr.sign(advertId(updatedAdvert), secretOf(VICTIM)), previousTxid: b32(0xc1),
});

// Victim's own second signed bond output ("add to bond", 50k sats)
const victimTopUpTx = signedBond(VICTIM, { timestamp: 3000n }, { previousTxid: b32(0xd1), value: 50000 });
const victimTopUpTxid = parseTransaction(victimTopUpTx).txid;

function viewOf(at, tip = HEIGHT + 2, from = HEIGHT - 30) {
  const blocks = [];
  for (let h = from; h <= tip; h++) blocks.push({ transactions: at[h] || [] });
  return minedChain(blocks, from);
}

function buildCensus(at, protocolVersion) {
  const allTxs = Object.values(at).flat();
  const byTxid = new Map(allTxs.map((tx) => [toHex(parseTransaction(tx).txid), tx]));
  const resolve = (e) => { const tx = byTxid.get(toHex(e.txid)); return tx ? { transaction: tx } : null; };
  const contract = {
    gameId: NEXTBLOCK_GAME_ID, bondMinSats: 100000n, protocolVersion,
    censusHeight: HEIGHT, censusConfirmations: 6, networkId: NETWORK_ID_REGTEST,
    gameVerifySlots: 1, settlementSlots: 1,
  };
  const out = deriveCensus(viewOf(at), { contract, resolve, bond: BOND, verifyUpdate: verify });
  assert.equal(out.ok, true, out.why);
  return { census: out, contract };
}

const seed = (s) => { const b = b32(0); b[0] = s & 255; b[1] = s >> 8; return b; };
const draw = (entries, contract, s) =>
  selectCommittee({ entries, contract, role: 'settlement', committeeSeed: seed(s) }).map((e) => toHex(e.pubkey)).join();

test('#3806 stranger unsigned bond copying victim operatorId stays nodeSigned: false and moves neither v34 draw nor guardiansOf', () => {
  const baseAt = { [HEIGHT - 25]: honestTxs };
  const sameOpAt = { [HEIGHT - 25]: honestTxs, [HEIGHT - 15]: [strangerSameOpTx] };
  const diffOpAt = { [HEIGHT - 25]: honestTxs, [HEIGHT - 15]: [strangerDiffOpTx] };

  const honest34 = buildCensus(baseAt, SIGNED_DRAW_VERSION);
  const sameOp34 = buildCensus(sameOpAt, SIGNED_DRAW_VERSION);
  const diffOp34 = buildCensus(diffOpAt, SIGNED_DRAW_VERSION);
  const honest19 = buildCensus(baseAt, 19);
  const sameOp19 = buildCensus(sameOpAt, 19);

  const victimEntry = sameOp34.census.entries.find((e) => toHex(e.txid) === toHex(victimTxid));
  const strangerEntry = sameOp34.census.entries.find((e) => toHex(e.txid) === toHex(strangerSameOpTxid));

  // Sortition across 200 seeds (settlementSlots: 1)
  const flips = { v19SameOp: 0, v34SameOp: 0, v34DiffOp: 0 };
  for (let s = 0; s < 200; s++) {
    if (draw(sameOp19.census.entries, sameOp19.contract, s) !== draw(honest19.census.entries, honest19.contract, s)) flips.v19SameOp++;
    if (draw(sameOp34.census.entries, sameOp34.contract, s) !== draw(honest34.census.entries, honest34.contract, s)) flips.v34SameOp++;
    if (draw(diffOp34.census.entries, diffOp34.contract, s) !== draw(honest34.census.entries, honest34.contract, s)) flips.v34DiffOp++;
  }
  const gSigned = guardiansOf(sameOp34.census, FED, gKeys, null, true);
  const gRow = gSigned.find((g) => toHex(g.nodePubkey) === toHex(keyFor(VICTIM)));
  console.log('  FACTS (no update):', JSON.stringify({
    ...flips,
    strangerNodeSigned: strangerEntry.nodeSigned,
    guardianBondMatchesVictim: toHex(gRow.bondTxid) === toHex(victimTxid),
    guardianBondSats: String(gRow.bondSats),
  }));

  // Check nodeSigned marks directly on the derived census entries
  assert.ok(victimEntry, 'victim entry present');
  assert.ok(strangerEntry, 'stranger entry present in census');
  assert.equal(victimEntry.nodeSigned, true, 'victim own signed bond is nodeSigned: true');
  assert.equal(strangerEntry.nodeSigned, false, 'stranger unsigned bond copying operatorId must be nodeSigned: false');
  // Decider still supplies advert fields for the group (census leaf/root unchanged)
  assert.equal(strangerEntry.advert.endpoint, victimEntry.advert.endpoint);
  assert.equal(toHex(sameOp19.census.root), toHex(sameOp34.census.root), 'census root unchanged across v19/v34');

  assert.ok(flips.v19SameOp > 0, 'below protocol 34 the stranger bond still moves draws as before');
  assert.equal(flips.v34DiffOp, 0, 'control: different operatorId moves 0/200 v34 draws');
  assert.equal(flips.v34SameOp, 0, 'stranger copying victim operatorId must move 0/200 v34 draws');

  // guardiansOf (#3801): signedOnly = true excludes the stranger's output; signedOnly = false unchanged
  assert.ok(gRow, 'victim guardian row present');
  assert.equal(toHex(gRow.bondTxid), toHex(victimTxid), 'guardiansOf signedOnly keeps victim own bondTxid');
  assert.equal(gRow.bondSats, 100000n, 'guardiansOf signedOnly does not add stranger bondSats');

  const gUnsigned = guardiansOf(sameOp19.census, FED, gKeys, null, false);
  const gRowOld = gUnsigned.find((g) => toHex(g.nodePubkey) === toHex(keyFor(VICTIM)));
  assert.equal(toHex(gRowOld.bondTxid), toHex(strangerSameOpTxid), 'below v34 height guardiansOf(signedOnly=false) unchanged');
  assert.equal(gRowOld.bondSats, 1100000n, 'below v34 height guardiansOf(signedOnly=false) sums unchanged');
});

test('#3806 stranger unsigned bond stays nodeSigned: false even when victim has a signed advert update', () => {
  const honestUpdAt = { [HEIGHT - 25]: honestTxs, [HEIGHT - 10]: [victimUpdateTx] };
  const attackUpdAt = { [HEIGHT - 25]: honestTxs, [HEIGHT - 15]: [strangerSameOpTx], [HEIGHT - 10]: [victimUpdateTx] };

  const honest34 = buildCensus(honestUpdAt, SIGNED_DRAW_VERSION);
  const attack34 = buildCensus(attackUpdAt, SIGNED_DRAW_VERSION);

  const victimEntry = attack34.census.entries.find((e) => toHex(e.txid) === toHex(victimTxid));
  const strangerEntry = attack34.census.entries.find((e) => toHex(e.txid) === toHex(strangerSameOpTxid));
  let flips = 0;
  for (let s = 0; s < 200; s++) {
    if (draw(attack34.census.entries, attack34.contract, s) !== draw(honest34.census.entries, honest34.contract, s)) flips++;
  }
  const gSigned = guardiansOf(attack34.census, FED, gKeys, null, true);
  const gRow = gSigned.find((g) => toHex(g.nodePubkey) === toHex(keyFor(VICTIM)));
  console.log('  FACTS (with victim advert update):', JSON.stringify({
    v34Flips: flips,
    strangerNodeSigned: strangerEntry.nodeSigned,
    guardianBondMatchesVictim: toHex(gRow.bondTxid) === toHex(victimTxid),
    guardianBondSats: String(gRow.bondSats),
  }));

  assert.equal(victimEntry.nodeSigned, true, 'victim own signed bond with advert update stays nodeSigned: true');
  assert.equal(victimEntry.advert.endpoint, 'https://node-updated.example');
  assert.equal(strangerEntry.nodeSigned, false, 'stranger unsigned bond must stay nodeSigned: false when group decider is an advert update');
  assert.equal(strangerEntry.advert.endpoint, 'https://node-updated.example', 'decider update still supplies advert fields');
  assert.equal(flips, 0, 'stranger copying operatorId must move 0/200 v34 draws even after victim advert update');
  assert.equal(toHex(gRow.bondTxid), toHex(victimTxid));
  assert.equal(gRow.bondSats, 100000n);
});

test('#3806 honest node with multiple own signed bond outputs keeps nodeSigned: true on all of them (with and without update)', () => {
  const multiNoUpd = buildCensus({ [HEIGHT - 25]: honestTxs, [HEIGHT - 15]: [victimTopUpTx] }, SIGNED_DRAW_VERSION);
  const multiWithUpd = buildCensus({ [HEIGHT - 25]: honestTxs, [HEIGHT - 15]: [victimTopUpTx], [HEIGHT - 10]: [victimUpdateTx] }, SIGNED_DRAW_VERSION);

  for (const [label, res] of [['no update', multiNoUpd], ['with update', multiWithUpd]]) {
    const mine = res.census.entries.filter((e) => toHex(e.pubkey) === toHex(keyFor(VICTIM)));
    assert.equal(mine.length, 2, `${label}: both honest outputs in census`);
    assert.ok(mine.every((e) => e.nodeSigned === true), `${label}: both honest signed outputs are nodeSigned: true`);
    assert.ok(mine.some((e) => toHex(e.txid) === toHex(victimTopUpTxid)));
    const gSigned = guardiansOf(res.census, FED, gKeys, null, true);
    const gRow = gSigned.find((g) => toHex(g.nodePubkey) === toHex(keyFor(VICTIM)));
    assert.equal(gRow.bondSats, 150000n, `${label}: both honest outputs sum in guardiansOf(signedOnly=true)`);
  }
});
