// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAKES BACK FROM A SERVED_FOREIGN_FILE ESCROW (kanban #4894, spec 14810 points 5-6): the spend pays each due claim, the rest back to a payout
// escrow (no wait) while the window is open and to the reserves output at its end; the reserves are spent only as a passed proposal names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { tweakPoint } from '../src/curve.js';
import { payoutEscrowOutput, payoutVsize, reservesOutput, servedFilePayoutSpend, reservesSpendStands, PAYOUT_MARK } from '../../arena-protocol/src/served-file-payout.js';
import { escrowWitness, slashEscrowOutput, vsizeOfSpend } from '../../arena-protocol/src/slash-release.js';
import { scriptPathWitness } from '../../arena-protocol/src/bond-spend.js';
import { slashPayoutDue, SLASH_CLAIM_WINDOW_MS } from '../../arena-protocol/src/served-file.js';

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

// ---- the fee (kanban #7706) ----
const sig = new Uint8Array(64);
const onFirst = escrowWitness({ escrow: first, path: 'fallback', signature: sig }), onChange = scriptPathWitness({ stack: [sig], script: change.leaf, controlBlock: change.controlBlock });
const nth = (n) => hex(Buffer.alloc(32)).slice(0, 56) + n.toString(16).padStart(8, '0');
const SCRIPTS = [(n) => `5120${nth(n)}`, (n) => `0014${nth(n).slice(24)}`, (n) => `76a914${nth(n).slice(24)}88ac`, (n) => `a914${nth(n).slice(24)}87`];
test('#7706 the fee is the start\'s rate times the size the signed spend really has, from 1 to 1,000 payees of every script, on both legs', () => {
  for (const [witness, leg] of [[onFirst, first.leaves.fallback], [onChange, change.leafHash]]) for (const n of [1, 15, 19, 40, 250, 251, 252, 300, 999, 1000]) for (const rate of [1n, 7n]) {
    const due = Array.from({ length: n }, (_, i) => ({ ticket: nth(i), payTo: SCRIPTS[i % 4](i), msat: 1_000_000n }));
    const b = servedFilePayoutSpend({ escrow: { ...escrow, leafHash: leg, value: 10_000_000n }, proofId: new Uint8Array(32).fill(9), due, reservesMsat: null, change, reserves, feeSats: (paid) => rate * BigInt(payoutVsize({ ...paid, witness })) });
    assert.equal(b.ok, true, b.why); assert.equal(b.paid.length, n);
    const fee = 10_000_000n - b.tx.outputs.reduce((a, o) => a + o.value, 0n), vsize = vsizeOfSpend({ ...b.tx, witnesses: [witness] });
    assert.equal(fee, rate * BigInt(vsize), `${n} payees at ${rate} sat/vB: ${fee} sat for ${vsize} vB`);
    assert.ok(vsize < 100_000, 'bitcoind relays it');
  }
});

