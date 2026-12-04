// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FALSE-CLIENT SLASH PROOF (kanban #3983, #3925 step 9, spec §25B.7, protocol 41): a node's signed /play answer whose body is no client of the
// manifest, or a signed /asset answer whose body is not the bytes its hash names, is a complete proof under the slash-proof tag with its own type byte.
// The proof's bytes before the signature were computed apart (Python struct) and are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../src/hash.js';
import { TYPE_CLIENT_SLASH_PROOF, TYPE_AUDIT_SLASH_PROOF } from '../src/constants.js';
import { servedHeader, SERVED_KIND } from '../src/served-sig.js';
import { encodeClientSlashProof, decodeClientSlashProof, clientSlashProofOf, slashHoldsOnClient, CLIENT_SLASH_PROOF_BYTES, FALSE_CLIENT } from '../src/client-slash.js';
import { encodeFraudProof, decodeFraudProof, readEvidence, fraudProofHash, OFFENCES, affectedEntries } from '../src/slash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const sha = (b) => createHash('sha256').update(b).digest();
const SECRET = new Uint8Array(32).fill(0x21), NODE = schnorr.getPublicKey(SECRET);
const ROUND = new Uint8Array(32).fill(0x11), BOND = new Uint8Array(32).fill(0x33);
const CLIENT = Buffer.from('<!doctype html><title>the game</title>'), FALSE = Buffer.from('<!doctype html><title>the game</title><script>steal()</script>');
const TIME = 1779840000;
const contract = { protocolVersion: 41 };
const advert = { nodePubkey: NODE, bondTxid: BOND, bondVout: 2 };
const headerOf = (kind, subject, body, secret = SECRET) => servedHeader({ kind, subject, bodyHash: sha(body), time: TIME, nodeKey: schnorr.getPublicKey(secret), sign: (d) => schnorr.sign(d, secret) });
// computed apart: struct.pack('>BH', 0x59, 1) + round + (node: 32 zero bytes here, compared apart) + bond + struct.pack('>IB', 2, 1) + round + sha256(FALSE) + struct.pack('>Q', TIME)
const HEAD_VECTOR = '59000111111111111111111111111111111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000000333333333333333333333333333333333333333333333333333333333333333300000002011111111111111111111111111111111111111111111111111111111111111111496ce3820848ceaf2699398995a437bbece51df247324a4da1430f02225433aa000000006a163400';   // the node key's 32 bytes as zeros

const proofOf = (kind, subject, body, secret = SECRET) => decodeClientSlashProof(clientSlashProofOf({ roundId: ROUND, header: headerOf(kind, subject, body, secret), kind, subject, bodyHash: sha(body), bondTxid: BOND, bondVout: 2 }));

test('#3983 the proof: 240 bytes, its own type byte, read back; fixed fields as computed apart', () => {
  const bytes = clientSlashProofOf({ roundId: ROUND, header: headerOf(SERVED_KIND.PLAY, ROUND, FALSE), kind: SERVED_KIND.PLAY, subject: ROUND, bodyHash: sha(FALSE), bondTxid: BOND, bondVout: 2 });
  assert.equal(bytes.length, CLIENT_SLASH_PROOF_BYTES);
  assert.equal(TYPE_CLIENT_SLASH_PROOF, 0x59); assert.notEqual(TYPE_CLIENT_SLASH_PROOF, TYPE_AUDIT_SLASH_PROOF);
  const head = toHex(bytes.subarray(0, 176));
  console.log(`node ${toHex(NODE)} false ${toHex(sha(FALSE))}\nhead ${head}`);
  assert.equal(head.slice(0, 70), HEAD_VECTOR.slice(0, 70));
  assert.equal(head.slice(70, 134), toHex(NODE), 'the node key from the header');
  assert.equal(head.slice(134), HEAD_VECTOR.slice(134), 'after the node key');
  const p = decodeClientSlashProof(bytes);
  assert.deepEqual([toHex(p.nodePubkey), p.bondVout, p.kind, Number(p.time)], [toHex(NODE), 2, 1, TIME]);
  assert.deepEqual(encodeClientSlashProof(p), bytes);
  assert.throws(() => decodeClientSlashProof(Uint8Array.from([...bytes, 0])), /trailing/);
  const other = bytes.slice(); other[103] = 3;   // the kind byte
  assert.throws(() => decodeClientSlashProof(other), /\/play or an \/asset/);
  // inside a fraud proof it reads as its own kind, under the slash-proof tag
  const fp = encodeFraudProof({ evidence: bytes, contract: new Uint8Array([1, 2, 3]) });
  const got = readEvidence(decodeFraudProof(fp).evidence);
  assert.equal(got.kind, 'client');
  assert.equal(toHex(got.proof.roundId), toHex(ROUND));
  assert.equal(fraudProofHash(fp).length, 32);
  assert.ok(OFFENCES.includes(FALSE_CLIENT));
  assert.deepEqual(affectedEntries({ offence: FALSE_CLIENT, entries: [{ activated: true }] }), { ok: true, affected: [] }, 'it names no entry: the bond to the reserves');
});

test('#3983 a signed /play body the manifest does not name slashes; the manifest\'s own client, a stranger\'s signature, a 40 round or another bond do not', () => {
  const clients = [toHex(sha(CLIENT))];
  const yes = slashHoldsOnClient({ proof: proofOf(SERVED_KIND.PLAY, ROUND, FALSE), contract, clients, advert, verify });
  assert.deepEqual([yes.slashed, yes.offence, toHex(yes.bond.txid), yes.bond.vout], [true, FALSE_CLIENT, toHex(BOND), 2]);
  assert.match(slashHoldsOnClient({ proof: proofOf(SERVED_KIND.PLAY, ROUND, CLIENT), contract, clients, advert, verify }).why, /a client the manifest names/);
  assert.match(slashHoldsOnClient({ proof: proofOf(SERVED_KIND.PLAY, ROUND, FALSE), contract: { protocolVersion: 40 }, clients, advert, verify }).why, /below protocol 41/);
  assert.match(slashHoldsOnClient({ proof: proofOf(SERVED_KIND.PLAY, ROUND, FALSE), contract, clients, advert: { ...advert, bondVout: 0 }, verify }).why, /the node advertised/);
  // the header signed by another key but the proof naming this node: the signature does not stand
  const forged = { ...proofOf(SERVED_KIND.PLAY, ROUND, FALSE, new Uint8Array(32).fill(0x22)), nodePubkey: NODE };
  assert.match(slashHoldsOnClient({ proof: forged, contract, clients, advert, verify }).why, /not the accused node's/);
  // a /play answer signed for another round
  assert.match(slashHoldsOnClient({ proof: { ...proofOf(SERVED_KIND.PLAY, new Uint8Array(32).fill(0x12), FALSE), roundId: ROUND }, contract, clients, advert, verify }).why, /names another/);
});

test('#3983 a signed /asset body that is not the bytes its hash names slashes; the right bytes do not', () => {
  const asset = Buffer.from('wasm bytes'), name = sha(asset);
  assert.equal(slashHoldsOnClient({ proof: proofOf(SERVED_KIND.ASSET, name, Buffer.from('other bytes')), contract, clients: [], advert, verify }).slashed, true);
  assert.match(slashHoldsOnClient({ proof: proofOf(SERVED_KIND.ASSET, name, asset), contract, clients: [], advert, verify }).why, /the bytes its hash names/);
});
