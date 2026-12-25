// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6936: two slashes of one bond are recorded, the paying one with no answer. While the other holds the bond a peer may still mine the paying one, so its
// players stay counted; once a stranger's transaction has the bond nothing is waited for.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { heldEscrow, of, PAID } from './arbiter-held-escrow-fixture.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

let accused, stage, close;
before(async () => { ({ accused, stage, close } = await heldEscrow()); });
after(() => close());

const send = (when) => (method, _params, at) => method === 'sendrawtransaction' && at === when;
const first = (is) => { let seen = 0; return (...call) => is(...call) && ++seen === 1; };
/** `a`'s paying slash recorded, sent with no answer and dropped, then the slash of its bond that pays nobody recorded and sent, and the service stopped before it kept that one as posted */
async function twoRecorded(t, a) {
  const s = await stage(t, { listed: of(a, 'pays'), mineOnSend: false });
  await s.run({ unanswered: send('after') });
  const [dropped] = s.chain.forget();
  s.listed = of(a, 'pays', 'above');
  await s.run({ unanswered: first(send('before')), stop: send('after') });
  assert.deepEqual([s.slashes(), Object.keys(s.state().intents).sort()], [[a.pays, a.above], [a.pays, a.above].sort()], s.out);
  return { s, dropped };
}
/** a transaction of somebody else that spends `bond` */
const strangers = ({ txid, vout }) => Uint8Array.from([2, 0, 0, 0, 1, ...fromHex(txid).reverse(), vout, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff,
  1, 0xe8, 3, 0, 0, 0, 0, 0, 0, 34, 0x51, 0x20, ...new Uint8Array(32).fill(7), 0, 0, 0, 0]);
const settle = async (s) => { for (let pass = 0; pass < 3; pass++) { s.chain.mine(); await s.run(); } };

test('the paying slash got no answer, the other of its bond is in the mempool, and a peer mines the paying one after all: the loss is paid once', { timeout: 110000 }, async (t) => {
  const [a, other] = accused, { s, dropped } = await twoRecorded(t, a);
  s.listed = [...s.listed, ...of(other, 'pays')];
  await s.run();
  s.chain.mine(1, { theirs: [dropped] });
  await s.run();
  await settle(s);
  assert.deepEqual([s.paid(), s.slashes()], [PAID, [a.pays, a.above, other.pays]], s.out);
});

test('the bond went to a stranger\'s transaction: another signer\'s slash of the round pays the loss in that pass', { timeout: 110000 }, async (t) => {
  const [other, a] = accused, { s } = await twoRecorded(t, a);
  s.chain.mine(1, { theirs: [strangers(s.state().intents[a.pays].bond)] });
  s.listed = [...s.listed, ...of(other, 'pays')];
  await s.run();
  assert.deepEqual(s.slashes(), [a.pays, a.above, other.pays], s.out);
  await settle(s);
  assert.deepEqual(s.paid(), PAID, s.out);
});
