// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAKES BACK FROM A SERVED_FOREIGN_FILE ESCROW (kanban #4894, spec 14810 points 5-6): the spend pays each due claim, the rest back to a payout
// escrow (no wait) while the window is open and to the reserves output at its end; the reserves are spent only as a passed proposal names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { tweakPoint } from '../src/curve.js';
import { payoutEscrowOutput, reservesOutput, servedFilePayoutSpend, reservesSpendStands, PAYOUT_MARK } from '../../arena-protocol/src/served-file-payout.js';
import { slashEscrowOutput } from '../../arena-protocol/src/slash-release.js';

const hex = (b) => Buffer.from(b).toString('hex');
const KEY = schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 81)));
const curve = { tweakPoint };
const first = slashEscrowOutput({ censusKey: KEY, fallbackBlocks: 24 }, curve);
const change = payoutEscrowOutput({ censusKey: KEY }, curve), reserves = reservesOutput({ censusKey: KEY }, curve);
const escrow = { txid: new Uint8Array(32).fill(5), vout: 1, value: 100_000n, leafHash: first.leaves.fallback, sequence: 24, script: first.script };
const pay = (i) => '5120' + hex(Buffer.alloc(32, i));

test('#4894 a payout pays each due stake, keeps the rest in a payout escrow while the window is open, and closes to the reserves', () => {
  assert.notEqual(hex(change.script), hex(reserves.script)); assert.notEqual(hex(change.script), hex(first.script));
  const b = servedFilePayoutSpend({ escrow, proofId: new Uint8Array(32).fill(9), due: [{ ticket: 't1', payTo: pay(1), msat: 20_000_000n }, { ticket: 't2', payTo: pay(2), msat: 100_000n }],
    reservesMsat: null, change, reserves, feeSats: 1000n });
  assert.equal(b.ok, true, b.why);
  assert.deepEqual([...b.tx.outputs[0].script.subarray(2, 6)], PAYOUT_MARK, 'it names the slash it pays');
  assert.deepEqual(b.tx.outputs.slice(1).map((o) => [hex(o.script), o.value]), [[pay(1), 20_000n], [hex(change.script), 100_000n - 20_000n - 1000n]], 'a stake under dust stays for the next');
  assert.deepEqual(b.paid, ['t1']); assert.equal(b.tx.inputs[0].sequence, 24, 'the first escrow waits its leaf');
  const end = servedFilePayoutSpend({ escrow: { ...escrow, sequence: 0xfffffffd, leafHash: change.leafHash, script: change.script }, proofId: new Uint8Array(32).fill(9), due: [], reservesMsat: 79_000_000n, change, reserves, feeSats: 1000n });
  assert.equal(end.ok, true); assert.equal(hex(end.tx.outputs[1].script), hex(reserves.script)); assert.equal(end.closing, true);
  assert.equal(servedFilePayoutSpend({ escrow, proofId: new Uint8Array(32), due: [], reservesMsat: null, change, reserves, feeSats: 1000n }).ok, false, 'nothing due, nothing spent');
  assert.equal(servedFilePayoutSpend({ escrow, proofId: new Uint8Array(32), due: [{ ticket: 'x', payTo: pay(3), msat: 200_000_000n }], reservesMsat: null, change, reserves, feeSats: 1000n }).ok, false);
});

test('#4894 the reserves are spent only as a passed and activated ballot proposal names the spend', () => {
  const outputs = [{ value: 50_000n, script: Buffer.from(pay(7), 'hex') }];
  assert.equal(reservesSpendStands({ outputs, proposals: [] }).ok, false);
  assert.equal(reservesSpendStands({ outputs, proposals: [{ phase: 'voting', spend: { sats: '50000', script: pay(7) } }] }).ok, false, 'not before it activates');
  assert.equal(reservesSpendStands({ outputs, proposals: [{ phase: 'activated', spend: { sats: '50001', script: pay(7) } }] }).ok, false, 'not another amount');
  assert.equal(reservesSpendStands({ outputs, proposals: [{ phase: 'activated', spend: { sats: '50000', script: pay(7) } }] }).ok, true);
});

test('#4894 the fallback out of the hold pays the known claims itself (owner decision): one output per claim, first come while the hold lasts, the rest to the escrow', async () => {
  const { fallbackClaims } = await import('../../arena-protocol/src/served-file-payout.js');
  const { buildSlashPayoutTable, decodeSlashPayoutTable, encodeSlashPayoutTable } = await import('../../arena-protocol/src/slash.js');
  const due = [1, 2, 3].map((i) => ({ ticket: hex(Buffer.alloc(32, i)), payTo: pay(i), player: hex(Buffer.alloc(32, 40 + i)), msat: BigInt(i) * 30_000_000n }));
  const fc = fallbackClaims([...due, { ticket: hex(Buffer.alloc(32, 9)), payTo: pay(9), msat: 100_000n }]);
  assert.equal(fc.carriers.length, 3, 'a claim under dust waits for the escrow path');
  const hold = 100_000n, fee = 500n, filer = { script: Buffer.from(pay(8), 'hex'), sats: 700n };
  const left = hold - fee - filer.sats;
  const t = buildSlashPayoutTable({ networkId: new Uint8Array(32), roundId: new Uint8Array(32), proofId: new Uint8Array(32).fill(7), bond: { txid: new Uint8Array(32).fill(1), vout: 0, value: hold },
    filer, carriers: fc.carriers, entries: fc.entriesFor(left), feeSats: fee, escrowScript: first.script, marginMsat: 0n });
  assert.equal(t.ok, true, t.why);
  assert.deepEqual(t.table.outputs.map((o) => [o.pays, o.value]), [['filer', 700n], ['player_carrier', 30_000n], ['player_carrier', 60_000n], ['escrow', hold - fee - 700n - 90_000n]],
    'the first two fit; the third (90,000 sat) takes the escrow path later');
  assert.equal(hex(t.table.outputs[1].script), pay(1)); assert.equal(hex(t.table.outputs[2].script), pay(2));
  assert.deepEqual(decodeSlashPayoutTable(encodeSlashPayoutTable(t.table)).entries.map((e) => hex(e.entryId)), [due[0].ticket, due[1].ticket], 'the table names the tickets it paid');
});
