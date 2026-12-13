// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4705 (audit wf20 d1 outsider/halt 1).
// wf20 d1 outsider/halt 1: a gateway's ONE signed held ask, re-sent by the guardian it reached first with leading zeros in amountMsat
// (the signature covers BigInt(amountMsat), so every spelling verifies), uses up the gateway's 12 asks at the next guardian: the gateway's
// own ask is then refused 429 and its held lock is read by nobody else. Safe: one signed ask is one ask, however it is spelled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createHeldReads } from '../src/held-read.js';
import { signHeldAsk } from '../../arena-protocol/src/held-proof.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const keyOf = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; };
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const guardians = [1, 2, 3, 4].map(keyOf), gateway = guardians[0], honest = guardians[1];
const fid = 'f0'.repeat(32), epoch = 40, inWindow = 144 * 40 + 70, outpoint = 'aa'.repeat(32) + ':0';
const set = { seated: guardians.map((g) => g.hex), threshold: 3 };

test('a re-spelled copy of a gateway\'s signed ask does not use up the gateway\'s own asks at another guardian', async () => {
  const port = { reads: 0, contractId: async () => 'cc'.repeat(32), status: async () => { port.reads++; return { stored: { contractId: 'cc'.repeat(32), blocksLeft: 8 } }; } };
  const door = createHeldReads({ me: honest.hex, sign: (h) => schnorr.sign(h, honest.secret), tip: async () => inWindow, portOf: async () => port, setFor: async () => set, verify });
  const ask = signHeldAsk({ federationId: fid, epoch, node: gateway.hex, outpoint, amountMsat: '100000000', expiration: 300 }, (h) => schnorr.sign(h, gateway.secret));
  // the hostile guardian that got the ask first re-sends it 12 times, each with leading zeros in amountMsat or the vout (same signature)
  const copies = [];
  for (let z = 0; z <= 10; z++) for (const v of ['0', '00']) if (z || v !== '0') copies.push({ ...ask, amountMsat: '0'.repeat(z) + ask.amountMsat, outpoint: `${'aa'.repeat(32)}:${v}` });
  for (const c of copies.slice(0, 12)) {
    const r = await door.answer(c);
    assert.ok(r.code === 400 || r.code === 200, `the copy ${c.amountMsat} ${c.outpoint.slice(-3)}: ${r.code} ${JSON.stringify(r.body)}`);
  }
  assert.equal(port.reads, 0, 'a re-spelled copy costs no federation read');
  const own = await door.answer(ask);
  assert.equal(own.code, 200, `the gateway's own signed ask is read, not refused: ${own.code} ${JSON.stringify(own.body)} (federation reads spent: ${port.reads})`);
});
