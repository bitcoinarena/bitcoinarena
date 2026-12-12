// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER PAGE SIGNS ONLY THE BOND SPEND IT READ (kanban #4788, attack audit 20 d2-page-installer 1): the page signed whatever 32-byte digest
// the node answered to POST /owner/bond-withdraw, so a hacked node prepared the template-3 path-A spend to ITS OWN address and the owner's
// Withdraw click signed the whole bond away (the hold output's return the same). The page's own code (pages/owner.html: bondPost, ownerSign)
// runs here with the page's crypto (src/owner-spend.js is what pages/owner-entry.js bundles).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ownBondOf, withdrawToSign, withdrawWithOwnerSignature } from '../src/bond-withdraw.js';
import { returnToSign, withOwnerSignature } from '../src/hold-return.js';
import * as ownerSpend from '../src/owner-spend.js';
import { holdOutputKey } from '../../arena-protocol/src/bond-script.js';
import { tweakPoint } from '../src/curve.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { taprootAddress } from '../../arena-protocol/src/address.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { emergencyCodeBytes, emergencySecret } from '../../arena-protocol/src/emergency.js';

const seed = new Uint8Array(32).fill(9);
const ownerSecret = emergencySecret(emergencyCodeBytes(seed)), ownerKey = schnorr.getPublicKey(ownerSecret);
const nodeKey = schnorr.getPublicKey(new Uint8Array(32).fill(5)), censusKey = schnorr.getPublicKey(new Uint8Array(32).fill(6));
const entry = { pubkey: nodeKey, txid: new Uint8Array(32).fill(1), vout: 0, bondSats: 50000n, height: 100,
  advert: { bondMaturityHeight: 300, bondScriptTemplateVersion: 3, censusKey, ownerPubkey: ownerKey, operatorId: 'op' } };
const bond = ownBondOf([entry], toHex(nodeKey));
const ownersAddress = taprootAddress(new Uint8Array(32).fill(0x11), 'bcrt');   // typed on the Bond screen
const ownersScript = fromHex(`5120${'11'.repeat(32)}`);
const thief = fromHex(`5120${'66'.repeat(32)}`);                              // the hacked node's own address

// the page's signer and its POST to /owner/bond-withdraw, taken from the page as served; before kanban #4788 the page had no bondPost
function pagePart(post) {
  const html = readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8');
  const marked = html.indexOf('// THE OWNER KEY SIGNS ONLY WHAT THIS PAGE READ');
  const start = marked > 0 ? marked : html.indexOf('async function ownerSign(');
  const end = html.indexOf('\nfunction bondPanel()', start);
  assert.ok(start > 0 && end > start, 'ownerSign found in the page');
  const C = { toHex, fromHex, pubkeyOf: (s) => schnorr.getPublicKey(s), sign: (m, s) => schnorr.sign(m, s), emergencySecret, emergencyCodeBytes,
    ownerSpendDigest: ownerSpend.ownerSpendDigest, parseEmergencyCode: () => { throw new Error('no code typed in this test'); } };
  // eslint-disable-next-line no-new-func
  return new Function('C', 'readSeed', 'prompt', 'post', `${html.slice(start, end)}; return { ownerSign, bondPost: typeof bondPost === 'function' ? bondPost : post };`)(C, () => seed, () => null, post);
}
// the owner's click: the page posts the typed address, the node answers, the page signs; the signature or null
async function click(answer) {
  const { ownerSign, bondPost } = pagePart(async () => answer);
  const r = await bondPost('/owner/bond-withdraw', { action: 'bond-withdraw', args: { address: ownersAddress, feeRate: 2 } });
  try { return await ownerSign(r.sign.digest, r.sign.ownerKey); } catch { return null; }
}
const answerOf = (prepared) => ({ ok: true, sign: { digest: prepared.digest, ownerKey: prepared.ownerKey, fee: prepared.fee, value: prepared.value, what: 'the bond, to your address', spend: prepared.spend } });
const paidTo = (prepared, sig) => { try { return toHex(parseTransaction(fromHex(withdrawWithOwnerSignature(prepared, sig).hex)).outputs[0].script); } catch { return null; } };

test('a hacked node cannot get the owner page to sign its template-3 bond away to the node\'s own address', async () => {
  const prepared = withdrawToSign({ bond, nodeKey, network: 'regtest', script: thief });
  const sig = await click(answerOf(prepared));
  assert.notEqual(paidTo(prepared, sig), toHex(thief), `the page signed the node's digest blind: the whole bond (${prepared.value} sat) to the node's address`);
  // the spend shown pays the owner, the digest asked for is the thief's spend: refused too
  const honest = withdrawToSign({ bond, nodeKey, network: 'regtest', script: ownersScript });
  const lying = await click({ ok: true, sign: { ...answerOf(honest).sign, digest: prepared.digest } });
  assert.equal(paidTo(prepared, lying), null, 'a digest that is not the shown spend\'s is not signed');
  // an answer with a digest and no spend (the node of before, or one that hides it) is not signed
  assert.equal(await click({ ok: true, sign: { digest: prepared.digest, ownerKey: prepared.ownerKey } }), null);
});

test('a spend that pays a fee past the bound is not signed', async () => {
  const greedy = withdrawToSign({ bond, nodeKey, network: 'regtest', script: ownersScript, feeRate: 100 });   // about 13,800 sat
  assert.ok(BigInt(greedy.fee) > ownerSpend.OWNER_SPEND_MAX_FEE);
  assert.equal(await click(answerOf(greedy)), null);
});

test('the honest withdrawal to the typed address is signed and moves the bond there', async () => {
  const prepared = withdrawToSign({ bond, nodeKey, network: 'regtest', script: ownersScript });
  const sig = await click(answerOf(prepared));
  assert.equal(paidTo(prepared, sig), toHex(ownersScript));
  assert.equal(ownerSpend.ownerSpendDigest(prepared.spend, ownersAddress).digest, prepared.digest, 'the page rebuilds the node\'s digest byte for byte');
});

test('the hold output\'s return: the page rebuilds its digest, and one to the node\'s address is refused', () => {
  const hold = holdOutputKey({ ownerKey, censusKey, panelA: [], panelB: [], bondMaturity: 1000, holdBlocks: 6, returnBlocks: 432, fallbackBlocks: 288 }, { tweakPoint });
  const start = { txid: new Uint8Array(32).fill(0x66), value: 100000000n, hold, proofId: null };
  const back = returnToSign({ start, bondMaturity: 1000, returnBlocks: 432, toScript: ownersScript, feeSats: 330n });
  const rebuilt = ownerSpend.ownerSpendDigest(back.spend, ownersAddress);
  assert.equal(rebuilt.digest, back.digest);
  const tx = parseTransaction(fromHex(withOwnerSignature(back, toHex(schnorr.sign(fromHex(rebuilt.digest), ownerSecret)), ownerKey)));
  assert.equal(toHex(tx.outputs[0].script), toHex(ownersScript));
  const stolen = returnToSign({ start, bondMaturity: 1000, returnBlocks: 432, toScript: thief, feeSats: 330n });
  assert.throws(() => ownerSpend.ownerSpendDigest(stolen.spend, ownersAddress), /another address/);
});
