// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6685 (#6135): one node's malformed answer is left out, the others count.
// THE LIQUIDITY PROVIDER'S TICK READS EVERY CLAIM TOTAL (as kanban #4348 made the guardians' gatherLiquidity): one endpoint's malformed
// claim is no claim, and the channel to the honest new node is opened all the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createLiquidityProvider } from '../src/liquidity-provider.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from "../../arena-protocol/src/tag-switch.js";
setTagNetwork("regtest");

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const key = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; };
const g = key(9), bad = key(5), me = key(6);
const gw = signGatewayClaim({ node: g.hex, federationId: 'f0'.repeat(32), gatewayUrl: 'https://g.example/gateway/', lightningPubkey: '03' + '99'.repeat(32),
  capacitySats: 0, pegInSats: 50000, atMs: 1, lightningAddr: 'gw.example:9735' }, (h) => schnorr.sign(h, g.secret));

async function ticks(badDocs) {
  const docs = { 'https://seat-g/gateway-claim': gw, ...badDocs };
  const opens = [], threw = [];
  const p = createLiquidityProvider({ node: me.hex, sign: (h) => schnorr.sign(h, me.secret), verify,
    fetcher: async (u) => (docs[u] !== undefined ? { status: 200, json: async () => docs[u] } : { status: 404, json: async () => null }),
    endpoints: async () => [{ endpoint: 'https://seat-bad', node: bad.hex }, { endpoint: 'https://seat-g', node: g.hex }], writeClaim: async () => {},
    lnd: { channels: async () => ({ ok: true, open: [], pending: [] }), funds: async () => ({ ok: true, onchainSats: 500000 }),
      info: async () => ({ ok: true, pubkey: '02' + '66'.repeat(32), uris: [] }), connect: async () => ({ ok: true }), openTo: async (x) => { opens.push(x.pubkey); return { ok: true, fundingTxid: 'ab'.repeat(32) }; } } });
  for (let i = 0; i < 3; i++) { try { await p.tick(); } catch (e) { threw.push(e.message); } }   // the service's loop: every minute, an error logged
  return { opens, threw };
}

test('no bad endpoint: the new node gets its channel (the fixture)', async () => {
  const { opens, threw } = await ticks({});
  assert.deepEqual(threw, []); assert.equal(opens.length, 1);
});
for (const [name, extra] of [['channels: [null]', { channels: [null] }], ['funds: [null]', { channels: [], funds: [null] }]]) {
  test(`one census endpoint answering an unsigned liquidity claim with ${name} does not stop the provider`, async () => {
    const { opens, threw } = await ticks({ 'https://seat-bad/liquidity-claim': { node: bad.hex, lightningPubkey: '02' + '55'.repeat(32), freeSats: '1', atMs: '1', ...extra } });
    assert.deepEqual({ opened: opens.length, threw }, { opened: 1, threw: [] }, 'every tick is thrown out of by one endpoint\'s unsigned bytes: no channel is ever opened to the honest node');
  });
}
