// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// LONG-RUNNING / NO LIMIT ON THE WALLET'S COIN LIST: every transaction the node wallet builds (buildAdvertUpdate, buildBond, buildSend) spends
// ALL the coins coinsOf finds at the wallet's one address - which is public (the input of every bond funding on the explorer). A stranger
// sends ONE transaction with ~1,800 outputs of 330 sat (the taproot dust floor, ~0.006 tBTC in all) to that address. From then on every
// funding the node builds has ~1,800 key-path inputs, ~103,000 vB - past Bitcoin Core's standard size (400,000 weight units), refused by every
// mempool as "tx-size". onchain-action.js keeps the refused action BUILT ("not a conflict" - never void) and refuses to build anything new
// while it is open: the node's address updates, games updates, rebonds and key moves are frozen for good.
//
// Safe behaviour: a wallet transaction stays standard however many coins sit at the address (the builder picks coins up to a bound), and a
// broadcast refusal that can never pass does not freeze the wallet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { buildAdvertUpdate, advertFor } from '../src/bond.js';
import { walletOf, payoutKeyOf } from '../src/wallet.js';
import { nodeState } from '../src/state.js';
import { onchainAction } from '../src/onchain-action.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const seed = new Uint8Array(32).fill(9);
const w = walletOf(seed);
const nodeSecret = new Uint8Array(32).fill(3);
const MAX_STANDARD_TX_WEIGHT = 400000;   // Bitcoin Core policy.h
const cs = (n) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5);
const weightOf = (hex) => {
  const raw = fromHex(hex);
  const p = parseTransaction(raw);
  const witnessBytes = p.segwit ? 2 + p.witnesses.reduce((a, x) => a + cs(x.length) + x.reduce((b, item) => b + cs(item.length) + item.length, 0), 0) : 0;
  return 3 * (raw.length - witnessBytes) + raw.length;
};
const DUST = 1800;
// the owner's own coin, and the stranger's one transaction of 1,800 dust outputs to the wallet's address
const coins = [{ txid: '22'.repeat(32), vout: 0, sats: 100000 }, ...Array.from({ length: DUST }, (_, i) => ({ txid: 'd5'.repeat(32), vout: i + 1, sats: 330 }))];
const advert = advertFor({ nodeKey: schnorr.getPublicKey(nodeSecret), operatorId: 'op-test', roles: ['verify'], endpoint: 'https://node.example.com',
  payoutPubkey: payoutKeyOf(seed), maturity: 157200, softwareHash: new Uint8Array(32) });

test('an advertisement update stays a standard transaction when a stranger has dusted the wallet address with 1,800 coins', () => {
  const u = buildAdvertUpdate({ wallet: w, nodeSecret, coins, bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  const inputs = parseTransaction(fromHex(u.funding.hex)).inputs.length;
  const weight = weightOf(u.funding.hex);
  console.log(`# MEASURED funding of the update: ${inputs} inputs, ${weight} weight units (${Math.ceil(weight / 4)} vB), standard limit ${MAX_STANDARD_TX_WEIGHT}`);
  assert.ok(weight <= MAX_STANDARD_TX_WEIGHT, `the funding is ${weight} WU with ${inputs} inputs: every mempool refuses it as tx-size`);
});

test('a funding refused as tx-size (never a conflict) does not freeze every later on-chain action of the wallet', async () => {
  const home = mkdtempSync(join(tmpdir(), 'wf20-dust-'));
  const st = nodeState(home);
  st.save({ chain: { kind: 'core' } });
  const u = buildAdvertUpdate({ wallet: w, nodeSecret, coins, bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  const big = weightOf(u.funding.hex) > MAX_STANDARD_TX_WEIGHT;
  // Bitcoin Core: sendrawtransaction of a transaction past the standard weight answers "tx-size"
  const chainKit = { broadcast: async (chain, hex) => { if (weightOf(hex) > MAX_STANDARD_TX_WEIGHT) throw new Error('tx-size (code -26)'); return 'ok'; }, seen: async () => false };
  const first = await onchainAction({ state: st, kind: 'endpoint', key: 'https://node.example.com|', chainKit,
    build: async () => ({ ok: true, tip: 157000, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }], ops: [], result: {} }) });
  console.log(`# first action (funding ${big ? 'past' : 'within'} the standard weight): ${JSON.stringify({ ok: first.ok, pending: first.pending, why: String(first.why || '').slice(0, 120) })}`);
  // a later action the owner asks for, built from a single good coin (the owner even swept nothing): standard
  const small = buildAdvertUpdate({ wallet: w, nodeSecret, coins: [coins[0]], bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  let built = false;
  const later = await onchainAction({ state: st, kind: 'games', key: 'g1', chainKit,
    build: async () => { built = true; return { ok: true, tip: 157001, txs: [{ name: 'funding', hex: small.funding.hex }, { name: 'update', hex: small.update.hex }], ops: [], result: {} }; } });
  console.log(`# later action: ${JSON.stringify({ ok: later.ok, pending: later.pending, built })}`);
  assert.ok(later.ok, `the wallet stays frozen behind the dusted funding that can never be accepted: ${String(later.why || '').slice(0, 200)}`);
});

test('a first transaction refused as tx-size and seen nowhere is void, and the next action is built', async () => {
  const home = mkdtempSync(join(tmpdir(), 'audit-4675-'));
  const st = nodeState(home);
  st.save({ chain: { kind: 'core' } });
  const u = buildAdvertUpdate({ wallet: w, nodeSecret, coins: [coins[0]], bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  // any transaction a node could have kept from before the bound: the backend refuses its funding as past the standard weight
  const chainKit = { broadcast: async (chain, hex) => { if (hex === u.funding.hex) throw new Error('tx-size (code -26)'); return 'ok'; }, seen: async () => false };
  const first = await onchainAction({ state: st, kind: 'endpoint', key: 'a', chainKit,
    build: async () => ({ ok: true, tip: 157000, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }], ops: [], result: {} }) });
  assert.equal(first.ok, false);
  assert.ok(!first.pending, `a tx-size refusal keeps the action open: ${first.why}`);
  const small = buildAdvertUpdate({ wallet: w, nodeSecret, coins: [{ txid: '44'.repeat(32), vout: 0, sats: 100000 }], bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  const later = await onchainAction({ state: st, kind: 'games', key: 'g1', chainKit,
    build: async () => ({ ok: true, tip: 157001, txs: [{ name: 'funding', hex: small.funding.hex }, { name: 'update', hex: small.update.hex }], ops: [], result: {} }) });
  assert.ok(later.ok, String(later.why || ''));
});

test('a fee refusal still keeps the action open (only never-passing rules void it)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'audit-4675-'));
  const st = nodeState(home);
  st.save({ chain: { kind: 'core' } });
  const u = buildAdvertUpdate({ wallet: w, nodeSecret, coins: [coins[0]], bond: { txid: '33'.repeat(32), vout: 0 }, advert, feeRate: 2 });
  const chainKit = { broadcast: async () => { throw new Error('mempool min fee not met (code -26)'); }, seen: async () => false };
  const first = await onchainAction({ state: st, kind: 'endpoint', key: 'a', chainKit,
    build: async () => ({ ok: true, tip: 157000, txs: [{ name: 'funding', hex: u.funding.hex }, { name: 'update', hex: u.update.hex }], ops: [], result: {} }) });
  assert.equal(first.pending, true);
});
