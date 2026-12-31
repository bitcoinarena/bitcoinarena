// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #472 (a player's report): the wallet was short of the stake, and the deposit window came 24.8 s after the press, when the donation set
// had waited for a seat that did not answer. The page's own statements run here, from the press to the donation set, which never comes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a); assert.ok(a > 0 && b > a, from); return PAGE.slice(a, b); };
const JOIN = cut('      let earlyDeposit = null;', '      window.ARENA_DONATION_SET = donationSet;');

test('a wallet short of the stake is asked for its deposit while a seat still owes the donation set', async () => {
  const windows = [], offer = { invoice: 'lnbc1' };
  let asked;
  const waiting = new Promise((r) => { asked = r; });
  const window = { ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }), ARENA_ASK_JOIN_DEPOSIT: async (o) => { windows.push(o); } };
  const client = { joinFundingPlan: () => ({ askEarly: true }), roundLocks: () => true, savedLock: () => null, fromHex: () => new Uint8Array(32), earlyDepositOffer: async () => offer,
    fetchDonationSet: () => { asked(); return new Promise(() => {}); } };
  const named = { round: { federationId: new Uint8Array(32), stakeMsat: 100000n }, roundIdHex: 'ab'.repeat(32), nodes: [], federation: '' };
  const join = new Function('window', 'ARENACLIENT', 'named', 'location', 'console', `return (async () => {
    const pays = true, seed = 'cd', player = { pubkey: new Uint8Array(32) }, kept0 = null, back = null, vault = () => null, ROUND_PREP = new Map(), joinStep = (name, f) => f(), pageEd25519Verify = null, showDepositOffer = () => {}, mustBeKnown = async () => {};   // kanban #8013: a confirmed round
    ${JOIN} })();`);
  join(window, client, named, { search: '' }, { log() {}, error() {} });
  await waiting;
  await new Promise((r) => setImmediate(r));   // what does not wait for the seat has run
  assert.deepEqual(windows, [offer]);
});
