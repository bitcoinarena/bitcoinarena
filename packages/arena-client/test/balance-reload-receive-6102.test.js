// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6102 (live 2026-12-22): a new player reloaded while the 3,000 sat welcome was being received; the lobby said 6,000 sat. The page's own ARENA_SUM_BALANCES
// over the real records of ecash-transfer.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as E from '../src/ecash-transfer.js';

const HTML = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf("      window.ARENA_WALLETS = window.ARENA_WALLETS || new Map();"), b = HTML.indexOf('      // WHERE THE MONEY SITS, ON A TAP');
const src = 'const BroadcastChannel = undefined;\nconst lastBalance = () => {};\n' + HTML.slice(a, b);
const F = 'aa'.repeat(32), KEY = E.ECASH_PENDING_PREFIX + F.slice(0, 16) + '.1.welcome';
/** localStorage: keys are its own properties, as Object.keys reads them. */
function store() { const s = {}; for (const [k, f] of Object.entries({ getItem: (k) => (Object.hasOwn(s, k) ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: (k) => { delete s[k]; } })) Object.defineProperty(s, k, { value: f }); return s; }
async function shown(L, wallet) {
  const window = { ARENA_FED_LOADS: new Map([[F, { federation: F, invite: 'i' }]]), ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_PENDING_SATS: 0 };
  const client = { balanceMsat: async () => String(wallet.have) };
  const C = { ...E, ledgerFederations: () => [F], fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), issuingMsat: async () => wallet.issuing, openPlayerWallet: async () => client };
  if (process.env.BARE) C.ecashTransferLanded = () => false;
  const sum = new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', src + '\nreturn window.ARENA_SUM_BALANCES;')(window, C, () => new Uint8Array(32), () => L);
  window.ARENA_KEEP_WALLET(F, client); await sum(); return window.ARENA_WALLET_BALANCE.sats;
}
const kept = (L, msat = '3000000') => E.moveEcashTransfer(L, KEY, E.moveEcashTransfer(L, KEY, null, 'intent', { fed: F, from: 'faucet welcome' }), 'kept', { ecash: 'x', msat });
/** A receive whose page is gone before it answers: the claim stays. */
const cut = (L, rec, wallet) => { E.receiveKeptEcash({ storage: L, key: KEY, rec, receive: () => new Promise(() => {}), holds: async () => wallet.have + wallet.issuing }); return new Promise((ok) => setTimeout(ok, 20)); };

test('#6102 the reload in mid-receive: 3,000 sat are 3,000 before, while they are issued, and once they are in', async () => {
  const L = store(), w = { have: 0n, issuing: 0n }; await cut(L, kept(L), w);
  assert.ok(E.readEcashTransfer(L, KEY).receivingAtMs, 'the closed page left its claim');
  assert.equal(await shown(L, w), 3000, 'only the record holds them'); w.issuing = 3000000n; assert.equal(await shown(L, w), 3000, 'being issued');
  w.issuing = 0n; w.have = 3000000n; assert.equal(await shown(L, w), 3000, 'landed, the claim still there');
});
test('#6102 beside money the wallet had before', async () => {
  const L = store(), w = { have: 500000n, issuing: 0n }; await cut(L, kept(L), w);
  assert.equal(await shown(L, w), 3500); w.have = 3500000n; assert.equal(await shown(L, w), 3500);
});
test('#6102 a record nobody receives, and one whose wallet was not read, count as before; the claim given back takes the figure with it', async () => {
  const L = store(), w = { have: 1000000n, issuing: 0n }; const rec = kept(L); assert.equal(await shown(L, w), 4000);
  E.receiveKeptEcash({ storage: L, key: KEY, rec, receive: () => new Promise(() => {}), holds: async () => { throw new Error('no answer'); } }); await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(E.readEcashTransfer(L, KEY).receivingHeldMsat, undefined); w.have = 9000000n; assert.equal(await shown(L, w), 12000);
  const L2 = store(), r2 = kept(L2); const said = await E.receiveKeptEcash({ storage: L2, key: KEY, rec: r2, receive: async () => { throw new Error('offline'); }, holds: async () => 1n });
  assert.equal(said.retry, true); const now = E.readEcashTransfer(L2, KEY); assert.equal(now.receivingAtMs, undefined); assert.equal(now.receivingHeldMsat, undefined);
});
test('#6102 a wallet that never says what it holds delays the receive by a second, not more', async () => {
  const L = store(), t = Date.now(); let asked = 0;
  await E.receiveKeptEcash({ storage: L, key: KEY, rec: kept(L), receive: async () => { asked = Date.now() - t; throw new Error('x'); }, holds: () => new Promise(() => {}) });
  assert.ok(asked >= 900 && asked < 2000, `${asked} ms`);
});
