// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r41-settle-2 (find-only): POST /slash-claim takes any 2-80 byte payTo script. Every census-key holder then builds the escrow payout
// (served-file-payout.js servedFilePayoutSpend) with that script as an output beside every other due claim - one claimant with a bare
// non-standard script (OP_1 OP_1) or a second OP_RETURN makes the whole spend non-standard: bitcoind refuses it, every pass rebuilds the same
// bytes, and no claimant (nor the reserves at the window's end) is ever paid. Same shape as #4580 (liquidation escrow), on the slash claim door.
// Safe behaviour: the claim door refuses a payout script that is not a standard output (or the spend leaves such a claim out).
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { joinedWithLock } from './lock-fixture.js';
import { servedFilePayoutSpend } from '../../arena-protocol/src/served-file-payout.js';

const hex = (b) => Buffer.from(b).toString('hex');
const BAD = hex(schnorr.getPublicKey(Uint8Array.from(Buffer.alloc(32, 31))));
// a standard output script: P2TR, P2WPKH, P2WSH, P2PKH, P2SH, or one OP_RETURN (the spend already carries its own OP_RETURN mark)
const standard = (h) => /^5120[0-9a-f]{64}$/.test(h) || /^0014[0-9a-f]{40}$/.test(h) || /^0020[0-9a-f]{64}$/.test(h) || /^76a914[0-9a-f]{40}88ac$/.test(h) || /^a914[0-9a-f]{40}87$/.test(h);

test('r41-settle-2: a slash claim whose payTo is no standard output script is refused at the door, so it cannot block every claimant\'s payout', async () => {
  const { slashClaimDigest } = await import('../../arena-protocol/src/served-file.js');
  const T0 = Date.now() - 60000;
  const PROOF = 'ab'.repeat(32);
  const keyOf = (i) => Uint8Array.from(Buffer.alloc(32, 70 + i));
  const tickets = new Map();
  const idOf = (i) => String(i).padStart(64, '0');
  const ticketOf = (i) => { const t = { id: idOf(i), hoster: BAD, round: 'cd'.repeat(32), player: hex(schnorr.getPublicKey(keyOf(i))), amountMsat: 1_000_000n, issuedMs: T0 - 7200e3, expiryMs: T0 + 3600e3 /* protocol 42: a ticket signs its issue time */ }; tickets.set(t.id, t); return { id: t.id }; };
  const s = await joinedWithLock({ servedFileGiven: { peers: () => [],
    slashOf: (p) => (p === PROOF ? { id: PROOF, node: BAD, offenceMs: T0 - 3600e3, slashMs: T0, confirmedMs: T0, escrowMsat: 5_000_000n } : null),
    ticketStands: (json) => tickets.get(json.id) || null } });
  try {
    const base = `http://127.0.0.1:${s.d.port}`;
    const claim = async (i, payTo) => { const r = await fetch(`${base}/slash-claim`, { method: 'POST', body: JSON.stringify({ slash: PROOF, ticket: ticketOf(i), sigs: [], payTo,
      sig: hex(schnorr.sign(slashClaimDigest({ slashId: PROOF, payTo }), keyOf(i))) }) }); return r.status; };
    assert.equal(await claim(1, '5120' + 'aa'.repeat(32)), 201, 'an honest P2TR claim');
    const bare = await claim(2, '5151');                               // OP_1 OP_1: a bare, non-standard output script
    const nulldata = await claim(3, '6a04deadbeef');                   // a second OP_RETURN beside the spend's own mark
    // what every census-key holder builds from the list the seat now holds
    const list = await (await fetch(`${base}/slash-payout?proof=${PROOF}`)).json();
    const b = servedFilePayoutSpend({ escrow: { txid: new Uint8Array(32), vout: 1, value: 5000n, leafHash: new Uint8Array(32), sequence: 0, script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32)]) },
      proofId: PROOF, due: list.due, reservesMsat: null, change: { script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32).fill(1)]) }, reserves: { script: new Uint8Array(34) }, feeSats: 300n });
    const outs = b.ok ? b.tx.outputs.slice(1).map((o) => hex(o.script)) : [];
    const bad = outs.filter((h) => !standard(h));
    assert.deepEqual({ bare, nulldata, nonStandardOutputs: bad }, { bare: 400, nulldata: 400, nonStandardOutputs: [] },
      `claims with non-standard payout scripts were taken (${bare}, ${nulldata}) and the escrow spend every holder signs carries ${bad.length} non-standard output(s) ${JSON.stringify(bad)} beside the honest claim: bitcoind refuses the whole spend`);
  } finally { await s.d.close(); }
});

test('#5392: the spend never writes a stored claim whose payTo is not standard, and holds each script type to its own dust floor', () => {
  const escrow = { txid: new Uint8Array(32), vout: 1, value: 100000n, leafHash: new Uint8Array(32), sequence: 0, script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32)]) };
  const p2pkh = '76a914' + '11'.repeat(20) + '88ac', p2wpkh = '0014' + '22'.repeat(20), p2tr = '5120' + '33'.repeat(32);
  const due = [{ ticket: 'old', payTo: '5151', msat: 10_000_000n }, { ticket: 'nd', payTo: '6a04deadbeef', msat: 10_000_000n },
    { ticket: 'pkh-low', payTo: p2pkh, msat: 500_000n }, { ticket: 'wpkh', payTo: p2wpkh, msat: 300_000n }, { ticket: 'tr', payTo: p2tr, msat: 1_000_000n }];
  const b = servedFilePayoutSpend({ escrow, proofId: 'ab'.repeat(32), due, reservesMsat: null, change: { script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32).fill(1)]) }, reserves: { script: new Uint8Array(34) }, feeSats: 300n });
  assert.equal(b.ok, true);
  assert.deepEqual(b.paid, ['wpkh', 'tr']);
  assert.deepEqual(b.skipped.map((s) => s.ticket), ['old', 'nd']);
  assert.ok(b.tx.outputs.slice(1).every((o) => standard(hex(o.script))));
});
