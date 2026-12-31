// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1-find-federation 7 (state machine audit, federation; order - money that lands after the evacuation found the wallet empty):
// A DRAINING FEDERATION FOUND EMPTY ONCE IS NEVER EVACUATED AGAIN IN THAT TAB, WHATEVER LANDS IN IT LATER.
// SM-C5 (index.html ARENA_EVACUATE, page-lock.js migrateFromDraining): at every status read the page moves the notes out of each federation
// it holds whose record says DRAINING, CRITICAL or CLOSED. kanban #803 added `evacuatedEmpty` (a Set, page memory, only ever added to): a
// federation whose move ended 'moved' with nothing above dust is skipped at every later read. But a draining federation keeps receiving the
// player's money after that read: the rounds that already held stakes in it settle THERE (§23A.6 step 2 - the seats refuse only new rounds
// and entries), so the winnings and stake refunds of a round entered before the drain are collected into its wallet; a deposit invoice made
// before the drain and paid late is claimed there too. The page found the wallet empty while the stake sat in the round's lock, then the
// payout lands, and the notes stay in the draining federation for the life of the tab - through CRITICAL to HALTED, where they freeze.
// Invariant: notes in a DRAINING / CRITICAL federation are moved out at a later status read, whatever an earlier read found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrateFromDraining } from '../src/page-lock.js';
import { safeFederation } from '../src/federations.js';
import { bech32Encode, convertBits } from '../../arena-protocol/src/bech32.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const a = HTML.indexOf('      const evacuating = new Set();');
const b = HTML.indexOf('      // THE FEDERATIONS CHECKED WHEN THE WALLET OPENS');

function bolt11For(amountMsat, n = 0) {
  const amount = amountMsat % 100n === 0n ? `${amountMsat / 100n}n` : `${amountMsat * 10n}p`;
  const ts = 1788700000 + n;
  const words = [];
  for (let i = 6; i >= 0; i--) words.push(Math.floor(ts / 32 ** i) % 32);
  const field = (type, bytes) => { const w = convertBits([...bytes], 8, 5, true); words.push(type, w.length >> 5, w.length & 31, ...w); };
  field(1, new Uint8Array(32).fill(0x77));
  field(23, new Uint8Array(32).fill(0x78));
  for (let i = 0; i < 104; i++) words.push(0);
  return bech32Encode(`lnbcrt${amount}`, words);
}

const OLD = 'aa'.repeat(32), NEW = 'bb'.repeat(32);

test('#1489 sm1 federation-7: winnings collected into a draining federation after it was found empty are never moved out', async () => {
  assert.ok(a > 0 && b > a, 'the page carries the evacuation block');
  // the player's wallet in the DRAINING federation: empty - the stake sits in the lock of a round entered before the drain
  let bal = 0n, n = 0, moves = 0;
  const pending = new Map();
  const from = {
    gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }),   // 2.0 reads each gateway's fees (#1324)
    withdrawableMsat: async () => String(bal > 2000n ? bal - 2000n : 0n),
    balanceMsat: async () => String(bal),
    withdraw: async (invoice) => { const amount = pending.get(invoice); bal -= amount + 2000n; return JSON.stringify({ state: 'Success', invoice_msat: String(amount) }); },
  };
  const to = {
    gateways: async () => JSON.stringify(['https://gw.test']), gatewayFees: async () => JSON.stringify({ send: { ppm: 100, baseMsat: 0 }, receive: { ppm: 100, baseMsat: 0 } }),   // 2.0 reads each gateway's fees (#1324)
    receive: async (msat) => { ++n; const invoice = bolt11For(BigInt(msat), n); pending.set(invoice, BigInt(msat)); return JSON.stringify({ invoice, operation: 'op' + n }); },
    awaitReceive: async () => 'Claimed',
  };
  // evacuatePlayerWallet as page-lock.js runs it, the two player wallets opened (the lock client is the only part not run here)
  const evacuatePlayerWallet = async ({ from: f, target, storage, onState, chunkMsat = null, gateways = [] }) => {
    moves++;
    if (!f || !['DRAINING', 'CRITICAL', 'CLOSED'].includes(f.status) || !f.invite) return { moved: 0n, chunks: 0, state: 'not draining' };
    if (!target || target.status !== 'OPEN' || !target.invite) return { moved: 0n, chunks: 0, state: 'no safe federation to move to' };
    const fromId = Uint8Array.from(Buffer.from(f.federation, 'hex')), toId = Uint8Array.from(Buffer.from(target.federation, 'hex'));
    return migrateFromDraining({ from, to, record: { status: f.status, successorId: toId }, toFederationId: toId, fromFederationId: fromId,
      storage, onState, chunkMsat, gateways });
  };
  const ARENACLIENT = { toHex: (u) => Buffer.from(u).toString('hex'), evacuatePlayerWallet, safeFederation, ledgerFederations: () => [OLD], federationIsKnown: () => true, federationConfirmed: () => true,
    mayMoveByItself: async () => ({ ok: true }) };   // kanban #8017: the census stands here; move-by-itself-8017.test.js holds that decision
  const window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_BROWSER_STORE: () => ({}), ARENA_LEDGER_GATEWAYS: [],
    ARENA_MONEY_ALERT: { full: () => {} } };
  const quiet = { log: () => {}, warn: () => {} };
  const run = new Function('window', 'ARENACLIENT', 'walletSeed', 'vault', 'console', 'location', HTML.slice(a, b) + '\nreturn window.ARENA_EVACUATE;');
  const evacuate = run(window, ARENACLIENT, () => new Uint8Array(32).fill(7), () => null, quiet, { origin: '' });
  const all = new Map([[OLD, { federation: OLD, status: 'DRAINING', successorId: NEW, invite: 'inv-old' }], [NEW, { federation: NEW, status: 'OPEN', load: 0.1, invite: 'inv-new' }]]);

  // status read 1: the federation turned DRAINING; the player's wallet there holds nothing (the stake is locked in the round)
  await evacuate(all);
  const first = window.ARENA_EVACUATED;
  // the round entered before the drain settles in its own federation: the payout is collected into the player's wallet there
  bal = 500000n;
  // status read 2 (the next minute) and read 3 (the record now says CRITICAL - one guardian from a halt)
  await evacuate(all);
  all.set(OLD, { ...all.get(OLD), status: 'CRITICAL' });
  await evacuate(all);
  console.log('  FACTS #1489 sm1 federation-7:', JSON.stringify({ first: first && { state: first.state, moved: first.moved, chunks: first.chunks },
    movesAsked: moves, leftInDrainingMsat: String(bal) }));
  assert.equal(first.state, 'moved', 'precondition: the first read found the draining wallet empty');
  assert.equal(first.moved, '0', 'precondition: nothing to move at the first read');
  // THE INVARIANT: money that lands in a DRAINING / CRITICAL federation later is moved out at a later status read
  assert.ok(moves > 1, `the federation found empty once is never asked to move again (moves asked: ${moves})`);
  assert.ok(bal < 500000n, `the payout stays in the draining (now CRITICAL) federation: ${bal} msat`);
});
