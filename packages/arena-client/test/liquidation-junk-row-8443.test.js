// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8443: one seat's junk row in GET /liquidations stops no other federation's claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presentNotes, liquidationDoors, liquidationKeyFor } from '../src/liquidation-claim.js';
import { eventMessage } from '../../arena-protocol/src/arbitration-event.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const a = HTML.indexOf('    async function claimLiquidations() {');
const slice = HTML.slice(a, HTML.indexOf('\n    }\n', a) + 7);

const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n));
const keys = secrets.map((x) => toHex(schnorr.getPublicKey(x)));
const SET = { keys, k: 5 };
const REAL = 'ab'.repeat(32);
const real = { kind: 'liquidation', network: 'regtest', federation: REAL, halt: { height: 1000 }, door: 'https://arb.example', firstMs: 1, atMs: 1 };
const signed = { event: real, signatures: [0, 1, 2, 3, 4].map((i) => ({ key: keys[i], sig: toHex(schnorr.sign(eventMessage(real), secrets[i])) })) };
const junk = { event: { kind: 'liquidation', federation: 'x' } };

async function pass(rows, ledger) {
  const seen = { presented: [], payoutsAsked: 0, collected: 0, err: null };
  const store = new Map();
  const curve = { verify: (s, m, k) => schnorr.verify(s, m, k), pointX: (sk) => schnorr.getPublicKey(sk) };
  const window = { ARENA_LEDGER_LOBBY: { nodes: ['https://seat-1'] }, ARENA_CURVE: curve, ARENA_FED_LOADS: new Map(),
    ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }) };
  const ARENACLIENT = {
    presentNotes: async (o) => { seen.presented.push(...o.held); return []; },
    liquidationDoors: (o) => liquidationDoors({ ...o, network: 'regtest', arbitration: SET }),
    collectLiquidationPayouts: async () => { seen.collected++; return []; },
    liquidationKeyFor, ledgerFederations: () => ledger, openPlayerWallet: async () => ({}), fromHex: (h) => h };
  const fetch = async (url) => {
    if (url.endsWith('/liquidations')) return { ok: true, json: async () => ({ events: rows }) };
    seen.payoutsAsked++; return { ok: true, json: async () => ({ payouts: [] }) };
  };
  const fn = pageFunction(PAGE, ['window', 'ARENACLIENT', 'walletSeed', 'vault', 'fetch', 'console'], [slice], 'return claimLiquidations;');
  try {
    await fn(window, ARENACLIENT, () => new Uint8Array(32).fill(9), () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }),
      fetch, { log: () => {}, warn: () => {} })();
  } catch (e) { seen.err = e.message; }
  return seen;
}

test('#8443 row: payouts of a standing liquidation are still collected (browser with a ledger row)', async () => {
  const ok = await pass([signed], [REAL]);
  assert.equal(ok.collected, 1, 'control: without the junk row the payouts are read and collected');
  const s = await pass([junk, signed], [REAL]);
  assert.equal(s.collected, 1, `payouts not collected; the pass ended with: ${s.err}`);
});

test('#8443 row: a restored browser (no ledger) still presents its notes', async () => {
  const ok = await pass([signed], []);
  assert.deepEqual(ok.presented, [REAL], 'control');
  const s = await pass([junk, signed], []);
  assert.ok(s.presented.includes(REAL), `the notes were never presented; the pass ended with: ${s.err}`);
});
