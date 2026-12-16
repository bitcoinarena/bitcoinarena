// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// State audit #1489 sm1-node-40 (find-only): the address update's records (state.json endpointUpdate, advertEndpoint, onchain.last.endpoint)
// against the newest advertisement on chain. An address advertised by another kind of update (a roles change names reach.url too) leaves the
// kanban #4497 - wf1489 sm1-node-40: old endpointUpdate (txid) and the endpoint action's last key in place; when the owner switches back to that older address, followReach
// reads the old update as "on its way" and refreshEndpoint answers "already": nothing naming the address is ever posted again, while the
// census names the other one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nodeState } from '../src/state.js';
import { refreshEndpoint, changeRolesOnNode } from '../src/change-roles.js';
import { followReach } from '../src/reach-follow.js';
import { readAdvertUpdate } from '../../arena-protocol/src/advert-update.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const A = 'https://node-a.example.com';
const B = 'https://op-node.tail1234.ts.net:8443';
const X = 'https://install-time.example.com';

test('sm1-node-40: back to an address advertised once before, after a roles update named another, the node posts an update naming it again', async () => {
  const home = mkdtempSync(join(tmpdir(), 'sm1n40-'));
  const st = nodeState(home);
  writeFileSync(join(home, 'seed.hex'), '11'.repeat(32));
  const db = new DatabaseSync(join(home, 'node.db'));
  db.exec('CREATE TABLE identity (one INTEGER PRIMARY KEY, secret BLOB)'); db.prepare('INSERT INTO identity VALUES (0, ?)').run(new Uint8Array(32).fill(6)); db.close();
  st.save({ roles: ['verify', 'settlement'], chain: { kind: 'core' }, owner: { pubkey: 'ab'.repeat(32) }, reach: { mode: 'direct', port: 8470, url: A },
    bond: { txid: '77'.repeat(32), vout: 0, sats: '50000', maturity: 163145 } });
  const sent = [];
  const chainKit = { coinsOf: async () => ({ tip: 163098, coins: [{ txid: '5a'.repeat(32), vout: 1, sats: 20000 }] }),
    broadcast: async (_c, hex) => { sent.push(hex); return toHex(Uint8Array.from(parseTransaction(fromHex(hex)).txid).reverse()); } };
  const refresh = (o) => refreshEndpoint({ ...o, release: home, chainKit });
  const removeTunnel = async () => ({ ok: true });
  const pass = (publicEndpoint, own, nowMs) => followReach({ home, state: st, publicEndpoint, censusRead: true, ownEndpoints: own, refresh, removeTunnel, nowMs });
  const endpointsSent = () => sent.map((h) => readAdvertUpdate(fromHex(h), { network: 'testnet4' })).filter((r) => r.ok).map((r) => r.advert.endpoint);

  // 1. the node moved from its install-time address X to A: the address clock posts the update naming A
  await pass(A, [X], 1_000_000);
  assert.deepEqual(endpointsSent(), [A], 'the update naming A');
  // 2. the owner switches to B, and changes its roles on the owner page before the address clock ran: that update names B
  st.update((n) => ({ reach: { ...n.reach, mode: 'tailscale', url: B } }));
  const roles = await changeRolesOnNode({ home, release: home, state: st, roles: ['settlement', 'relay'], post: true, chainKit, nowMs: 2_000_000 });
  assert.equal(roles.ok, true, roles.why);
  assert.deepEqual(endpointsSent(), [A, B], 'the roles update names B');
  await pass(B, [A], 2_100_000);   // the census still names A: nothing more to send (B is advertised)
  await pass(B, [B], 9_000_000);   // the census names B now
  const before = sent.length;
  // 3. the owner switches back to A (B's Funnel stopped): the census names B, the node runs on A
  st.update((n) => ({ reach: { ...n.reach, mode: 'direct', url: A } }));
  let f;
  for (let i = 0; i < 6; i++) f = await pass(A, [B], 10_000_000 + i * 11 * 60_000);
  const after = sent.length - before;
  const s = st.read();
  assert.ok(sent.length > before && endpointsSent().at(-1) === A,
    `nothing naming A was posted in 6 passes (an hour) while the census names ${B}: endpointUpdate ${JSON.stringify({ endpoint: s.endpointUpdate && s.endpointUpdate.endpoint, txid: s.endpointUpdate && s.endpointUpdate.txid && s.endpointUpdate.txid.slice(0, 12) })}, advertEndpoint ${s.advertEndpoint}, onchain.last.endpoint.key ${s.onchain.last.endpoint.key}; view.update.txid ${f.view.update && f.view.update.txid && f.view.update.txid.slice(0, 12)} ("on its way"); transactions sent after the switch back: ${after}`);
});
