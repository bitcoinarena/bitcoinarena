// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE OWNER KEY SIGNS, READ BY THE OWNER PAGE ITSELF (kanban #4788, attack audit 20 d2-page-installer 1): a template-3 bond's path-A
// withdrawal and a started bond's return are prepared by the node and signed on the owner page with the key from the 24 words (#1093 part 1).
// The node answered only a 32-byte digest, and the page signed it blind - a hacked node prepared the spend to ITS OWN address and the owner's
// Withdraw click signed the whole bond away. Now the node answers the unsigned spend itself (spendForPage) and the page rebuilds the digest
// from it (ownerSpendDigest): one input, one output paying the script of the address the owner typed, a bounded fee - and signs only that
// digest. The BIP-341 digest commits to the spent output's amount and script and to the leaf, so a node that lies about those gets a
// signature that verifies against nothing; the output and the fee are what the page has to read, and it reads them here.
import { tapSighash } from '../../arena-protocol/src/bond-spend.js';
import { tapLeafHash } from '../../arena-protocol/src/bond-script.js';
import { addressScript } from '../../arena-protocol/src/address.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

/** The most fee the page lets a prepared owner spend pay (sat): the node asks for 2 sat/vB, a few hundred sat. */
export const OWNER_SPEND_MAX_FEE = 10000n;
const DUST = 330n;

/** The unsigned spend as JSON for the page: { version, locktime, inputs, outputs, prevouts, leaf } (hex bytes, decimal sats). */
export function spendForPage({ tx, prevouts, leaf }) {
  const hex = (b) => (b instanceof Uint8Array ? toHex(b) : String(b));
  return {
    version: tx.version, locktime: tx.locktime,
    inputs: tx.inputs.map((i) => ({ txid: hex(i.txid), vout: i.vout, sequence: i.sequence })),
    outputs: tx.outputs.map((o) => ({ value: String(o.value), script: hex(o.script) })),
    prevouts: prevouts.map((p) => ({ value: String(p.value), script: hex(p.script) })),
    leaf: hex(leaf),
  };
}

const u32 = (v, what) => { if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Error(`the spend's ${what} is not a 32-bit number`); return v; };
const sats = (v, what) => { if (typeof v !== 'string' || !/^\d{1,16}$/.test(v)) throw new Error(`the spend's ${what} is not an amount`); return BigInt(v); };
const bytes = (v, what, len) => {
  if (typeof v !== 'string' || !/^([0-9a-f]{2})*$/i.test(v) || (len && v.length !== 2 * len) || v.length > 20000) throw new Error(`the spend's ${what} is not ${len ? `${len} bytes` : 'bytes'}`);
  return fromHex(v);
};

/**
 * The digest the owner key signs, rebuilt by the page from the node's unsigned `spend`, refused unless the spend takes one output whole to
 * `address` (the address the owner typed) at a fee of at most `maxFee`. Answers { digest (hex), value, fee } or throws why not.
 */
export function ownerSpendDigest(spend, address, { maxFee = OWNER_SPEND_MAX_FEE } = {}) {
  if (!spend || typeof spend !== 'object') throw new Error('the node sent no transaction to read, only something to sign');
  const typed = String(address || '').trim();
  const hrp = typed.toLowerCase().slice(0, typed.lastIndexOf('1'));
  const to = ['bc', 'tb', 'bcrt'].includes(hrp) ? addressScript(typed, hrp) : null;
  if (!to) throw new Error(`${typed || 'that'} is not a Bitcoin address this page can read`);
  const { inputs, outputs, prevouts } = spend;
  if (!Array.isArray(inputs) || inputs.length !== 1 || !Array.isArray(prevouts) || prevouts.length !== 1) throw new Error('the spend is not of one bond output');
  if (!Array.isArray(outputs) || outputs.length !== 1) throw new Error('the spend pays more than your address, or nothing');
  const out = { value: sats(outputs[0].value, 'output'), script: bytes(outputs[0].script, 'output script') };
  if (toHex(out.script) !== toHex(to)) throw new Error(`the node prepared a spend to another address than ${typed}: not signed`);
  const prev = { value: sats(prevouts[0].value, 'bond amount'), script: bytes(prevouts[0].script, 'bond script') };
  const fee = prev.value - out.value;
  if (out.value < DUST || fee <= 0n || fee > maxFee) throw new Error(`the spend pays a fee of ${fee} sat of ${prev.value}: not signed`);
  const input = { txid: bytes(inputs[0].txid, 'input', 32), vout: u32(inputs[0].vout, 'input index'), sequence: u32(inputs[0].sequence, 'sequence') };
  const leaf = bytes(spend.leaf, 'leaf');
  if (!leaf.length) throw new Error('the spend names no leaf');
  const digest = tapSighash({ version: u32(spend.version, 'version'), locktime: u32(spend.locktime, 'locktime'), inputs: [input], outputs: [out],
    prevouts: [prev], inputIndex: 0, leafHash: tapLeafHash(leaf) });
  return { digest: toHex(digest), value: String(out.value), fee: String(fee) };
}
