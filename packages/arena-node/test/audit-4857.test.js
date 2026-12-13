// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CENSUS KEY ON THE DAEMON (spec 5A.3B, kanban #972, #1041): the run on the chain's clock, its store and doors' checks, the anchor with its body in the witness, the forward scan.
// Real keygen and real transaction bytes; the chain and the wire between nodes are in memory. tools/census-key-regtest.mjs asks the same of real seats and a real bitcoind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan, censusKeyAnchorsInBlock } from '../src/census-key-chain.js';
import { censusKeyFailing, censusKeyFailingWarning } from '../../arena-protocol/src/census-key.js';
import { createCensusKeyRun, censusKeyPostOrder, censusKeySigners, CENSUS_KEY_POST_STEP, RESHARE_POST_STEP } from '../src/census-key-run.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { censusKeyCarrier, censusKeyAnchorSpend } from '../src/census-key-anchor.js';
import { censusKey0Shares, censusKeyAnchor, censusKeyBodyIn, censusKeyContract, censusKeyEnvelope, censusKeyRecordDue, censusKeyRecordId, censusKeyShares, censusHeightOfEpoch, decodeCensusKeyBody, encodeCensusKeyBody,
  encodeReshareList, reshareAnchor, reshareAnchorIn, reshareListIn, reshareReadyId, reshareWindow, standingKeysName } from '../../arena-protocol/src/census-key.js';
import { CENSUS_KEY_VERSION, BOND_SUM_VERSION } from '../../arena-protocol/src/constants.js';
import { lagrangeOf } from '../../arena-protocol/src/census-dkg.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { feldmanGroup } from '../src/curve.js';
import { CensusDkg } from '../src/dkg.js';
import { randomBytes } from 'node:crypto';
import { CENSUS_KEY_BOND_MIN, CENSUS_KEY_FIRST_HEIGHT, TESTNET4_CENSUS_KEY_FIRST_HEIGHT, censusKeyFirstHeight } from '../../arena-protocol/src/genesis.js';
import { decodeCensusDeal, joinSignedCensusDeal, splitSignedCensusDeal, censusDealId, encodeCensusDeal, censusRunId, founderRun } from '../../arena-protocol/src/census-dkg.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, WINDOW = clocksFor(NETWORK).clocks.foundingWindow, CONF = 1;
const NET = new Uint8Array(32).fill(9), EPOCH = 3, START = EPOCH * E, FIRST = START;
const BOND = CENSUS_KEY_BOND_MIN.regtest;
const verify = (s, d, k) => { try { return schnorr.verify(s, d, k); } catch { return false; } };
const hashOf = (h, branch = 'a') => `${branch}${String(h).padStart(63, '0')}`;

/** A block in Bitcoin's bytes: a header of zeros and the transactions. */
function blockOf(txs) {
  const parts = [new Uint8Array(80), Uint8Array.of(txs.length), ...txs];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const COINBASE = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');

function chain(tip = START) {
  const c = { tip, branch: 'a', mined: new Map(), mempool: [] };
  c.hashAt = (h) => (h <= c.tip ? hashOf(h, h >= (c.forkAt ?? Infinity) ? c.branch : 'a') : null);
  c.mine = (n = 1) => { for (let i = 0; i < n; i++) { c.tip += 1; c.mined.set(c.hashAt(c.tip), blockOf([COINBASE, ...c.mempool])); c.mempool = []; } };
  c.blockAt = (hash) => c.mined.get(hash) || blockOf([COINBASE]);
  return c;
}

const person = (i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, key: schnorr.getPublicKey(secret) }; };
const entriesOf = (nodes) => nodes.map((n, i) => ({ pubkey: n.key, bondSats: n.bond, txid: new Uint8Array(32).fill(i + 1), vout: 0, advert: { endpoint: `ws://n${i}`, ...(n.advert || {}) } }));

