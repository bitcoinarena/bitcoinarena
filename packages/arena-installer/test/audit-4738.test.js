// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4738 (wf20 d1-outsider-installer-1): a stranger who only knows the node wallet's public address (shown on the owner page, in the
// wizard, on the explorer) sends it an UNCONFIRMED, replaceable coin. The wallet's coin list (wallet.js coinsOf) counts every
// mempool output to the address as a coin, and buildBond / firstBond spend EVERY coin the list names. So the node's first bond
// funding spends the stranger's unconfirmed output although the node's own confirmed coins cover the bond. After the action is
// recorded DONE (state.bond set), the stranger replaces its parent (full RBF): the funding and the bond leave every mempool and
// can never confirm. The node's state still names the bond; on an Electrum chain (txOut answers undefined) firstBond answers
// "done" for good and the node never enters the census.
// Safe behaviour asserted: when the wallet's confirmed coins cover the bond, the funding spends no unconfirmed coin that is not
// the wallet's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { firstBond } from '../src/add-bond.js';
import { nodeState } from '../src/state.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

function node() {
  const home = mkdtempSync(join(tmpdir(), 'audit-4738-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), toHex(new Uint8Array(32).fill(9)));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)');
  db.prepare('INSERT INTO identity (one, secret) VALUES (0, ?)').run(new Uint8Array(32).fill(4));
  db.close();
  state.save({ chain: { kind: 'electrum' }, owner: { pubkey: 'ab'.repeat(32) }, roles: ['verify', 'settlement'], reach: { url: 'https://node.example.com' },
    done: { service: 1, bond: 1 }, bond: null });
  return { state };
}

test('first bond: a stranger\'s unconfirmed coin to the public wallet address is not spent when confirmed coins cover the bond', async () => {
  const { state } = node();
  const sent = [];
  const own = { txid: '5a'.repeat(32), vout: 1, sats: 85000, height: 157060 };          // the owner's deposit, confirmed: covers bond + fees + reserve
  const stranger = { txid: 'de'.repeat(32), vout: 0, sats: 330, height: 0 };          // a stranger's replaceable mempool output to the address
  const chainKit = {
    coinsOf: async () => ({ tip: 157070, coins: [own, stranger] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); },
    seen: async () => false, txOut: async () => undefined,                                // an Electrum chain: outpoints unknown
  };
  const askMinimum = async () => ({ sats: 60000, from: ['seat'], why: 'target' });
  const r = await firstBond({ state, chainKit, askMinimum, post: true, nowMs: 4000, censusKey: null });
  assert.equal(r.ok, true, r.why);
  assert.equal(sent.length, 2, 'funding and bond sent');
  const funding = parseTransaction(fromHex(sent[0]));
  const spentTxids = funding.inputs.map((i) => toHex(Uint8Array.from(i.previousTxid).reverse()));
  console.log('funding spends:', spentTxids.map((t) => t.slice(0, 8)).join(', '), '| state.bond:', state.read().bond && state.read().bond.txid.slice(0, 16));
  // once recorded, the stranger replaces its parent: the bond can never confirm, yet the node answers "done"
  const later = await firstBond({ state, chainKit, askMinimum, post: true, nowMs: 5000, censusKey: null });
  console.log('after the parent is replaced, firstBond answers:', JSON.stringify({ ok: later.ok, done: later.done }));
  assert.ok(!spentTxids.includes(stranger.txid),
    'the bond funding spends a stranger\'s unconfirmed (replaceable) coin: the stranger evicts the recorded bond from every mempool');
});

test('first bond: an owner deposit still in the mempool still funds the bond when confirmed coins do not cover it (kanban #635 kept)', async () => {
  const { state } = node();
  const sent = [];
  const small = { txid: '5a'.repeat(32), vout: 1, sats: 2000, height: 157060 };          // confirmed, far too little alone
  const deposit = { txid: '6b'.repeat(32), vout: 0, sats: 85000, height: 0 };          // the owner's deposit, unconfirmed
  const stranger = { txid: 'de'.repeat(32), vout: 0, sats: 330, height: 0 };
  const chainKit = {
    coinsOf: async () => ({ tip: 157070, coins: [small, stranger, deposit] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); },
    seen: async () => false, txOut: async () => undefined,
  };
  const askMinimum = async () => ({ sats: 60000, from: ['seat'], why: 'target' });
  const r = await firstBond({ state, chainKit, askMinimum, post: true, nowMs: 4000, censusKey: null });
  assert.equal(r.ok, true, r.why);
  const spent = parseTransaction(fromHex(sent[0])).inputs.map((i) => toHex(Uint8Array.from(i.previousTxid).reverse()));
  assert.ok(spent.includes(deposit.txid) && spent.includes(small.txid), 'the confirmed coin and the larger unconfirmed deposit are spent');
  assert.ok(!spent.includes(stranger.txid), 'the small unconfirmed coin is not needed and not spent');
});