/** Claims paid batch after batch as a holder does (served-file-payout-run.js), until nothing is due: what each got, and what the escrow gave out in all. */
function paidOut({ claims, value, rate, nowMs, perSpend = 1000 }) {
  const slash = { id: '09'.repeat(32), node: 'aa'.repeat(32), offenceMs: 1000, confirmedMs: 1000 }, got = new Map(), spends = [];
  let left = value, firstLeg = true;
  for (let i = 0; i < 20; i++) {
    const witness = firstLeg ? onFirst : onChange, feeSats = (paid) => rate * BigInt(payoutVsize({ ...paid, witness }));
    const list = slashPayoutDue({ slash, claims, escrowMsat: left * 1000n, nowMs, paid: [...got.keys()].map((ticket) => ({ ticket, claimKey: ticket, player: ticket })), verify: () => true, feeSats, perSpend });
    const more = list.due.length > perSpend;
    const b = servedFilePayoutSpend({ escrow: { ...escrow, value: left }, proofId: new Uint8Array(32), due: more ? list.due.slice(0, perSpend) : list.due, reservesMsat: more ? null : list.reservesMsat, change, reserves, feeSats });
    if (!b.ok) { assert.equal(b.due, false, b.why); break; }
    const at = b.tx.outputs.slice(1, 1 + b.paid.length);
    b.paid.forEach((t, j) => { assert.ok(!got.has(t), 'paid twice'); got.set(t, at[j].value); });
    spends.push({ paid: b.paid.length, closing: b.closing, fee: left - b.tx.outputs.reduce((a, o) => a + o.value, 0n), reserves: b.closing && b.tx.outputs.length > 1 + b.paid.length ? b.tx.outputs.at(-1).value : 0n });
    for (const o of b.tx.outputs.slice(1)) assert.ok(o.value >= 294n, 'no dust');
    if (b.changeVout === null) { left = 0n; break; }
    left = b.tx.outputs[b.changeVout].value; firstLeg = false;
  }
  return { got, spends, left };
}
const claimsOf = (n, sats) => Array.from({ length: n }, (_, i) => ({ ticket: { id: nth(i + 1), hoster: 'aa'.repeat(32), player: nth(i + 1), amountMsat: BigInt(sats) * 1000n, issuedMs: 500, expiryMs: 5000 }, payTo: pay(1).slice(0, 4) + nth(i + 1), sig: '00'.repeat(64), atMs: 2000 + i }));
const OPEN = 5000, CLOSED = 1000 + SLASH_CLAIM_WINDOW_MS + 1;

test('#7706 every claim in full plus the fee out of the escrow while it reaches; a claim whose fee is not covered waits for the end', () => {
  const claims = claimsOf(3, 30_000), fees = (n) => BigInt(payoutVsize({ payees: n, scriptBytes: 34 * n, witness: onFirst }));
  assert.deepEqual([...paidOut({ claims, value: 90_000n + fees(3), rate: 1n, nowMs: OPEN }).got.values()], [30_000n, 30_000n, 30_000n], 'to the last satoshi');
  assert.equal(paidOut({ claims, value: 90_000n + fees(3) - 1n, rate: 1n, nowMs: OPEN }).got.size, 2, 'one satoshi less: the third waits');
});
for (const [n, value] of [[1, 20_000n], [3, 90_000n], [3, 90_400n], [1000, 20_000_000n], [2500, 50_000_000n]]) test(`#7706 the closing goes out where ${n} claims take all ${value} sat: each gets the same share, nobody gets dust, and the fees are off all alike`, () => {
  const { got, spends, left } = paidOut({ claims: claimsOf(n, 30_000), value, rate: 3n, nowMs: CLOSED });
  assert.equal(got.size, n); assert.equal(spends.at(-1).closing, true); assert.equal(left, 0n);
  const shares = [...got.values()].map(Number), sum = shares.reduce((a, x) => a + x, 0), fees = spends.reduce((a, x) => a + Number(x.fee), 0);
  assert.ok(Math.max(...shares) - Math.min(...shares) <= 1, `${Math.min(...shares)} to ${Math.max(...shares)} sat`);
  assert.equal(spends.length, Math.ceil(n / 1000));
  assert.ok(sum + fees <= Number(value) && sum + fees + Number(spends.at(-1).reserves) === Number(value), 'nothing over the escrow, nothing left standing');
});
test('#7706 no claim pays the escrow\'s own script: the money there would be taken for the rest of the escrow', () => {
  const b = servedFilePayoutSpend({ escrow, proofId: new Uint8Array(32), due: [{ ticket: 'own', payTo: hex(change.script), msat: 5_000_000n }, { ticket: 't', payTo: pay(1), msat: 5_000_000n }], reservesMsat: null, change, reserves, feeSats: 300n });
  assert.deepEqual(b.paid, ['t']); assert.equal(b.changeVout, 2); assert.equal(b.tx.outputs[2].value, 100_000n - 5000n - 300n);
});
