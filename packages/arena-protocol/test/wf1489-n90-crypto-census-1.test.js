// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-crypto-census-1: the liquidity seating's signed hash reads provider node keys with the lenient fromHex
// (parseInt per pair: "+a" and "0a" are both byte 0x0a), while the standing list groups and returns the node STRINGS as sent.
// Anyone who relays honest guardians' signed lists (the standing=1 pull takes them from any census node) can re-spell a provider's
// key - every signature still verifies - and the re-spelled list wins the tie ('+' sorts before '0'). The fee table looks weights up
// by canonical hex (fee.js weights[LIQUIDITY].get(hex(k))), so the re-spelled provider's liquidity weight is 0.
// SAFE: a standing liquidity seating names every provider by its canonical 64-hex key, whatever spelling the relayed copies used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signLiquiditySeating, standingLiquiditySeating } from '../src/liquidity-seating.js';
import { toHex } from '../src/hash.js';
import { setTagNetwork } from '../src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const fid = 'f0'.repeat(32);

test('a re-spelled provider key in relayed guardian signatures does not become the standing seating', () => {
  const g = [1, 2, 3].map((n) => { const s = new Uint8Array(32).fill(0x40 + n); return { s, hex: toHex(schnorr.getPublicKey(s)) }; });
  const victim = '0a' + '33'.repeat(31), rival = '22'.repeat(32);
  const seating = { federationId: fid, epoch: 1090, providers: [{ node: victim, weight: 700000n }, { node: rival, weight: 300000n }] };
  const honest = g.slice(0, 2).map((x) => signLiquiditySeating(seating, x.hex, (h) => schnorr.sign(h, x.s)));
  // the relayer's copies: the same signatures, the victim's key spelled "+a33..." - rejected outright by strict fromHex (#5011)
  const respelled = honest.map((x) => ({ ...x, providers: x.providers.map((p) => (p.node === victim ? { ...p, node: '+a' + victim.slice(2) } : p)) }));
  assert.equal(standingLiquiditySeating({ signed: [respelled[0]], federationId: fid, epoch: 1090, seated: g.map((x) => x.hex), threshold: 1, verify }).ok, false,
    're-spelled "+a..." key is now rejected at decode by strict fromHex (#5011)');
  const st = standingLiquiditySeating({ signed: [...honest, ...respelled], federationId: fid, epoch: 1090, seated: g.map((x) => x.hex), threshold: 2, verify });
  assert.equal(st.ok, true);
  for (const p of st.seating.providers) assert.match(p.node, /^[0-9a-f]{64}$/, `the standing seating names provider "${p.node}", not a canonical key`);
  const weights = new Map(st.seating.providers.map((p) => [p.node, BigInt(p.weight)]));   // server.js liquidityWeights
  assert.equal(weights.get(victim), 700000n, 'the victim provider keeps its liquidity weight in the fee table');
});
