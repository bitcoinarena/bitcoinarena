// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SERIES PUBLISHER'S FEE, PROVEN AT THE SEAT (§5A.52026.0.3): POST /series-publication { series, tx, parents }. The tx
// must be the series' first confirmed publication on the seat's own chain, its parents must prove its fee; then the seat keeps it and
// answers what the publisher is paid back (min(fee, 10,000 sat)). Anything else is refused by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { seriesTemplate, seriesIndexAt, seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
function rawTx(inputs, outputs) {
  const b = [];
  const u32 = (n) => b.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); b.push(inputs.length);
  for (const [txid, vout] of inputs) { b.push(...txid); u32(vout); b.push(0); u32(0xffffffff); }
  b.push(outputs.length);
  for (const [sats, script] of outputs) { let v = BigInt(sats); for (let i = 0; i < 8; i++) { b.push(Number(v & 255n)); v >>= 8n; } b.push(script.length, ...script); }
  u32(0);
  return Uint8Array.from(b);
}
const P2WPKH = [0x00, 0x14, ...new Array(20).fill(7)];
const hex = (u) => Buffer.from(u).toString('hex');


// wf1489 q91-2 (reorg / chain-view lag): the publication proof a seat keeps (POST /series-publication, or pulled from a peer -
// pullSeriesPublication) is INSERT OR IGNORE and "never dropped" (kanban #2638). A reorg that puts a different publication of the series
// first on the chain - the duty poster's own fee raise (bumpfee) of a publication the reorg sent back to the mempool, or a second
// publication - leaves this seat paying the publisher line of a transaction its chain no longer holds, while every seat that took its
// proof after the reorg pays the new one: two publisher lines, two settlement plans, and no threshold signs either (the split #2638 closed).
// SAFE: the publication a seat answers and settles by is the first confirmed publication on its chain now.
test('q91-2: a publication proof kept before a reorg is not held over the publication the chain confirms after it', async () => {
  const t = seriesTemplate({
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n,
    bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
    rankNumerator: 3, rankDenominator: 4, nodes: [b32(7), b32(8)] }, seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1);
  const sid = seriesId(t);
  const parent = rawTx([[b32(1), 0]], [[20000, P2WPKH]]);
  const pubA = rawTx([[parseTransaction(parent).txid, 0]], [[0, [...seriesPublicationOutput(sid).script]], [18750, P2WPKH]]);   // fee 1250 sat
  const pubB = rawTx([[parseTransaction(parent).txid, 0]], [[0, [...seriesPublicationOutput(sid).script]], [14000, P2WPKH]]);   // its fee raise: 6000 sat
  let view = { firstHeight: 100, blocks: [{ header: new Uint8Array(80), transactions: [] }, { header: new Uint8Array(80), transactions: [pubA] }] };
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, series: [t], chainFor: async () => view });
  try {
    const post = async (body) => { const r = await fetch(`http://127.0.0.1:${s.port}/series-publication`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, text: (await r.text()).trim() }; };
    const first = await post({ series: hex(sid), tx: hex(pubA), parents: [hex(parent)] });
    assert.equal(first.status, 200, first.text);
    // the reorg: block 101 is taken back, pubA goes back to the mempool, its fee raise pubB is mined in the new branch
    view = { firstHeight: 100, blocks: [{ header: new Uint8Array(80), transactions: [] }, { header: Uint8Array.from({ length: 80 }, () => 1), transactions: [pubB] }] };
    const oldAgain = await post({ series: hex(sid), tx: hex(pubA), parents: [hex(parent)] });
    const now = await post({ series: hex(sid), tx: hex(pubB), parents: [hex(parent)] });
    const kept = s.round.seriesPublication(sid);
    console.log(`  after the reorg: pubA re-posted ${oldAgain.status} "${oldAgain.text.slice(0, 60)}"; pubB posted ${now.status} ${now.text}; kept fee ${kept && kept.feeSats}`);
    assert.equal(oldAgain.status, 409, 'sanity: this seat\'s chain no longer holds pubA as the publication');
    assert.deepEqual(kept, { txid: toHex(parseTransaction(pubB).txid), feeSats: 6000n },
      `the seat still settles by pubA (fee ${kept && kept.feeSats}) - a transaction its own chain no longer holds - while a seat that took the proof after the reorg pays pubB's 6000`);
  } finally { await s.close(); }
});
