// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH START MAY CARRY A SLASH MARK (kanban #7118): the census bars a key on a SERVED_FOREIGN_FILE mark in a true start, so a holder of the census key
// signs a start with that mark only for a proof of that offence, and a start for any other offence only without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createSlashStarter } from '../src/slash-start-run.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { BOND_TEMPLATE_V3 } from '../../arena-protocol/src/bond-script.js';
import { fromHex, taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { slashMark } from '../../arena-protocol/src/served-file.js';
import { fraudProofHash } from '../../arena-protocol/src/slash.js';
import { signSlashPresig, slashPresigDigest } from '../../arena-protocol/src/slash-presig.js';
import { buildSlashStart } from '../../arena-protocol/src/slash-start.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const secretOf = (n) => taggedHash('ARENA/test/StartMark', Uint8Array.of(n));
const nodeKey = schnorr.getPublicKey(secretOf(1)), censusKey = schnorr.getPublicKey(secretOf(2));
const bond = { txid: b32(0x71), vout: 1, value: 1000000n, script: fromHex(`5120${'74'.repeat(32)}`) };
const holdScript = fromHex(`5120${'75'.repeat(32)}`), proof = Uint8Array.of(7, 7, 7), TIP = 500;
const presig = signSlashPresig(slashPresigDigest({ bond, nodeKey, censusKey, holdScript }), (d) => schnorr.sign(d, secretOf(1)));
const entry = { txid: bond.txid, vout: bond.vout, pubkey: nodeKey, bondSats: String(bond.value), script: bond.script, hold: null, advert: { bondScriptTemplateVersion: BOND_TEMPLATE_V3, censusKey } };
const MARK = slashMark({ key: nodeKey }), PLAIN = new TextEncoder().encode('arena');

/** What a holder answers to a start for a proof of `kind`, its OP_RETURNs carrying `hints` in order. */
async function answer(kind, ...hints) {
  const judge = Object.assign(async (_bytes, at) => (at?.startHeight ? { verdict: undefined, why: 'judged as a slash that has started (#7761)' } : { verdict: true }), { read: () => ({ ok: true, kind, bond: { txid: bond.txid, vout: bond.vout }, roundId: b32(0x51), contract: {}, floorHeight: 100 }) });
  const holder = createSlashStarter({ key: b32(0x11), network: 'regtest', db: new DatabaseSync(':memory:'), store: { held: () => null }, thresholdOf: () => 4, tipHeight: async () => TIP,
    entriesAtTip: async () => [entry], heldProofs: async () => [], bytesOf: () => null, judge, holdsFor: () => ({ holds: [{ script: holdScript }] }), feeCoin: async () => ({ ok: false }), urlsOf: () => [], send: async () => 'x' });
  const proofId = fraudProofHash(proof);
  const { tx, prevouts } = buildSlashStart({ bond, holdScript, proofId, slashHeight: TIP, hint: hints[0], fee: { txid: b32(4), vout: 0, value: 700n, script: fromHex(`5120${'44'.repeat(32)}`) } });
  tx.outputs.push(...hints.slice(1).map((hint) => arbitrationCommitment(proofId, TIP, hint)));
  return holder.check({ proof: toHex(proof), presig: toHex(presig), prevouts: prevouts.map((p) => ({ value: String(p.value), script: toHex(p.script) })),
    tx: { version: tx.version, locktime: tx.locktime, inputs: tx.inputs.map((i) => ({ ...i, txid: toHex(i.txid) })), outputs: tx.outputs.map((o) => ({ value: String(o.value), script: toHex(o.script) })) } });
}

test('kanban #7118: a start for another offence is signed without a mark, and refused with one in any of its OP_RETURNs', async () => {
  const plain = await answer('abandoned', PLAIN);
  assert.equal(plain.ok, true, plain.why);
  for (const hints of [[MARK], [PLAIN, MARK]]) {
    const got = await answer('abandoned', ...hints);
    assert.equal(got.ok, false);
    assert.match(got.why, hints.length === 1 ? /only a SERVED_FOREIGN_FILE start carries a SLASH mark/ : /the hold and its OP_RETURN as outputs/);   // kanban #7215: a second OP_RETURN is no start's shape
  }
});

test('a SERVED_FOREIGN_FILE start is signed with the mark of its node key, and refused without', async () => {
  const good = await answer('served-file', MARK);
  assert.equal(good.ok, true, good.why);
  for (const hint of [PLAIN, slashMark({ key: censusKey })]) assert.equal((await answer('served-file', hint)).ok, false);
});
