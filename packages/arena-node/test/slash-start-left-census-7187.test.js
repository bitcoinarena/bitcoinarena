// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE THAT LEAVES THE CENSUS TAKES ITS BOND OUT OF NO SLASH (kanban #7187, slash-start-run.js bondsInReach): a true proof is filed, and signed by its holders,
// against the unspent bond of a node whose newest advertisement steps out, names no role or speaks another version. The census is derived from a chain mined at
// regtest's target under the seat's own contract for it (censusKeyContract, main.js keyCensusAt).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { censusKeyContract, encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';
import { CENSUS_KEY_VERSION } from '../../arena-protocol/src/constants.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { bond3OutputKey } from '../../arena-protocol/src/bond-script.js';
import { bondPresigDigest, signSlashPresig } from '../../arena-protocol/src/slash-presig.js';
import { fraudProofHash } from '../../arena-protocol/src/slash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex, taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { tweakPoint, bondSetFor } from '../src/curve.js';
import { gathersOf } from './census-sign-gathered.js';
const { bondsInReach, createSlashStarter } = await import('../src/slash-start-run.js');   // after the spy above
const { seatUrl } = await import('../src/census-sign.js');

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const tag = (n) => taggedHash('ARENA/test/StepOutSlash', Uint8Array.of(n));
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);

// THE CENSUS KEY, dealt at threshold 4 of 8; one honest holder of all 8 shares stands for the honest threshold
let a0 = toScalar(tag(1));
if (secp256k1.getPublicKey(tag(1), true)[0] === 3) a0 = N - a0;
const co = [a0, toScalar(tag(2)), toScalar(tag(3)), toScalar(tag(4))];
const share = (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n);
const censusKey = schnorr.getPublicKey(tag(1));
const record = encodeCensusKeyRecord({ networkId: NETWORK_ID_REGTEST, epoch: 1, publicKey: censusKey, censusHeight: 100, totalShares: 8, threshold: 4, transcriptHash: new Uint8Array(32) });
const held = { shares: new Map([1, 2, 3, 4, 5, 6, 7, 8].map((x) => [x, share(x)])), record };

const holderSecret = tag(30), holder = schnorr.getPublicKey(holderSecret);
const accusedSecret = tag(40), accused = schnorr.getPublicKey(accusedSecret);
const FIRST = 1000, BONDED = 1005, MATURITY = 1205, START = 1030;

const advert = { nodePubkey: accused, operatorId: 'op40', protocolVersions: [CENSUS_KEY_VERSION], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: 'ws://node40',
  region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 3,
  bondMaturityHeight: MATURITY, censusKey, ownerPubkey: accused, payoutPubkey: b32(3), guardianOf: [], timestamp: 1788700000000n };
const signed = (a) => schnorr.sign(advertId(a), accusedSecret);
const { outputKey } = bond3OutputKey({ nodeKey: accused, ownerKey: accused, censusKey, bondMaturity: MATURITY }, { tweakPoint });
const bondRaw = bondTransaction(advert, { outputKey, previousTxid: b32(0x31), signature: signed(advert) });
const bondTx = parseTransaction(bondRaw);
const bond = { txid: bondTx.txid, vout: 0, value: bondTx.outputs[0].value, script: bondTx.outputs[0].script };
const built = bondPresigDigest({ bond, advert, networkId: NETWORK_ID_REGTEST, tweakPoint });
const presig = signSlashPresig(built.digest, (d) => schnorr.sign(d, accusedSecret));
const updateOf = (a, previous) => advertUpdateTransaction(a, { bondTxid: bond.txid, bondVout: 0, signature: signed(a), previousTxid: b32(previous) });
const presigUpdate = updateOf({ ...advert, slashPresig: presig, timestamp: 1788700000001n }, 0x70);
// THE NODE'S ORDINARY MOVES: an advertisement update that says serving = false (owner page), names no role, or leaves this version out
const MOVES = { 'serving = false': { serving: false }, 'no role': { roles: [] }, 'another version': { protocolVersions: [CENSUS_KEY_VERSION - 1] } };
const moveOf = (change) => updateOf({ ...advert, ...change, timestamp: 1788700000002n }, 0x71);

const proofBytes = Uint8Array.of(9, 9, 9), proofId = fraudProofHash(proofBytes);

