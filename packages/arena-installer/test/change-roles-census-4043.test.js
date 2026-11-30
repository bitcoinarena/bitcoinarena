// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROLES CHANGE IS PLANNED AGAINST THE CENSUS (kanban #4043, node report #630, 2026-11-30): the owner page showed "Pay out winners" on
// from the census while state.json said off; switching it off was refused as "already advertises", so nothing changed. The change is
// planned against the node's census row; an update sent and not carried yet is pending, and the same change after it never counted is sent again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as cr from '../src/change-roles.js';
const { changeRolesOnNode } = cr;
const ROLES_PENDING_MS = cr.ROLES_PENDING_MS || 24 * 3600 * 1000;
const rolesPendingOf = (...a) => { assert.equal(typeof cr.rolesPendingOf, 'function', 'change-roles.js says what is pending'); return cr.rolesPendingOf(...a); };
import { nodeState } from '../src/state.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

function node(roles) {
  const home = mkdtempSync(join(tmpdir(), 'roles4043-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles, chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 } });
  const sent = [];
  let n = 0;
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: [{ txid: (n++ % 2 ? '5b' : '5a').repeat(32), vout: 1, sats: 20000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); }, seen: async () => true };
  return { home, state, sent, chainKit };
}
const census = (roles) => ({ roles: [...roles].sort(), custody: false });

test('the census says settlement on, state.json says off: switching it off sends the update, not "already advertises"', async () => {
  const n = node(['verify']);   // state.json lost settlement; the census row still names it
  const advertised = census(['game', 'relay', 'settlement', 'verify']);
  const go = (o) => changeRolesOnNode({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, roles: ['game', 'verify', 'relay'], advertised, ...o });
  const plan = await go({});
  assert.equal(plan.ok, true, plan.why);
  assert.deepEqual(plan.plan.before.roles, ['game', 'relay', 'settlement', 'verify'], 'before is the census row');
  assert.deepEqual(plan.plan.after.roles, ['game', 'relay', 'verify']);
  const r = await go({ post: true });
  assert.equal(r.ok, true, r.why);
  assert.equal(n.sent.length, 2, 'the funding and the update');
  assert.deepEqual([...readAdvertUpdate(fromHex(n.sent[1]), { network: 'testnet4' }).advert.roles].sort(), ['game', 'relay', 'verify']);
  // pending until the census carries it; the same change asked again is answered as sent, nothing paid twice
  const p = rolesPendingOf(n.state.read(), advertised);
  assert.deepEqual([p.txid, p.after.roles], [r.update.txid, ['game', 'relay', 'verify']]);
  const again = await go({ post: true });
  assert.equal(again.ok, false); assert.match(again.why, /sent already/); assert.equal(again.pending.txid, r.update.txid);
  assert.equal(n.sent.length, 2);
  assert.equal(rolesPendingOf(n.state.read(), census(['game', 'relay', 'verify'])), null, 'carried: no longer pending');
  assert.equal(rolesPendingOf(n.state.read(), advertised, Date.now() + ROLES_PENDING_MS + 1), null, 'a day on: not pending any more');
  // a day later the census still names settlement (the update never counted): the same change is sent again, not answered with the old txid
  const later = await changeRolesOnNode({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, roles: ['game', 'verify', 'relay'], advertised, post: true, nowMs: Date.now() + ROLES_PENDING_MS + 1 });
  assert.equal(later.ok, true, later.why);
  assert.equal(n.sent.length, 4, 'sent again');
});

test('the census says off, state.json says on: turning it on sends the update; the roles the census has are refused and state.json set back', async () => {
  const n = node(['verify', 'settlement']);
  const advertised = census(['game', 'relay', 'verify']);
  const on = await changeRolesOnNode({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, roles: ['game', 'verify', 'settlement', 'relay'], advertised });
  assert.equal(on.ok, true, on.why);
  assert.deepEqual([on.plan.before.roles, on.plan.after.roles], [['game', 'relay', 'verify'], ['game', 'relay', 'settlement', 'verify']]);
  const same = await changeRolesOnNode({ home: n.home, release: n.home, state: n.state, chainKit: n.chainKit, roles: ['game', 'verify', 'relay'], advertised, post: true });
  assert.match(same.why, /already advertises/);
  assert.deepEqual(n.state.read().roles, ['verify', 'relay'], 'state.json follows the census');
  assert.equal(n.sent.length, 0);
});