const fixedRecord = (over = {}) => ({ networkId: NET, epoch: EPOCH, publicKey: new Uint8Array(32).fill(4), censusHeight: START - CONF, totalShares: 3, threshold: 3, transcriptHash: new Uint8Array(32).fill(5), ...over });
const signaturesOf = (nodes, record) => nodes.map((n) => ({ key: n.key, signature: schnorr.sign(censusKeyRecordId(record), n.secret) })).sort((a, b) => (toHex(a.key) < toHex(b.key) ? -1 : 1));
function anchorTx(record, signatures, value = 10000n) {
  const secret = new Uint8Array(32).fill(200), carrier = censusKeyCarrier(secret, encodeCensusKeyBody({ record, signatures }));
  return censusKeyAnchorSpend({ carrier, secret, funding: { txid: '11'.repeat(32), vout: 0, value }, output: censusKeyAnchor(record) });
}


// REORG ANGLE (kanban #4857, wf20 e0-reorg-census-1): the census key scan only checks its TOP kept hash for a reorg (followReorg). A reorg that lands
// while one pass is walking several blocks leaves the lower heights read on the old branch and the higher ones on the new: the top then
// matches the chain, and the anchor read in the block that left the chain stands on this seat for good, while every seat that scanned
// after the reorg has no key. SAFE: a later pass notices that a kept height no longer holds its block and drops what it read there.
test('audit #4857: a reorg in the middle of one scan pass does not leave a reorged-out census key standing', async () => {
  const nodes = [person(0), person(1), person(2)].map((n) => ({ ...n, bond: BOND }));
  const entries = entriesOf(nodes);
  const c = chain(START + 1);
  const shares = censusKeyShares({ entries, network: NETWORK });
  const good = fixedRecord({ totalShares: shares.total, threshold: shares.threshold });
  c.mempool = [anchorTx(good, signaturesOf(nodes, good))];
  c.mine();
  const at = c.tip;          // the block holding the anchor
  c.mine(2);                  // two more on top: one pass reads all of them
  let flipped = false;
  const hashAt = (h) => {
    // the seat's bitcoind switches to a heavier branch forking at `at` right after the scan read block `at` (between two RPCs of one pass)
    if (!flipped && h === at + 1) { flipped = true; c.forkAt = at; c.branch = 'b'; }
    return c.hashAt(h);
  };
  const scan = createCensusKeyScan({ store: new CensusKeyStore(openStore(':memory:')), network: NETWORK, networkId: NET, firstHeight: FIRST, censusConfirmations: CONF,
    tipHeight: () => c.tip, blockHashAt: hashAt, blockAt: c.blockAt, censusEntriesAt: () => entries, verify, log: () => {} });
  await scan.pass();
  assert.ok(flipped, 'the reorg happened during the pass');
  assert.equal(c.hashAt(at), hashOf(at, 'b'), 'the anchor block is not on the chain any more');
  // the chain goes on; the scan passes again (and again)
  c.mine(1);
  await scan.pass();
  await scan.pass();
  const fresh = createCensusKeyScan({ store: new CensusKeyStore(openStore(':memory:')), network: NETWORK, networkId: NET, firstHeight: FIRST, censusConfirmations: CONF,
    tipHeight: () => c.tip, blockHashAt: c.hashAt, blockAt: c.blockAt, censusEntriesAt: () => entries, verify, log: () => {} });
  await fresh.pass();
  console.log(`  FACTS: standing keys on the seat whose pass the reorg crossed: ${scan.standing().length}; on a seat that scanned after it: ${fresh.standing().length}; anchors kept at ${at}: ${scan.status().anchors.filter((a) => a.height === at && a.stands).length}`);
  assert.equal(fresh.standing().length, 0, 'a seat scanning the new chain sees no key');
  assert.equal(scan.standing().length, fresh.standing().length, 'the seat the reorg crossed mid-pass agrees with the chain: the key left with its block');
});
