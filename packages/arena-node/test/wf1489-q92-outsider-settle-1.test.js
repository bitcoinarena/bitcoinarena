// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 outsider-settle 1. THE SERIES PUBLISHER'S FEE, PROVEN AT THE SEAT (§5A.52026.0.3): POST /series-publication { series, tx, parents }. The tx
// must be the series' first confirmed publication on the seat's own chain, its parents must prove its fee; then the seat keeps it and
// answers what the publisher is paid back (min(fee, 10,000 sat)). Anything else is refused by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { seriesTemplate, seriesIndexAt, seriesId, seriesPublicationOutput, seriesPublicationMessage } from '../../arena-protocol/src/series.js';
import { schnorr } from '@noble/curves/secp256k1.js';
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



const CREATOR = new Uint8Array(32).fill(0x31);
async function run({ version }) {
  const extra = version === undefined ? {} : { protocolVersion: version, creatorPubkey: schnorr.getPublicKey(CREATOR) };
  const mk = (back) => seriesTemplate({ ...extra,
    networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
    publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n,
    bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
    rankNumerator: 3, rankDenominator: 4, nodes: [b32(7), b32(8)] }, seriesIndexAt(NETWORK_ID_REGTEST, NOW) - back);
  const t1 = mk(1), t2 = mk(2);
  const s1 = seriesId(t1), s2 = seriesId(t2);
  const creatorParent = rawTx([[b32(1), 0]], [[20000, P2WPKH]]);
  const creatorPub = rawTx([[parseTransaction(creatorParent).txid, 0]], [[0, [...seriesPublicationOutput(s1).script]], [12000, P2WPKH]]);
  const strangerParent = rawTx([[b32(9), 0]], [[5000, P2WPKH]]);
  const strangerPub = rawTx([[parseTransaction(strangerParent).txid, 0]], [[0, [...seriesPublicationOutput(s1).script]], [0, [...seriesPublicationOutput(s2).script]], [4800, P2WPKH]]);
  const sig = hex(schnorr.sign(seriesPublicationMessage(s1, parseTransaction(creatorPub).txid), CREATOR));
  const view = { firstHeight: 100, blocks: [{ header: new Uint8Array(80), transactions: [strangerPub] }, { header: new Uint8Array(80), transactions: [creatorPub] }] };
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => NOW, series: [t1, t2], chainFor: async () => view });
  try {
    const post = async (body) => { const r = await fetch(`http://127.0.0.1:${s.port}/series-publication`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, text: (await r.text()).trim() }; };
    const unsigned = version === undefined ? null : await post({ series: hex(s1), tx: hex(creatorPub), parents: [hex(creatorParent)] });
    const mine = await post({ series: hex(s1), tx: hex(creatorPub), parents: [hex(creatorParent)], sig });
    const theirs = await post({ series: hex(s1), tx: hex(strangerPub), parents: [hex(strangerParent)] });
    const k = s.round.seriesPublication(s1);
    const paidBack = k ? (k.feeSats < 10000n ? k.feeSats : 10000n) : 0n;
    console.log(`  v${version ?? 'default'}: unsigned ${unsigned ? unsigned.status : '-'}, creator's ${mine.status}, stranger's ${theirs.status}; paid back ${paidBack}`);
    const proof = await (await fetch(`http://127.0.0.1:${s.port}/series-publication?series=${hex(s1)}`)).text();
    return { unsigned, mine, theirs, paidBack, k, creatorTxid: hex(parseTransaction(creatorPub).txid), proof, sig };
  } finally { await s.close(); }
}

// A SERIES PUBLICATION IS A BARE OP_RETURN ("ARN" SERIES series_id) ANYONE CAN WRITE, AND THE FIRST CONFIRMED ONE TOOK THE SERIES' PLACE
// (series.js findSeriesPublication, no creator check). A stranger who learns a series id gets one cheap transaction of its own confirmed first -
// here carrying the payloads of two series, which #2853 reimburses for none. RULING #4447 (a) (comment 13483, kanban #4284): for a series of
// version 40 or later the publication is the earliest confirmed one its creator signed (BIP-340 over series id and txid); the stranger's copy
// is no publication of it, the creator's signed one is, and its fee back is paid.
test('wf1489 q92-1: version 40 - a stranger\'s earlier bare series payload does not take away the creator\'s publication fee back', async () => {
  const r = await run({ version: 40 });
  assert.equal(r.unsigned.status, 422, 'a version-40 publication without its creator\'s signature is refused');
  assert.equal(r.mine.status, 200, r.mine.text);
  assert.equal(r.paidBack, 8000n, `the creator paid 8000 sat to publish its series and is paid back ${r.paidBack} sat`);
  assert.equal(r.k.txid, r.creatorTxid);
  assert.equal(JSON.parse(r.proof).sig, r.sig, 'the kept proof a peer pulls carries the creator\'s signature');
});

// RULING #4447 (c): below 40 the first confirmed carrier stands as before (release notes) - the stranger's copy still takes the series' place
test('wf1489 q92-1: below version 40 the first confirmed carrier stands (ruling #4447 (c))', async () => {
  const r = await run({ version: undefined });
  assert.equal(r.mine.status, 409, r.mine.text);
  assert.equal(r.paidBack, 0n);
});

// RULING #4447 point 3: ONE RULE FOR EVERY READ - the role read (isBackupRound, the grid's day markers) and the beacon proof (roster.js) find
// the publication with the same `signed` rule the fee back uses: the stranger's earlier block is passed over, the creator's signed one found
test('wf1489 q92-1: version 40 - the role and beacon reads find the creator\'s signed publication, not the stranger\'s earlier copy', async () => {
  const { Round } = await import('../src/round.js');
  const { findSeriesPublication: indexed } = await import('../src/roster.js');
  const sid = b32(0x44), other = b32(0x45);
  const out = (id) => [0, [...seriesPublicationOutput(id).script]];
  const stranger = rawTx([[b32(9), 0]], [out(sid), out(other), [4800, P2WPKH]]);
  const creator = rawTx([[b32(1), 0]], [out(sid), [12000, P2WPKH]]);
  const view = { firstHeight: 100, blocks: [{ header: new Uint8Array(80), transactions: [stranger] }, { header: new Uint8Array(80), transactions: [creator] }] };
  const round = new Round(openStore(':memory:'));
  const c40 = { seriesId: sid, protocolVersion: 40, creatorPubkey: schnorr.getPublicKey(CREATOR) };
  assert.equal(indexed(view, sid, { signed: round.seriesPublicationRule(c40) }), null, 'no signed proof kept: no publication');
  const txid = parseTransaction(creator).txid;
  round.putSeriesPublicationSig(sid, hex(txid), schnorr.sign(seriesPublicationMessage(sid, txid), CREATOR));
  const got = indexed(view, sid, { signed: round.seriesPublicationRule(c40) });
  assert.equal(got.height, 101);
  assert.equal(hex(got.tx.txid), hex(txid));
  assert.equal(indexed(view, sid, { signed: round.seriesPublicationRule({ seriesId: sid }) }).height, 100, 'below 40 the first carrier stands');
});
