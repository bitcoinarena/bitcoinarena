// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4615 (attack audit c0-pat-custody-2): the liquidity provider opened a channel of L for every gateway claim ANY endpoint served, as
// long as the claim was signed by the key it names - one endpoint serving a claim from a fresh key each minute drained the free coins.
// SAFE: a gateway claim counts only when signed by the census node behind the endpoint, and a census node that rotates its Lightning key
// gets one channel from this provider, not one per tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { createLiquidityProvider } from '../src/liquidity-provider.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const rnd = () => (secp256k1.utils.randomSecretKey ? secp256k1.utils.randomSecretKey() : secp256k1.utils.randomPrivateKey());
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

function setup({ endpoints, claimKey }) {
  const secret = new Uint8Array(32).fill(3);
  const node = toHex(schnorr.getPublicKey(secret));
  const box = { onchain: 600_000 }; const opened = [];
  const lnd = {
    channels: async () => ({ ok: true, open: [], pending: opened.map((o) => ({ peer: o.pubkey, capacitySats: Number(o.sats), initiator: true })) }),
    funds: async () => ({ ok: true, onchainSats: box.onchain, address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' }),
    info: async () => ({ ok: true, pubkey: '02' + '99'.repeat(32), uris: [] }),
    connect: async () => ({ ok: true }),
    openTo: async (o) => { opened.push(o); box.onchain -= Number(o.sats) + 300; return { ok: true, fundingTxid: 'ab'.repeat(32) }; },
  };
  let n = 0;
  const fetcher = async (u) => {
    if (!u.endsWith('/gateway-claim')) return { status: 404, json: async () => null };
    n += 1;
    const sk = claimKey ? claimKey() : rnd();
    const c = signGatewayClaim({ node: toHex(schnorr.getPublicKey(sk)), federationId: n.toString(16).padStart(64, '0'), gatewayUrl: `https://x${n}.example/gateway/`,
      lightningPubkey: toHex(secp256k1.getPublicKey(rnd(), true)), capacitySats: 0, pegInSats: 0, atMs: 1_800_000_000_000, lightningAddr: '198.51.100.7:9735' }, (h) => schnorr.sign(h, sk));
    return { status: 200, json: async () => c };
  };
  let clock = 1_800_000_000_000;
  const p = createLiquidityProvider({ node, sign: (h) => schnorr.sign(h, secret), verify, lnd, endpoints, writeClaim: async () => {}, network: 'testnet4', state: {}, fetcher, nowMs: () => clock });
  return { p, opened, box, step: () => { clock += 60_000; } };
}

test('kanban #4615: made-up gateway claims from one endpoint do not drain a liquidity provider into channels', async () => {
  const census = toHex(schnorr.getPublicKey(new Uint8Array(32).fill(8)));
  for (const eps of [['https://attacker.example'], [{ endpoint: 'https://attacker.example', node: census }]]) {
    const { p, opened, box, step } = setup({ endpoints: async () => eps });
    for (let i = 0; i < 5; i++) { await p.tick(); step(); }
    assert.equal(opened.length, 0, `${opened.length} channels opened to keys named by made-up gateway claims; free balance left ${box.onchain} of 600000 sat`);
  }
});

test('kanban #4615: a census node rotating its Lightning key gets one channel, not one per tick', async () => {
  const sk = new Uint8Array(32).fill(8), census = toHex(schnorr.getPublicKey(sk));
  const { p, opened, step } = setup({ endpoints: async () => [{ endpoint: 'https://seat.example', node: census }], claimKey: () => sk });
  for (let i = 0; i < 5; i++) { await p.tick(); step(); }
  assert.equal(opened.length, 1, 'one channel to the census node');
});
