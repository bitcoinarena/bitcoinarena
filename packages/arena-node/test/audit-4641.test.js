// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4641 (from wf20-c0-longrun-census-2): a stranger's refused "ARN" 'K' anchors (any funded OP_RETURN tx on testnet4, wrong network id, no census read) are kept
// in census_key_anchors forever and every one of them is served by the unauthenticated GET /census-key (scan.status().anchors) and re-read by
// store.anchors() on each refresh / thresholdOf / totalOf. Safe: refused anchors are bounded (or pruned); the status answer stays bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan } from '../src/census-key-chain.js';
import { censusKeyAnchor, encodeCensusKeyBody } from '../../arena-protocol/src/census-key.js';
import { censusKeyCarrier, censusKeyAnchorSpend } from '../src/census-key-anchor.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, CONF = 1;
const NET = new Uint8Array(32).fill(9), EPOCH = 3, START = EPOCH * E, FIRST = START;
const hashOf = (h) => `a${String(h).padStart(63, '0')}`;
function blockOf(txs) {
  const n = txs.length, cnt = n < 253 ? Uint8Array.of(n) : Uint8Array.of(0xfd, n & 0xff, n >> 8);
  const parts = [new Uint8Array(80), cnt, ...txs];
  const out = new Uint8Array(parts.reduce((k, p) => k + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const COINBASE = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');

test('a stranger\'s refused census-key anchors must not pile up without bound in the store and the GET /census-key answer', async () => {
  const c = { tip: START, mined: new Map() };
  c.hashAt = (h) => (h <= c.tip ? hashOf(h) : null);
  c.blockAt = (hash) => c.mined.get(hash) || blockOf([COINBASE]);
  // the stranger's junk: a record for another network (refused before any census read), one cheap tx each, 1000 per block
  const record = { networkId: new Uint8Array(32).fill(1), epoch: EPOCH, publicKey: new Uint8Array(32).fill(4), censusHeight: START - CONF, totalShares: 3, threshold: 3, transcriptHash: new Uint8Array(32).fill(5) };
  const secret = new Uint8Array(32).fill(200);
  const raw = censusKeyAnchorSpend({ carrier: censusKeyCarrier(secret, encodeCensusKeyBody({ record, signatures: [] })), secret, funding: { txid: '11'.repeat(32), vout: 0, value: 10000n }, output: censusKeyAnchor(record) });
  const PER = 1000, BLOCKS = 20;
  for (let b = 0; b < BLOCKS; b++) { c.tip += 1; c.mined.set(c.hashAt(c.tip), blockOf([COINBASE, ...Array(PER).fill(raw)])); }
  const db = openStore(':memory:');
  const scan = createCensusKeyScan({ store: new CensusKeyStore(db), network: NETWORK, networkId: NET, firstHeight: FIRST, censusConfirmations: CONF, tipHeight: () => c.tip,
    blockHashAt: c.hashAt, blockAt: c.blockAt, censusEntriesAt: async () => null, censusNamedAt: async () => null, verify: () => false, log: () => {} });
  while ((await scan.pass()).read) { /* read every block */ }
  const rows = db.prepare('SELECT count(*) AS n FROM census_key_anchors').get().n;
  const body = JSON.stringify(scan.status());
  console.log(`  FACTS: ${PER * BLOCKS} refused stranger anchors over ${BLOCKS} blocks -> census_key_anchors rows ${rows}, GET /census-key answer ${body.length} bytes (${scan.status().anchors.length} anchors listed, ${scan.status().anchors.filter((a) => a.stands).length} stand)`);
  assert.ok(rows <= 1024, `refused anchors kept: ${rows}`);
  assert.ok(body.length <= 256 * 1024, `GET /census-key answer: ${body.length} bytes`);
});
