// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SLASH MARK, THE CENSUS BAR AND THE PAYOUT RULE (kanban #4894, spec 14807 point 1, 14810, owner decisions 2026-12-14): a SERVED_FOREIGN_FILE
// start carries 'ARN' SLASH <offence> <node key> in its OP_RETURN hint; at 6 deep every census of version 40 leaves that key out, read off
// the chain alike; the stakes are paid right after the slash confirms (one rule point), in full while the escrow lasts, the rest to the reserves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { slashMark, readSlashMark, SLASH_OFFENCE_CODE, SLASH_MARK_DEPTH, SLASH_PAYOUT_RULE, slashPayoutDue, slashPayoutDigest, slashClaimDigest, SLASH_CLAIM_WINDOW_MS } from '../src/served-file.js';
import * as servedFile from '../src/served-file.js';
import { barredByMarks } from '../src/census.js';
import { arbitrationCommitment } from '../src/arbitration-tx.js';
import { slashStartLeaf } from '../src/bond-script.js';
import { serializeSpend } from '../src/bond-spend.js';

const hex = (b) => Buffer.from(b).toString('hex');
const NODE = schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 51)));
const OTHER = schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 52)));
const CENSUS = schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 53)));
const verify = (s, m, k) => schnorr.verify(s, m, k);

/** A start-shaped spend: input 0 by the path-B leaf of `leafNode`, its OP_RETURN hint `hint`. */
function startTx({ leafNode = NODE, hint }) {
  return serializeSpend({ inputs: [{ txid: new Uint8Array(32).fill(7), vout: 0, sequence: 0xfffffffd }],
    outputs: [{ value: 100000n, script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32).fill(9)]) }, arbitrationCommitment(new Uint8Array(32).fill(3), 500, hint)],
    witnesses: [[new Uint8Array(64), new Uint8Array(64), slashStartLeaf(leafNode, CENSUS), Uint8Array.from([0xc0, ...new Uint8Array(32)])]] });
}

test('#4894 the SLASH mark: 37 bytes in the start\'s OP_RETURN hint, read back', () => {
  const m = slashMark({ key: NODE });
  assert.equal(m.length, 37); assert.equal(Buffer.from(m.subarray(0, 3)).toString(), 'ARN'); assert.equal(m[3], 0x01); assert.equal(m[4], SLASH_OFFENCE_CODE.SERVED_FOREIGN_FILE);
  assert.deepEqual(readSlashMark(m), { offence: 1, key: Uint8Array.from(NODE) });
  assert.equal(readSlashMark(new TextEncoder().encode('arena')), null);
  assert.ok(arbitrationCommitment(new Uint8Array(32), 1, m).script.length <= 83, 'a standard OP_RETURN');
});

test('#4894 the census bar is read off the chain: a marked start by that node\'s own path-B leaf, 6 deep - nothing else bars', () => {
  const marked = startTx({ hint: slashMark({ key: NODE }) });
  const blocks = (h, txs) => [{ height: h, transactions: txs }];
  assert.equal(SLASH_MARK_DEPTH, 6);
  assert.deepEqual([...barredByMarks(blocks(100, [marked]), 105)], [hex(NODE)], '6 deep: barred');
  assert.equal(barredByMarks(blocks(100, [marked]), 104).size, 0, '5 deep: not yet');
  // a mark naming another key than the bond's node: no bar (nobody bars a stranger)
  assert.equal(barredByMarks(blocks(100, [startTx({ hint: slashMark({ key: OTHER }) })]), 200).size, 0);
  // a mark on a spend that is no path-B start
  const plain = serializeSpend({ inputs: [{ txid: new Uint8Array(32).fill(7), vout: 0, sequence: 0 }], outputs: [arbitrationCommitment(new Uint8Array(32), 1, slashMark({ key: NODE }))], witnesses: [[new Uint8Array(64)]] });
  assert.equal(barredByMarks(blocks(100, [plain]), 200).size, 0);
  // another offence code, or the plain 'arena' hint: no bar
  const other = slashMark({ key: NODE }); other[4] = 0x02;
  assert.equal(barredByMarks(blocks(100, [startTx({ hint: other })]), 200).size, 0);
  assert.equal(barredByMarks(blocks(100, [startTx({ hint: new TextEncoder().encode('arena') })]), 200).size, 0);
});

test('#4894 #5239 #5080 the rule point: in order at once for 42 (spec ruling #5239 R3), the only rule; the overshoot pro rata at the end', () => {
  assert.equal(SLASH_PAYOUT_RULE, 'in-order', 'spec ruling #5239 R3: pocket claims are paid at once in claim order, an overshoot pro rata at the end');
  const keyOf = (i) => Uint8Array.from(Buffer.alloc(32, 60 + i));
  const T0 = 1_900_000_000_000;
  const slash = { id: 'ab'.repeat(32), node: hex(NODE), offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0 };
  const claim = (i, amount, atMs) => { const payTo = '5120' + hex(Buffer.alloc(32, i)); return { ticket: { id: `t${i}`, hoster: hex(NODE), round: 'cd'.repeat(32), amountMsat: amount, issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3, player: hex(schnorr.getPublicKey(keyOf(i))) }, payTo, atMs,
    sig: hex(schnorr.sign(slashClaimDigest({ slashId: slash.id, payTo }), keyOf(i))) }; };
  const claims = [claim(1, 2_000_000n, T0 + 10), claim(2, 3_000_000n, T0 + 20), claim(3, 4_000_000n, T0 + 30)];
  const now = slashPayoutDue({ slash, claims, escrowMsat: 6_000_000n, nowMs: T0 + 60000, verify });
  assert.deepEqual(now.due.map((d) => [d.ticket, d.msat]), [['t1', 2_000_000n], ['t2', 3_000_000n]], 'paid at once, in claim order, each in full; t3 waits');
  assert.equal(now.reservesMsat, null, 'the reserves wait for the window\'s end');
  const end = slashPayoutDue({ slash, claims, escrowMsat: 1_000_000n, paid: ['t1', 't2'], nowMs: T0 + SLASH_CLAIM_WINDOW_MS + 1, verify });
  assert.deepEqual(end.due.map((d) => [d.ticket, d.msat]), [['t3', 1_000_000n]], 'at the window\'s end the waiting claim takes what is left');
  assert.equal(end.proRata, true); assert.equal(end.reservesMsat, 0n);
  // kanban #5080: the options not taken are gone - no other rule is computed, and the pro-rata list of the whole window is no export
  for (const rule of ['as-claimed', 'window-end']) assert.throws(() => slashPayoutDue({ rule, slash, claims, escrowMsat: 6_000_000n, nowMs: T0 + 60000, verify }), /no payout rule/);
  assert.equal(servedFile.servedFileClaims, undefined, 'servedFileClaims (the window-end pro-rata list) is gone');
  // the payout list's digest binds every line
  const d1 = slashPayoutDigest({ slashId: slash.id, due: now.due, reservesMsat: 0n });
  const d2 = slashPayoutDigest({ slashId: slash.id, due: [{ ...now.due[0], payTo: '5120' + 'ff'.repeat(32) }, ...now.due.slice(1)], reservesMsat: 0n });
  assert.notEqual(hex(d1), hex(d2));
});
