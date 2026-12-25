// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROLES CHANGE FROM THE OWNER PAGE REACHES ARENA.CONF (kanban #5407): the change recorded the new roles in state.json and the
// advertisement only, and `bitcoinarena status` (arena.conf's roles key) kept the install-time roles. The roles key follows the change;
// every other key and the owner's own settings stay as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { changeRolesOnNode } from '../src/change-roles.js';
import { nodeState } from '../src/state.js';
import { parseConf } from '../../arena-node/src/arena-conf.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

function node(roles, conf) {
  const home = mkdtempSync(join(tmpdir(), 'roles-conf-'));
  const state = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  state.save({ roles, chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'permanent', url: 'https://node.example.com' },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 157057 } });
  if (conf !== null) writeFileSync(join(home, 'arena.conf'), conf);
  const chainKit = { coinsOf: async () => ({ tip: 157000, coins: [{ txid: '5a'.repeat(32), vout: 1, sats: 20000 }] }),
    broadcast: async (_c, hex) => toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()) };
  return { home, state, chainKit };
}

const CONF = '# the node\n# what the node does: verify, settlement, custody, liquidity\nroles=verify,settlement\nport=8401\nauto_update=0\n';

test('the roles change sent: arena.conf names the new roles, the owner\'s other settings kept', async () => {
  const n = node(['verify', 'settlement'], CONF);
  const r = await changeRolesOnNode({ home: n.home, release: n.home, state: n.state, roles: ['settlement', 'relay'], post: true, chainKit: n.chainKit });
  assert.equal(r.ok, true, r.why);
  const v = parseConf(readFileSync(join(n.home, 'arena.conf'), 'utf8')).values;
  assert.equal(v.roles, n.state.read().roles.join(','), 'arena.conf roles = state.json roles');
  assert.equal(v.roles, 'settlement,relay');
  assert.equal(v.port, '8401');
  assert.equal(v.auto_update, '0', 'the owner\'s own setting kept');
});

test('the plan alone leaves arena.conf as it is; a node without arena.conf gets none', async () => {
  const n = node(['verify', 'settlement'], CONF);
  const p = await changeRolesOnNode({ home: n.home, release: n.home, state: n.state, roles: ['settlement', 'relay'], chainKit: n.chainKit });
  assert.equal(p.ok, true, p.why);
  assert.equal(readFileSync(join(n.home, 'arena.conf'), 'utf8'), CONF);
  const m = node(['verify', 'settlement'], null);
  const r = await changeRolesOnNode({ home: m.home, release: m.home, state: m.state, roles: ['settlement', 'relay'], post: true, chainKit: m.chainKit });
  assert.equal(r.ok, true, r.why);
  assert.equal(existsSync(join(m.home, 'arena.conf')), false);
});
