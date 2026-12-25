// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE WORKS OUT EACH PUBLIC SIGNATURE AND BOND ONCE (cards #5985, #5825). Counted at the curve library the page's curve
// calls (its objects are frozen, so page-curve.js is handed a counting copy of them), not in milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { entryFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId } from '../../arena-protocol/src/claim-key.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { bondFor, genesis } from '../../arena-node/test/curve.js';
import { schnorr } from '../../arena-node/src/schnorr.js';
import { attestedClaimKey } from '../src/join.js';

// what the page's curve asked of the library: signatures checked, points lifted for a bond's output key or aggregate
const ops = globalThis.pageCurveOps = { verify: 0, lift: 0 };
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (specifier !== '@noble/curves/secp256k1.js' || !String(context.parentURL).endsWith('/src/page-curve.js')) return found;
    return { url: `counted-curve:${found.url}`, shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith('counted-curve:')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `
      import * as real from ${JSON.stringify(url.slice('counted-curve:'.length))};
      const ops = globalThis.pageCurveOps;
      export const secp256k1 = real.secp256k1;
      export const schnorr = { ...real.schnorr,
        verify: (...a) => { ops.verify++; return real.schnorr.verify(...a); },
        utils: { ...real.schnorr.utils, lift_x: (x) => { ops.lift++; return real.schnorr.utils.lift_x(x); } } };
    ` };
  },
});
const { pageCurve } = await import('../src/page-curve.js');

const b32 = (n) => new Uint8Array(32).fill(n);
const delta = (from) => ({ verify: ops.verify - from.verify, lift: ops.lift - from.lift });

test('7 seats that hand 7 signatures of one claim key cost 7 checks, and reading it again costs none', async () => {
  const secrets = Array.from({ length: 7 }, (_, i) => b32(i + 1));
  const signerNodes = secrets.map((s) => schnorr.getPublicKey(s));
  const id = b32(9);
  const claimPk = pageCurve.pointFromScalar(12345n);
  const answers = signerNodes.map((signerNodePubkey, i) => {
    const a = { roundId: id, claimPk, signerNodePubkey };
    const body = encodeClaimKeyAttestation(a);
    const out = new Uint8Array(body.length + 64);
    out.set(body);
    out.set(schnorr.sign(claimKeyAttestationId(a), secrets[i]), body.length);
    return out;
  });
  const nodes = signerNodes.map((_, i) => `http://s${i}`);
  const fetcher = async (u) => new Response(answers[Number(/\/\/s(\d)/.exec(u)[1])], { status: 200 });
  let asked = 0;
  const curve = { ...pageCurve, verify: (...a) => { asked++; return pageCurve.verify(...a); } };
  const read = async () => {
    const from = asked;
    const got = await attestedClaimKey({ round: { id, settlementSlots: 7 }, nodes, signerNodes, curve, fetcher });
    assert.equal(got.ok, true, got.why);
    // the answers after the one that reached the threshold are still judged: wait for the last, with an end
    for (let i = 0; asked - from < 28 && i < 1000; i++) await new Promise(setImmediate);
    return toHex(got.claimPk);
  };

  let from = { ...ops };
  assert.equal(await read(), toHex(claimPk));
  assert.ok(asked > 7, `each answer is judged with every signature held: ${asked} asks`);
  assert.equal(delta(from).verify, 7);
  from = { ...ops };
  assert.equal(await read(), toHex(claimPk));
  assert.equal(delta(from).verify, 0);
});

test('a second census over the same bonds checks no signature and lifts no point', () => {
  const BONDS = 7, F = 900000;
  const bonds = [], updates = [];
  for (let i = 0; i < BONDS; i++) {
    const secret = b32(i + 21);
    const nodePubkey = schnorr.getPublicKey(secret);
    const advert = (timestamp) => ({ nodePubkey, operatorId: `op${i}`, protocolVersions: [42], roles: ['game', 'settlement'], hostedGames: [b32(1)],
      endpoint: `ws://node${i}`, region: 'eu', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
      bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp });
    const first = advert(1788700000000n);
    const tx = bondTransaction(first, { previousTxid: b32(100 + i), outputKey: bondFor(nodePubkey), signature: schnorr.sign(advertId(first), secret) });
    bonds.push(tx);
    const newer = advert(1788700100000n);
    updates.push(advertUpdateTransaction(newer, { bondTxid: parseTransaction(tx).txid, signature: schnorr.sign(advertId(newer), secret), previousTxid: b32(100 + i) }));
  }
  const view = chainOf([{ transactions: bonds }, { transactions: updates }, ...Array.from({ length: 40 }, () => ({ transactions: [] }))], F);
  const headers = view.blocks.map((b) => b.header);
  const proof = (txs, i) => ({ transaction: toHex(txs[i]), position: i, branch: merkleBranchOf(txs.map((t) => parseTransaction(t).txid), i).map(toHex) });
  const evidence = bonds.map((_, i) => ({ ...proof(bonds, i), update: proof(updates, i) }));
  const census = (censusHeight) => {
    const from = { ...ops };
    for (const item of evidence) {
      const got = entryFromEvidence(item, {
        contract: { networkId: NETWORK_ID_REGTEST, protocolVersion: 42, censusHeight, censusConfirmations: 6, bondMinSats: 50000n },
        headers, firstHeight: F, verify: pageCurve.verify,
        bond: { arbitrationKeys: genesis.arbitrationKeys, arbitrationK: genesis.arbitrationK, bondMaturity: genesis.bondMaturity,
          tweakPoint: pageCurve.bondTweakPoint, combine: pageCurve.bondCombine },
      });
      assert.equal(got.ok, true, got.why);
    }
    return delta(from);
  };

  const first = census(F + 20);
  assert.equal(first.verify, 2 * BONDS, 'each bond\'s own signature and its update\'s');
  assert.ok(first.lift >= BONDS, `each bond's output key is rebuilt: ${first.lift} points lifted`);
  assert.deepEqual(census(F + 21), { verify: 0, lift: 0 });
});

test('the kept checks are bounded, and the one used longest ago goes first', () => {
  const secret = b32(5);
  const key = schnorr.getPublicKey(secret);
  const msg = b32(6);
  const sig = schnorr.sign(msg, secret);
  const noPoint = b32(0xff);             // not below the field prime: refused at once, and kept like any answer
  let junk = 0;
  const fill = (n) => {
    for (let i = 0; i < n; i++, junk++) {
      const m = new Uint8Array(32);
      new DataView(m.buffer).setUint32(0, junk);
      assert.equal(pageCurve.verify(sig, m, noPoint), false);
    }
  };
  const checks = () => { const from = { ...ops }; assert.equal(pageCurve.verify(sig, msg, key), true); return delta(from).verify; };

  assert.equal(checks(), 1);
  fill(4095);
  assert.equal(checks(), 0, '4096 answers are held');
  fill(1);
  assert.equal(checks(), 0, 'the one used since is not the oldest');
  fill(4096);
  assert.equal(checks(), 1, 'pushed out, and worked out again to the same answer');
});
