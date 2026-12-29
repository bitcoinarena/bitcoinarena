// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5095: a main wallet that cannot be read is said so, never shown as a balance of 0
import test from 'node:test';
import assert from 'node:assert/strict';
import { walletFrameServer, balanceLabel, WALLET_FRAME_PROTO } from '../src/wallet-frame.js';

const NODE = 'ab'.repeat(32), SEAT = 'https://seat1.testnet.example';
const server = (wallet) => walletFrameServer({ nodes: [{ node: NODE, endpoint: SEAT }], parentOrigin: SEAT, wallet,
  identity: { pubkey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, committeeOf: async () => null, verify: () => false });
const ask = (f, name) => f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: name, args: {} }, SEAT);

test('#5095 a wallet that failed to open answers ok:false with the reason, not main 0', async () => {
  const r = await ask(server({ balanceMsat: async () => { throw new Error('locked'); } }), 'balance');
  assert.equal(r.ok, false);
  assert.match(r.why, /could not be read: locked/);
  assert.equal(r.mainMsat, undefined);
  assert.deepEqual(balanceLabel(r), { sats: null, line: null });
});

test('#5095 a readable wallet still answers its balance', async () => {
  const r = await ask(server({ balanceMsat: async () => '250000' }), 'balance');
  assert.equal(r.ok, true);
  assert.equal(r.mainMsat, '250000');
  assert.equal(r.totalMsat, '250000');
});

test('#5095 the pockets ask lists round, amount, state and ticket - never notes', async () => {
  const f = server({ balanceMsat: async () => '0' });
  f.pockets.set('aa'.repeat(32), { round: 'aa'.repeat(32), amountMsat: 120000n, state: 'funded', ticketId: 'bb'.repeat(32), paidMsat: 0n, closeMs: 1 });
  const r = await ask(f, 'pockets');
  assert.equal(r.ok, true);
  assert.deepEqual(r.pockets, [{ round: 'aa'.repeat(32), amountMsat: '120000', state: 'funded', ticketId: 'bb'.repeat(32), closeMs: 1, order: 0 }]);   // closeMs: protocol 42's lobby reconciles by it
  assert.doesNotMatch(JSON.stringify(r), /ecash|seed/);
});

test('#5087 a server built again over the same map keeps the pockets and the one-pocket-a-round rule', async () => {
  const { walletFrameServer: wfs } = await import('../src/wallet-frame.js');
  const kept = new Map();
  const mk = () => wfs({ nodes: [{ node: NODE, endpoint: SEAT }], parentOrigin: SEAT, wallet: { balanceMsat: async () => '1000000' }, pockets: kept,
    identity: { pubkey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, committeeOf: async () => null, verify: () => false });
  const a = mk();
  a.pockets.set('aa'.repeat(32), { round: 'aa'.repeat(32), amountMsat: 120000n, state: 'funded', ticketId: 'bb'.repeat(32), paidMsat: 5000n, closeMs: 1 });
  const b = mk();
  assert.equal(b.pockets, kept);
  const r = await ask(b, 'balance');
  assert.equal(r.pocketMsat, '120000');
  assert.equal((await ask(b, 'pockets')).pockets.length, 1);
});

test('#5086 pocket.fund without the node page session key is refused before anything is asked', async () => {
  let asked = 0;
  const { walletFrameServer: wfs } = await import('../src/wallet-frame.js');
  const f = wfs({ nodes: [{ node: NODE, endpoint: SEAT }], parentOrigin: SEAT, wallet: { balanceMsat: async () => '1000000' },
    identity: { pubkey: new Uint8Array(32), sign: async () => new Uint8Array(64) }, committeeOf: async () => { asked++; return null; }, verify: () => false });
  for (const session of [undefined, '', 'zz'.repeat(32), 'ab'.repeat(31)]) {
    const r = await f.handle({ proto: WALLET_FRAME_PROTO, id: 'x', ask: 'pocket.fund', args: { contract: '00', needMsat: '1', session } }, SEAT);
    assert.equal(r.ok, false);
  }
  assert.equal(asked, 0);
});
