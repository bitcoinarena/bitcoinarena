// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4673 (wf20 d0-pat-halt-4) (P4 one of k-of-n blocks all): a census-key liquidation escrow spend (liquidation-escrow.js liquidationEscrowSpend) pays the
// owed claims "whole and in order, each to the first carrier with room": a claim (one note) larger than every carrier's room - its bond less the
// margin - closes every carrier in turn and `break outer` ends the build, so no claim after it is ever paid, though the escrow holds their sats and
// the carriers have room for them. The carriers are the census key's holders (fixed for the escrow), so one claimant whose single note is above the
// largest carrier bond - e.g. a 2^26 msat (67,108 sat) note against 50,000 sat bonds, presented early in the window - freezes the escrow's claims for
// good, and as the remainder goes to the reserves only with no claim owed, the escrow never moves again.
// SAFE: a claim that fits no carrier does not stop the claims after it that do fit (it waits alone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { slashEscrowOutput } from '../../arena-protocol/src/slash-release.js';
import { claimsOwed, liquidationEscrowSpend } from '../../arena-protocol/src/liquidation-escrow.js';
import * as genesis from '../../arena-protocol/src/genesis.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';

const MARGIN = genesis.CARRIER_PAYOUT_MARGIN_MSAT.regtest;
const b32 = (n) => new Uint8Array(32).fill(n);
const censusKey = schnorr.getPublicKey(taggedHash('ARENA/test/wf20-4', Uint8Array.of(1)));
const escrowBare = slashEscrowOutput({ censusKey, fallbackBlocks: 24 }, { tweakPoint });
const script = (s) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(s)))}`);
const claim = (n, msat, height) => ({ nonce: toHex(b32(0xc0 + n)), amountMsat: String(msat), payoutPk: `02${toHex(b32(0xd0 + n))}`, height });
const BOND = 50_000n;   // each carrier's bond (sat)
const carriers = ['k1', 'k2', 'k3'].map((k) => ({ key: k, federation: 'fb'.repeat(32), script: script(k), bondSats: BOND }));

test('wf20-d0-pat-halt-4: one note above every carrier\'s room does not freeze the claims after it', () => {
  const big = claim(1, 67_108_864, 420);                       // one 2^26 msat note, presented first
  const small = [claim(2, 10_000_000, 421), claim(3, 20_000_000, 421)];
  const args = { escrow: { txid: b32(0xe1), vout: 2, value: 2_000_000n }, output: escrowBare, tableId: b32(0x7a), loadHeight: 430, marginMsat: MARGIN, rate: 2n, fallbackBlocks: 24, carriers };
  const without = liquidationEscrowSpend({ ...args, owed: claimsOwed({ accepted: small }) });
  const withBig = liquidationEscrowSpend({ ...args, owed: claimsOwed({ accepted: [big, ...small] }) });
  console.log('  MEASURED:', JSON.stringify({ roomMsat: String(BOND * 1000n - MARGIN), without: [without.ok, (without.claims || []).map((c) => String(c.msat))], withBig: [withBig.ok, withBig.why || null, (withBig.claims || []).map((c) => String(c.msat))] }));
  assert.ok(without.ok, without.why);
  assert.ok(withBig.ok, `one ${big.amountMsat} msat note stops the escrow: ${withBig.why}`);
  assert.deepEqual(withBig.claims.map((c) => c.nonce).sort(), small.map((c) => c.nonce).sort(), 'the claims that fit are paid');
});
