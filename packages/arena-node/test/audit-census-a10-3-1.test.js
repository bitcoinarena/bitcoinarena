// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT census r3-1: ONE COIN PROVES THE FREE BALANCE OF EVERY PROVIDER ITS OWNER RUNS (§23A.10, gap in #2921).
// A liquidity provider's weight counts only coins "signed by their address key for this provider and unspent" (provenFreeSats). The
// message names the provider's node, so a coin cannot prove ANOTHER owner's provider - but its owner signs the same coin for each of the
// census nodes it runs. A seated guardian's gatherLiquidity proves each claim on its own (proven.set per claim) and liquiditySeatingFrom
// never asks whether a coin already backs another provider of the list: one 600,000 sat coin behind two bonded census nodes is
// counted twice, and the liquidity quarter of every paid round's fee in that federation is split 2:1 against the honest provider
// that holds the same amount. Each extra 50,000 sat bond takes one more share with no new coin.
// Safe: a coin backs the weight of one provider only in a guardian's list; the honest provider's coin weighs as much as the attacker's.
// Drives server.js's own gatherLiquidity (its source, stubbed seats, the real provenFreeSats and messageCurve), as liquidity-seating-once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { signLiquiditySeating, standingLiquiditySeating, liquiditySeatingFrom } from '../../arena-protocol/src/liquidity-seating.js';
import { signLiquidityClaim, checkLiquidityClaim, fundsMessage, signedMessageDigest, provenFreeSats } from '../../arena-protocol/src/liquidity.js';
import { taprootAddress, addressScript } from '../../arena-protocol/src/address.js';
import { messageCurve } from '../src/curve.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { dialEntryOf } from '../../arena-protocol/src/address-announcement.js';
import { seatingEpochAt } from '../../arena-protocol/src/gateway-seating.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const from = src.indexOf('const gatherLiquidity = async () => {');
const body = src.slice(from, src.indexOf('\n    };\n', from) + 7);
const NAMES = ['chainTip', 'GATEWAY_EPOCH_BLOCKS', 'fedRecords', 'addressBook', 'toHex', 'round', 'liquiditySeatings', 'ownLiquiditySeatings', 'getJson',
  'checkGatewayClaim', 'checkLiquidityClaim', 'schnorrVerify', 'chainTxOut', 'provenFreeSats', 'messageCurve', 'liquiditySeatingFrom', 'liquiditySaid',
  'signLiquiditySeating', 'standingLiquiditySeating', 'schnorr', 'keepSeating', 'seatingEpochAt', 'dialEntryOf',
  'gatewaySeatings', 'seatedGateways', 'readSeatedGateways'];   // 2.0's gatherLiquidity (as liquidity-seating-once)
const makeGather = new Function(...NAMES, `const seatingKeepFrom = (epoch) => epoch - 6; let readingOldEpochs = false; const liquidityClaimsHeld = new Map(), liquidityHoldUntil = (e) => (e + 1) * 144 + 35, liquidityAnswersUntil = (e) => (e + 1) * 144 + 29, liquidityClaimsKept = { keep: () => {}, clean: () => {} }, bareLiquidityClaim = (c) => c;   // kanban #4386: #4459 keeps older epochs only for an open send (none here)
${body}\nreturn gatherLiquidity;`);

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b64 = (b) => Buffer.from(b).toString('base64');
const signMsg = (secret, message) => { const r = secp256k1.sign(signedMessageDigest(message), secret, { prehash: false, format: 'recovered' }); return b64([31 + r[0], ...r.slice(1)]); };
const addrKey = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, p2tr: taprootAddress(messageCurve.taprootOutputKey(secp256k1.getPublicKey(secret, true))) }; };
const nodeKey = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; };