/** The seat's census at the tip, as main.js keyCensusAt derives it: the chain `at` (height -> raw transactions) up to `tip`. */
function censusAt(at, tip) {
  const view = chainOf(Array.from({ length: tip - FIRST + 1 }, (_, i) => ({ transactions: at[FIRST + i] || [] })), FIRST);
  const byTxid = new Map();
  for (const b of view.blocks) for (const raw of b.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const r = deriveCensus(view, { contract: censusKeyContract({ networkId: NETWORK_ID_REGTEST, network: 'regtest', height: tip, censusConfirmations: 6 }),
    bond: { ...bondSetFor('regtest'), standingKeys: [{ epoch: 0, publicKey: censusKey, height: 0 }] }, verifyUpdate: verify,
    resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(r.ok, true, r.why);
  return r;
}
const why = (c) => c.excluded.map((x) => x.why).join('; ');
const said = { ok: true, kind: 'named', roundId: null, contract: null, nodePubkey: accused, bond: { txid: bond.txid, vout: 0 }, floorHeight: BONDED };
const judge = Object.assign(async () => ({ verdict: true, why: 'stands' }), { read: () => said });

/** One pass of a seat that holds a true proof and all of the census key's shares: it files, and signs as the holder it asks. */
async function startOf(at, tip, over = {}) {
  const census = censusAt(at, tip), sent = [], logs = [];
  const starter = createSlashStarter({ key: holder, network: 'regtest', db: new DatabaseSync(':memory:'), store: { held: () => held }, thresholdOf: () => 4, totalOf: () => 8, tipHeight: async () => tip,
    entriesAtTip: async () => census.entries, bondsAtTip: async () => bondsInReach(census), heldProofs: async () => [{ proofId, bytes: proofBytes, seenMs: 0 }], bytesOf: () => null, judge,
    holdsFor: () => ({ holds: [{ script: built.hold.script }], presig, holdScript: built.hold.script }), feeCoin: async (_spk, value) => ({ ok: true, txid: 'ab'.repeat(32), vout: 0, value: BigInt(value) }),
    send: async (hex) => { sent.push(hex); return toHex([...parseTransaction(fromHex(hex)).txid].reverse()); }, urlsOf: () => [], fetchFn: async () => { throw new Error('no peer'); }, stepMs: 0, log: (l) => logs.push(l), ...over });
  await starter.pass();
  return { census, sent, logs };
}
const bonded = { [BONDED]: [bondRaw], [BONDED + 1]: [presigUpdate] };
const takesTheBond = (hex) => { const i = parseTransaction(fromHex(hex)).inputs[0]; return toHex(i.previousTxid) === toHex(bond.txid) && i.previousVout === 0; };

test('control: a true proof against a node of the census is filed', { timeout: 60000 }, async () => {
  const r = await startOf(bonded, START);
  assert.equal(r.census.entries.length, 1, why(r.census));
  assert.equal(r.sent.length, 1, r.logs.join(' | ')); assert.ok(takesTheBond(r.sent[0]));
});

for (const [name, change] of Object.entries(MOVES)) test(`#7187 a true proof is filed against the unspent bond of a node that left the census: ${name}`, { timeout: 60000 }, async () => {
  const r = await startOf({ ...bonded, [START]: [moveOf(change)] }, START);
  assert.equal(r.census.entries.length, 0, 'the node is not in the census'); assert.ok(r.census.excluded.length, why(r.census));
  assert.equal(r.sent.length, 1, `${why(r.census)} | ${r.logs.join(' | ')}`); assert.ok(takesTheBond(r.sent[0]));
});

test('#7187 a bond spent by its owner is not in reach, nor an output the census could not check', () => {
  const e = { ...censusAt(bonded, START).entries[0] }, out = (over) => ({ ...e, why: 'left out', ...over });
  assert.equal(bondsInReach({ entries: [], excluded: [out({ script: undefined }), out({ advert: undefined }), out({ advert: { ...e.advert, bondScriptTemplateVersion: 2 } })] }).length, 0);
  assert.equal(bondsInReach({ entries: [e], excluded: [out({ vout: 1 })] }).length, 2);
});

const urlsOf = (entries) => entries.map((e) => seatUrl(e.advert.endpoint));
const generationAt = () => ({ epoch: 3, height: 1 });
const holdersOf = async () => [{ key: toHex(holder), ids: [1, 2, 3, 4, 5, 6, 7] }, { key: toHex(accused), ids: [8] }];

test('the slash start is asked with the generation its holders sign with, and the total the node reads (kanban #6184)', { timeout: 60000 }, async () => {
  const before = gathersOf(undefined).length;
  const r = await startOf(bonded, START, { generationAt, holdersOf, urlsOf });
  assert.equal(r.sent.length, 1, r.logs.join(' | '));
  const mine = gathersOf(undefined).slice(before);
  assert.equal(mine.length, 1);
  const [{ generation, total }] = mine;
  assert.deepEqual([generation.epoch, generation.total, total], [3, 8, 8]);
  assert.deepEqual(generation.holders.map((h) => [h.key, h.ids, h.url]), [[toHex(accused), [8], urlsOf(r.census.entries)[0]]]);
});

for (const [name, over] of [['holdersOf', { generationAt, holdersOf: async () => { throw new Error('not read'); } }], ['generationAt', { generationAt: () => { throw new Error('not read'); }, holdersOf }]]) {
  test(`a slash start is filed where ${name} throws: no generation is named (kanban #6184)`, { timeout: 60000 }, async () => {
    const before = gathersOf(undefined).length;
    const r = await startOf(bonded, START, { ...over, urlsOf });
    assert.equal(r.sent.length, 1, r.logs.join(' | '));
    assert.deepEqual(gathersOf(undefined).slice(before).map((g) => g.generation), [null]);
  });
}
