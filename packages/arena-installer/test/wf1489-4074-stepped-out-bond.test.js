// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4074, #1489 sm1-node-1 (state audit, node lifecycle): a node the owner stepped out (setServing false, state.serving = false, #3932)
// stays out after any post made for another reason (invariant of #1836 / #3932 "STEPPED OUT STAYS STEPPED OUT"). Add to bond and the
// rebond build a NEW bond output whose own advertisement is the newest the census reads (newestPerNode) - built by bond.js buildBond,
// which never sets serving = false. So the node is back in the census while state.json (and the owner page) still say stepped out,
// and setServing(false) then answers `unchanged` and sends nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeState } from '../src/state.js';
import { setServing } from '../src/change-roles.js';
import { addBond } from '../src/add-bond.js';
import { rebond } from '../src/rebond.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { advertInTransaction } from '../../arena-protocol/src/census.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

function node() {
  const home = mkdtempSync(join(tmpdir(), 'wf1489-sm1-node-1-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles: ['verify'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'tailscale', url: 'https://n.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 100 } });
  const sent = [];
  let n = 0;
  const chainKit = { coinsOf: async () => ({ tip: 200, coins: [{ txid: (++n).toString(16).padStart(2, '0').repeat(32), vout: 1, sats: 200000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); }, seen: async () => true };
  return { home, state, chainKit, sent };
}

test('sm1-node-1: Add to bond on a stepped-out node keeps the node stepped out', async () => {
  const n = node();
  const out = await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: false, post: true });
  assert.equal(out.ok, true, out.why);
  assert.equal(n.state.read().serving, false, 'stepped out by its owner');
  const before = n.sent.length;
  const r = await addBond({ state: n.state, addSats: 32000, chainKit: n.chainKit, post: true });
  assert.equal(r.ok, true, r.why);
  const advert = advertInTransaction(fromHex(n.sent[before + 1]));
  assert.ok(advert, 'the added output carries an advertisement');
  // the added output's body is the newest of the node: it decides the census
  assert.equal(advert.serving, false, `the added bond output advertises serving = ${advert.serving} while state.json says serving = ${n.state.read().serving}: the node is back in the census`);
});

test('sm1-node-1: a rebond of a stepped-out node keeps the node stepped out', async () => {
  const n = node();
  const out = await setServing({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, serving: false, post: true });
  assert.equal(out.ok, true, out.why);
  const before = n.sent.length;
  const r = await rebond({ state: n.state, bondSats: 60000, chainKit: n.chainKit, post: true });
  assert.equal(r.ok, true, r.why);
  const advert = advertInTransaction(fromHex(n.sent[before + 1]));
  assert.ok(advert, 'the new bond carries an advertisement');
  assert.equal(advert.serving, false, `the rebond advertises serving = ${advert.serving} while state.json says serving = ${n.state.read().serving}`);
});