const fid = 'f0'.repeat(32), fedLn = '03' + '99'.repeat(32);
const G = { ...nodeKey(0x41), url: 'https://g.example' };
const A1 = { ...nodeKey(0x51), url: 'https://a1.example', ln: '02' + 'a1'.repeat(32) };   // the attacker's two bonded census nodes
const A2 = { ...nodeKey(0x52), url: 'https://a2.example', ln: '02' + 'a2'.repeat(32) };
const H = { ...nodeKey(0x61), url: 'https://h.example', ln: '02' + 'b1'.repeat(32) };     // the honest provider
const attackerCoin = { txid: 'aa'.repeat(32), vout: 0, key: addrKey(7) };
const honestCoin = { txid: 'bb'.repeat(32), vout: 0, key: addrKey(8) };
const chain = new Map([
  [`${attackerCoin.txid}:0`, { sats: 600000n, script: toHex(addressScript(attackerCoin.key.p2tr)) }],
  [`${honestCoin.txid}:0`, { sats: 600000n, script: toHex(addressScript(honestCoin.key.p2tr)) }],
]);
const claimOf = (p, coin) => signLiquidityClaim({ node: p.hex, lightningPubkey: p.ln, freeSats: 600000, atMs: 1, channels: [{ peer: fedLn, capacitySats: 100000 }],
  funds: [{ txid: coin.txid, vout: 0, address: coin.key.p2tr, sats: 600000, signature: signMsg(coin.key.secret, fundsMessage(p.hex, coin.txid, 0)) }] }, (h) => schnorr.sign(h, p.secret));

test('one coin signed for two of its owner\'s census nodes weighs once in the guardian\'s liquidity seating', async () => {
  const claims = new Map([[A1.url, claimOf(A1, attackerCoin)], [A2.url, claimOf(A2, attackerCoin)], [H.url, claimOf(H, honestCoin)]]);
  for (const c of claims.values()) assert.equal(checkLiquidityClaim(c, verify).ok, true, 'each claim is well formed and signed by its node');
  const getJson = async (u) => {
    if (u.startsWith(G.url)) return null;
    for (const [url, c] of claims) if (u.startsWith(url) && u.endsWith('/liquidity-claim')) return c;
    return null;
  };
  const entries = [G, A1, A2, H].map((x) => ({ pubkey: Uint8Array.from(Buffer.from(x.hex, 'hex')), advert: { endpoint: x.url } }));
  const fedRecords = { list: () => [{ federation: fid }], recordOf: () => ({ record: { threshold: 1 } }), seatedGuardians: () => [Uint8Array.from(Buffer.from(G.hex, 'hex'))],
    censusNow: () => ({ ok: true, entries }) };
  const own = new Map(), standing = new Map();
  // the guardian's own gateway claim names the federation's LND key the providers' channels go to
  const getJsonG = async (u) => (u === `${G.url}/gateway-claim` ? { node: G.hex, lightningPubkey: fedLn } : getJson(u));
  const pass = makeGather(async () => 144 * 1091 + 5, 144, fedRecords, { endpointOf: (e) => e.advert.endpoint }, toHex, { pubkey: Uint8Array.from(Buffer.from(G.hex, 'hex')), identity: { secret: G.secret } },
    standing, own, getJsonG, () => ({ ok: true }), checkLiquidityClaim, verify, async (t, v) => chain.get(`${t}:${v}`) || null, provenFreeSats, messageCurve,
    liquiditySeatingFrom, (f, e, what) => console.log(`liquiditySaid: ${what}`), signLiquiditySeating, standingLiquiditySeating, schnorr, () => {}, seatingEpochAt, dialEntryOf, new Map(), new Map(), async () => ({ ok: false, why: 'none' }));
  await pass();
  const signed = own.get(`${fid}:1090`);
  assert.ok(signed && signed.providers.length, 'the guardian signed a liquidity seating');
  const w = Object.fromEntries(signed.providers.map((p) => [p.node, BigInt(p.weight)]));
  const attacker = (w[A1.hex] || 0n) + (w[A2.hex] || 0n), honest = w[H.hex] || 0n;
  console.log(`census r3-1 weights: attacker ${A1.hex.slice(0, 8)} ${w[A1.hex] || 0n} + ${A2.hex.slice(0, 8)} ${w[A2.hex] || 0n} = ${attacker}; honest ${honest}`
    + ` -> the honest provider's share of the liquidity quarter ${Number((honest * 1000n) / (attacker + honest)) / 10} %`);
  assert.ok(honest > 0n, 'the honest provider is in the list');
  assert.ok(attacker <= honest, `one 600,000 sat coin weighs at most what the honest provider's 600,000 sat coin weighs (attacker ${attacker}, honest ${honest})`);
});
