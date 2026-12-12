// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4677 (audit wf20 d1-page-halt-1, the gap in #4185): the #4185 budget (LIQUIDATION_CHECKS_MAX) covered liquidationDoors only. The
// page's claimLiquidations put EVERY federation a seat's GET /liquidations named into `held` and called presentNotes once per federation;
// presentNotes -> standingLiquidation -> eventStands verified every junk signature of every row with no budget. One seat listing 200 made-up
// federations, 4 rows each, 7 junk signatures under the arbitration keys, cost 5,600 BIP-340 checks (5-7 s of the page's thread) per pass,
// and none was ever marked checked, so every 10-minute pass repeated it. Safe: the page's own claim loop (lifted from index.html, run with the
// real presentNotes) verifies at most LIQUIDATION_CHECKS_MAX signatures a pass, and a liquidation this browser keeps a ledger row in, listed
// after the padding, still stands and is acted on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { presentNotes, LIQUIDATION_CHECKS_MAX } from '../src/liquidation-claim.js';
import { eventMessage } from '../../arena-protocol/src/arbitration-event.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = (await import('node:fs')).readFileSync(PAGE, 'utf8');
const a = HTML.indexOf('    async function claimLiquidations() {');
const slice = HTML.slice(a, HTML.indexOf('\n    }\n', a) + 7);

const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => new Uint8Array(32).fill(n));
const keys = secrets.map((x) => toHex(schnorr.getPublicKey(x)));
const SET = { keys, k: 5 };   // as testnet4: seven keys, five signatures
const REAL = 'ab'.repeat(32);

test('one seat\'s padded GET /liquidations costs the page\'s claim loop at most LIQUIDATION_CHECKS_MAX checks, and a held liquidation still stands', async () => {
  const N = 200;
  const fids = Array.from({ length: N }, (_, i) => i.toString(16).padStart(64, 'c'));
  const events = [];
  for (const fid of fids) for (let r = 0; r < 4; r++) {
    events.push({ event: { kind: 'liquidation', network: 'regtest', federation: fid, halt: { height: 1000 }, door: 'https://arb.example', firstMs: 1, atMs: r + 1 },
      signatures: keys.map((key, i) => ({ key, sig: ((i + r) % 16).toString(16).repeat(128) })) });
  }
  // the arbitration set's real liquidation of a federation this browser keeps a ledger row in, listed after all the padding
  const real = { kind: 'liquidation', network: 'regtest', federation: REAL, halt: { height: 1000 }, door: 'https://arb.example', firstMs: 1, atMs: 1 };
  events.push({ event: real, signatures: [0, 1, 2, 3, 4].map((i) => ({ key: keys[i], sig: toHex(schnorr.sign(eventMessage(real), secrets[i])) })) });

  let checks = 0;
  const verify = (sig, msg, key) => { checks++; return schnorr.verify(sig, msg, key); };
  const said = [];
  const store = new Map();
  const window = { ARENA_LEDGER_LOBBY: { nodes: ['https://seat-1'] }, ARENA_CURVE: { verify }, ARENA_FED_LOADS: new Map(),
    ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }) };
  const ARENACLIENT = {
    // the real presentNotes on the test's own arbitration set and chain; a payout key it refuses ends the act right after the event stood
    presentNotes: async (o) => { const out = await presentNotes({ ...o, network: 'regtest', arbitration: SET, height: 1012 }); said.push(...out); return out; },
    liquidationDoors: () => [], collectLiquidationPayouts: async () => [],
    liquidationKeyFor: () => ({ payoutPk: 'not-a-key' }), ledgerFederations: () => [REAL],
    openPlayerWallet: async () => { throw new Error('no wallet should be opened'); }, fromHex: (h) => h };
  const fetch = async (url) => (url.endsWith('/liquidations') ? { ok: true, json: async () => ({ events }) } : { ok: false });
  const fn = pageFunction(PAGE, ['window', 'ARENACLIENT', 'walletSeed', 'vault', 'fetch', 'console'], [slice], 'return claimLiquidations;');
  const t0 = Date.now();
  await fn(window, ARENACLIENT, () => new Uint8Array(32), () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }),
    fetch, { log: () => {}, warn: () => {} })();
  console.log(`one pass: ${checks} BIP-340 checks for ${N} made-up federations, ${Date.now() - t0} ms of the page's thread`);
  assert.ok(checks <= LIQUIDATION_CHECKS_MAX, `one pass made ${checks} signature checks, the budget is ${LIQUIDATION_CHECKS_MAX}`);
  const mine = said.find((x) => x.federation === REAL);
  assert.ok(mine, 'the held federation\'s liquidation was read');
  assert.equal(mine.why, 'no payout key to claim to', 'its signed event stood (the act stopped only at the payout key)');
});
